/**
 * Cron next-fire computation: weekly/monthly/yearly jobs must be
 * findable from any evaluation point (the old 48h scan made them
 * permanently unfireable), and dom/dow must use standard OR semantics.
 */
import { describe, expect, it } from 'vitest'
import { matchesCron, nextRunAt } from './automations'
import type { CronJob } from './types'

function job(schedule: string): CronJob {
  return {
    id: 'job-1',
    agentId: 'agent-1',
    sessionKey: 'session-1',
    prompt: 'do it',
    schedule,
    enabled: true,
    createdAt: 0
  }
}

describe('matchesCron dom/dow semantics', () => {
  it('matches when either restricted day field matches (1st OR Monday)', () => {
    /* 2026-01-05 is a Monday but not the 1st. */
    expect(matchesCron('0 9 1 * 1', new Date(2026, 0, 5, 9, 0))).toBe(true)
    /* 2026-02-01 is the 1st but a Sunday. */
    expect(matchesCron('0 9 1 * 1', new Date(2026, 1, 1, 9, 0))).toBe(true)
    /* 2026-02-02 is a Monday. */
    expect(matchesCron('0 9 1 * 1', new Date(2026, 1, 2, 9, 0))).toBe(true)
    /* 2026-02-03 is neither. */
    expect(matchesCron('0 9 1 * 1', new Date(2026, 1, 3, 9, 0))).toBe(false)
  })

  it('lets the single restricted day field decide', () => {
    expect(matchesCron('0 9 * * 1', new Date(2026, 0, 5, 9, 0))).toBe(true) // Monday
    expect(matchesCron('0 9 * * 1', new Date(2026, 0, 6, 9, 0))).toBe(false) // Tuesday
    expect(matchesCron('0 9 15 * *', new Date(2026, 0, 15, 9, 0))).toBe(true)
    expect(matchesCron('0 9 15 * *', new Date(2026, 0, 16, 9, 0))).toBe(false)
  })

  it('treats day-of-week 7 as Sunday, like 0', () => {
    /* Standard cron numbers days 0-7; 0 and 7 are both Sunday. Only
       getDay() (0) was matched, so "0 9 * * 7" never fired. */
    const sunday = new Date(2026, 0, 4, 9, 0)
    expect(sunday.getDay()).toBe(0)
    expect(matchesCron('0 9 * * 7', sunday)).toBe(true)
    expect(matchesCron('0 9 * * 0', sunday)).toBe(true)
    expect(matchesCron('0 9 * * 7', new Date(2026, 0, 5, 9, 0))).toBe(false) // Monday
    expect(nextRunAt(job('0 9 * * 7'), new Date(2026, 0, 5, 10, 0))).toBe(
      new Date(2026, 0, 11, 9, 0).getTime()
    )
  })
})

describe('nextRunAt horizon', () => {
  it('finds a monthly job evaluated more than 48h ahead', () => {
    const next = nextRunAt(job('0 9 1 * *'), new Date(2026, 0, 10, 12, 0))
    expect(next).toBe(new Date(2026, 1, 1, 9, 0).getTime())
  })

  it('finds a weekly job evaluated 6 days ahead', () => {
    /* Mondays 09:00; from Tuesday 2026-01-06 the next is Monday 2026-01-12. */
    const next = nextRunAt(job('0 9 * * 1'), new Date(2026, 0, 6, 10, 0))
    expect(next).toBe(new Date(2026, 0, 12, 9, 0).getTime())
  })

  it('finds an annual job and a leap-day job', () => {
    expect(nextRunAt(job('0 0 1 1 *'), new Date(2026, 5, 15))).toBe(
      new Date(2027, 0, 1, 0, 0).getTime()
    )
    expect(nextRunAt(job('30 6 29 2 *'), new Date(2026, 2, 1))).toBe(
      new Date(2028, 1, 29, 6, 30).getTime()
    )
  })

  it('returns the next minute for an every-minute job and undefined when disabled', () => {
    const next = nextRunAt(job('* * * * *'), new Date(2026, 0, 6, 10, 30, 45))
    expect(next).toBe(new Date(2026, 0, 6, 10, 31, 0).getTime())
    const disabled = { ...job('* * * * *'), enabled: false }
    expect(nextRunAt(disabled)).toBeUndefined()
  })
})

describe('cron start/step fields', () => {
  it('treats "0/15" as 0,15,30,45 rather than only 0', () => {
    expect(matchesCron('0/15 * * * *', new Date(2026, 0, 6, 10, 0))).toBe(true)
    expect(matchesCron('0/15 * * * *', new Date(2026, 0, 6, 10, 15))).toBe(true)
    expect(matchesCron('0/15 * * * *', new Date(2026, 0, 6, 10, 45))).toBe(true)
    expect(matchesCron('0/15 * * * *', new Date(2026, 0, 6, 10, 7))).toBe(false)
  })

  it('steps from an offset start and still treats a bare number as one value', () => {
    expect(matchesCron('5/20 * * * *', new Date(2026, 0, 6, 10, 25))).toBe(true)
    expect(matchesCron('5/20 * * * *', new Date(2026, 0, 6, 10, 5))).toBe(true)
    expect(matchesCron('5/20 * * * *', new Date(2026, 0, 6, 10, 10))).toBe(false)
    expect(matchesCron('5 * * * *', new Date(2026, 0, 6, 10, 25))).toBe(false)
    expect(matchesCron('5 * * * *', new Date(2026, 0, 6, 10, 5))).toBe(true)
  })
})

describe('malformed persisted schedules', () => {
  it('answers undefined instead of throwing on a non-string schedule', () => {
    /* A hand-edited state file or an HTTP-supplied job can carry any JSON
     * type. nextRunAt used to call schedule.trim() and throw from the 30s
     * tick and from startup reschedule(). */
    const malformed = { ...job('* * * * *'), schedule: 123 as unknown as string }
    expect(() => nextRunAt(malformed)).not.toThrow()
    expect(nextRunAt(malformed)).toBeUndefined()
  })

  it('refuses a non-string cron expression instead of throwing', () => {
    expect(matchesCron(42 as unknown as string, new Date())).toBe(false)
  })
})
