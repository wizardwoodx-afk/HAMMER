/**
 * Masking of secret shapes in argument and result payloads.
 *
 * Two independent layers are applied before a payload is written to an audit
 * trail: pattern-based masking inside strings, and a deep walk that replaces
 * the entire value of any key whose normalized name denotes a credential.
 * Both layers are pure and allocate new values; inputs are never mutated.
 */

/** Key names whose value is treated as a secret after normalization. */
const SENSITIVE_KEY_NAMES: ReadonlySet<string> = new Set([
  'token',
  'secret',
  'password',
  'key',
  'credential',
  'credentials',
  'apikey',
  'accesstoken',
  'refreshtoken',
  'clientsecret',
  'privatekey',
  'authorization',
  'authheader',
  'sessionid',
  'passwd',
])

function normalizeKey(key: string): string {
  return key.toLowerCase().replace(/[^a-z0-9]/g, '')
}

function isSensitiveKey(key: string): boolean {
  return SENSITIVE_KEY_NAMES.has(normalizeKey(key))
}

/** Encoded private-key blocks, including the surrounding markers. */
const PRIVATE_KEY_RE =
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g

/** Authorization headers and prose such as a bearer token. */
const BEARER_RE = /\b(bearer|authorization|token)\s+([A-Za-z0-9._~+/=-]{16,})/gi

/** Recognized identifier prefixes used by common providers. */
const API_KEY_RE =
  /\b(sk-[A-Za-z0-9]{8,}|AKIA[0-9A-Z]{16}|ASIA[0-9A-Z]{16}|ghp_[A-Za-z0-9]{8,}|gho_[A-Za-z0-9]{8,}|github_pat_[A-Za-z0-9_]{8,}|xox[baprs]-[A-Za-z0-9-]{8,}|AIza[A-Za-z0-9_-]{30,})/g

/** Compact signed tokens made of three encoded segments. */
const JWT_RE = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g

/** Card-like digit runs with optional space or dash grouping. */
const CREDIT_CARD_RE = /\b(?:\d[ -]?){12,18}\d\b/g

/** Email addresses: keep the first character and the domain. */
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g

/** Opaque high-entropy runs, kept as head and tail for grep-ability. */
const LONG_TOKEN_RE = /[A-Za-z0-9_-]{40,}/g

const LONG_TOKEN_KEEP = 4

function maskLongToken(token: string): string {
  if (token.length <= LONG_TOKEN_KEEP * 2 + 1) return '[redacted:token]'
  return `${token.slice(0, LONG_TOKEN_KEEP)}…${token.slice(-LONG_TOKEN_KEEP)}`
}

/**
 * Mask every secret-like shape in a string. Structured patterns run first so
 * a generic token rule cannot partially consume them.
 */
export function redactString(input: string): string {
  let out = input
  out = out.replace(PRIVATE_KEY_RE, () => '[redacted:private-key]')
  out = out.replace(BEARER_RE, (_match, scheme: string) => `${scheme} [redacted:token]`)
  out = out.replace(API_KEY_RE, () => '[redacted:key]')
  out = out.replace(JWT_RE, () => '[redacted:jwt]')
  out = out.replace(CREDIT_CARD_RE, (match: string) => {
    const digits = match.replace(/[^0-9]/g, '')
    return `****-****-****-${digits.slice(-4)}`
  })
  out = out.replace(EMAIL_RE, (match: string) => {
    const at = match.indexOf('@')
    if (at <= 0) return '[redacted:email]'
    return `${match.slice(0, 1)}***${match.slice(at)}`
  })
  out = out.replace(LONG_TOKEN_RE, (match: string) => maskLongToken(match))
  return out
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function redactValue(value: unknown, keyName: string | null): unknown {
  if (keyName !== null && isSensitiveKey(keyName) && value !== undefined && value !== null) {
    return '[redacted]'
  }
  if (typeof value === 'string') return redactString(value)
  if (Array.isArray(value)) return value.map((item) => redactValue(item, null))
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value)) out[k] = redactValue(v, k)
    return out
  }
  if (value instanceof Date) return value.toISOString()
  return value
}

/** Deep-clone a payload with every secret masked. */
export function redactRecord(obj: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(obj)) out[k] = redactValue(v, k)
  return out
}

/** Alias used when masking tool arguments before execution is recorded. */
export function redactArgs(args: Record<string, unknown>): Record<string, unknown> {
  return redactRecord(args)
}

export const redaction = { redactString, redactRecord, redactArgs } as const
