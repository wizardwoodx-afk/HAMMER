/**
 * Typed errors for the resilience family.
 *
 * Every failure a caller can meaningfully catch gets its own class and a
 * stable machine-readable code; the message states the honest reason and
 * `details` carries the numbers behind it. Errors are thrown before state
 * changes, never as silent control flow.
 */

/** Stable machine-readable codes carried by every resilience error. */
export type ResilienceErrorCode =
  | 'invalid-argument'
  | 'unknown-id'
  | 'breaker-open'
  | 'retry-exhausted'
  | 'retry-aborted'
  | 'watchdog-timeout'
  | 'watchdog-aborted'
  | 'ladder-refused'
  | 'slo-budget-exhausted'

/** One detail value attached to a typed error. */
export type ResilienceErrorDetail = string | number | boolean | null

/** Structured details attached to a typed error. */
export type ResilienceErrorDetails = Readonly<Record<string, ResilienceErrorDetail>>

/** Base class for every error this family throws. */
export class ResilienceError extends Error {
  readonly code: ResilienceErrorCode
  readonly details: ResilienceErrorDetails

  constructor(
    code: ResilienceErrorCode,
    message: string,
    details: ResilienceErrorDetails = {},
    cause?: unknown
  ) {
    super(message, cause === undefined ? undefined : { cause })
    this.name = 'ResilienceError'
    this.code = code
    this.details = details
  }
}

/** Whether a value is one of our typed errors. */
export function isResilienceError(value: unknown): value is ResilienceError {
  return value instanceof ResilienceError
}

/** A bad argument or impossible configuration; thrown before any state changes. */
export class ResilienceArgumentError extends ResilienceError {
  constructor(message: string, details: ResilienceErrorDetails = {}) {
    super('invalid-argument', message, details)
    this.name = 'ResilienceArgumentError'
  }
}

/** A lookup by id that the registry does not know. */
export class UnknownIdError extends ResilienceError {
  constructor(kind: string, id: string, known: readonly string[]) {
    super(
      'unknown-id',
      `unknown ${kind} id "${id}"` + (known.length > 0 ? `; known: ${known.join(', ')}` : '; none registered'),
      { kind, id }
    )
    this.name = 'UnknownIdError'
  }
}

/** A call was refused because its circuit breaker is not letting traffic through. */
export class BreakerOpenError extends ResilienceError {
  readonly breakerId: string
  readonly retryAfterMs: number

  constructor(breakerId: string, retryAfterMs: number, reason: string) {
    super('breaker-open', `breaker "${breakerId}" refused the call: ${reason}`, { breakerId, retryAfterMs })
    this.name = 'BreakerOpenError'
    this.breakerId = breakerId
    this.retryAfterMs = retryAfterMs
  }
}

/** The retry budget (attempts or time) ran out; the last failure stands. */
export class RetryBudgetExhaustedError extends ResilienceError {
  constructor(scope: string, reason: string, cause?: unknown) {
    super('retry-exhausted', `retry budget for "${scope}" exhausted: ${reason}`, { scope }, cause)
    this.name = 'RetryBudgetExhaustedError'
  }
}

/** The caller aborted a retry run through its AbortSignal. */
export class RetryAbortedError extends ResilienceError {
  constructor(scope: string, reason: string) {
    super('retry-aborted', `retry of "${scope}" aborted: ${reason}`, { scope })
    this.name = 'RetryAbortedError'
  }
}

/** The watchdog's deadline expired before the guarded work settled. */
export class WatchdogTimeoutError extends ResilienceError {
  constructor(label: string, deadlineMs: number, elapsedMs: number) {
    super(
      'watchdog-timeout',
      `watchdog deadline of ${deadlineMs} ms expired for "${label}" after ${elapsedMs} ms`,
      { label, deadlineMs, elapsedMs }
    )
    this.name = 'WatchdogTimeoutError'
  }
}

/** The caller aborted guarded work through its own AbortSignal. */
export class WatchdogAbortedError extends ResilienceError {
  constructor(label: string, reason: string) {
    super('watchdog-aborted', `watchdog guard "${label}" aborted: ${reason}`, { label })
    this.name = 'WatchdogAbortedError'
  }
}

/** A degradation ladder refused a move it cannot justify. */
export class LadderRefusedError extends ResilienceError {
  constructor(subsystem: string, reason: string) {
    super('ladder-refused', `degradation ladder "${subsystem}" refused: ${reason}`, { subsystem })
    this.name = 'LadderRefusedError'
  }
}

/** An SLO's error budget is spent; the objective is no longer being met. */
export class SloBudgetExhaustedError extends ResilienceError {
  constructor(sloId: string, errorBudgetPct: number) {
    super('slo-budget-exhausted', `SLO "${sloId}" has spent its error budget (${errorBudgetPct}% left)`, {
      sloId,
      errorBudgetPct
    })
    this.name = 'SloBudgetExhaustedError'
  }
}

/** A readable reason from an AbortSignal, for error messages. */
export function abortReason(signal?: AbortSignal): string {
  if (!signal) return 'no signal'
  const reason: unknown = signal.reason
  if (reason instanceof Error) return reason.message
  if (typeof reason === 'string' && reason.length > 0) return reason
  if (reason === undefined) return 'aborted'
  return String(reason)
}
