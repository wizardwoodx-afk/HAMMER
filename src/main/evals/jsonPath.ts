/**
 * SelfImpulse — evals: deep-path lookup over parsed JSON output.
 *
 * The `json_contains` rubric criterion needs to reach into structured
 * output a coworker produced: `summary.method`, `rows[0].status`,
 * `evidence[-1].url`, `config["a.key"]`. This module is the single
 * implementation of that path language:
 *
 * ## Grammar
 *
 * ```text
 * path      := segment ( '.' segment | '[' index ']' )*
 * segment   := key | '[' index ']'
 * key       := [A-Za-z_$][A-Za-z0-9_$-]* | quoted string
 * index     := integer | quoted string
 * quoted    := '"' … '"' | "'" … "'"   (no escapes; the closing quote
 *                                         ends the key — use the other
 *                                         quote character inside)
 * ```
 *
 * - Dot segments address object keys; bare keys accept letters, digits,
 *   `_`, `$` and `-` (the trailing `-` keeps hyphenated keys like
 *   `content-type` addressable without quoting).
 * - Bracket segments address array indexes (including negative indexes,
 *   which count from the end) or quoted keys (for keys containing dots,
 *   spaces or quote-hostile characters).
 * - Trailing dots, empty segments, empty brackets and unbalanced quotes
 *   are syntax errors — surfaced as `{ ok: false, reason }` results, not
 *   exceptions, so a rubric verdict can quote them verbatim.
 *
 * Lookup walks the parsed value strictly: the path must exist (missing
 * keys, out-of-range indexes and type mismatches — indexing a string,
 * keying a number — all resolve to a miss with a precise reason naming
 * the segment where the walk stopped).
 */

import { SelfImpulseError } from '@shared/contracts'

// ---------------------------------------------------------------------------
// Path segments
// ---------------------------------------------------------------------------

/** One step of a parsed path. */
export type PathSegment =
  | { type: 'key'; key: string }
  | { type: 'index'; index: number }

/** A fully parsed path: an ordered list of segments. */
export interface ParsedPath {
  /** The original path text. */
  source: string
  segments: PathSegment[]
}

/** Result of a path parse: either the segment list or a syntax error. */
export type ParsePathResult =
  | { ok: true; path: ParsedPath }
  | { ok: false; reason: string }

// ---------------------------------------------------------------------------
// Tokenizer
// ---------------------------------------------------------------------------

const BARE_KEY_RE = /^[A-Za-z_$][A-Za-z0-9_$-]*/
const INT_RE = /^-?\d+$/

/**
 * Parse a path expression into segments. Pure; never throws — syntax
 * errors come back as `{ ok: false, reason }` with the offending offset.
 */
export function parseJsonPath(path: string): ParsePathResult {
  if (typeof path !== 'string') {
    return { ok: false, reason: 'path must be a string' }
  }
  if (path.length === 0) {
    return { ok: false, reason: 'path is empty' }
  }
  if (path.length > 512) {
    return { ok: false, reason: 'path exceeds 512 characters' }
  }
  const segments: PathSegment[] = []
  let i = 0
  const n = path.length

  // A path may start with a bracket segment ("[0].name") or a bare key.
  while (i < n) {
    const ch = path[i]
    if (ch === '.') {
      // A dot is only legal between segments, never leading, doubled or trailing.
      if (i === 0 || segments.length === 0) {
        return { ok: false, reason: `unexpected '.' at offset 0 — paths must start with a key or '['` }
      }
      if (path[i - 1] === '.') {
        return { ok: false, reason: `empty segment at offset ${i - 1} ('..' is not a separator)` }
      }
      if (i + 1 >= n) {
        return { ok: false, reason: `trailing '.' at offset ${i}` }
      }
      i++
      continue
    }
    if (ch === '[') {
      const closed = readBracket(path, i)
      if (!closed.ok) return { ok: false, reason: closed.reason }
      segments.push(closed.segment)
      i = closed.next
      continue
    }
    // Bare key run.
    const rest = path.slice(i)
    const match = BARE_KEY_RE.exec(rest)
    if (match === null) {
      return {
        ok: false,
        reason: `unexpected character '${ch}' at offset ${i} — expected a key, '[' or '.'`
      }
    }
    segments.push({ type: 'key', key: match[0] })
    i += match[0].length
    // After a key the next character must be '.' or '[' or the end.
    if (i < n && path[i] !== '.' && path[i] !== '[') {
      return {
        ok: false,
        reason: `unexpected character '${path[i]}' at offset ${i} — keys must be separated by '.' or '['`
      }
    }
  }

  if (segments.length === 0) {
    return { ok: false, reason: 'path contains no segments' }
  }
  return { ok: true, path: { source: path, segments } }
}

