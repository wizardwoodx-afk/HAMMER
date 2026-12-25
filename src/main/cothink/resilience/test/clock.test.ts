import { describe, expect, it, vi } from 'vitest'
import {
  ManualClock,
  ManualScheduler,
  ResilienceArgumentError,
  assertTimestamp,
  systemClock
} from '@co-think/resilience'

describe('ManualClock', () => {
  it('starts where told and advances only forward', () => {
    const clock = new ManualClock(100)
    expect(clock.now()).toBe(100)
    expect(clock.advance(50)).toBe(150)
    expect(clock.now()).toBe(150)
  })

  it('refuses to run backwards or to a non-time', () => {
    const clock = new ManualClock(100)
    expect(() => clock.advance(-1)).toThrow(ResilienceArgumentError)
    expect(() => clock.advance(Number.NaN)).toThrow(ResilienceArgumentError)
    expect(() => clock.advance(Number.POSITIVE_INFINITY)).toThrow(ResilienceArgumentError)
    expect(() => clock.set(Number.NaN)).toThrow(ResilienceArgumentError)
    expect(clock.now()).toBe(100)
  })

  it('can jump to an absolute time, including backwards, when explicitly set', () => {
    const clock = new ManualClock(1000)
    clock.set(250)
    expect(clock.now()).toBe(250)
  })

  it('rejects a non-finite start time', () => {
    expect(() => new ManualClock(Number.NaN)).toThrow(ResilienceArgumentError)
    expect(() => new ManualClock(Number.POSITIVE_INFINITY)).toThrow(ResilienceArgumentError)
  })
})

describe('assertTimestamp', () => {
  it('accepts finite epoch milliseconds', () => {
    expect(() => assertTimestamp(0)).not.toThrow()
    expect(() => assertTimestamp(-5)).not.toThrow()
    expect(() => assertTimestamp(1_700_000_000_000)).not.toThrow()
  })

  it('rejects NaN, infinity, and non-numbers with the label in the message', () => {
    expect(() => assertTimestamp(Number.NaN)).toThrow(/at/)
    expect(() => assertTimestamp(Number.NEGATIVE_INFINITY, 'observedAt')).toThrow(/observedAt/)
    // @ts-expect-error a non-number is a caller bug worth failing loudly
    expect(() => assertTimestamp('100')).toThrow(ResilienceArgumentError)
  })
})

describe('systemClock', () => {
  it('reads the wall clock', () => {
    const now = Date.now()
    expect(Math.abs(systemClock.now() - now)).toBeLessThan(5_000)
  })
})

describe('ManualScheduler', () => {
  it('fires nothing until the clock reaches the due time', () => {
    const clock = new ManualClock(0)
    const scheduler = new ManualScheduler(clock)
    const fired = vi.fn()
    scheduler.setTimer(100, fired)
    expect(scheduler.pending()).toBe(1)
    expect(scheduler.runDue()).toBe(0)
    expect(fired).not.toHaveBeenCalled()
    clock.advance(99)
    expect(scheduler.runDue()).toBe(0)
    clock.advance(1)
    expect(scheduler.runDue()).toBe(1)
    expect(fired).toHaveBeenCalledTimes(1)
    expect(scheduler.pending()).toBe(0)
  })

  it('fires due timers earliest first and same-time timers in insertion order', () => {
    const clock = new ManualClock(0)
    const scheduler = new ManualScheduler(clock)
    const order: string[] = []
    scheduler.setTimer(20, () => order.push('late'))
    scheduler.setTimer(10, () => order.push('first'))
    scheduler.setTimer(10, () => order.push('second'))
    clock.advance(20)
    expect(scheduler.runDue()).toBe(3)
    expect(order).toEqual(['first', 'second', 'late'])
  })

  it('fires a timer overdue by a clock jump exactly once', () => {
    const clock = new ManualClock(0)
    const scheduler = new ManualScheduler(clock)
    const fired = vi.fn()
    scheduler.setTimer(10, fired)
    clock.advance(10_000)
    expect(scheduler.runDue()).toBe(1)
    expect(scheduler.runDue()).toBe(0)
    expect(fired).toHaveBeenCalledTimes(1)
  })

  it('clearing a timer prevents it from firing', () => {
    const clock = new ManualClock(0)
    const scheduler = new ManualScheduler(clock)
    const fired = vi.fn()
    const handle = scheduler.setTimer(10, fired)
    scheduler.clearTimer(handle)
    clock.advance(10)
    expect(scheduler.runDue()).toBe(0)
    expect(fired).not.toHaveBeenCalled()
  })

  it('rejects a non-finite delay', () => {
    const scheduler = new ManualScheduler(new ManualClock(0))
    expect(() => scheduler.setTimer(Number.NaN, () => undefined)).toThrow(ResilienceArgumentError)
  })
})
