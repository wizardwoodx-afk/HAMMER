import { describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_RETRY_POLICY,
  ManualClock,
  ResilienceArgumentError,
  RetryAbortedError,
  RetryBudget,
  RetryBudgetExhaustedError,
  resolveRetryPolicy,
  retryDelay,
  runWithRetry,
  seededRng
} from '@co-think/resilience'

describe('resolveRetryPolicy', () => {
  it('fills defaults and keeps overrides', () => {
    expect(resolveRetryPolicy()).toEqual(DEFAULT_RETRY_POLICY)
    expect(resolveRetryPolicy({ maxAttempts: 5 }).maxAttempts).toBe(5)
    expect(resolveRetryPolicy({ maxAttempts: 5 }).baseDelayMs).toBe(DEFAULT_RETRY_POLICY.baseDelayMs)
  })

  it('rejects impossible policies', () => {
    expect(() => resolveRetryPolicy({ maxAttempts: 0 })).toThrow(ResilienceArgumentError)
    expect(() => resolveRetryPolicy({ maxAttempts: 1.5 })).toThrow(ResilienceArgumentError)
    expect(() => resolveRetryPolicy({ maxElapsedMs: 0 })).toThrow(ResilienceArgumentError)
    expect(() => resolveRetryPolicy({ baseDelayMs: -1 })).toThrow(ResilienceArgumentError)
    expect(() => resolveRetryPolicy({ maxDelayMs: -1 })).toThrow(ResilienceArgumentError)
    expect(() => resolveRetryPolicy({ factor: 0.5 })).toThrow(ResilienceArgumentError)
    expect(() => resolveRetryPolicy({ jitterRatio: 2 })).toThrow(ResilienceArgumentError)
  })
})

describe('seededRng', () => {
  it('is deterministic per seed and stays in [0, 1)', () => {
    const a = seededRng(42)
    const b = seededRng(42)
    const c = seededRng(7)
    const left = [a(), a(), a()]
    const right = [b(), b(), b()]
    expect(left).toEqual(right)
    expect(left).not.toEqual([c(), c(), c()])
    for (const value of left) {
      expect(value).toBeGreaterThanOrEqual(0)
      expect(value).toBeLessThan(1)
    }
  })
})

describe('retryDelay', () => {
  const policy = resolveRetryPolicy({ baseDelayMs: 100, maxDelayMs: 1000, factor: 2, jitterRatio: 0.5 })

  it('grows exponentially and caps', () => {
    expect(retryDelay(policy, 1, () => 0.5)).toBe(100)
    expect(retryDelay(policy, 2, () => 0.5)).toBe(200)
    expect(retryDelay(policy, 3, () => 0.5)).toBe(400)
    expect(retryDelay(policy, 5, () => 0.5)).toBe(1000)
    expect(retryDelay(policy, 50, () => 0.5)).toBe(1000)
  })

  it('jitters around the raw delay and re-caps after jitter', () => {
    expect(retryDelay(policy, 1, () => 0)).toBe(50)
    expect(retryDelay(policy, 1, () => 1)).toBe(150)
    expect(retryDelay(policy, 5, () => 1)).toBe(1000)
  })

  it('treats attempt numbers below one as the first retry', () => {
    expect(retryDelay(policy, 0, () => 0.5)).toBe(100)
  })

  it('clamps an out-of-range rng instead of trusting it', () => {
    expect(retryDelay(policy, 1, () => -5)).toBe(50)
    expect(retryDelay(policy, 1, () => 5)).toBe(150)
  })
})