/** Read one bracket segment starting at `path[start] === '['`. */
function readBracket(
  path: string,
  start: number
): { ok: true; segment: PathSegment; next: number } | { ok: false; reason: string } {
  // start points at '['; find the closing quote or bracket.
  const quote = path[start + 1]
  if (quote === '"' || quote === "'") {
    const close = path.indexOf(quote, start + 2)
    if (close === -1) {
      return { ok: false, reason: `unterminated quoted key starting at offset ${start + 1}` }
    }
    if (path[close + 1] !== ']') {
      return {
        ok: false,
        reason: `expected ']' after the closing quote at offset ${close + 1}`
      }
    }
    const key = path.slice(start + 2, close)
    if (key.length === 0) {
      return { ok: false, reason: `empty quoted key at offset ${start + 1}` }
    }
    return { ok: true, segment: { type: 'key', key }, next: close + 2 }
  }
  const close = path.indexOf(']', start + 1)
  if (close === -1) {
    return { ok: false, reason: `unterminated '[' at offset ${start}` }
  }
  const raw = path.slice(start + 1, close).trim()
  if (raw.length === 0) {
    return { ok: false, reason: `empty brackets at offset ${start}` }
  }
  if (!INT_RE.test(raw)) {
    return {
      ok: false,
      reason: `bracket content '${raw}' at offset ${start} is neither an integer nor a quoted key`
    }
  }
  const index = Number.parseInt(raw, 10)
  if (!Number.isSafeInteger(index)) {
    return { ok: false, reason: `index '${raw}' at offset ${start} is out of safe integer range` }
  }
  return { ok: true, segment: { type: 'index', index }, next: close + 1 }
}

// ---------------------------------------------------------------------------
// Lookup
// ---------------------------------------------------------------------------

/** Result of a lookup: the resolved value, or a precise miss reason. */
export type LookupResult =
  | { ok: true; value: unknown }
  | { ok: false; reason: string }

/**
 * Resolve `path` against the parsed `value` and return the value it
 * addresses. Missing keys, out-of-range indexes and type mismatches are
 * misses whose reason names the segment where the walk stopped — the
 * `json_contains` checker copies that reason into its verdict verbatim.
 */
export function lookupJsonPath(value: unknown, path: string): LookupResult {
  const parsed = parseJsonPath(path)
  if (!parsed.ok) return { ok: false, reason: parsed.reason }

  let current: unknown = value
  let walked = ''
  for (const segment of parsed.path.segments) {
    const where = walked.length === 0 ? 'the root' : `'${walked}'`
    if (segment.type === 'key') {
      if (typeof current !== 'object' || current === null || Array.isArray(current)) {
        return {
          ok: false,
          reason: `cannot read key '${segment.key}': ${describeType(current)} at ${where} is not an object`
        }
      }
      if (!Object.prototype.hasOwnProperty.call(current, segment.key)) {
        return { ok: false, reason: `key '${segment.key}' is missing at ${where}` }
      }
      current = (current as Record<string, unknown>)[segment.key]
      walked = walked.length === 0 ? segment.key : `${walked}.${segment.key}`
    } else {
      if (!Array.isArray(current)) {
        return {
          ok: false,
          reason: `cannot index [${segment.index}]: ${describeType(current)} at ${where} is not an array`
        }
      }
      const index = segment.index < 0 ? current.length + segment.index : segment.index
      if (index < 0 || index >= current.length) {
        return {
          ok: false,
          reason: `index [${segment.index}] is out of bounds for a length-${current.length} array at ${where}`
        }
      }
      current = current[index]
      walked = `${walked}[${segment.index}]`
    }
  }
  return { ok: true, value: current }
}

/** Human name for a JSON value's type, used in miss reasons. */
export function describeType(value: unknown): string {
  if (value === null) return 'null'
  if (Array.isArray(value)) return 'an array'
  if (typeof value === 'object') return 'an object'
  return `a ${typeof value}`
}

// ---------------------------------------------------------------------------
// Deep JSON equality
// ---------------------------------------------------------------------------

