/**
 * The same data-loss rules, on every surface the app touches.
 *
 * The egress gateway used to be the only place these patterns ran, and the app
 * said so in its own interface: the cover was model traffic, not arbitrary
 * subprocess traffic. That left three doors unguarded, and they are the ones an
 * agent actually walks through:
 *
 *   - the arguments going INTO a tool (a note that quotes a card number, a
 *     command that carries a key),
 *   - the results coming OUT of a tool (a scraped page that contains someone
 *     else's SSN, which then sits in the conversation and goes to a provider on
 *     the next turn),
 *   - what gets written into the app's own memory (a secret stored "so I can
 *     use it later" is a secret copied into a plaintext note).
 *
 * Deterministic by design. Every rule here is a pattern list and a fixed
 * action; nothing calls a model, because this runs inside the tool path a person
 * is waiting on. Three actions, in order of how much they interrupt the work:
 *
 *   redact   the match is replaced with a label, the rest of the text continues
 *   tokenise the match is replaced with a stable placeholder, and the same call
 *            gets back the map that puts it right again
 *   block    the step does not run, and the reason is said in plain words
 *
 * The pattern tables are imported from ./redactor.ts rather than copied, so
 * "what counts as a secret" has exactly one answer in this app.
 */
import { DLP_PATTERNS, DLP_PATTERN_KINDS, type DlpPatternKind } from './redactor'

export type DataSurface = 'provider-egress' | 'tool-args' | 'tool-result' | 'memory-write'

export type DlpAction = 'block' | 'redact' | 'tokenise'

/** A category, in the words a person reads in a refusal — never a pattern name. */
export const DLP_CATEGORY_PLAIN_WORDS: Record<DlpPatternKind, string> = {
  apiKey: 'an access key for an online service',
  path: 'a folder location on this computer',
  email: 'an email address',
  internalIp: 'an address on your own network',
  card: 'a card number',
  ssn: 'a national ID number',
  privateKey: 'a private key',
  jwt: 'a login token',
  awsKey: 'a cloud account key'
}

export interface DlpRule {
  /** Stable machine name, for the log. */
  id: string
  kind: DlpPatternKind | 'custom'
  /** What a person is told was found. */
  plainName: string
  patterns: readonly RegExp[]
  action: DlpAction
  /** Which doors this rule watches. A rule that watches one surface is not a
   *  rule that watches all of them. */
  surfaces: readonly DataSurface[]
}

const ALL_SURFACES: readonly DataSurface[] = ['provider-egress', 'tool-args', 'tool-result', 'memory-write']

/** Where each built-in category acts, and how.
 *
 * Secrets are the loud ones: a key in an outbound argument is refused outright,
 * and a key in a result or a memory note is taken out. Identity data is redacted
 * everywhere rather than blocked, because a nurse's own patient note is the app's
 * reason to exist and refusing to save it would be worse than saving it masked.
 * Paths and internal addresses only apply to provider traffic: they are already
 * in the person's own folders and in their own tool calls. */
const BUILT_IN_ACTIONS: Record<DlpPatternKind, { action: DlpAction; surfaces: readonly DataSurface[] }> = {
  apiKey: { action: 'block', surfaces: ALL_SURFACES },
  privateKey: { action: 'block', surfaces: ALL_SURFACES },
  awsKey: { action: 'block', surfaces: ALL_SURFACES },
  jwt: { action: 'redact', surfaces: ['provider-egress', 'tool-args', 'tool-result', 'memory-write'] },
  card: { action: 'redact', surfaces: ALL_SURFACES },
  ssn: { action: 'redact', surfaces: ALL_SURFACES },
  email: { action: 'redact', surfaces: ALL_SURFACES },
  path: { action: 'tokenise', surfaces: ['provider-egress'] },
  internalIp: { action: 'tokenise', surfaces: ['provider-egress'] }
}

export interface UserPatternConfig {
  /** Named by the person, and named back to them in a refusal. */
  id: string
  plainName: string
  source: string
  flags?: string
  action: DlpAction
  surfaces?: readonly DataSurface[]
}

/** A compiled, bounded custom pattern list. An unbounded regex is a way to hang
 *  the app, so a source longer than this is refused rather than trusted. */
