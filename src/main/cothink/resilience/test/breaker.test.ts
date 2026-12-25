import { describe, expect, it } from 'vitest'
import {
  BreakerWall,
  CircuitBreaker,
  DEFAULT_BREAKER_POLICY,
  ResilienceArgumentError,
  breakerRollup,
  resolveBreakerPolicy,
  type BreakerPolicy
} from '@co-think/resilience'

const policy: BreakerPolicy = { failureThreshold: 2, successThreshold: 2, cooldownMs: 1000, halfOpenMaxCalls: 1 }

function trippedBreaker(): CircuitBreaker {
  const breaker = new CircuitBreaker('provider', policy)
  breaker.record(false, 0)
  breaker.record(false, 10)
  return breaker
}

describe('resolveBreakerPolicy', () => {
  it('fills defaults and keeps overrides', () => {
    expect(resolveBreakerPolicy()).toEqual(DEFAULT_BREAKER_POLICY)
    expect(resolveBreakerPolicy({ cooldownMs: 5 }).cooldownMs).toBe(5)
    expect(resolveBreakerPolicy({ cooldownMs: 5 }).failureThreshold).toBe(DEFAULT_BREAKER_POLICY.failureThreshold)
  })

  it('rejects impossible policies', () => {
    expect(() => resolveBreakerPolicy({ failureThreshold: 0 })).toThrow(ResilienceArgumentError)
    expect(() => resolveBreakerPolicy({ successThreshold: 0 })).toThrow(ResilienceArgumentError)
    expect(() => resolveBreakerPolicy({ cooldownMs: -1 })).toThrow(ResilienceArgumentError)
    expect(() => resolveBreakerPolicy({ cooldownMs: Number.NaN })).toThrow(ResilienceArgumentError)
    expect(() => resolveBreakerPolicy({ halfOpenMaxCalls: 0 })).toThrow(ResilienceArgumentError)
    expect(() => resolveBreakerPolicy({ failureThreshold: 1.5 })).toThrow(ResilienceArgumentError)
  })
})

describe('CircuitBreaker closed state', () => {
  it('starts closed and lets calls through with an honest reason', () => {
    const breaker = new CircuitBreaker('provider', policy)
    expect(breaker.state()).toBe('closed')
    const gate = breaker.allow(0)
    expect(gate).toEqual({ allowed: true, state: 'closed', reason: 'closed; 0 of 2 consecutive failures' })
  })

  it('counts consecutive failures and a success resets the count', () => {
    const breaker = new CircuitBreaker('provider', policy)
    breaker.record(false, 0)
    expect(breaker.state()).toBe('closed')
    breaker.record(true, 1)
    expect(breaker.state()).toBe('closed')
    breaker.record(false, 2)
    expect(breaker.state()).toBe('closed')
    breaker.record(false, 3)
    expect(breaker.state()).toBe('open')
  })
})

describe('CircuitBreaker open state', () => {
  it('trips at the threshold and refuses calls during the cooldown', () => {
    const breaker = trippedBreaker()
    expect(breaker.state()).toBe('open')
    const gate = breaker.allow(500)
    expect(gate.allowed).toBe(false)
    expect(gate.state).toBe('open')
    expect(gate.reason).toBe('open for another 510 ms (tripped at 10)')
    expect(breaker.stats()).toEqual({ trips: 1, state: 'open', consecutiveFailures: 2 })
  })

  it('stays open while clock skew runs backwards', () => {
    const breaker = trippedBreaker()
    const gate = breaker.allow(-5000)
    expect(gate.allowed).toBe(false)
    expect(gate.reason).toContain('6010 ms')
  })

  it('records late outcomes but recovers only through a probe', () => {
    const breaker = trippedBreaker()
    breaker.record(true, 20)
    expect(breaker.state()).toBe('open')
    expect(breaker.snapshot(20).lastReason).toContain('recovers only through a probe')
    breaker.record(false, 30)
    expect(breaker.state()).toBe('open')
  })
})

