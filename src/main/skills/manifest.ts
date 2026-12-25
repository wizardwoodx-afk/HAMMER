/**
 * SelfImpulse — the skill package manifest: format, parser, validator.
 *
 * A skill package is a single Markdown document:
 *
 * ```markdown
 * ---
 * name: inbox-zero-triage
 * version: 1.0.0
 * title: Inbox Zero Triage
 * purpose: Triage an inbox down to zero with deterministic rules.
 * tools: mail.search, mail.label, calendar.read
 * rings: ring1, ring2
 * ---
 * # Steps
 * - [ ] Step 1: …
 * ```
 *
 * Everything above the second `---` is the manifest; everything below
 * is the body. This file owns the format end to end:
 *
 * - **`parseFrontmatter`** — a real parser for a deliberately small,
 *   documented YAML subset (below). No general YAML library: the
 *   subset is the contract, and anything outside it is a parse error,
 *   never a guess.
 * - **`validateManifestFields`** — field-level validation: kebab-case
 *   name ≤ 80 chars, strict semver version, non-trivial title and
 *   purpose, `tools`/`requiresTools` as a non-empty string array,
 *   `rings` a non-empty subset of ring0..ring3.
 * - **`canonicalManifestString`** — the canonical serialization used
 *   for signing: the six manifest fields, keys sorted alphabetically,
 *   LF line endings, arrays as comma-space-joined values, quoted only
 *   when necessary. Identical fields always produce identical bytes —
 *   signer and verifier agree by construction.
 * - **`parseSkillMarkdown`** — split a full package into parsed
 *   frontmatter fields + the body, with precise errors (line numbers
 *   where the subset was violated).
 * - **`parseSteps`** — task-list (`- [ ]`/`- [x]`) and ordered
 *   (`1.`/`1)`) step extraction from the body.
 *
 * ## The frontmatter subset (the whole contract)
 *
 * - The document opens with `---` on its own first line; the block
 *   closes at the next `---` line. Frontmatter must come first.
 * - One `key: value` per line. Keys match `[A-Za-z][A-Za-z0-9_-]*` and
 *   are unique across the block. Blank lines are ignored; comments
 *   are NOT supported (a `#` is data, not a comment).
 * - Values are one of:
 *   - a bare scalar — `true`/`false` (boolean), an integer or float
 *     matching `^-?\d+(\.\d+)?$` (number), or any other non-empty
 *     string (string, taken verbatim after trimming);
 *   - a quoted scalar — `'single'` or `"double"` quoted, no newlines,
 *     no escape sequences, the closing quote required; taken verbatim;
 *   - a comma list — `a, b, c` (split on commas, items trimmed,
 *     empty items dropped, every item a bare or quoted scalar);
 *   - a bracket list — `[a, b, c]` (same item rules; the brackets are
 *     sugar, the result is identical to the comma list).
 * - Nesting is NOT supported (a value is never a map; lists are flat
 *   and single-level) — a nested `key: value` line inside a value is a
 *   parse error.
 *
 * Public surface: `SkillManifestFields`, `ParsedSkillMarkdown`,
 * `SkillStep`, `parseFrontmatter`, `parseSkillMarkdown`,
 * `validateManifestFields`, `canonicalManifestString`, `parseSteps`,
 * `SKILL_NAME_RE`, `SEMVER_RE`, `VALID_RINGS`, `frontmatterError`.
 */

import { SelfImpulseError } from '../sovereign-support/contracts'

/** Kebab-case skill name: lowercase segments joined by single hyphens. */
export const SKILL_NAME_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/

/** Maximum skill name length. */
export const SKILL_NAME_MAX = 80

/** Strict semver: MAJOR.MINOR.PATCH, no prerelease/build tags. */
export const SEMVER_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/

/** The valid privilege rings. */
export const VALID_RINGS: readonly ['ring0', 'ring1', 'ring2', 'ring3'] = [
  'ring0',
  'ring1',
  'ring2',
  'ring3'
]

