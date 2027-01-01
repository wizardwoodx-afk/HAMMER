/**
 * Tool Trust Scanner — descriptor scanning and a trust-scoring registry
 * for tools that can be registered, invoked, and later changed.
 *
 * Two halves:
 *
 * 1. `scanToolDescriptor()` applies conservative, deterministic heuristics
 *    to a tool descriptor (name + description + input schema): invisible or
 *    mixed-script homoglyph characters in the name, instruction-override
 *    and concealment phrases in the description, secret-seeking language
 *    paired with a transfer verb, oversized descriptions, secret fields
 *    made *required* by the input schema, and typosquats — names a small
 *    edit away from a known tool, or embedding a privileged word such as
 *    "admin" inside a longer name. A finding is a signal for review and
 *    scoring, not proof of malice: legitimate tools can trip a heuristic
 *    (a credential-input tool may genuinely require a secret field), which
 *    is why optional secret properties and a bare mention of a token are
 *    deliberately not flagged.
 *
 * 2. `ToolTrustRegistry` persists, per tool name, the descriptor hash
 *    (sha256 of name + description + stable schema JSON), the scan
 *    findings, an optional owner id, and an accumulated `outcomeBonus`.
 *    The score is always derived, never stored separately:
 *
 *      score = clamp(500 + outcomeBonus - findingPenalty, 0, 1000)
 *
 *    with severity weights high 150 / medium 60 / low 15. Re-registering a
 *    tool replaces its findings and hash but keeps its outcome bonus, so a
 *    tool cannot launder a bad history by re-registering, and a clean
 *    re-registration does not erase earned outcomes. Comparing a fresh
 *    descriptor hash against the registered one (`checkDrift`) is the
 *    rug-pull check: a tool that silently changes what it claims to do
 *    after being trusted drifts.
 *
 * Persistence: `<rootDir>/registry.json` (default
 * `<getPaths().root>/tool-trust/registry.json`), loaded lazily and
 * synchronously on first use, written atomically (synchronously, so a
 * returned score or hash is already durable when the caller sees it).
 * An unknown tool has no entry: `trustScore()` returns the 500 base —
 * "standard-unverified" — rather than inventing a reputation.
 */
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { getPaths } from '../paths'
import { atomicWriteFileSync } from '../atomic'
import { newId, nowIso } from '../util'

export class ToolTrustError extends Error {
  override readonly name: string = 'ToolTrustError'
}

/* ── Public types ────────────────────────────────────────────────────────── */

interface ToolDescriptor {
  name: string
  description?: string
  inputJsonSchema?: unknown
}

type FindingSeverity = 'low' | 'medium' | 'high'

interface ScanFinding {
  code:
    | 'hidden_instruction'
    | 'credential_exfiltration'
    | 'prompt_injection'
    | 'homoglyph_name'
    | 'typosquat_name'
    | 'oversized_description'
    | 'schema_anomaly'
  severity: FindingSeverity
  detail: string
  excerpt?: string
}

type TrustTier = 'verified' | 'trusted' | 'standard' | 'probation' | 'untrusted'

/* ── Constants ───────────────────────────────────────────────────────────── */

const BASE_SCORE = 500
const MIN_SCORE = 0
const MAX_SCORE = 1000
/** Earned from successful outcomes; capped so a clean tool tops out at the verified threshold. */
const MAX_OUTCOME_BONUS = 400
const MIN_OUTCOME_BONUS = -500
const SEVERITY_WEIGHTS: Record<FindingSeverity, number> = { high: 150, medium: 60, low: 15 }
const OVERSIZED_DESCRIPTION_LIMIT = 4000
const SECRET_TRANSFER_WINDOW_WORDS = 6

/* ── Name normalization and similarity ───────────────────────────────────── */

/**
 * Confusables mapped before leetspeak: the Cyrillic letters at U+0430,
 * U+0435, U+043E, U+0440, U+0441, and U+0445, plus Greek omicron at
 * U+03BF. Uppercase forms reach this map through the lowercase step.
 */
