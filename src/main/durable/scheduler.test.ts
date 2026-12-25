/**
 * SelfImpulse — behavioral tests for `@main/durable/scheduler`.
 *
 * The scheduler is the time seam of the durable layer, so its tests pin the
 * two properties everything else depends on: monotonicity (time never moves
 * backwards) and deterministic timer semantics (deadline order, tie by
 * insertion, re-entrant scheduling drains like a real event loop).
 */

import { describe, expect, it } from 'vitest'
import { isSelfImpulseError } from '@shared/sovereign'
import { ManualScheduler, resolveScheduler, SystemScheduler, systemScheduler } from './scheduler'

describe('ManualScheduler', () => {
  it('fires timers in deadline order, ties in insertion order', () => {
    const s = new ManualScheduler()
    const fired: string[] = []
    s.setTimeout(() => fired.push('late'), 20)
    s.setTimeout(() => fired.push('early'), 10)
    s.setTimeout(() => fired.push('tie-a'), 10)
    s.setTimeout(() => fired.push('tie-b'), 10)
    expect(fired).toEqual([])
    s.advance(15)
    expect(fired).toEqual(['early', 'tie-a', 'tie-b'])
    s.advance(5)
    expect(fired).toEqual(['early', 'tie-a', 'tie-b', 'late'])
  })

  it('does not fire a timer twice when time jumps far past it', () => {
    const s = new ManualScheduler()
    let count = 0
    s.setTimeout(() => {
      count += 1
    }, 10)
    s.advanceTo(10_000)
    expect(count).toBe(1)
  })

  it('honors cancellation', () => {
    const s = new ManualScheduler()
    let fired = false
    const cancel = s.setTimeout(() => {
      fired = true
    }, 5)
    cancel()
    cancel() // idempotent
    s.advance(100)
    expect(fired).toBe(false)
    expect(s.pendingTimers()).toBe(0)
  })

  it('drains re-entrant scheduling, like an event loop', () => {
    const s = new ManualScheduler()
    const order: number[] = []
    s.setTimeout(() => {
      order.push(1)
      s.setTimeout(() => order.push(2), 0)
      s.setTimeout(() => order.push(3), 5)
    }, 1)
    // Inside the callback the clock is already at 10, so the +5 timer is due
    // at 15: it must fire on the next advance, not this one.
    s.advance(10)
    expect(order).toEqual([1, 2])
    s.advance(5)
    expect(order).toEqual([1, 2, 3])
  })

  it('runAll fires everything regardless of deadline', () => {
    const s = new ManualScheduler()
    const fired: number[] = []
    s.setTimeout(() => fired.push(1), 1_000)
    s.setTimeout(() => fired.push(2), 999_999)
    s.runAll()
    expect(fired).toEqual([1, 2])
    expect(s.pendingTimers()).toBe(0)
  })

  it('refuses to move time backwards or accept a negative advance', () => {
    const s = new ManualScheduler(50)
    s.advanceTo(60)
    for (const fn of [() => s.advance(-1), () => s.advanceTo(59)]) {
      try {
        fn()
        expect.unreachable('should have thrown')
      } catch (e) {
        expect(isSelfImpulseError(e)).toBe(true)
      }
    }
  })
})

describe('SystemScheduler', () => {
  it('is resolved by default and offers a monotonic clock', () => {
    expect(resolveScheduler()).toBe(systemScheduler)
    const s = new SystemScheduler()
    const a = s.now()
    const b = s.now()
    expect(b).toBeGreaterThanOrEqual(a)
  })

  it('runs a zero-delay callback synchronously and a real timer asynchronously', async () => {
    const s = new SystemScheduler()
    let zero = false
    s.setTimeout(() => {
      zero = true
    }, 0)
    expect(zero).toBe(true)
    await new Promise<void>((resolve) => s.setTimeout(resolve, 1))
  })
})