const MAX_USER_PATTERN_LENGTH = 400

function compileUserPattern(config: UserPatternConfig): { regex?: RegExp; reason?: string } {
  if (!config.source.trim()) return { reason: `"${config.id}" has no pattern text` }
  if (config.source.length > MAX_USER_PATTERN_LENGTH) {
    return { reason: `"${config.id}" is longer than ${MAX_USER_PATTERN_LENGTH} characters` }
  }
  try {
    const flags = config.flags ? config.flags.replace(/[^gimsuy]/g, '') : 'g'
    const regex = new RegExp(config.source, flags.includes('g') ? flags : `${flags}g`)
    /* A pattern that matches the empty string would replace every position in
     * every text the app touches. */
    if (regex.test('')) return { reason: `"${config.id}" matches nothing at all, so it is not used` }
    return { regex }
  } catch (error) {
    return { reason: `"${config.id}" is not a readable pattern (${error instanceof Error ? error.message : String(error)})` }
  }
}

export function buildRules(userPatterns: readonly UserPatternConfig[] = []): {
  rules: DlpRule[]
  rejected: string[]
} {
  const rules: DlpRule[] = []
  for (const kind of DLP_PATTERN_KINDS) {
    const plan = BUILT_IN_ACTIONS[kind]
    rules.push({
      id: `dlp-${kind}`,
      kind,
      plainName: DLP_CATEGORY_PLAIN_WORDS[kind],
      patterns: patternsFor(kind),
      action: plan.action,
      surfaces: plan.surfaces
    })
  }
  const rejected: string[] = []
  for (const config of userPatterns) {
    const compiled = compileUserPattern(config)
    if (!compiled.regex) {
      if (compiled.reason) rejected.push(compiled.reason)
      continue
    }
    rules.push({
      id: `dlp-custom-${config.id}`,
      kind: 'custom',
      plainName: config.plainName || config.id,
      patterns: [compiled.regex],
      action: config.action,
      surfaces: config.surfaces ?? ALL_SURFACES
    })
  }
  return { rules, rejected }
}

/* Declared before the eager build below: DEFAULT_DLP_RULES compiles the
 * patterns at module load, and that path reads these two bounds. */
const CLASS_QUANTIFIER_MAX = 400
const OPEN_QUANTIFIER_MAX = 2_000

export const DEFAULT_DLP_RULES: DlpRule[] = buildRules().rules

/** How many rules the engine carries, for a report that has to say a number. */
export function dlpRuleCount(userPatterns: readonly UserPatternConfig[] = []): number {
  return buildRules(userPatterns).rules.length
}

export interface DlpFinding {
  ruleId: string
  kind: DlpRule['kind']
  plainName: string
  action: DlpAction
  /** How many places it matched. */
  count: number
}

export interface DlpScanResult {
  text: string
  findings: DlpFinding[]
  /** True when a rule said this content does not proceed. */
  blocked: boolean
  /** What to tell a person, in their words, when `blocked` is true. */
  blockReason: string | null
  /** For `tokenise`: the placeholders and what they stood for. */
  tokens: Map<string, string>
  /** True when the text was longer than the scan window, so the tail of it was
   *  never looked at. A caller must not report a truncated scan as clean. */
  truncated: boolean
  scannedBytes: number
}

/** The most a single scan reads. Past this the call is reported as only
 *  partly checked rather than pretending to be clean. */
export const MAX_SCANNED_BYTES = 120_000

/**
 * The same pattern, bounded.
 *
 * `[a-zA-Z0-9._%+-]+@…` over a four-megabyte line of ordinary text is a
 * quadratic walk: the engine takes the longest run it can, fails on the `@`, and
 * backs off one character at a time — at every start position. The egress
 * gateway never noticed because it is handed prompts; a tool result is handed a
 * scraped page or a log. So the categories are unchanged and the quantifiers
 * are capped, which cannot miss a real secret (a key is not two thousand
 * characters long) and cannot stall a person's turn.
 */
