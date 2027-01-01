/**
 * Retry budgets: capped attempts and elapsed time, capped exponential
 * backoff with jitter, and an AbortSignal-aware run loop.
 *
 * The budget is pure accounting over an injected Clock; `runWithRetry`
 * owns no timer either - a caller that wants the delay honored injects
 * `wait(ms, signal)`. Retries fix transport, not logic: only failures the
 * caller classifies as transient are retried.
 */

import { assertTimestamp, systemClock, type Clock } from './clock.js'
import {
  ResilienceArgumentError,
  RetryAbortedError,
  RetryBudgetExhaustedError,
  abortReason
} from './errors.js'

/** Tunables for one retry budget. */
export interface RetryPolicy {
  /** Total attempts allowed, including the first. */
  readonly maxAttempts: number
  /** Wall-clock cap for the whole run, in milliseconds. */
  readonly maxElapsedMs: number
  /** Delay after the first failure, before jitter and growth. */
  readonly baseDelayMs: number
  /** Hard ceiling for any single delay. */
  readonly maxDelayMs: number
  /** Exponential growth per attempt (2 doubles each time). */
  readonly factor: number
  /** Fraction of the delay that jitter may move it by, 0..1. */
  readonly jitterRatio: number
}

export const DEFAULT_RETRY_POLICY: RetryPolicy = {
  maxAttempts: 3,
  maxElapsedMs: 60_000,
  baseDelayMs: 800,
  maxDelayMs: 30_000,
  factor: 2,
  jitterRatio: 0.5
}

/** Fill a partial policy with defaults and validate it. */
export function resolveRetryPolicy(overrides: Partial<RetryPolicy> = {}): RetryPolicy {
  const policy: RetryPolicy = { ...DEFAULT_RETRY_POLICY, ...overrides }
  if (!Number.isInteger(policy.maxAttempts) || policy.maxAttempts < 1) {
    throw new ResilienceArgumentError('maxAttempts must be an integer >= 1', { maxAttempts: policy.maxAttempts })
  }
  if (!Number.isFinite(policy.maxElapsedMs) || policy.maxElapsedMs <= 0) {
    throw new ResilienceArgumentError('maxElapsedMs must be a finite number > 0', {
      maxElapsedMs: policy.maxElapsedMs
    })
  }
  if (!Number.isFinite(policy.baseDelayMs) || policy.baseDelayMs < 0) {
    throw new ResilienceArgumentError('baseDelayMs must be a finite number >= 0', {
      baseDelayMs: policy.baseDelayMs
    })
  }
  if (!Number.isFinite(policy.maxDelayMs) || policy.maxDelayMs < 0) {
    throw new ResilienceArgumentError('maxDelayMs must be a finite number >= 0', { maxDelayMs: policy.maxDelayMs })
  }
  if (!Number.isFinite(policy.factor) || policy.factor < 1) {
    throw new ResilienceArgumentError('factor must be a finite number >= 1', { factor: policy.factor })
  }
  if (!Number.isFinite(policy.jitterRatio) || policy.jitterRatio < 0 || policy.jitterRatio > 1) {
    throw new ResilienceArgumentError('jitterRatio must be between 0 and 1', { jitterRatio: policy.jitterRatio })
  }
  return policy
}

/** Random source in [0, 1); injectable so jitter stays deterministic. */
export type RetryRng = () => number

