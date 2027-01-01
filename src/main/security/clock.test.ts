import { describe, expect, it } from 'vitest'
import { ManualClock, resolveClock, systemClock } from './clock'

describe('ManualClock', () => {
  it('only moves when the test moves it', () => {
    const clock = new ManualClock(1000)
    expect(clock.now()).toBe(1000)
    clock.advance(250)
    expect(clock.now()).toBe(1250)
    clock.set(5000)
    expect(clock.now()).toBe(5000)
  })

  it('releases pending sleeps when their deadline is reached, in deadline order', async () => {
    const clock = new ManualClock(0)
    const order: number[] = []
    const late = clock.sleep(300).then(() => order.push(300))
    const early = clock.sleep(100).then(() => order.push(100))
    expect(clock.pendingSleeps()).toBe(2)
    clock.advance(150)
    await early
    expect(order).toEqual([100])
    expect(clock.pendingSleeps()).toBe(1)
    clock.advance(150)
    await late
    expect(order).toEqual([100, 300])
  })

  it('resolves non-positive sleeps immediately', async () => {
    const clock = new ManualClock(0)
    await clock.sleep(0)
    await clock.sleep(-5)
    expect(clock.pendingSleeps()).toBe(0)
  })

  it('refuses to move backwards', () => {
    const clock = new ManualClock(100)
    expect(() => clock.set(99)).toThrow(/cannot move backwards/)
  })
})

describe('resolveClock', () => {
  it('defaults to the shared system clock', () => {
    expect(resolveClock()).toBe(systemClock)
    const manual = new ManualClock()
    expect(resolveClock(manual)).toBe(manual)
  })
})
