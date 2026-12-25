/**
 * Unified connector error taxonomy.
 *
 * Every connector mechanism (token vault, OAuth flow, rate limiter, circuit
 * breaker, webhook verifier) fails through these typed errors instead of a
 * bare Error or a silent boolean. A ConnectorError carries a stable `kind`,
 * whether the failure is safe to retry, and the provider it came from.
 *
 * Boundary that matters: an error never carries credential material. The
 * message is passed through redactSecrets() before it is stored, and
 * `details` is caller-supplied metadata only (codes, counts, header names) -
 * never a token, a signature or a request body.
 */

export const CONNECTOR_ERROR_KINDS = [
  'auth-expired',
  'token-missing',
  'response-invalid',
  'rate-limited',
  'circuit-open',
  'webhook-invalid',
  'state-invalid',
  'config-invalid',
  'vault-locked',
  'vault-corrupt'
] as const

export type ConnectorErrorKind = (typeof CONNECTOR_ERROR_KINDS)[number]

export interface ConnectorErrorOptions {
  /** Connector/provider id the failure belongs to (for example 'slack'). */
  provider?: string
  /** HTTP status when the failure came from a provider response. */
  status?: number
  /** For rate limits: how long the provider asked the caller to wait. */
  retryAfterMs?: number
  /** Overrides the default retryability of the error kind. */
  retryable?: boolean
  /** Non-secret diagnostic metadata (codes, counts, header names). */
  details?: Record<string, unknown>
  cause?: unknown
}

/** Kinds that describe a transient condition worth retrying. */
const RETRYABLE_BY_DEFAULT: ReadonlySet<ConnectorErrorKind> = new Set<ConnectorErrorKind>([
  'rate-limited',
  'circuit-open'
])

export class ConnectorError extends Error {
  override readonly name: string = 'ConnectorError'
  readonly kind: ConnectorErrorKind
  readonly provider?: string
  readonly status?: number
  readonly retryAfterMs?: number
  readonly retryable: boolean
  readonly details: Readonly<Record<string, unknown>>

  constructor(kind: ConnectorErrorKind, message: string, options: ConnectorErrorOptions = {}) {
    super(redactSecrets(message), options.cause === undefined ? undefined : { cause: options.cause })
    this.kind = kind
    if (options.provider !== undefined) this.provider = options.provider
    if (options.status !== undefined) this.status = options.status
    if (options.retryAfterMs !== undefined) this.retryAfterMs = options.retryAfterMs
    this.retryable = options.retryable ?? RETRYABLE_BY_DEFAULT.has(kind)
    this.details = Object.freeze({ ...(options.details ?? {}) })
  }
}

/** The stored credential was rejected by the provider (401/403, dead refresh token). */
export class ConnectorAuthError extends ConnectorError {
  override readonly name: string = 'ConnectorAuthError'
  constructor(message: string, options: ConnectorErrorOptions = {}) {
    super('auth-expired', message, options)
  }
}

/** No credential exists for the connector/account slot. */
export class ConnectorTokenMissingError extends ConnectorError {
  override readonly name: string = 'ConnectorTokenMissingError'
  constructor(message: string, options: ConnectorErrorOptions = {}) {
    super('token-missing', message, options)
  }
}

/** The provider answered, but not with something the connector can trust. */
export class ConnectorResponseError extends ConnectorError {
  override readonly name: string = 'ConnectorResponseError'
  constructor(message: string, options: ConnectorErrorOptions = {}) {
    super('response-invalid', message, options)
  }
}

/** The provider (or the local limiter) asked the caller to slow down. */
export class ConnectorRateLimitError extends ConnectorError {
  override readonly name: string = 'ConnectorRateLimitError'
  constructor(message: string, options: ConnectorErrorOptions = {}) {
    super('rate-limited', message, { retryable: true, ...options })
  }
}

