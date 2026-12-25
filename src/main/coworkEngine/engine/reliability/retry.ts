/**
 * Step-level retry executor with full-jitter exponential backoff.
 *
 * A single logical attempt unit is re-issued only when the failure taxonomy
 * says the class is transient and re-issuing is provably safe. The delay for
 * retry N is uniform in [0, min(max, base * 2^(N-1))], which de-correlates
 * competing retries far better than a fixed curve.
 */

import type { FailureClass } from '../shared/domainConstants'
import { classifyFailure, isRetryable, retryPolicyFor } from './failure-taxonomy'
import { domainError, err, ok } from './types'
import type { DomainError, Result } from './types'

// ---------------------------------------------------------------------------
// Idempotency contract
// ---------------------------------------------------------------------------
// withRetry cannot observe whether `fn` committed a side effect before failing,
// so it applies a conservative rule:
//
//   * with an idempotency key, the caller asserts the effect site deduplicates,
//     and every transient class is retried;
//   * without one, only rate_limited and transient_network are retried because
//     those provably happen before an effect can commit. timeout and
//     server_error are excluded: the effect may have committed and the response
//     lost, the at-least-once hazard idempotency keys exist to solve.

const PRE_EFFECT_SAFE_CLASSES: ReadonlySet<FailureClass> = new Set<FailureClass>([
  'rate_limited',
  'transient_network',
])

export interface RetryOptions {
  /** Hard cap on total attempts; overrides the class policy. Minimum 1. */
  readonly maxAttempts?: number
  /** Backoff base in milliseconds. */
  readonly baseDelayMs?: number
  /** Backoff ceiling in milliseconds. */
  readonly maxDelayMs?: number
  /** Logical dependency name attached to the final error's details. */
  readonly dependency?: string
  /** Invoked after every failed attempt, including the final one. */
  readonly onAttempt?: (attempt: number, error: DomainError) => void
  /** Dedupe key for mutating operations; see the idempotency contract above. */
  readonly idempotencyKey?: string
}

/** Promise-based sleep; a zero delay still yields to the event loop. */
function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms)
  })
}

function isAbortError(thrown: unknown): boolean {
  return thrown instanceof Error && (thrown.name === 'AbortError' || thrown.name === 'TimeoutError')
}

/**
 * Full-jitter backoff delay in milliseconds.
 *
 * `attempt` is the 1-based number of attempts already made: after attempt 1
 * the cap is base * 2^0, after attempt 2 it is base * 2^1, clamped to `max`.
 * Non-finite or non-positive inputs collapse to zero.
 */
export function backoffDelayMs(attempt: number, base: number, max: number): number {
  const safeAttempt = Number.isFinite(attempt) ? Math.max(1, Math.floor(attempt)) : 1
  const safeBase = Number.isFinite(base) ? Math.max(0, base) : 0
  const safeMax = Number.isFinite(max) ? Math.max(0, max) : 0
  const exponent = Math.min(30, safeAttempt - 1)
  const cap = Math.min(safeMax, safeBase * 2 ** exponent)
  if (cap <= 0) return 0
  return Math.floor(Math.random() * (cap + 1))
}

/** Deterministic variant: min(max, base * 2^(attempt-1)). */
function deterministicDelayMs(attempt: number, base: number, max: number): number {
  const safeAttempt = Number.isFinite(attempt) ? Math.max(1, Math.floor(attempt)) : 1
  const exponent = Math.min(30, safeAttempt - 1)
  return Math.min(Math.max(0, max), Math.max(0, base) * 2 ** exponent)
}

/**
 * Execute `fn` with taxonomy-driven retries.
 *
 * After each failure: stop when the attempt budget is exhausted, when the
 * class is permanent, when the class policy says one-and-done (unless the
 * caller supplied an explicit budget), when the error author vetoed retries,
 * or when re-issuing is unsafe without an idempotency key. Otherwise sleep and
 * re-issue. The first attempt always runs.
 */