/** A scalar value parsed from the subset. */
export type FrontmatterScalar = string | number | boolean

/** One parsed frontmatter value: a scalar or a list of scalars. */
export type FrontmatterValue = FrontmatterScalar | FrontmatterScalar[]

/** The parsed frontmatter block: ordered key → value pairs. */
export type FrontmatterMap = Map<string, FrontmatterValue>

/** A manifest parse error with a line number when known. */
export class FrontmatterError extends SelfImpulseError {
  /** 1-based line number inside the document, when known. */
  readonly line: number | null

  constructor(message: string, line: number | null) {
    super('INVALID_INPUT', `frontmatter: ${message}${line === null ? '' : ` (line ${line})`}`)
    this.name = 'FrontmatterError'
    this.line = line
  }
}

/** Narrow an unknown thrown value to a `FrontmatterError`. */
export function frontmatterError(e: unknown): FrontmatterError | null {
  return e instanceof FrontmatterError ? e : null
}

/** The six manifest fields, after parsing. */
export interface SkillManifestFields {
  /** Kebab-case package name. */
  name: string
  /** Strict semver version. */
  version: string
  /** Human title. */
  title: string
  /** One paragraph describing what the skill does. */
  purpose: string
  /** Tools the skill expects to be granted. */
  requiresTools: string[]
  /** Rings the skill may run in (subset of ring0..ring3). */
  rings: string[]
}

/** A full parsed skill package: manifest fields + the Markdown body. */
export interface ParsedSkillMarkdown {
  fields: SkillManifestFields
  body: string
  /** Raw parsed frontmatter (scalars before field mapping). */
  frontmatter: FrontmatterMap
}

/** A parsed step from the body. */
export interface SkillStep {
  /** The step text (trimmed, non-empty). */
  text: string
  /** Which Markdown grammar produced it. */
  source: 'task' | 'ordered'
  /** Checked flag for task-list steps (`- [x]`); false otherwise. */
  checked: boolean
}

// ---------------------------------------------------------------------------
// Parser
// ---------------------------------------------------------------------------

/** A line declaring `key: value`. */
const KEY_LINE_RE = /^([A-Za-z][A-Za-z0-9_-]*):(.*)$/

/** Numeric scalars: plain integers and decimals, optional sign. */
const NUMBER_RE = /^-?\d+(\.\d+)?$/

/**
 * Parse a frontmatter block (the lines BETWEEN the `---` fences) into
 * an ordered key → value map. Throws `FrontmatterError` on anything
 * outside the documented subset. `startLine` is the 1-based document
 * line of the first block line, for error positions.
 */
export function parseFrontmatter(blockLines: readonly string[], startLine = 1): FrontmatterMap {
  const out: FrontmatterMap = new Map()
  for (let i = 0; i < blockLines.length; i++) {
    const line = blockLines[i]
    const lineNo = startLine + i
    if (line === undefined) continue
    if (line.trim().length === 0) continue
    const match = KEY_LINE_RE.exec(line)
    if (match === null) {
      throw new FrontmatterError(
        'expected "key: value"; the subset has no nesting, comments or list items',
        lineNo
      )
    }
    const key = match[1]
    if (key === undefined) continue
    if (out.has(key)) {
      throw new FrontmatterError(`duplicate key "${key}"`, lineNo)
    }
    const value = parseValue(match[2] ?? '', lineNo)
    if (value === null) {
      throw new FrontmatterError(`empty value for key "${key}"`, lineNo)
    }
    out.set(key, value)
  }
  return out
}

/**
 * Parse one value text (everything after `key:`). Returns null for a
 * blank value. Throws `FrontmatterError` for malformed quoting.
 */