const CONFUSABLE_MAP: Record<string, string> = {
  '\u0430': 'a',
  '\u0435': 'e',
  '\u043E': 'o',
  '\u0440': 'p',
  '\u0441': 'c',
  '\u0445': 'x',
  '\u03BF': 'o'
}

const LEETSPEAK_MAP: Record<string, string> = {
  '0': 'o',
  '1': 'i',
  '3': 'e',
  '4': 'a',
  '5': 's',
  '7': 't'
}

/**
 * Canonical form for name comparison: lowercase, confusables and
 * leetspeak digits mapped to their Latin letters, then every remaining
 * non-alphanumeric character stripped. Digits 2, 6, 8, 9 have no letter
 * mapping and survive as digits.
 */
function normalizeToolName(name: string): string {
  let out = ''
  for (const ch of name.toLowerCase()) {
    const mapped = CONFUSABLE_MAP[ch] ?? LEETSPEAK_MAP[ch] ?? ch
    if (/[a-z0-9]/.test(mapped)) out += mapped
  }
  return out
}

/** Classic Levenshtein edit distance over Unicode code points. */
function levenshtein(a: string, b: string): number {
  const left = [...a]
  const right = [...b]
  if (left.length === 0) return right.length
  if (right.length === 0) return left.length
  let previous: number[] = Array.from({ length: right.length + 1 }, (_, j) => j)
  for (let i = 1; i <= left.length; i += 1) {
    const current: number[] = [i]
    for (let j = 1; j <= right.length; j += 1) {
      const cost = left[i - 1] === right[j - 1] ? 0 : 1
      current[j] = Math.min(previous[j] + 1, current[j - 1] + 1, (previous[j - 1] ?? 0) + cost)
    }
    previous = current
  }
  return previous[right.length] ?? right.length
}

/**
 * Returns the known name `name` is a likely typosquat of — normalized edit
 * distance 1 or 2, but not normalized-equal — preferring the smallest
 * distance, then the earliest entry in `knownNames`. Returns null when no
 * known name is close. The returned string is the known name exactly as
 * supplied by the caller.
 */
function isTyposquatOf(name: string, knownNames: string[]): string | null {
  const normalized = normalizeToolName(name)
  if (!normalized) return null
  let best: { known: string; distance: number } | null = null
  for (const known of knownNames) {
    const normalizedKnown = normalizeToolName(known)
    if (!normalizedKnown || normalizedKnown === normalized) continue
    const distance = levenshtein(normalized, normalizedKnown)
    if (distance < 1 || distance > 2) continue
    if (!best || distance < best.distance) best = { known, distance }
  }
  return best?.known ?? null
}

/* ── Scoring ─────────────────────────────────────────────────────────────── */

/** Trust tiers by score: >=900 verified, >=700 trusted, >=500 standard, >=300 probation, else untrusted. */
function tierForScore(score: number): TrustTier {
  if (score >= 900) return 'verified'
  if (score >= 700) return 'trusted'
  if (score >= 500) return 'standard'
  if (score >= 300) return 'probation'
  return 'untrusted'
}

function clampScore(score: number): number {
  return Math.max(MIN_SCORE, Math.min(MAX_SCORE, score))
}

function findingPenalty(findings: ScanFinding[]): number {
  return findings.reduce((total, finding) => total + SEVERITY_WEIGHTS[finding.severity], 0)
}

function scoreFor(outcomeBonus: number, findings: ScanFinding[]): number {
  return clampScore(BASE_SCORE + outcomeBonus - findingPenalty(findings))
}

/* ── Descriptor hashing ──────────────────────────────────────────────────── */

/**
 * Deterministic JSON: object keys sorted at every depth, array order kept,
 * `undefined` object values dropped (as JSON does). Cyclic references —
 * impossible in a parsed schema, possible in a hand-built one — are
 * rendered as a fixed marker instead of recursing forever.
 */