/** The circuit breaker is open: requests are failing and are being refused locally. */
export class ConnectorCircuitOpenError extends ConnectorError {
  override readonly name: string = 'ConnectorCircuitOpenError'
  constructor(message: string, options: ConnectorErrorOptions = {}) {
    super('circuit-open', message, { retryable: true, ...options })
  }
}

/** An inbound webhook could not be authenticated. */
export class ConnectorWebhookError extends ConnectorError {
  override readonly name: string = 'ConnectorWebhookError'
  constructor(message: string, options: ConnectorErrorOptions = {}) {
    super('webhook-invalid', message, options)
  }
}

/** An OAuth state/nonce was missing, stale, replayed or bound to another connector. */
export class ConnectorStateError extends ConnectorError {
  override readonly name: string = 'ConnectorStateError'
  constructor(message: string, options: ConnectorErrorOptions = {}) {
    super('state-invalid', message, options)
  }
}

/** The caller's input or the connector configuration is wrong. */
export class ConnectorConfigError extends ConnectorError {
  override readonly name: string = 'ConnectorConfigError'
  constructor(message: string, options: ConnectorErrorOptions = {}) {
    super('config-invalid', message, options)
  }
}

/** The vault was used before unlock() or after lock(). */
export class ConnectorVaultLockedError extends ConnectorError {
  override readonly name: string = 'ConnectorVaultLockedError'
  constructor(message = 'The connector token vault is locked. Unlock it before using it.', options: ConnectorErrorOptions = {}) {
    super('vault-locked', message, options)
  }
}

/** The sealed vault cannot be opened (malformed file, swapped record, wrong key). */
export class ConnectorVaultCorruptError extends ConnectorError {
  override readonly name: string = 'ConnectorVaultCorruptError'
  constructor(message: string, options: ConnectorErrorOptions = {}) {
    super('vault-corrupt', message, options)
  }
}

export function isConnectorError(value: unknown): value is ConnectorError {
  return value instanceof ConnectorError
}

/**
 * HTTP status -> taxonomy kind. Only the classes the connector layer can act
 * on are distinguished: a rejected credential, a rate limit, everything else
 * as an untrusted response.
 */
export function connectorErrorKindForStatus(status: number): ConnectorErrorKind {
  if (status === 401 || status === 403) return 'auth-expired'
  if (status === 429) return 'rate-limited'
  return 'response-invalid'
}

/* ── Secret redaction ───────────────────────────────────────────────────── */

/**
 * Token-shaped strings, masked before any connector text can reach a log, an
 * error message or the UI. These are deliberately broad: a false positive
 * costs a masked word, a false negative leaks a credential.
 *
 * Every pattern is used with String.replace only (never RegExp.test), so the
 * stateful `lastIndex` of the global flag cannot leak between calls.
 */
const SECRET_PATTERNS: readonly RegExp[] = [
  /\bBearer\s+[A-Za-z0-9\-._~+/]+=*/gi,
  /\bxox[baprs]-[0-9A-Za-z-]{10,}/g,
  /\bgh[pousr]_[0-9A-Za-z]{20,}/g,
  /\bgithub_pat_[0-9A-Za-z_]{20,}/g,
  /\bsk-[0-9A-Za-z_-]{20,}/g,
  /\bpk_(?:live|test)_[0-9A-Za-z]{10,}/g,
  /\bwhsec_[0-9A-Za-z]{10,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bAIza[0-9A-Za-z_-]{35}\b/g,
  /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g,
  /(?:api[_-]?key|token|secret|password)["'\s:=]+[0-9A-Za-z\-_]{16,}/gi,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g
]

/** Masks every token-shaped substring in `text`. */
export function redactSecrets(text: string): string {
  let out = String(text ?? '')
  for (const pattern of SECRET_PATTERNS) {
    out = out.replace(pattern, '[REDACTED]')
  }
  return out
}

/** True when `text` still contains something token-shaped (post-redaction guard). */
export function containsSecretMaterial(text: string): boolean {
  const source = String(text ?? '')
  return SECRET_PATTERNS.some((pattern) => source.search(pattern) !== -1)
}