describe('RetryBudget', () => {
  it('must be begun before it is used', () => {
    const budget = new RetryBudget()
    expect(() => budget.spend(0)).toThrow(ResilienceArgumentError)
    expect(() => budget.decide(1, 0, true)).toThrow(ResilienceArgumentError)
    expect(() => budget.stats(0)).toThrow(ResilienceArgumentError)
  })

  it('accounts attempts and remaining capacity', () => {
    const budget = new RetryBudget({ maxAttempts: 3, maxElapsedMs: 1000 })
    budget.begin(0)
    expect(budget.stats(0)).toMatchObject({ attemptsUsed: 0, attemptsLeft: 3, elapsedMs: 0, msLeft: 1000, exhausted: false })
    budget.spend(0)
    budget.spend(100)
    expect(budget.stats(200)).toMatchObject({ attemptsUsed: 2, attemptsLeft: 1, elapsedMs: 200, msLeft: 800 })
  })

  it('allows a retry with a delay while budget remains', () => {
    const budget = new RetryBudget({ maxAttempts: 3, jitterRatio: 0, baseDelayMs: 100 })
    budget.begin(0)
    budget.spend(0)
    const decision = budget.decide(1, 0, true, () => 0.5)
    expect(decision).toMatchObject({ retry: true, delayMs: 100, attempt: 1, attemptsLeft: 2, msLeft: DEFAULT_RETRY_POLICY.maxElapsedMs })
    expect(decision.reason).toContain('attempt 2 of 3')
  })

  it('never retries a non-transient failure', () => {
    const budget = new RetryBudget()
    budget.begin(0)
    budget.spend(0)
    const decision = budget.decide(1, 0, false)
    expect(decision.retry).toBe(false)
    expect(decision.reason).toContain('non-transient')
  })

  it('stops at the attempt cap', () => {
    const budget = new RetryBudget({ maxAttempts: 2 })
    budget.begin(0)
    budget.spend(0)
    budget.spend(1)
    expect(budget.decide(2, 1, true).retry).toBe(false)
    expect(budget.decide(2, 1, true).reason).toContain('attempt budget')
  })

  it('stops at the time cap', () => {
    const budget = new RetryBudget({ maxElapsedMs: 1000 })
    budget.begin(0)
    budget.spend(0)
    expect(budget.decide(1, 1000, true).retry).toBe(false)
    expect(budget.decide(1, 1000, true).reason).toContain('time budget')
  })

  it('refuses a delay that would start past the time cap', () => {
    const budget = new RetryBudget({ maxElapsedMs: 1000, baseDelayMs: 800, jitterRatio: 0 })
    budget.begin(0)
    budget.spend(0)
    expect(budget.decide(1, 100, true, () => 0.5).retry).toBe(true)
    const refused = budget.decide(1, 250, true, () => 0.5)
    expect(refused.retry).toBe(false)
    expect(refused.reason).toContain('past the 1000 ms time cap')
  })
})

describe('runWithRetry', () => {
  it('returns the first success without waiting', async () => {
    const wait = vi.fn(async () => undefined)
    const result = await runWithRetry(() => 42, { wait })
    expect(result).toMatchObject({ value: 42, attempts: 1 })
    expect(wait).not.toHaveBeenCalled()
  })

  it('retries transient failures with growing delays', async () => {
    const delays: number[] = []
    let calls = 0
    const work = (): string => {
      calls++
      if (calls === 1) throw new Error('first')
      if (calls === 2) throw new Error('second')
      return 'ok'
    }
    const result = await runWithRetry(work, {
      policy: { maxAttempts: 3, jitterRatio: 0 },
      wait: async (delayMs) => {
        delays.push(delayMs)
      }
    })
    expect(result).toMatchObject({ value: 'ok', attempts: 3 })
    expect(delays).toEqual([800, 1600])
  })

  it('rethrows a non-transient failure unchanged', async () => {
    const original = new Error('logic bug')
    await expect(
      runWithRetry(
        () => {
          throw original
        },
        { isTransient: () => false }
      )
    ).rejects.toBe(original)
  })

  it('raises a typed exhaustion error carrying the last failure', async () => {
    const last = new Error('always broken')
    const run = runWithRetry(
      () => {
        throw last
      },
      { policy: { maxAttempts: 2 }, wait: async () => undefined }
    )
    await expect(run).rejects.toBeInstanceOf(RetryBudgetExhaustedError)
    await run.catch((error: unknown) => {
      expect((error as RetryBudgetExhaustedError).cause).toBe(last)
      expect((error as RetryBudgetExhaustedError).message).toContain('attempt budget')
    })
  })

  it('refuses to retry when no wait was injected', async () => {
    await expect(
      runWithRetry(() => {
        throw new Error('transient')
      })
    ).rejects.toBeInstanceOf(ResilienceArgumentError)
  })

  it('honors an already-aborted signal before the first attempt', async () => {
    const controller = new AbortController()
    controller.abort('user cancelled')
    const work = vi.fn(() => 1)
    await expect(runWithRetry(work, { signal: controller.signal })).rejects.toBeInstanceOf(RetryAbortedError)
    expect(work).not.toHaveBeenCalled()
  })

  it('stops when the signal aborts during a wait', async () => {
    const controller = new AbortController()
    const run = runWithRetry(
      () => {
        throw new Error('transient')
      },
      {
        wait: async () => {
          controller.abort('stop now')
        },
        signal: controller.signal
      }
    )
    await expect(run).rejects.toBeInstanceOf(RetryAbortedError)
    await run.catch((error: unknown) => {
      expect((error as RetryAbortedError).message).toContain('stop now')
    })
  })

  it('measures elapsed time on the injected clock', async () => {
    const clock = new ManualClock(0)
    const result = await runWithRetry(
      (attempt) => {
        clock.advance(100)
        if (attempt === 1) throw new Error('first')
        return 'ok'
      },
      { clock, wait: async () => undefined, policy: { jitterRatio: 0 } }
    )
    expect(result).toMatchObject({ value: 'ok', attempts: 2, elapsedMs: 200 })
  })
})