function parseValue(text: string, lineNo: number): FrontmatterValue | null {
  const trimmed = text.trim()
  if (trimmed.length === 0) return null

  // Bracket list: [a, b, c] — brackets stripped, then item rules.
  if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
    const inner = trimmed.slice(1, -1).trim()
    if (inner.length === 0) return []
    return parseListItemText(inner, lineNo)
  }

  // Quoted scalar (single or double), no escapes, no newlines.
  if (trimmed.startsWith("'") && trimmed.length >= 2 && trimmed.endsWith("'")) {
    const inner = trimmed.slice(1, -1)
    if (inner.includes("'")) {
      throw new FrontmatterError("unescaped single quote inside '…' scalar", lineNo)
    }
    return inner
  }
  if (trimmed.startsWith('"') && trimmed.length >= 2 && trimmed.endsWith('"')) {
    const inner = trimmed.slice(1, -1)
    if (inner.includes('"')) {
      throw new FrontmatterError('unescaped double quote inside "…" scalar', lineNo)
    }
    return inner
  }

  // Bare comma list: a, b, c
  if (trimmed.includes(',')) {
    return parseListItemText(trimmed, lineNo)
  }

  return parseScalar(trimmed, lineNo)
}

/** Parse the items of a comma list (bare or bracketed). */
function parseListItemText(text: string, lineNo: number): FrontmatterScalar[] {
  const items: FrontmatterScalar[] = []
  for (const rawItem of text.split(',')) {
    const item = rawItem.trim()
    if (item.length === 0) continue
    items.push(parseListItem(item, lineNo))
  }
  return items
}

/** Parse one list item: quoted or bare scalar (numbers stay strings in lists). */
function parseListItem(item: string, lineNo: number): FrontmatterScalar {
  if (item.startsWith("'") && item.length >= 2 && item.endsWith("'")) {
    const inner = item.slice(1, -1)
    if (inner.includes("'")) {
      throw new FrontmatterError("unescaped single quote inside list item", lineNo)
    }
    return inner
  }
  if (item.startsWith('"') && item.length >= 2 && item.endsWith('"')) {
    const inner = item.slice(1, -1)
    if (inner.includes('"')) {
      throw new FrontmatterError('unescaped double quote inside list item', lineNo)
    }
    return inner
  }
  if (item.includes("'") || item.includes('"')) {
    throw new FrontmatterError('list item has a stray quote', lineNo)
  }
  return item
}

/** Parse a bare scalar: boolean, number, or verbatim string. */
function parseScalar(text: string, lineNo: number): FrontmatterScalar {
  if (text === 'true') return true
  if (text === 'false') return false
  if (NUMBER_RE.test(text)) {
    const n = Number(text)
    if (Number.isFinite(n)) return n
    throw new FrontmatterError(`number "${text}" is not finite`, lineNo)
  }
  if (text.includes(':')) {
    throw new FrontmatterError('nesting is not part of the subset (value contains ":")', lineNo)
  }
  return text
}

// ---------------------------------------------------------------------------
// Package-level parsing + field validation
// ---------------------------------------------------------------------------

/**
 * Parse a full skill package document: frontmatter block + body.
 * Throws `FrontmatterError` when the fences are missing or the
 * frontmatter violates the subset, and `SelfImpulseError`
 * (INVALID_INPUT) when required fields are absent or have wrong
 * types.
 */
export function parseSkillMarkdown(markdown: string): ParsedSkillMarkdown {
  if (typeof markdown !== 'string' || markdown.length === 0) {
    throw new SelfImpulseError('INVALID_INPUT', 'skill markdown must be a non-empty string')
  }
  const lines = markdown.replace(/\r\n/g, '\n').split('\n')
  if (lines[0] === undefined || lines[0].trim() !== '---') {
    throw new FrontmatterError('document must open with a "---" fence line', 1)
  }
  let close = -1
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i]
    if (line === undefined) continue
    if (line.trim() === '---') {
      close = i
      break
    }
  }
  if (close === -1) {
    throw new FrontmatterError('frontmatter block is never closed ("---" fence missing)', null)
  }
  const frontmatter = parseFrontmatter(lines.slice(1, close), 2)
  const body = lines.slice(close + 1).join('\n')
  const fields = fieldsFromFrontmatter(frontmatter)
  return { fields, body, frontmatter }
}

