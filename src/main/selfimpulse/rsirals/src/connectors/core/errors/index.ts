/**
 * Connector error hierarchy (connectors conventions §auth/rate-limit).
 * Maps every failure mode a connector can surface — expired auth, 429s,
 * transport drops, upstream platform errors, and safety-policy denials —
 * onto the typed core error ladder so the audit log, retry loops and
 * telemetry share one vocabulary. Tokens are NEVER included in error
 * payloads: `redactConnectorError` strips anything secret-shaped.
 */
import {
  RsiralsError,
  ValidationError,
  type ErrorCode,
} from '../../../core/errors/index.js';

/** Stable connector error codes (extend the core catalog as prefixed codes). */
export const CONNECTOR_ERROR_CODES = {
  CONNECTOR_AUTH_EXPIRED: 'CONNECTOR_AUTH_EXPIRED',
  CONNECTOR_AUTH_FAILED: 'CONNECTOR_AUTH_FAILED',
  CONNECTOR_RATE_LIMITED: 'CONNECTOR_RATE_LIMITED',
  CONNECTOR_TRANSPORT: 'CONNECTOR_TRANSPORT',
  CONNECTOR_STATE: 'CONNECTOR_STATE',
  CONNECTOR_PLATFORM: 'CONNECTOR_PLATFORM',
  CONNECTOR_POLICY_DENIED: 'CONNECTOR_POLICY_DENIED',
  CONNECTOR_NOT_FOUND: 'CONNECTOR_NOT_FOUND',
  CONNECTOR_VALIDATION: 'CONNECTOR_VALIDATION',
} as const;

export type ConnectorErrorCode = keyof typeof CONNECTOR_ERROR_CODES;

/** Base class for every connector failure. `details` must stay token-free. */
export class ConnectorError extends RsiralsError {
  /** Platform id (e.g. 'slack') or 'registry' when registry-level. */
  readonly platform: string;
  /** True when the failure is transient (retry with backoff may succeed). */
  readonly retryable: boolean;

  constructor(
    message: string,
    code: ConnectorErrorCode,
    platform: string,
    details: Record<string, unknown> = {},
    retryable = false,
  ) {
    super(message, code, { platform, ...details }, retryable);
    this.platform = platform;
    this.retryable = retryable;
  }

  /** Map to the closest core error code for telemetry aggregation. */
  coreCode(): ErrorCode {
    switch (this.code as ConnectorErrorCode) {
      case 'CONNECTOR_VALIDATION':
        return 'VALIDATION_FAILED';
      case 'CONNECTOR_POLICY_DENIED':
        return 'POLICY_VIOLATION';
      case 'CONNECTOR_TRANSPORT':
      case 'CONNECTOR_RATE_LIMITED':
      case 'CONNECTOR_PLATFORM':
        return 'MODEL_CLIENT_ERROR';
      case 'CONNECTOR_AUTH_EXPIRED':
      case 'CONNECTOR_AUTH_FAILED':
        return 'MODEL_CLIENT_ERROR';
      case 'CONNECTOR_NOT_FOUND':
        return 'UNCLASSIFIED';
      default:
        return 'UNCLASSIFIED';
    }
  }
}

/** Access/refresh token expired or was revoked upstream. Recoverable via `AuthProvider.refresh`. */
export class ConnectorAuthExpiredError extends ConnectorError {
  constructor(message: string, platform: string, details: Record<string, unknown> = {}) {
    super(message, 'CONNECTOR_AUTH_EXPIRED', platform, details, true);
  }
}

/** Auth exchange failed (bad code, PKCE mismatch, device code denied...). Not silently retryable. */
export class ConnectorAuthFailedError extends ConnectorError {
  /** OAuth `error` code when the flow was OAuth-shaped ('access_denied', 'invalid_grant'...). */
  readonly oauthError?: string;
  constructor(message: string, platform: string, oauthError?: string, details: Record<string, unknown> = {}) {
    super(message, 'CONNECTOR_AUTH_FAILED', platform, { oauthError, ...details }, false);
    this.oauthError = oauthError;
  }
}