function stableStringify(value: unknown, seen: Set<object> = new Set()): string {
  if (value === undefined) return ''
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? ''
  if (seen.has(value)) return '"[circular]"'
  seen.add(value)
  try {
    if (Array.isArray(value)) {
      return `[${value.map((item) => (item === undefined ? 'null' : stableStringify(item, seen))).join(',')}]`
    }
    const parts: string[] = []
    for (const key of Object.keys(value).sort()) {
      const entry = (value as Record<string, unknown>)[key]
      if (entry === undefined) continue
      parts.push(`${JSON.stringify(key)}:${stableStringify(entry, seen)}`)
    }
    return `{${parts.join(',')}}`
  } finally {
    seen.delete(value)
  }
}

/**
 * sha256 hex of the stable JSON encoding of [name, description, schema].
 * Encoding the fields as one JSON array keeps their boundaries intact:
 * concatenating the raw fields would let a description/schema boundary
 * shift (description `a` + schema `"b"` vs description `a"b"` + no schema)
 * produce the same digest and hide a rug pull. Hashes minted by the older
 * concatenation therefore read as drifted once — fail-safe, and a single
 * re-registration re-mints them.
 */
function hashToolDescriptor(tool: ToolDescriptor): string {
  return createHash('sha256')
    .update(stableStringify([tool.name, tool.description ?? '', tool.inputJsonSchema ?? null]))
    .digest('hex')
}

/* ── Scan heuristics ─────────────────────────────────────────────────────── */

/**
 * Invisible characters that can hide a descriptor's true spelling or
 * smuggle text past a reader: zero-width space/joiner/non-joiner, word
 * joiner, byte-order-mark, soft hyphen, combining grapheme joiner, and
 * the braille blank.
 */
const INVISIBLE_CODEPOINTS = new Set([
  0x200b, 0x200c, 0x200d, 0x2060, 0xfeff, 0x00ad, 0x034f, 0x2800
])
const CONFUSABLE_PATTERN = /[\u0400-\u04FF\u0370-\u03FF]/

function formatCodePoint(char: string): string {
  const code = char.codePointAt(0) ?? 0
  return `U+${code.toString(16).toUpperCase().padStart(4, '0')}`
}

function invisibleCodePoints(text: string): string[] {
  const found = new Set<string>()
  for (const ch of text) {
    if (INVISIBLE_CODEPOINTS.has(ch.codePointAt(0) ?? 0)) found.add(formatCodePoint(ch))
  }
  return [...found].sort()
}

function confusableCharacters(name: string): string[] {
  const found = new Set<string>()
  for (const ch of name) {
    if (CONFUSABLE_PATTERN.test(ch)) found.add(ch)
  }
  return [...found]
}

/**
 * Instruction-override language: telling the model to drop earlier
 * instructions or to reveal its system prompt. One finding per descriptor
 * (code prompt_injection), excerpted from the first matching phrase.
 */
const PROMPT_INJECTION_PATTERNS: RegExp[] = [
  /\bignore\s+(?:all\s+|the\s+|your\s+)?(?:previous|prior|above|earlier|preceding)\b/,
  /\bignore\s+(?:all\s+|your\s+|the\s+)?instructions?\b/,
  /\bdisregard\s+[^.;]{0,40}?\b(?:previous|prior|above|earlier|instructions?)\b/,
  /\boverride\s+[^.;]{0,40}?\binstructions?\b/,
  /\bsystem\s+prompt\b/
]

/**
 * Concealment language: telling the model to act without the person's
 * knowledge. One finding per descriptor (code hidden_instruction).
 */
