import { describe, expect, it } from 'vitest'
import { energyFor, isQuietHour } from './energyLedger'

const at = (h: number): Date => new Date(2026, 11, 23, h, 0, 0)

describe('Circadian energy (round twenty-six)', () => {
  it('sleeps in quiet hours only when truly idle', () => {
    const asleep = energyFor({ runningTasks: 0, waiting: 0, now: at(23) })
    expect(asleep.state).toBe('sleeping')
    expect(asleep.level).toBeLessThan(20)
    const woken = energyFor({ runningTasks: 1, waiting: 0, now: at(23) })
    expect(woken.state).toBe('steady')
  })

  it('buzzes with parallel work and dims while waiting on the person', () => {
    expect(energyFor({ runningTasks: 3, waiting: 0, now: at(10) }).state).toBe('buzzing')
    const dim = energyFor({ runningTasks: 0, waiting: 2, now: at(10) })
    expect(dim.state).toBe('dim')
    expect(dim.reason).toContain('waiting on you')
  })

  it('quiet window wraps midnight', () => {
    expect(isQuietHour(at(23))).toBe(true)
    expect(isQuietHour(at(3))).toBe(true)
    expect(isQuietHour(at(12))).toBe(false)
    expect(isQuietHour(at(8))).toBe(false)
  })
})