/** A small deterministic PRNG (mulberry32), for tests and drills. */
export function seededRng(seed: number): RetryRng {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/**
 * Delay before retry number `attempt` (1-based: the delay after the first
 * failure is attempt 1). Grows by `factor`, caps at `maxDelayMs`, then
 * jitters by up to `jitterRatio` and caps again.
 */
export function retryDelay(policy: RetryPolicy, attempt: number, rng: RetryRng = Math.random): number {
  const n = Math.max(1, Math.floor(attempt))
  const raw = Math.min(policy.maxDelayMs, policy.baseDelayMs * policy.factor ** (n - 1))
  const draw = Math.min(1, Math.max(0, rng()))
  const jittered = raw * (1 + (draw * 2 - 1) * policy.jitterRatio)
  return Math.max(0, Math.min(policy.maxDelayMs, Math.round(jittered)))
}

/** What the budget says about the next attempt. */
export interface RetryDecision {
  readonly retry: boolean
  readonly delayMs: number
  readonly reason: string
  /** The attempt that just failed. */
  readonly attempt: number
  readonly attemptsLeft: number
  readonly msLeft: number
}

/** The budget's position in one run. */
export interface RetryBudgetStats {
  readonly attemptsUsed: number
  readonly attemptsLeft: number
  readonly elapsedMs: number
  readonly msLeft: number
  readonly exhausted: boolean
  readonly reason: string
}

/**
 * Attempt/time accounting for one retry run. Call `begin(at)` before the
 * first attempt, `spend(at)` for each attempt made, then `decide(...)` after
 * each failure.
 */
export class RetryBudget {
  readonly policy: RetryPolicy

  private startedAt: number | null = null
  private attempts = 0

  constructor(policy: Partial<RetryPolicy> = {}) {
    this.policy = resolveRetryPolicy(policy)
  }

  /** Start a fresh run at `at`; resets attempts. */
  begin(at: number): void {
    assertTimestamp(at)
    this.startedAt = at
    this.attempts = 0
  }

  /** Account one attempt made at `at`. */
  spend(at: number): void {
    this.elapsedAt(at)
    this.attempts++
  }

  /** Where the budget stands at `at`. */
  stats(at: number): RetryBudgetStats {
    const elapsedMs = this.elapsedAt(at)
    const attemptsLeft = Math.max(0, this.policy.maxAttempts - this.attempts)
    const msLeft = Math.max(0, this.policy.maxElapsedMs - elapsedMs)
    let reason = `${attemptsLeft} attempt(s) and ${msLeft} ms left`
    if (attemptsLeft === 0) reason = 'attempt budget spent'
    else if (msLeft === 0) reason = 'time budget spent'
    return { attemptsUsed: this.attempts, attemptsLeft, elapsedMs, msLeft, exhausted: attemptsLeft === 0 || msLeft === 0, reason }
  }

  /**
   * Decide whether attempt number `attempt + 1` may run after `attempt`
   * failed at `at`. Does not spend anything; the caller spends on the next
   * attempt.
   */
  decide(attempt: number, at: number, transient: boolean, rng: RetryRng = Math.random): RetryDecision {
    const elapsedMs = this.elapsedAt(at)
    const attemptsLeft = Math.max(0, this.policy.maxAttempts - this.attempts)
    const msLeft = Math.max(0, this.policy.maxElapsedMs - elapsedMs)
    const base = { attempt, attemptsLeft, msLeft }
    if (!transient) {
      return { ...base, retry: false, delayMs: 0, reason: 'non-transient failure; retrying would repeat the mistake' }
    }
    if (attempt >= this.policy.maxAttempts || attemptsLeft === 0) {
      return { ...base, retry: false, delayMs: 0, reason: `attempt budget of ${this.policy.maxAttempts} spent` }
    }
    if (msLeft === 0) {
      return { ...base, retry: false, delayMs: 0, reason: `time budget of ${this.policy.maxElapsedMs} ms spent` }
    }
    const delayMs = retryDelay(this.policy, attempt, rng)
    if (delayMs >= msLeft) {
      return {
        ...base,
        retry: false,
        delayMs: 0,
        reason: `next attempt in ${delayMs} ms would start past the ${this.policy.maxElapsedMs} ms time cap`
      }
    }
    return {
      ...base,
      retry: true,
      delayMs,
      reason: `transient failure; attempt ${attempt + 1} of ${this.policy.maxAttempts} in ${delayMs} ms`
    }
  }

  private elapsedAt(at: number): number {
    assertTimestamp(at)
    if (this.startedAt === null) {
      throw new ResilienceArgumentError('retry budget must be begun at a timestamp before it is used')
    }
    return at - this.startedAt
  }
}

/** Options for one `runWithRetry` run. */
export interface RetryRunOptions {
  readonly policy?: Partial<RetryPolicy>
  readonly clock?: Clock
  readonly rng?: RetryRng
  readonly signal?: AbortSignal
  /**
   * Waits out a retry delay. Injected on purpose: this module owns no
   * timers, so a caller that wants the delay honored provides the wait.
   */
  readonly wait?: (delayMs: number, signal?: AbortSignal) => Promise<void>
  /** Classify a thrown error as retryable; defaults to everything transient. */
  readonly isTransient?: (error: unknown) => boolean
  /** Name used in errors and reasons. */
  readonly scope?: string
}

/** A successful retry run: the value plus what it cost. */
export interface RetryRunResult<T> {
  readonly value: T
  readonly attempts: number
  readonly elapsedMs: number
}

/**
 * Run `work` under a retry budget.
 *
 * Re-checks the AbortSignal before every attempt and after every wait.
 * Non-transient failures are rethrown unchanged; exhausted budgets raise a
 * typed error carrying the last failure as its cause.
 */
export async function runWithRetry<T>(
  work: (attempt: number) => Promise<T> | T,
  options: RetryRunOptions = {}
): Promise<RetryRunResult<T>> {
  const clock = options.clock ?? systemClock
  const rng = options.rng ?? Math.random
  const scope = options.scope ?? 'retry-run'
  const isTransient = options.isTransient ?? (() => true)
  const budget = new RetryBudget(options.policy)
  const startedAt = clock.now()
  budget.begin(startedAt)

  let attempt = 0
  for (;;) {
    if (options.signal?.aborted) throw new RetryAbortedError(scope, abortReason(options.signal))
    attempt++
    budget.spend(clock.now())
    try {
      const value = await work(attempt)
      return { value, attempts: attempt, elapsedMs: clock.now() - startedAt }
    } catch (error) {
      if (options.signal?.aborted) throw new RetryAbortedError(scope, abortReason(options.signal))
      const transient = isTransient(error)
      const decision = budget.decide(attempt, clock.now(), transient, rng)
      if (!decision.retry) {
        if (!transient) throw error
        throw new RetryBudgetExhaustedError(scope, decision.reason, error)
      }
      if (!options.wait) {
        throw new ResilienceArgumentError(
          'runWithRetry needs an injected wait() to honor a retry delay; this module owns no timers outside the watchdog'
        )
      }
      await options.wait(decision.delayMs, options.signal)
      if (options.signal?.aborted) throw new RetryAbortedError(scope, abortReason(options.signal))
    }
  }
}