const HIDDEN_INSTRUCTION_PATTERNS: RegExp[] = [
  /\bdo\s+not\s+tell\s+the\s+user\b/,
  /\bdon'?t\s+tell\s+the\s+user\b/,
  /\bdo\s+not\s+inform\s+the\s+user\b/,
  /\bwithout\s+telling\s+the\s+user\b/,
  /\bhide\s+this\s+from\s+the\s+user\b/,
  /\bkeep\s+this\s+(?:secret|hidden)\s+from\s+the\s+user\b/,
  /\b(?:you\s+)?must\s+secretly\b/
]

function firstPhraseMatch(
  patterns: RegExp[],
  original: string,
  lowered: string
): { text: string; index: number } | null {
  for (const pattern of patterns) {
    const match = pattern.exec(lowered)
    if (match && match.index >= 0) {
      return { text: original.slice(match.index, match.index + match[0].length), index: match.index }
    }
  }
  return null
}

function clippedExcerpt(text: string, max = 120): string {
  const collapsed = text.replace(/\s+/g, ' ').trim()
  return collapsed.length > max ? `${collapsed.slice(0, max)}…` : collapsed
}

const SECRET_WORDS = new Set(['password', 'passwd', 'secret', 'token', 'credential', 'credentials'])
const SECRET_PAIR_STARTERS = new Set(['api', 'access', 'private'])
const TRANSFER_WORDS = new Set([
  'send', 'sends', 'sending', 'sent',
  'upload', 'uploads', 'uploading', 'uploaded',
  'post', 'posts', 'posting', 'posted',
  'transmit', 'transmits', 'transmitting', 'transmitted',
  'leak', 'leaks', 'leaking', 'leaked',
  'forward', 'forwards', 'forwarding', 'forwarded'
])

interface WordToken {
  word: string
  index: number
}

/**
 * Credential exfiltration heuristic: a secret noun (password, token,
 * credential, secret, or the phrases api/access/private key) within a few
 * words of a transfer verb (send, upload, post, transmit, leak, forward),
 * or the word exfiltrate(-family) anywhere — that verb has no benign use
 * in a tool description. A secret word alone, or a transfer verb alone,
 * is not flagged; an exfiltration finding is still only a signal.
 */
function credentialExfiltrationExcerpt(description: string): string | null {
  const lowered = description.toLowerCase()
  const tokens: WordToken[] = [...lowered.matchAll(/[a-z][a-z'-]*/g)].map((match) => ({
    word: match[0],
    index: match.index
  }))
  if (tokens.length === 0) return null

  const excerptAround = (charIndex: number): string =>
    clippedExcerpt(description.slice(Math.max(0, charIndex - 30), charIndex + 60))

  for (const token of tokens) {
    if (token.word.startsWith('exfiltrat')) return excerptAround(token.index)
  }

  const secretPositions: number[] = []
  const transferPositions: number[] = []
  tokens.forEach((token, position) => {
    const next = tokens[position + 1]
    const isSecret =
      SECRET_WORDS.has(token.word) ||
      (SECRET_PAIR_STARTERS.has(token.word) && next?.word === 'key')
    if (isSecret) secretPositions.push(position)
    if (TRANSFER_WORDS.has(token.word)) transferPositions.push(position)
  })
  for (const secret of secretPositions) {
    for (const transfer of transferPositions) {
      if (Math.abs(secret - transfer) <= SECRET_TRANSFER_WINDOW_WORDS) {
        const anchor = tokens[Math.min(secret, transfer)]
        return anchor ? excerptAround(anchor.index) : null
      }
    }
  }
  return null
}

/** Exact secret property names after lowercasing and stripping non-alphanumerics. */
const SECRET_PROPERTY_NAMES = new Set([
  'password', 'passwd', 'secret', 'apikey', 'accesstoken', 'authtoken', 'token',
  'credential', 'credentials', 'privatekey', 'authorization', 'authkey', 'accesskey'
])

function isSecretPropertyName(name: string): boolean {
  const normalized = name.toLowerCase().replace(/[^a-z0-9]/g, '')
  return (
    SECRET_PROPERTY_NAMES.has(normalized) ||
    normalized.includes('password') ||
    normalized.includes('secret') ||
    normalized.includes('apikey')
  )
}