export async function withRetry<T>(
  fn: () => Promise<Result<T, DomainError>>,
  opts?: RetryOptions,
): Promise<Result<T, DomainError>> {
  const maxAttemptsOverride = opts?.maxAttempts
  const baseOverride = opts?.baseDelayMs
  const maxDelayOverride = opts?.maxDelayMs

  let attempt = 0
  let lastError!: DomainError | null

  for (;;) {
    attempt += 1

    let result: Result<T, DomainError>
    try {
      result = await fn()
    } catch (thrown) {
      const message = thrown instanceof Error ? thrown.message : String(thrown)
      result = err(domainError('INTERNAL', message, { retryable: true }))
    }

    if (result.ok) return ok(result.value)

    lastError = result.error
    if (opts?.onAttempt) opts.onAttempt(attempt, result.error)

    const failureClass = classifyFailure(result.error)
    const policy = retryPolicyFor(failureClass)

    const maxAttempts = Math.max(1, maxAttemptsOverride ?? policy.maxAttempts)
    if (attempt >= maxAttempts) break
    if (failureClass === 'permanent_validation' || failureClass === 'permanent_policy') break
    if (maxAttemptsOverride === undefined && !isRetryable(failureClass)) break
    if (result.error.retryable === false) break

    const hasIdempotencyKey = opts?.idempotencyKey !== undefined && opts.idempotencyKey !== ''
    if (!hasIdempotencyKey && !PRE_EFFECT_SAFE_CLASSES.has(failureClass)) break

    const base = baseOverride ?? policy.baseDelayMs
    const max = maxDelayOverride ?? policy.maxDelayMs
    const delay = policy.jittered
      ? backoffDelayMs(attempt, base, max)
      : deterministicDelayMs(attempt, base, max)
    if (delay > 0) await sleep(delay)
  }

  const finalError: DomainError =
    lastError ?? domainError('INTERNAL', 'Retry loop exited without an error.', { retryable: false })
  return err(attachDependency(finalError, opts?.dependency))
}

function attachDependency(error: DomainError, dependency: string | undefined): DomainError {
  if (dependency === undefined || dependency === '') return error
  return domainError(error.code, error.message, {
    details: { ...error.details, dependency },
    retryable: error.retryable,
  })
}

/**
 * Run `fn` under a hard wall-clock deadline.
 *
 * `fn` receives an AbortSignal to forward to the underlying operation. When
 * the deadline fires the signal aborts, and whatever `fn` settles with is
 * converted to a timeout-class error so downstream retry decisions stay
 * consistent. Invalid timeouts return an error without running `fn`.
 */
export async function withDeadline<T>(
  fn: (signal: AbortSignal) => Promise<Result<T, DomainError>>,
  timeoutMs: number,
): Promise<Result<T, DomainError>> {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    return err(
      domainError('INVALID_INPUT', 'withDeadline requires a positive finite timeoutMs.', {
        details: { timeoutMs },
      }),
    )
  }

  const controller = new AbortController()
  let timedOut = false
  const startedAt = Date.now()
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, timeoutMs)

  try {
    const result = await fn(controller.signal)
    const elapsedMs = Date.now() - startedAt
    if (timedOut || elapsedMs > timeoutMs) return err(deadlineError(timeoutMs))
    if (result.ok) return ok(result.value)
    return err(result.error)
  } catch (thrown) {
    if (timedOut || isAbortError(thrown)) return err(deadlineError(timeoutMs))
    const message = thrown instanceof Error ? thrown.message : String(thrown)
    return err(domainError('INTERNAL', message, { retryable: true }))
  } finally {
    clearTimeout(timer)
  }
}

/** The timeout-class error produced when a deadline expires. */
function deadlineError(timeoutMs: number): DomainError {
  return domainError(
    'MODEL_TIMEOUT',
    `Operation exceeded its ${timeoutMs}ms deadline and was aborted.`,
    { details: { timeoutMs }, retryable: true },
  )
}
