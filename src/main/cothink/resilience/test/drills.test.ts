import { describe, expect, it } from 'vitest'
import {
  CircuitBreaker,
  RetryBudgetExhaustedError,
  WatchdogTimeoutError,
  manualResilience,
  runWithRetry
} from '@co-think/resilience'

/**
 * Drills: the archive's chaos scenarios rebuilt on the generic mechanisms.
 * Each one asserts a property the mechanism claims, not just that it runs.
 */

describe('drill: breaker-trip', () => {
  it('trips on systemic failure and recovers by probe, not by clock', () => {
    const breaker = new CircuitBreaker('provider', {
      failureThreshold: 2,
      successThreshold: 1,
      cooldownMs: 500
    })
    breaker.record(false, 0)
    breaker.record(false, 10)
    expect(breaker.state()).toBe('open')
    // A success while open is recorded but must not close the breaker.
    breaker.record(true, 20)
    expect(breaker.state()).toBe('open')
    // The clock alone never closes it.
    expect(breaker.allow(400).allowed).toBe(false)
    // The first call after the cooldown is a probe...
    expect(breaker.allow(510).allowed).toBe(true)
    expect(breaker.state()).toBe('half-open')
    // ...and only a successful probe closes it.
    breaker.record(true, 520)
    expect(breaker.state()).toBe('closed')
  })
})

describe('drill: breaker-probe-storm', () => {
  it('allows exactly one probe at a time while half-open', () => {
    const breaker = new CircuitBreaker('provider', {
      failureThreshold: 1,
      successThreshold: 2,
      cooldownMs: 0,
      halfOpenMaxCalls: 1
    })
    breaker.record(false, 0)
    expect(breaker.allow(1).allowed).toBe(true)
    expect(breaker.allow(1).allowed).toBe(false)
    breaker.record(true, 2)
    expect(breaker.allow(2).allowed).toBe(true)
  })
})

describe('drill: ladder-descent', () => {
  it('descends in order, clamps at the floor, and ascends only on evidence', () => {
    const { registry } = manualResilience()
    const ladder = registry.ladders.create('provider', [
      { mode: 'full', note: 'live' },
      { mode: 'cached', note: 'cached only' },
      { mode: 'silent', note: 'record only' }
    ])
    expect(ladder.descend(0).mode).toBe('cached')
    expect(ladder.descend(1).mode).toBe('silent')
    expect(ladder.descend(2).mode).toBe('silent')
    expect(ladder.history()).toHaveLength(2)
    expect(() => ladder.ascend(3, 'no evidence')).not.toThrow()
    expect(ladder.mode()).toBe('cached')
    expect(ladder.ascend(4, 'provider answered cleanly').mode).toBe('full')
  })
})

describe('drill: watchdog-stall', () => {
  it('enforces the deadline around hung work and aborts it', async () => {
    const { registry, clock, scheduler } = manualResilience({ watchdogDeadlineMs: 1000 })
    let aborted = false
    const pending = registry.watchdog.guard(
      (signal) => {
        signal.addEventListener('abort', () => {
          aborted = true
        })
        return new Promise<void>(() => undefined)
      },
      { label: 'executor' }
    )
    // Let the guard start the work before the clock reaches the deadline.
    await Promise.resolve()
    clock.advance(1000)
    scheduler.runDue()
    await expect(pending).rejects.toBeInstanceOf(WatchdogTimeoutError)
    expect(aborted).toBe(true)
    expect(registry.watchdog.stats().timeouts).toBe(1)
  })
})

describe('drill: provider-brownout', () => {
  it('burns the SLO, steps the ladder down, opens the breaker, and recovers deliberately', () => {
    const { registry } = manualResilience()
    registry.slos.register({
      id: 'provider-availability',
      objective: 'runtime.provider',
      targetPct: 99,
      windowMs: 60_000
    })
    const ladder = registry.ladders.create('provider', [
      { mode: 'full', note: 'live' },
      { mode: 'cached', note: 'cached only' },
      { mode: 'silent', note: 'record only' }
    ])
    const breaker = registry.breakers.create('provider', {
      failureThreshold: 2,
      successThreshold: 1,
      cooldownMs: 500
    })

    for (let i = 0; i < 5; i++) registry.slos.record('provider-availability', false, i)
    expect(registry.slos.burning(5)).toEqual(['provider-availability'])
    ladder.descend(5, 'provider brownout')
    breaker.record(false, 5)
    breaker.record(false, 6)
    expect(breaker.state()).toBe('open')
    expect(breaker.allow(100).allowed).toBe(false)

    // Recovery is observable: a probe after cooldown, then evidence to ascend.
    expect(breaker.allow(506).allowed).toBe(true)
    breaker.record(true, 507)
    expect(breaker.state()).toBe('closed')
    ladder.ascend(508, 'provider answered its probe cleanly')
    expect(ladder.mode()).toBe('full')

    registry.timeline.record('drill-record', { hypothesis: 'provider-brownout', result: 'held' }, 509)
    expect(registry.timeline.byKind('drill-record')).toHaveLength(1)
  })
})

describe('drill: retry-storm', () => {
  it('caps a storm at the attempt budget instead of hammering forever', async () => {
    let calls = 0
    const delays: number[] = []
    const run = runWithRetry(
      () => {
        calls++
        throw new Error('provider down')
      },
      {
        policy: { maxAttempts: 4, jitterRatio: 0 },
        wait: async (delayMs) => {
          delays.push(delayMs)
        }
      }
    )
    await expect(run).rejects.toBeInstanceOf(RetryBudgetExhaustedError)
    expect(calls).toBe(4)
    expect(delays).toHaveLength(3)
    expect(delays).toEqual([800, 1600, 3200])
  })
})

describe('drill: clock-skew', () => {
  it('never reads a backwards clock as an expired cooldown', () => {
    const breaker = new CircuitBreaker('provider', { failureThreshold: 1, cooldownMs: 1000 })
    breaker.record(false, 10_000)
    const gate = breaker.allow(5_000)
    expect(gate.allowed).toBe(false)
    expect(breaker.state()).toBe('open')
  })

  it('ignores SLO events stamped after the query time', () => {
    const { registry } = manualResilience()
    registry.slos.register({ id: 'screen', objective: 'sentinel.inbound', targetPct: 99, windowMs: 1000 })
    registry.slos.record('screen', false, 9000)
    expect(registry.slos.window('screen', 1000).samples).toBe(0)
    expect(registry.slos.window('screen', 9000).samples).toBe(1)
  })
})