export function boundedSource(source: string): string {
  return source
    .replace(/\]\+/g, `]{1,${CLASS_QUANTIFIER_MAX}}`)
    .replace(/\]\*/g, `]{0,${CLASS_QUANTIFIER_MAX}}`)
    .replace(/\{(\d+),\}/g, (_match, minimum: string) => `{${minimum},${Number(minimum) + OPEN_QUANTIFIER_MAX}}`)
}

/** The categories, drawn from ./redactor.ts and bounded for this path. */
function patternsFor(kind: DlpPatternKind): RegExp[] {
  return DLP_PATTERNS[kind].map((pattern) => new RegExp(boundedSource(pattern.source), pattern.flags))
}

function placeholderFor(rule: DlpRule, index: number): string {
  if (rule.action === 'tokenise') return `[[dlp-${rule.kind}-${index}]]`
  return `[removed: ${rule.plainName}]`
}

/**
 * One pass over one piece of text.
 *
 * Rules apply in table order, and each rule sees the text the previous rule left
 * behind, so a redaction cannot be undone by the next pattern.
 */
export function scanText(
  input: string,
  options: { surface: DataSurface; rules?: readonly DlpRule[] }
): DlpScanResult {
  const rules = (options.rules ?? DEFAULT_DLP_RULES).filter((rule) => rule.surfaces.includes(options.surface))
  const findings: DlpFinding[] = []
  const tokens = new Map<string, string>()
  /** One placeholder per distinct value, so a name repeated in a page stays
   *  readable and the same text always scans to the same tokens. */
  const tokenFor = new Map<string, string>()
  /* Only the window is scanned; the rest of the text is passed on untouched.
   * Dropping the tail to keep the scan cheap would be a quieter and worse bug
   * than an unchecked one, so the result says which it is. */
  const truncated = input.length > MAX_SCANNED_BYTES
  const scannedBytes = truncated ? MAX_SCANNED_BYTES : input.length
  let text = truncated ? input.slice(0, MAX_SCANNED_BYTES) : input
  const tail = truncated ? input.slice(MAX_SCANNED_BYTES) : ''
  let blocked = false
  let blockReason: string | null = null

  for (const rule of rules) {
    for (const pattern of rule.patterns) {
      /* Fresh copies so a `/g` regexp cannot carry a lastIndex from a previous
       * call and quietly miss the first match in the next one. */
      const regex = new RegExp(pattern.source, pattern.flags)
      let match: RegExpExecArray | null
      let count = 0
      const pieces: string[] = []
      let cursor = 0
      while ((match = regex.exec(text)) !== null) {
        const matched = match[0]
        if (!matched) {
          regex.lastIndex += 1
          continue
        }
        count += 1
        pieces.push(text.slice(cursor, match.index))
        if (rule.action === 'tokenise') {
          const existing = tokenFor.get(matched)
          if (existing) {
            pieces.push(existing)
          } else {
            const token = placeholderFor(rule, tokens.size + 1)
            tokens.set(token, matched)
            tokenFor.set(matched, token)
            pieces.push(token)
          }
        } else {
          pieces.push(placeholderFor(rule, count))
        }
        cursor = match.index + matched.length
      }
      if (count === 0) continue
      pieces.push(text.slice(cursor))
      text = pieces.join('')
      findings.push({
        ruleId: rule.id,
        kind: rule.kind,
        plainName: rule.plainName,
        action: rule.action,
        count
      })
      if (rule.action === 'block' && !blocked) {
        blocked = true
        blockReason = blockMessageFor(rule, options.surface)
      }
    }
  }

  return {
    text: `${text}${tail}`,
    findings,
    blocked,
    blockReason,
    tokens,
    truncated,
    scannedBytes
  }
}

/** The words a person reads when a step is refused. No category names, no
 *  technical vocabulary: the primary users never open a log. */
function blockMessageFor(rule: DlpRule, surface: DataSurface): string {
  const where =
    surface === 'tool-args'
      ? 'this step'
      : surface === 'tool-result'
        ? 'what came back'
        : surface === 'memory-write'
          ? 'what was being saved'
          : 'what was being sent'
  return `Stopped: ${where} contains ${rule.plainName}. Nothing was run, nothing was saved and nothing left this computer. If this is your own ${rule.plainName} and you meant it to be there, say so in your own words and do it yourself.`
}