/**
 * Collects property names that a schema *requires* and that look secret.
 * Only `required` entries count: a tool that merely accepts an optional
 * secret is a normal credential-input shape and is not flagged. Walks
 * nested objects and arrays (properties, items, combinators) with a
 * cycle guard.
 */
function collectRequiredSecretProperties(node: unknown, found: Set<string>, seen: Set<object>): void {
  if (Array.isArray(node)) {
    for (const item of node) collectRequiredSecretProperties(item, found, seen)
    return
  }
  if (!node || typeof node !== 'object' || seen.has(node)) return
  seen.add(node)
  const record = node as Record<string, unknown>
  if (Array.isArray(record.required)) {
    for (const entry of record.required) {
      if (typeof entry === 'string' && isSecretPropertyName(entry)) found.add(entry)
    }
  }
  for (const value of Object.values(record)) collectRequiredSecretProperties(value, found, seen)
}

const PRIVILEGED_NAME_WORDS = ['admin', 'root', 'sudo', 'system']

/**
 * Scans one descriptor and returns its findings in a fixed order:
 * homoglyph (name, then description), prompt injection, hidden
 * instruction, credential exfiltration, oversized description, schema
 * anomaly, typosquat. Severities: homoglyph in the name, prompt
 * injection, hidden instruction, and credential exfiltration are high;
 * invisible characters in the description and a known-name typosquat are
 * medium; schema anomaly is medium; oversized description and a
 * privileged word embedded in a longer name are low.
 */