/**
 * Structural equality with JSON semantics: objects compare by keys
 * (regardless of insertion order), arrays by ordered elements, primitives
 * by `===` with the one JSON subtlety that `undefined` only equals
 * `undefined` (and therefore never equals a JSON value).
 */
export function jsonValueEquals(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (typeof a !== typeof b) return false
  if (a === null || b === null) return false
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false
    for (let i = 0; i < a.length; i++) {
      if (!jsonValueEquals(a[i], b[i])) return false
    }
    return true
  }
  if (typeof a === 'object') {
    if (Array.isArray(b) || typeof b !== 'object' || b === null) return false
    const aKeys = Object.keys(a as Record<string, unknown>).sort()
    const bKeys = Object.keys(b as Record<string, unknown>).sort()
    if (aKeys.length !== bKeys.length) return false
    for (let i = 0; i < aKeys.length; i++) {
      if (aKeys[i] !== bKeys[i]) return false
    }
    for (const key of aKeys) {
      if (
        !jsonValueEquals(
          (a as Record<string, unknown>)[key],
          (b as Record<string, unknown>)[key]
        )
      ) {
        return false
      }
    }
    return true
  }
  return false
}

// ---------------------------------------------------------------------------
// Output parsing
// ---------------------------------------------------------------------------

/** Result of parsing eval output as JSON. */
export type ParseJsonOutputResult =
  | { ok: true; value: unknown }
  | { ok: false; reason: string }

/** Longest output we will attempt to parse (protects the JSON parser). */
export const MAX_JSON_OUTPUT_CHARS = 1_000_000

/**
 * Parse a coworker's output text as JSON for `json_contains` checks.
 *
 * Strict first: the trimmed text must be well-formed JSON. When it is not,
 * one recovery is attempted — a fenced ```json …``` (or bare ``` …```)
 * block whose inner content must itself parse. Anything else is a miss
 * with the parser's own error message quoted, so the verdict explains
 * itself.
 */
export function parseJsonOutput(text: string): ParseJsonOutputResult {
  if (typeof text !== 'string') {
    return { ok: false, reason: 'output is not a string' }
  }
  const trimmed = text.trim()
  if (trimmed.length === 0) {
    return { ok: false, reason: 'output is empty' }
  }
  if (trimmed.length > MAX_JSON_OUTPUT_CHARS) {
    return { ok: false, reason: `output exceeds ${MAX_JSON_OUTPUT_CHARS} characters` }
  }
  const direct = tryParse(trimmed)
  if (direct.ok) return direct

  const fenced = extractFencedJson(trimmed)
  if (fenced !== null) {
    const inner = tryParse(fenced)
    if (inner.ok) return inner
    return {
      ok: false,
      reason: `fenced JSON block does not parse: ${inner.reason}`
    }
  }
  return { ok: false, reason: `output is not valid JSON: ${direct.reason}` }
}

/** One JSON.parse attempt, normalized into the result shape. */
function tryParse(text: string): ParseJsonOutputResult {
  try {
    return { ok: true, value: JSON.parse(text) as unknown }
  } catch (e) {
    return { ok: false, reason: e instanceof Error ? e.message : String(e) }
  }
}

/**
 * Extract the body of the first fenced code block, when `text` starts
 * with (optional leading prose and) a ``` fence. Returns null when no
 * fence is present.
 */
function extractFencedJson(text: string): string | null {
  const open = text.indexOf('```')
  if (open === -1) return null
  let rest = text.slice(open + 3)
  // Optional language tag on the opening fence.
  const newline = rest.indexOf('\n')
  if (newline === -1) return null
  rest = rest.slice(newline + 1)
  const close = rest.indexOf('```')
  if (close === -1) return rest.trim()
  return rest.slice(0, close).trim()
}

// ---------------------------------------------------------------------------
// Guarded construction
// ---------------------------------------------------------------------------

/**
 * Parse a path and throw `INVALID_INPUT` on syntax errors — for callers
 * validating scenario definitions up front (a rubric with a malformed
 * path must never reach a run).
 */
export function requireJsonPath(path: string): ParsedPath {
  const parsed = parseJsonPath(path)
  if (!parsed.ok) {
    throw new SelfImpulseError('INVALID_INPUT', `invalid JSON path ${JSON.stringify(path)}: ${parsed.reason}`)
  }
  return parsed.path
}