export interface DlpArgsResult {
  args: Record<string, unknown>
  findings: DlpFinding[]
  blocked: boolean
  blockReason: string | null
}

/**
 * The arguments going into a tool.
 *
 * Walks strings only, to a bounded depth: an argument that is a path is left
 * intact when the rule would have blanked it, because a masked path is not a
 * path and the tool would fail confusingly. That exception is reported in the
 * findings so the pass is not silent about what it declined to touch.
 */
const LOCATION_KEYS = new Set([
  'path',
  'paths',
  'target',
  'targets',
  'destination',
  'destinations',
  'file',
  'files',
  'filePath',
  'source',
  'sources',
  'from',
  'to',
  'folder',
  'folders',
  'cwd',
  'url',
  'urls',
  'domain',
  'notebookPath',
  'notebook_path',
  'command'
])

const MAX_ARG_DEPTH = 6

function walk(value: unknown, surface: DataSurface, rules: readonly DlpRule[], depth: number, key?: string): {
  value: unknown
  findings: DlpFinding[]
  blocked: boolean
  blockReason: string | null
} {
  const collected: DlpFinding[] = []
  if (typeof value === 'string') {
    /* A location argument is the tool's own instruction about where to work. A
     * redacted one would name a file that does not exist. */
    if (key && LOCATION_KEYS.has(key)) {
      const scan = scanText(value, { surface, rules })
      const locationOnly = scan.findings.filter((finding) => finding.kind === 'path' || finding.kind === 'internalIp')
      return { value, findings: locationOnly, blocked: scan.blocked, blockReason: scan.blockReason }
    }
    const scan = scanText(value, { surface, rules })
    collected.push(...scan.findings)
    return { value: scan.text, findings: collected, blocked: scan.blocked, blockReason: scan.blockReason }
  }
  if (depth >= MAX_ARG_DEPTH || !value || typeof value !== 'object') {
    return { value, findings: collected, blocked: false, blockReason: null }
  }
  if (Array.isArray(value)) {
    const out: unknown[] = []
    let blocked = false
    let blockReason: string | null = null
    for (const item of value) {
      const nested = walk(item, surface, rules, depth + 1)
      out.push(nested.value)
      collected.push(...nested.findings)
      if (nested.blocked) {
        blocked = true
        blockReason = blockReason ?? nested.blockReason
      }
    }
    return { value: out, findings: collected, blocked, blockReason }
  }
  const record = value as Record<string, unknown>
  const out: Record<string, unknown> = {}
  let blocked = false
  let blockReason: string | null = null
  for (const [childKey, childValue] of Object.entries(record)) {
    const nested = walk(childValue, surface, rules, depth + 1, childKey)
    out[childKey] = nested.value
    collected.push(...nested.findings)
    if (nested.blocked) {
      blocked = true
      blockReason = blockReason ?? nested.blockReason
    }
  }
  return { value: out, findings: collected, blocked, blockReason }
}

export function guardToolArgs(
  args: Record<string, unknown>,
  options: { rules?: readonly DlpRule[] } = {}
): DlpArgsResult {
  const rules = options.rules ?? DEFAULT_DLP_RULES
  const result = walk(args, 'tool-args', rules, 0)
  return {
    args: result.value as Record<string, unknown>,
    findings: result.findings,
    blocked: result.blocked,
    blockReason: result.blockReason
  }
}

export function guardToolResult(
  content: string,
  options: { rules?: readonly DlpRule[] } = {}
): DlpScanResult {
  return scanText(content, { surface: 'tool-result', rules: options.rules })
}

export function guardMemoryWrite(
  content: string,
  options: { rules?: readonly DlpRule[] } = {}
): DlpScanResult {
  return scanText(content, { surface: 'memory-write', rules: options.rules })
}

/** Put tokenised placeholders back. Only the same call can do it: the map is
 *  never stored, so a token that reaches disk stays a token. */
export function detokenise(text: string, tokens: Map<string, string>): string {
  let out = text
  for (const [token, original] of tokens) out = out.split(token).join(original)
  return out
}
