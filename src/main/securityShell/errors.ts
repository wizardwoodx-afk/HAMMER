/**
 * SelfImpulse — typed errors for the unified security composition.
 *
 * Every refusal raised by the shell, its IPC registry and its boot-plan audit
 * is a {@link SecurityShellError}: a `SelfImpulseError` (so it serializes with
 * the app's error taxonomy and reaches the renderer as a stable code) plus a
 * shell-specific `kind` that says *which* mechanism refused. Callers branch on
 * `kind`; the renderer only ever sees `code`, `message` and `details`.
 *
 * Nothing here carries secret material: details are channel names, service
 * names, retry hints and validation issue summaries.
 */

import { SelfImpulseError, type ErrorCode } from '@shared/contracts'

/** Every refusal the security shell can produce, one per mechanism. */
export const SECURITY_SHELL_ERROR_KINDS = [
  /** An operation needed an unlocked shell. */
  'locked',
  /** unlock() ran while the shell was already unlocked. */
  'already-unlocked',
  /** The supplied passphrase failed the shape policy. */
  'bad-passphrase',
  /** A service refused the passphrase or failed to open. */
  'unlock-failed',
  /** A service failed to close; the shell still reports itself locked. */
  'lock-failed',
  /** The per-channel budget is exhausted. */
  'rate-limited',
  /** No channel with that name is registered. */
  'unknown-channel',
  /** The same channel was registered twice. */
  'duplicate-channel',
  /** A channel table, rate policy or call direction is malformed. */
  'invalid-plan',
  /** The renderer payload failed its zod schema. */
  'invalid-payload',
  /** A handler returned data that failed its declared response schema. */
  'invalid-response',
  /** The sender failed the frame-trust check. */
  'untrusted-sender',
  /** The channel exists but has no handler bound. */
  'no-handler',
  /** A service the operation needs was never attached to this shell. */
  'service-unavailable'
] as const

export type SecurityShellErrorKind = (typeof SECURITY_SHELL_ERROR_KINDS)[number]

/**
 * The one error type of the security shell.
 *
 * `code` stays inside the shared taxonomy so IPC and the UI keep one error
 * language; `kind` is the shell's own refinement. The message is prefixed by
 * the code through `SelfImpulseError`, never by a secret.
 */
export class SecurityShellError extends SelfImpulseError {
  override readonly name: string = 'SecurityShellError'
  readonly kind: SecurityShellErrorKind

  constructor(
    kind: SecurityShellErrorKind,
    code: ErrorCode,
    message: string,
    details?: Record<string, unknown>
  ) {
    super(code, message, details === undefined ? {} : { details })
    this.kind = kind
  }
}

export function isSecurityShellError(value: unknown): value is SecurityShellError {
  return value instanceof SecurityShellError
}

// ---------------------------------------------------------------------------
// Shared factories (used by more than one module)
// ---------------------------------------------------------------------------

/** An operation needed an unlocked shell; fail closed, name the channel. */
export function lockedError(what = 'the security shell'): SecurityShellError {
  return new SecurityShellError('locked', 'VAULT_LOCKED', `${what} is locked; unlock it first`)
}

/** The per-channel budget is exhausted; `retryAfterMs` is the honest wait. */
export function rateLimitedError(channel: string, retryAfterMs: number, limit: number): SecurityShellError {
  return new SecurityShellError('rate-limited', 'RATE_LIMITED', `rate limit exceeded for ${channel}`, {
    channel,
    retryAfterMs,
    limit
  })
}

/** The sender is not the app's own main frame (or no trust check is wired). */
export function untrustedSenderError(reason = 'sender is not the trusted main frame'): SecurityShellError {
  return new SecurityShellError('untrusted-sender', 'POLICY_DENIED', reason)
}

/** A plan table (channels, bindings, rate policies) is internally inconsistent. */
export function invalidPlanError(message: string, details?: Record<string, unknown>): SecurityShellError {
  return new SecurityShellError('invalid-plan', 'INVALID_INPUT', message, details)
}

/** The renderer payload failed its schema; issues are zod's own summaries. */
export function payloadError(channel: string, issues: string): SecurityShellError {
  return new SecurityShellError('invalid-payload', 'INVALID_INPUT', `invalid ${channel} payload`, {
    channel,
    issues
  })
}

/** A handler returned data its declared response schema refuses. */
export function responseError(channel: string, issues: string): SecurityShellError {
  return new SecurityShellError('invalid-response', 'INTERNAL', `${channel} returned an invalid response`, {
    channel,
    issues
  })
}

/** No handler is bound to a registered channel. */
export function noHandlerError(channel: string): SecurityShellError {
  return new SecurityShellError('no-handler', 'NOT_IMPLEMENTED', `no handler is bound to ${channel}`, { channel })
}

/** A service the operation needs was never attached. */
export function serviceUnavailableError(what: string): SecurityShellError {
  return new SecurityShellError('service-unavailable', 'INTERNAL', `${what} is not attached to this shell`)
}