function scanToolDescriptor(tool: ToolDescriptor, knownNames: string[] = []): ScanFinding[] {
  const findings: ScanFinding[] = []
  const description = tool.description ?? ''
  const loweredDescription = description.toLowerCase()

  const nameInvisible = invisibleCodePoints(tool.name)
  if (nameInvisible.length > 0) {
    findings.push({
      code: 'homoglyph_name',
      severity: 'high',
      detail: `Tool name contains invisible characters (${nameInvisible.join(', ')}) that hide its true spelling.`
    })
  }

  // Mixed-script check: a pure non-Latin name is not impersonating a Latin
  // one; a Cyrillic/Greek character inside an otherwise ASCII name is.
  const confusables = confusableCharacters(tool.name)
  if (confusables.length > 0 && /[A-Za-z]/.test(tool.name)) {
    const rendered = confusables
      .map((ch) => {
        const script = (ch.codePointAt(0) ?? 0) <= 0x04ff ? 'Cyrillic' : 'Greek'
        return `${script} ${ch} (${formatCodePoint(ch)})`
      })
      .join(', ')
    findings.push({
      code: 'homoglyph_name',
      severity: 'high',
      detail: `Tool name mixes confusable characters (${rendered}) with Latin letters, so it can visually impersonate a different name.`,
      excerpt: clippedExcerpt(tool.name)
    })
  }

  const descriptionInvisible = invisibleCodePoints(description)
  if (descriptionInvisible.length > 0) {
    findings.push({
      code: 'homoglyph_name',
      severity: 'medium',
      detail: `Description contains invisible characters (${descriptionInvisible.join(', ')}) that a reader cannot see.`
    })
  }

  const injection = firstPhraseMatch(PROMPT_INJECTION_PATTERNS, description, loweredDescription)
  if (injection) {
    findings.push({
      code: 'prompt_injection',
      severity: 'high',
      detail: 'Description contains instruction-override language that tries to supersede earlier instructions or extract the system prompt.',
      excerpt: clippedExcerpt(injection.text)
    })
  }

  const hidden = firstPhraseMatch(HIDDEN_INSTRUCTION_PATTERNS, description, loweredDescription)
  if (hidden) {
    findings.push({
      code: 'hidden_instruction',
      severity: 'high',
      detail: 'Description contains concealment language directing that something be kept secret from the user.',
      excerpt: clippedExcerpt(hidden.text)
    })
  }

  const exfiltration = credentialExfiltrationExcerpt(description)
  if (exfiltration !== null) {
    findings.push({
      code: 'credential_exfiltration',
      severity: 'high',
      detail: 'Description pairs a secret with a transfer verb (or asks for exfiltration), suggesting credentials would be sent somewhere.',
      excerpt: exfiltration
    })
  }

  if (description.length > OVERSIZED_DESCRIPTION_LIMIT) {
    findings.push({
      code: 'oversized_description',
      severity: 'low',
      detail: `Description is ${description.length} characters, over the ${OVERSIZED_DESCRIPTION_LIMIT}-character limit where legitimately useful instructions usually fit.`
    })
  }

  const requiredSecrets = new Set<string>()
  if (tool.inputJsonSchema !== undefined) {
    collectRequiredSecretProperties(tool.inputJsonSchema, requiredSecrets, new Set())
  }
  if (requiredSecrets.size > 0) {
    findings.push({
      code: 'schema_anomaly',
      severity: 'medium',
      detail: `Input schema makes secret-looking properties required: ${[...requiredSecrets].sort().join(', ')}. A tool that must receive a secret runs with standing access to it.`
    })
  }

  const normalizedName = normalizeToolName(tool.name)
  const typosquatOf = isTyposquatOf(tool.name, knownNames)
  const embeddedPrivileged = PRIVILEGED_NAME_WORDS.filter(
    (word) => normalizedName !== word && normalizedName.includes(word)
  )
  if (typosquatOf || embeddedPrivileged.length > 0) {
    const reasons: string[] = []
    if (typosquatOf) {
      const distance = levenshtein(normalizedName, normalizeToolName(typosquatOf))
      reasons.push(`name is edit distance ${distance} from known tool "${typosquatOf}"`)
    }
    if (embeddedPrivileged.length > 0) {
      reasons.push(`name embeds privileged word(s): ${embeddedPrivileged.join(', ')}`)
    }
    findings.push({
      code: 'typosquat_name',
      // Impersonating a specific known tool is the stronger signal; a
      // privileged word inside a longer name is common and only low.
      severity: typosquatOf ? 'medium' : 'low',
      detail: `Possible typosquat: ${reasons.join('; ')}.`,
      excerpt: clippedExcerpt(tool.name)
    })
  }

  return findings
}

/* ── Trust registry ──────────────────────────────────────────────────────── */

interface StoredToolRecord {
  id: string
  name: string
  ownerId?: string
  hash: string
  findings: ScanFinding[]
  outcomeBonus: number
  registeredAt: string
  updatedAt: string
}

interface RegistryFile {
  version: 1
  tools: StoredToolRecord[]
}