/** HTTP 429 / platform throttle. Carries the wait hint (Retry-After already applied). */
export class ConnectorRateLimitError extends ConnectorError {
  /** ms the bucket is blocked for (0 = unknown, caller should probe). */
  readonly retryAfterMs: number;
  /** Rate-limit bucket id when the platform names one. */
  readonly bucket?: string;
  /** True for global (platform-wide) throttles vs per-bucket. */
  readonly global: boolean;
  constructor(message: string, platform: string, opts: { retryAfterMs?: number; bucket?: string; global?: boolean } = {}) {
    super(message, 'CONNECTOR_RATE_LIMITED', platform, {
      retryAfterMs: opts.retryAfterMs ?? 0,
      bucket: opts.bucket,
      global: opts.global ?? false,
    }, true);
    this.retryAfterMs = opts.retryAfterMs ?? 0;
    this.bucket = opts.bucket;
    this.global = opts.global ?? false;
  }
}

/** Websocket drop, long-poll timeout, DNS failure — transport-level, always retryable. */
export class ConnectorTransportError extends ConnectorError {
  /** True when the transport reported a clean close (resume-friendly). */
  readonly clean: boolean;
  constructor(message: string, platform: string, opts: { clean?: boolean; retryable?: boolean } = {}) {
    super(message, 'CONNECTOR_TRANSPORT', platform, { clean: opts.clean ?? false }, opts.retryable ?? true);
    this.clean = opts.clean ?? false;
  }
}

/** Illegal lifecycle transition (send before connect, double connect...). */
export class ConnectorStateError extends ConnectorError {
  readonly from: string;
  readonly to: string;
  constructor(message: string, platform: string, from: string, to: string) {
    super(message, 'CONNECTOR_STATE', platform, { from, to }, false);
    this.from = from;
    this.to = to;
  }
}

/** Upstream platform returned a structured error (Slack `error` field, Discord JSON...). */
export class ConnectorPlatformError extends ConnectorError {
  readonly platformCode?: string;
  readonly status?: number;
  constructor(
    message: string,
    platform: string,
    opts: { platformCode?: string; status?: number; retryable?: boolean; details?: Record<string, unknown> } = {},
  ) {
    super(message, 'CONNECTOR_PLATFORM', platform, {
      platformCode: opts.platformCode,
      status: opts.status,
      ...opts.details,
    }, opts.retryable ?? (opts.status === undefined ? true : opts.status >= 500 || opts.status === 429));
    this.platformCode = opts.platformCode;
    this.status = opts.status;
  }
}

/** The safety policy engine denied the outbound action (fail-closed). */
export class ConnectorPolicyDeniedError extends ConnectorError {
  /** Policy rule that fired. */
  readonly rule: string;
  /** Structured decision returned by the policy port. */
  readonly decision: Record<string, unknown>;
  constructor(message: string, platform: string, rule: string, decision: Record<string, unknown>) {
    super(message, 'CONNECTOR_POLICY_DENIED', platform, { rule }, false);
    this.rule = rule;
    this.decision = decision;
  }
}

/** Unknown connector id / mode requested from the registry. */
export class ConnectorNotFoundError extends ConnectorError {
  constructor(id: string, mode: string) {
    super(`connector '${id}' (mode '${mode}') is not registered`, 'CONNECTOR_NOT_FOUND', 'registry', { id, mode }, false);
  }
}

/** A connector payload failed its Zod schema (platform → normalized mapping). */
export class ConnectorValidationError extends ConnectorError {
  constructor(message: string, platform: string, issues: Array<{ path: string; message: string }>) {
    super(message, 'CONNECTOR_VALIDATION', platform, { issues }, false);
  }

  /** Convenience constructor from a Zod error. */
  static fromZod(platform: string, error: { issues: Array<{ path: (string | number | symbol)[]; message: string }> }): ConnectorValidationError {
    return new ConnectorValidationError(
      `${platform} payload failed schema validation`,
      platform,
      error.issues.map((i) => ({ path: i.path.map(String).join('.'), message: i.message })),
    );
  }
}

/** Zod error duck-typing for `fromZod` callers (avoids importing zod here). */
export interface ZodIssueLike {
  path: Array<string | number | symbol>;
  message: string;
}