describe('CircuitBreaker half-open state', () => {
  it('moves to half-open exactly when the cooldown elapses and hands out one probe', () => {
    const breaker = trippedBreaker()
    expect(breaker.allow(1009).allowed).toBe(false)
    const probe = breaker.allow(1010)
    expect(probe.allowed).toBe(true)
    expect(probe.state).toBe('half-open')
    expect(probe.reason).toContain('probe allowed')
    const second = breaker.allow(1010)
    expect(second.allowed).toBe(false)
    expect(second.reason).toContain('1 probe(s) in flight')
  })

  it('closes after enough successful probes', () => {
    const breaker = trippedBreaker()
    breaker.allow(1010)
    breaker.record(true, 1011)
    expect(breaker.state()).toBe('half-open')
    breaker.allow(1012)
    breaker.record(true, 1013)
    expect(breaker.state()).toBe('closed')
    expect(breaker.stats().consecutiveFailures).toBe(0)
    expect(breaker.snapshot(1013).openedAt).toBeNull()
  })

  it('re-opens on a failed probe and restarts the cooldown', () => {
    const breaker = trippedBreaker()
    breaker.allow(1010)
    const snapshot = breaker.record(false, 1020)
    expect(snapshot.state).toBe('open')
    expect(snapshot.openedAt).toBe(1020)
    expect(breaker.stats().trips).toBe(2)
    expect(breaker.allow(2019).allowed).toBe(false)
    expect(breaker.allow(2020).allowed).toBe(true)
  })

  it('reports successes still needed while half-open', () => {
    const breaker = trippedBreaker()
    breaker.allow(1010)
    breaker.record(true, 1011)
    const gate = breaker.allow(1012)
    expect(gate.allowed).toBe(true)
    expect(gate.reason).toContain('1 of 2')
  })
})

describe('CircuitBreaker operator reset', () => {
  it('closes the breaker and records why', () => {
    const breaker = trippedBreaker()
    const snapshot = breaker.reset(50, 'provider recovered manually')
    expect(snapshot.state).toBe('closed')
    expect(snapshot.lastReason).toContain('provider recovered manually')
    expect(() => breaker.reset(60, '')).toThrow(ResilienceArgumentError)
  })

  it('rejects non-finite times everywhere', () => {
    const breaker = new CircuitBreaker('provider', policy)
    expect(() => breaker.allow(Number.NaN)).toThrow(ResilienceArgumentError)
    expect(() => breaker.record(true, Number.POSITIVE_INFINITY)).toThrow(ResilienceArgumentError)
    expect(() => breaker.snapshot(Number.NaN)).toThrow(ResilienceArgumentError)
  })

  it('requires a non-empty id', () => {
    expect(() => new CircuitBreaker('')).toThrow(ResilienceArgumentError)
  })
})

describe('breaker wall', () => {
  it('rolls states into a wall line', () => {
    expect(breakerRollup([])).toEqual({ closed: 0, open: 0, halfOpen: 0, anyOpen: false })
    expect(breakerRollup(['closed', 'open', 'half-open', 'closed'])).toEqual({
      closed: 2,
      open: 1,
      halfOpen: 1,
      anyOpen: true
    })
  })

  it('tracks named breakers and refuses duplicates', () => {
    const wall = new BreakerWall()
    const first = wall.create('provider', policy)
    wall.create('store', policy)
    expect(wall.ids()).toEqual(['provider', 'store'])
    expect(wall.get('provider')).toBe(first)
    expect(() => wall.add(new CircuitBreaker('provider'))).toThrow(ResilienceArgumentError)
    expect(wall.rollup()).toEqual({ closed: 2, open: 0, halfOpen: 0, anyOpen: false })
  })

  it('lists every non-closed breaker', () => {
    const wall = new BreakerWall()
    const provider = wall.create('provider', policy)
    wall.create('store', policy)
    provider.record(false, 0)
    provider.record(false, 1)
    expect(wall.openIds()).toEqual(['provider'])
    expect(wall.rollup().anyOpen).toBe(true)
  })
})