/**
 * Map a parsed frontmatter block onto the six manifest fields.
 * `tools` and `requiresTools` are aliases (`tools` wins); `tools` and
 * `rings` accept a single scalar (one item) or a list.
 */
export function fieldsFromFrontmatter(frontmatter: FrontmatterMap): SkillManifestFields {
  const name = requireScalar(frontmatter, 'name')
  const version = requireScalar(frontmatter, 'version')
  const title = requireScalar(frontmatter, 'title')
  const purpose = requireScalar(frontmatter, 'purpose')
  const toolsRaw =
    frontmatter.get('tools') !== undefined
      ? frontmatter.get('tools')
      : frontmatter.get('requiresTools')
  const ringsRaw = frontmatter.get('rings')

  const toolsList = scalarOrList(toolsRaw, 'tools')
  const ringsList = scalarOrList(ringsRaw, 'rings')

  const requiresTools: string[] = []
  for (const item of toolsList) {
    if (typeof item !== 'string') {
      throw new SelfImpulseError('INVALID_INPUT', 'tools entries must be strings')
    }
    requiresTools.push(item)
  }
  const rings: string[] = []
  for (const item of ringsList) {
    if (typeof item !== 'string') {
      throw new SelfImpulseError('INVALID_INPUT', 'rings entries must be strings')
    }
    rings.push(item)
  }

  return { name, version, title, purpose, requiresTools, rings }
}

function requireScalar(frontmatter: FrontmatterMap, key: string): string {
  const value = frontmatter.get(key)
  if (value === undefined) {
    throw new SelfImpulseError('INVALID_INPUT', `manifest field "${key}" is required`)
  }
  if (typeof value !== 'string') {
    throw new SelfImpulseError('INVALID_INPUT', `manifest field "${key}" must be a string`)
  }
  return value
}

function scalarOrList(value: FrontmatterValue | undefined, label: string): FrontmatterScalar[] {
  if (value === undefined) {
    throw new SelfImpulseError('INVALID_INPUT', `manifest field "${label}" is required`)
  }
  return Array.isArray(value) ? value : [value]
}

/**
 * Validate manifest fields. Returns the list of issues (empty when the
 * fields are valid) — a function, not an exception, so callers can
 * report everything wrong at once.
 *
 * - `name`: kebab-case, ≤ 80 chars (`SKILL_NAME_RE`)
 * - `version`: strict semver `MAJOR.MINOR.PATCH`
 * - `title`: 3–200 chars
 * - `purpose`: 20–1024 chars
 * - `requiresTools`: ≥ 1 entry, each 1–128 chars
 * - `rings`: ≥ 1 entry, each one of ring0..ring3, no duplicates
 */
export function validateManifestFields(fields: SkillManifestFields): string[] {
  const issues: string[] = []
  if (typeof fields.name !== 'string' || !SKILL_NAME_RE.test(fields.name)) {
    issues.push(`name "${fields.name}" is not kebab-case ([a-z0-9]+(-[a-z0-9]+)*)`)
  }
  if (typeof fields.name === 'string' && fields.name.length > SKILL_NAME_MAX) {
    issues.push(`name exceeds ${SKILL_NAME_MAX} characters`)
  }
  if (typeof fields.version !== 'string' || !SEMVER_RE.test(fields.version)) {
    issues.push(`version "${fields.version}" is not strict semver (MAJOR.MINOR.PATCH)`)
  }
  if (
    typeof fields.title !== 'string' ||
    fields.title.trim().length < 3 ||
    fields.title.length > 200
  ) {
    issues.push('title must be 3-200 characters')
  }
  if (
    typeof fields.purpose !== 'string' ||
    fields.purpose.trim().length < 20 ||
    fields.purpose.length > 1024
  ) {
    issues.push('purpose must be 20-1024 characters')
  }
  if (!Array.isArray(fields.requiresTools) || fields.requiresTools.length === 0) {
    issues.push('tools must list at least one tool')
  } else {
    for (const tool of fields.requiresTools) {
      if (typeof tool !== 'string' || tool.trim().length === 0 || tool.length > 128) {
        issues.push(`tool entry "${tool}" must be a 1-128 char string`)
      }
    }
  }
  if (!Array.isArray(fields.rings) || fields.rings.length === 0) {
    issues.push('rings must list at least one ring')
  } else {
    const seen = new Set<string>()
    for (const ring of fields.rings) {
      if (
        typeof ring !== 'string' ||
        !VALID_RINGS.includes(ring as (typeof VALID_RINGS)[number])
      ) {
        issues.push(`ring "${ring}" is not one of ${VALID_RINGS.join(', ')}`)
      } else if (seen.has(ring)) {
        issues.push(`ring "${ring}" is duplicated`)
      }
      seen.add(ring)
    }
  }
  return issues
}