/* ------------------------------------------------------------------ */
/* Token hygiene + normalization                                        */
/* ------------------------------------------------------------------ */

/** Key fragments that must never appear verbatim in an error payload. */
const SECRET_KEY_PATTERN = /token|secret|password|authorization|cookie|apikey|api_key|credential|refresh/i;

/** Mask a suspected secret value: keep a 4-char prefix + length only. */
export function maskSecret(value: string): string {
  if (value.length <= 8) return '[REDACTED]';
  return `${value.slice(0, 4)}…[REDACTED:${value.length}]`;
}

/**
 * Redact any token-shaped strings and secret keys from an arbitrary detail
 * object (recursively). Applied before an error reaches logs/audit.
 */
export function redactConnectorDetails(
  details: Record<string, unknown>,
  maxDepth = 6,
): Record<string, unknown> {
  const walk = (value: unknown, depth: number): unknown => {
    if (depth > maxDepth) return '[DEPTH_LIMIT]';
    if (typeof value === 'string') return redactSecretString(value);
    if (value === null || typeof value !== 'object') return value;
    if (Array.isArray(value)) return value.map((v) => walk(v, depth + 1));
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (SECRET_KEY_PATTERN.test(k) && typeof v === 'string' && v.length > 0) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = walk(v, depth + 1);
      }
    }
    return out;
  };
  return walk(details, 0) as Record<string, unknown>;
}

/** Redact bearer/JWT shapes inside free text (tokens are never logged). */
export function redactSecretString(s: string): string {
  return s
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, 'Bearer [REDACTED]')
    .replace(/\bxox[baprs]-[A-Za-z0-9-]{10,}/g, '[REDACTED_SLACK_TOKEN]')
    .replace(/\b[A-Za-z0-9_-]{2,8}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{10,}\b/g, '[REDACTED_JWT]');
}

/** Apply `redactConnectorDetails` to a thrown error's `details` (immutably). */
export function redactConnectorError(error: ConnectorError): ConnectorError {
  return new ConnectorError(
    redactSecretString(error.message),
    error.code as ConnectorErrorCode,
    error.platform,
    redactConnectorDetails(error.details),
    error.retryable,
  );
}

/** True when the error should trigger an auth refresh cycle. */
export function isAuthRecoveryCandidate(e: unknown): boolean {
  if (e instanceof ConnectorAuthExpiredError) return true;
  if (e instanceof ConnectorPlatformError) return e.status === 401;
  if (e instanceof RsiralsError) return e.code === 'CONNECTOR_AUTH_EXPIRED';
  return false;
}

/** True when the error indicates a rate limit the caller must respect. */
export function isRateLimitError(e: unknown): e is ConnectorRateLimitError {
  return e instanceof ConnectorRateLimitError || (e instanceof RsiralsError && e.code === 'CONNECTOR_RATE_LIMITED');
}

/**
 * Normalize an unknown thrown value into a ConnectorError (platform-tagged),
 * mapping AbortError → transport-cancelled and validation errors along the way.
 */
export function toConnectorError(e: unknown, platform: string): ConnectorError {
  if (e instanceof ConnectorError) return e;
  if (e instanceof ValidationError) {
    return new ConnectorValidationError(e.message, platform, [{ path: '', message: e.message }]);
  }
  if (e instanceof RsiralsError) {
    return new ConnectorError(e.message, 'CONNECTOR_PLATFORM', platform, { ...e.details, coreCode: e.code }, e.retryable);
  }
  if (e instanceof Error) {
    if (e.name === 'AbortError' || e.name === 'TimeoutError') {
      return new ConnectorTransportError(`aborted: ${e.message}`, platform, { clean: true, retryable: false });
    }
    if (/rate.?limit|too many requests|429/i.test(e.message)) {
      return new ConnectorRateLimitError(e.message, platform);
    }
    if (/ECONNREFUSED|ETIMEDOUT|ECONNRESET|EPIPE|fetch failed|socket hang up|WebSocket/i.test(e.message)) {
      return new ConnectorTransportError(e.message, platform);
    }
    return new ConnectorPlatformError(e.message, platform);
  }
  return new ConnectorPlatformError(String(e), platform);
}
