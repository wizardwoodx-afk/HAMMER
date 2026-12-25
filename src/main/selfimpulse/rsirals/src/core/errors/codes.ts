/**
 * Error code catalog + HTTP/provider status mapping. Centralizes the code
 * vocabulary so the audit log and telemetry use consistent codes.
 */

/** Every stable error code emitted by RSIRALS. */
export const ERROR_CODES = {
  CONFIG_INVALID: 'CONFIG_INVALID',
  VALIDATION_FAILED: 'VALIDATION_FAILED',
  STORE_FAILURE: 'STORE_FAILURE',
  MODEL_CLIENT_ERROR: 'MODEL_CLIENT_ERROR',
  REWARD_FAILURE: 'REWARD_FAILURE',
  SANDBOX_FAILURE: 'SANDBOX_FAILURE',
  POLICY_VIOLATION: 'POLICY_VIOLATION',
  AUDIT_FAILURE: 'AUDIT_FAILURE',
  EVOLUTION_FAILURE: 'EVOLUTION_FAILURE',
  CANCELLED: 'CANCELLED',
  FEATURE_DISABLED: 'FEATURE_DISABLED',
  UNCLASSIFIED: 'UNCLASSIFIED',
} as const;

export type ErrorCode = keyof typeof ERROR_CODES;

/**
 * Map an HTTP-ish status to (code, retryable). Mirrors provider semantics:
 * 429/5xx transient, 4xx terminal.
 */
export function classifyStatus(status: number | undefined): { code: ErrorCode; retryable: boolean } {
  if (status === undefined) return { code: 'MODEL_CLIENT_ERROR', retryable: true };
  if (status === 401 || status === 403) return { code: 'MODEL_CLIENT_ERROR', retryable: false };
  if (status === 404) return { code: 'MODEL_CLIENT_ERROR', retryable: false };
  if (status === 429) return { code: 'MODEL_CLIENT_ERROR', retryable: true };
  if (status === 408 || status === 409 || status === 425) return { code: 'MODEL_CLIENT_ERROR', retryable: true };
  if (status >= 500) return { code: 'MODEL_CLIENT_ERROR', retryable: true };
  if (status >= 400) return { code: 'MODEL_CLIENT_ERROR', retryable: false };
  return { code: 'UNCLASSIFIED', retryable: false };
}

/** Classify an unknown error value heuristically for logging triage. */
export function classifyUnknown(e: unknown): { code: ErrorCode; retryable: boolean } {
  if (e instanceof Error) {
    if (e.name === 'AbortError' || e.name === 'TimeoutError') return { code: 'CANCELLED', retryable: false };
    if (/rate.?limit|too many requests/i.test(e.message)) return { code: 'MODEL_CLIENT_ERROR', retryable: true };
    if (/ECONNREFUSED|ETIMEDOUT|ECONNRESET|EPIPE|fetch failed/i.test(e.message)) {
      return { code: 'MODEL_CLIENT_ERROR', retryable: true };
    }
    if (/ENOENT|EACCES|EISDIR/i.test(e.message)) return { code: 'STORE_FAILURE', retryable: false };
  }
  return { code: 'UNCLASSIFIED', retryable: true };
}
