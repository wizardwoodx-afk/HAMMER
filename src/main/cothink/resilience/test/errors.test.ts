import { describe, expect, it } from 'vitest'
import {
  BreakerOpenError,
  LadderRefusedError,
  ResilienceArgumentError,
  ResilienceError,
  RetryAbortedError,
  RetryBudgetExhaustedError,
  SloBudgetExhaustedError,
  UnknownIdError,
  WatchdogAbortedError,
  WatchdogTimeoutError,
  abortReason,
  isResilienceError
} from '@co-think/resilience'

describe('ResilienceError', () => {
  it('carries a stable code and structured details', () => {
    const error = new ResilienceError('invalid-argument', 'bad input', { field: 'id', retried: false })
    expect(error).toBeInstanceOf(Error)
    expect(error.name).toBe('ResilienceError')
    expect(error.code).toBe('invalid-argument')
    expect(error.details).toEqual({ field: 'id', retried: false })
    expect(error.message).toBe('bad input')
  })

  it('keeps a cause when one is supplied', () => {
    const cause = new Error('underlying')
    const error = new ResilienceError('retry-exhausted', 'wrapped', {}, cause)
    expect(error.cause).toBe(cause)
  })

  it('is recognised by the type guard; plain errors are not', () => {
    expect(isResilienceError(new ResilienceError('invalid-argument', 'x'))).toBe(true)
    expect(isResilienceError(new Error('x'))).toBe(false)
    expect(isResilienceError('nope')).toBe(false)
    expect(isResilienceError(null)).toBe(false)
  })
})

describe('typed subclasses', () => {
  it('ResilienceArgumentError uses invalid-argument', () => {
    const error = new ResilienceArgumentError('needs a positive window', { window: 0 })
    expect(error.code).toBe('invalid-argument')
    expect(error.details).toEqual({ window: 0 })
    expect(error.name).toBe('ResilienceArgumentError')
  })

  it('UnknownIdError names the id and what is known', () => {
    const withKnown = new UnknownIdError('probe', 'p1', ['a', 'b'])
    expect(withKnown.code).toBe('unknown-id')
    expect(withKnown.message).toContain('p1')
    expect(withKnown.message).toContain('a, b')
    const withoutKnown = new UnknownIdError('probe', 'p1', [])
    expect(withoutKnown.message).toContain('none registered')
  })

  it('BreakerOpenError keeps the breaker id and retry hint', () => {
    const error = new BreakerOpenError('provider', 2500, 'open for another 2500 ms')
    expect(error.code).toBe('breaker-open')
    expect(error.breakerId).toBe('provider')
    expect(error.retryAfterMs).toBe(2500)
    expect(error.message).toContain('provider')
  })

  it('RetryBudgetExhaustedError keeps the scope and the last failure', () => {
    const last = new Error('last failure')
    const error = new RetryBudgetExhaustedError('provider-call', 'attempt budget spent', last)
    expect(error.code).toBe('retry-exhausted')
    expect(error.message).toContain('provider-call')
    expect(error.message).toContain('attempt budget spent')
    expect(error.cause).toBe(last)
  })

  it('RetryAbortedError records why the run stopped', () => {
    const error = new RetryAbortedError('provider-call', 'user cancelled')
    expect(error.code).toBe('retry-aborted')
    expect(error.message).toContain('user cancelled')
    expect(error.details).toEqual({ scope: 'provider-call' })
  })

  it('WatchdogTimeoutError carries the label, deadline, and elapsed time', () => {
    const error = new WatchdogTimeoutError('executor', 60_000, 60_000)
    expect(error.code).toBe('watchdog-timeout')
    expect(error.details).toEqual({ label: 'executor', deadlineMs: 60_000, elapsedMs: 60_000 })
    expect(error.message).toContain('executor')
  })

  it('WatchdogAbortedError records the abort reason', () => {
    const error = new WatchdogAbortedError('executor', 'user took over')
    expect(error.code).toBe('watchdog-aborted')
    expect(error.message).toContain('user took over')
  })

  it('LadderRefusedError names the subsystem', () => {
    const error = new LadderRefusedError('provider', 'ascending needs evidence')
    expect(error.code).toBe('ladder-refused')
    expect(error.details).toEqual({ subsystem: 'provider' })
  })

  it('SloBudgetExhaustedError reports the remaining budget', () => {
    const error = new SloBudgetExhaustedError('screen-latency', 0)
    expect(error.code).toBe('slo-budget-exhausted')
    expect(error.details).toEqual({ sloId: 'screen-latency', errorBudgetPct: 0 })
  })
})

describe('abortReason', () => {
  it('describes missing signals and default aborts', () => {
    expect(abortReason(undefined)).toBe('no signal')
    const controller = new AbortController()
    controller.abort()
    expect(abortReason(controller.signal)).toMatch(/abort/i)
  })

  it('prefers the signal reason, whatever shape it takes', () => {
    const withString = new AbortController()
    withString.abort('user cancelled')
    expect(abortReason(withString.signal)).toBe('user cancelled')

    const withError = new AbortController()
    withError.abort(new Error('deadline expired'))
    expect(abortReason(withError.signal)).toBe('deadline expired')

    const withNumber = new AbortController()
    withNumber.abort(42)
    expect(abortReason(withNumber.signal)).toBe('42')
  })
})