// ---------------------------------------------------------------------------
// Canonical serialization (the signing format)
// ---------------------------------------------------------------------------

/**
 * Canonical serialization of a manifest for signing.
 *
 * The six fields in fixed, alphabetical key order — `name`,
 * `purpose`, `rings`, `title`, `tools`, `version` — one `key: value`
 * per line, LF line endings, a trailing LF. Values:
 *
 * - arrays → items joined with `, ` (comma + single space)
 * - strings → bare, unless they are empty or contain a `:` `,` `"` or
 *   leading/trailing whitespace, in which case they are double-quoted
 *   with `"` and `\` escaped
 *
 * Identical fields → identical bytes, in every process, forever.
 */
export function canonicalManifestString(fields: SkillManifestFields): string {
  const lines: string[] = []
  lines.push(`name: ${canonicalScalar(fields.name)}`)
  lines.push(`purpose: ${canonicalScalar(fields.purpose)}`)
  lines.push(`rings: ${fields.rings.map(canonicalScalar).join(', ')}`)
  lines.push(`title: ${canonicalScalar(fields.title)}`)
  lines.push(`tools: ${fields.requiresTools.map(canonicalScalar).join(', ')}`)
  lines.push(`version: ${canonicalScalar(fields.version)}`)
  return lines.join('\n') + '\n'
}

/** Canonical single-value form (see `canonicalManifestString`). */
function canonicalScalar(value: string): string {
  const needsQuoting =
    value.length === 0 ||
    value.includes(':') ||
    value.includes(',') ||
    value.includes('"') ||
    value !== value.trim()
  if (!needsQuoting) return value
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
}

// ---------------------------------------------------------------------------
// Step parsing
// ---------------------------------------------------------------------------

/** Task-list step: up to 3 leading spaces, dash, bracket, space, text. */
const TASK_STEP_RE = /^ {0,3}- \[( |x|X)\] +(.+)$/

/** Ordered step: up to 3 leading spaces, digits, dot or paren, space, text. */
const ORDERED_STEP_RE = /^ {0,3}(\d+)[.)] +(.+)$/

/**
 * Parse the steps out of a skill body. Task-list steps
 * (`- [ ]` / `- [x]`) and ordered steps (`1.` / `1)`) are recognized;
 * prose, headers and deeply-indented lines are skipped. Deterministic
 * and line-based — the same grammar the procedures layer uses.
 */
export function parseSteps(body: string): SkillStep[] {
  if (typeof body !== 'string') return []
  const out: SkillStep[] = []
  for (const rawLine of body.split('\n')) {
    const line = rawLine.replace(/\r$/, '')
    const task = TASK_STEP_RE.exec(line)
    if (task !== null) {
      const text = (task[2] ?? '').trim()
      if (text.length > 0) {
        out.push({ text, source: 'task', checked: (task[1] ?? '').toLowerCase() === 'x' })
      }
      continue
    }
    const ordered = ORDERED_STEP_RE.exec(line)
    if (ordered !== null) {
      const text = (ordered[2] ?? '').trim()
      if (text.length > 0) out.push({ text, source: 'ordered', checked: false })
    }
  }
  return out
}