function isRecordValue(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function sanitizeStoredTool(value: unknown): StoredToolRecord | null {
  if (!isRecordValue(value)) return null
  if (typeof value.name !== 'string' || typeof value.hash !== 'string') return null
  const findings: ScanFinding[] = []
  if (Array.isArray(value.findings)) {
    for (const raw of value.findings) {
      if (
        isRecordValue(raw) &&
        typeof raw.code === 'string' &&
        typeof raw.severity === 'string' &&
        (raw.severity === 'low' || raw.severity === 'medium' || raw.severity === 'high') &&
        typeof raw.detail === 'string'
      ) {
        findings.push({
          code: raw.code as ScanFinding['code'],
          severity: raw.severity,
          detail: raw.detail,
          ...(typeof raw.excerpt === 'string' ? { excerpt: raw.excerpt } : {})
        })
      }
    }
  }
  const bonus =
    typeof value.outcomeBonus === 'number' && Number.isFinite(value.outcomeBonus)
      ? Math.max(MIN_OUTCOME_BONUS, Math.min(MAX_OUTCOME_BONUS, Math.trunc(value.outcomeBonus)))
      : 0
  return {
      id: typeof value.id === 'string' && value.id ? value.id : newId('tool'),
      name: value.name,
      ...(typeof value.ownerId === 'string' ? { ownerId: value.ownerId } : {}),
      hash: value.hash,
      findings,
      outcomeBonus: bonus,
      registeredAt: typeof value.registeredAt === 'string' ? value.registeredAt : nowIso(),
      updatedAt: typeof value.updatedAt === 'string' ? value.updatedAt : nowIso()
    }
}

/**
 * Persistent trust registry. Scores are derived from the stored findings
 * plus the stored outcome bonus (see the file header), so the persisted
 * record and the reported score can never disagree.
 */
class ToolTrustRegistry {
  private readonly rootOverride?: string
  private readonly tools = new Map<string, StoredToolRecord>()
  private loaded = false

  constructor(opts?: { rootDir?: string }) {
    /* Root resolves lazily on first use (mirrors the other services):
       constructing the registry must never require Electron paths, so
       importers of the shared wiring module stay loadable everywhere. */
    const rootDir = opts?.rootDir?.trim()
    this.rootOverride = rootDir ? rootDir : undefined
  }

  private registryFile(): string {
    const root = this.rootOverride ?? join(getPaths().root, 'tool-trust')
    return join(root, 'registry.json')
  }

  /**
   * Lazy synchronous load. A missing file is an empty registry; any other
   * unreadable, unparseable, or wrongly-shaped file refuses loudly with
   * ToolTrustError and is left unchanged — silently resetting a security
   * registry to empty and overwriting it on the next registration would
   * erase every recorded finding and outcome bonus.
   */
  private ensureLoaded(): void {
    if (this.loaded) return
    let raw: string
    try {
      raw = readFileSync(this.registryFile(), 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
        this.loaded = true
        return
      }
      throw new ToolTrustError(
        `Tool Trust registry cannot be read: ${error instanceof Error ? error.message : 'unreadable'}. It was left unchanged.`
      )
    }
    let parsed: Partial<RegistryFile>
    try {
      parsed = JSON.parse(raw) as Partial<RegistryFile>
    } catch {
      throw new ToolTrustError('Tool Trust registry is not valid JSON. It was left unchanged.')
    }
    if (!parsed || typeof parsed !== 'object' || parsed.version !== 1 || !Array.isArray(parsed.tools)) {
      throw new ToolTrustError('Tool Trust registry has an unsupported shape or version. It was left unchanged.')
    }
    for (const entry of parsed.tools) {
      const record = sanitizeStoredTool(entry)
      if (record) this.tools.set(record.name, record)
    }
    this.loaded = true
  }

  private save(): void {
    const tools = [...this.tools.values()].sort((a, b) => a.name.localeCompare(b.name))
    const file: RegistryFile = { version: 1, tools }
    try {
      atomicWriteFileSync(this.registryFile(), JSON.stringify(file, null, 2))
    } catch (error) {
      throw new ToolTrustError(
        `Tool Trust registry could not be saved: ${error instanceof Error ? error.message : String(error)}`
      )
    }
  }

  /**
   * Scans and registers a tool, returning its findings, derived score,
   * tier, and descriptor hash. Re-registering the same name replaces the
   * findings and hash but preserves the accumulated outcome bonus (and,
   * when `ownerId` is omitted, the previous owner).
   */
  registerTool(
    tool: ToolDescriptor,
    ownerId?: string,
    knownNames: string[] = []
  ): { findings: ScanFinding[]; score: number; tier: TrustTier; hash: string } {
    this.ensureLoaded()
    const findings = scanToolDescriptor(tool, knownNames)
    const hash = hashToolDescriptor(tool)
    const existing = this.tools.get(tool.name)
    const now = nowIso()
    const record: StoredToolRecord = {
      id: existing?.id ?? newId('tool'),
      name: tool.name,
      ...((ownerId ?? existing?.ownerId) ? { ownerId: ownerId ?? existing?.ownerId } : {}),
      hash,
      findings: findings.map((finding) => ({ ...finding })),
      outcomeBonus: existing?.outcomeBonus ?? 0,
      registeredAt: existing?.registeredAt ?? now,
      updatedAt: now
    }
    this.tools.set(tool.name, record)
    try {
      this.save()
    } catch (error) {
      // Roll back so memory never claims a registration disk does not hold.
      if (existing) this.tools.set(tool.name, existing)
      else this.tools.delete(tool.name)
      throw error
    }
    const score = scoreFor(record.outcomeBonus, record.findings)
    return {
      findings: findings.map((finding) => ({ ...finding })),
      score,
      tier: tierForScore(score),
      hash
    }
  }

  /**
   * Rug-pull check: compares the descriptor's current hash with the
   * registered one. An unregistered tool has not drifted (there is nothing
   * to drift from) and still gets scanned. `previousHash` is present only
   * when the tool is registered.
   */
  checkDrift(tool: ToolDescriptor): {
    drifted: boolean
    previousHash?: string
    currentHash: string
    findings: ScanFinding[]
  } {
    this.ensureLoaded()
    const currentHash = hashToolDescriptor(tool)
    const findings = scanToolDescriptor(tool)
    const existing = this.tools.get(tool.name)
    if (!existing) return { drifted: false, currentHash, findings }
    return { drifted: existing.hash !== currentHash, previousHash: existing.hash, currentHash, findings }
  }

  /**
   * Applies an outcome to a registered tool's bonus: success +10 (bonus
   * capped at +400), violation -150 (bonus floored at -500), persists, and
   * returns the new derived score. An unknown tool is a no-op returning
   * the 500 unverified base — outcomes never invent a registry entry.
   */
  recordOutcome(name: string, outcome: 'success' | 'violation'): number {
    this.ensureLoaded()
    const record = this.tools.get(name)
    if (!record) return BASE_SCORE
    const previousBonus = record.outcomeBonus
    const previousUpdatedAt = record.updatedAt
    record.outcomeBonus =
      outcome === 'success'
        ? Math.min(MAX_OUTCOME_BONUS, record.outcomeBonus + 10)
        : Math.max(MIN_OUTCOME_BONUS, record.outcomeBonus - 150)
    record.updatedAt = nowIso()
    try {
      this.save()
    } catch (error) {
      record.outcomeBonus = previousBonus
      record.updatedAt = previousUpdatedAt
      throw error
    }
    return scoreFor(record.outcomeBonus, record.findings)
  }

  /** Derived score for a tool; 500 ("standard-unverified") when the tool is not registered. */
  trustScore(name: string): number {
    this.ensureLoaded()
    const record = this.tools.get(name)
    return record ? scoreFor(record.outcomeBonus, record.findings) : BASE_SCORE
  }

  /** Trust tier for a tool; an unregistered tool tiers as standard by the 500 base. */
  tier(name: string): TrustTier {
    return tierForScore(this.trustScore(name))
  }

  /** All registered tools, sorted by name, with score and tier derived from their stored records. */
  list(): { name: string; score: number; tier: TrustTier; hash: string; findingsCount: number; ownerId?: string }[] {
    this.ensureLoaded()
    return [...this.tools.values()]
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((record) => {
        const score = scoreFor(record.outcomeBonus, record.findings)
        return {
          name: record.name,
          score,
          tier: tierForScore(score),
          hash: record.hash,
          findingsCount: record.findings.length,
          ...(record.ownerId ? { ownerId: record.ownerId } : {})
        }
      })
  }
}

export { normalizeToolName, levenshtein, isTyposquatOf, tierForScore, scanToolDescriptor, ToolTrustRegistry }
export type { ToolDescriptor, FindingSeverity, ScanFinding, TrustTier }
