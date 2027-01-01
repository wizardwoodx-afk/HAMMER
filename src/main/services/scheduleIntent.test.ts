/**
 * Chat schedule intent parsing: the deterministic linguist between
 * "wake me at 9am tomorrow to check the build" and a cron record.
 * Fixed clock (2026-12-13 07:30 local) so expectations are stable.
 */
import { describe, expect, it } from 'vitest'
import { normalizeSchedulePromptKey, parseScheduleIntent } from './scheduleIntent'

const NOW = new Date(2026, 11, 13, 7, 30, 0)

describe('parseScheduleIntent', () => {
  it('parses relative offsets as one-shot schedules', () => {
    const soon = parseScheduleIntent('remind me in 10 minutes to call Sam', NOW)
    expect(soon?.oneShot).toBe(true)
    expect(soon?.cron).toBe('40 7 13 12 *')
    expect(soon?.prompt).toMatch(/call Sam/i)

    const later = parseScheduleIntent('wake me in 2 hours to check the build', NOW)
    expect(later?.cron).toBe('30 9 13 12 *')
    expect(later?.oneShot).toBe(true)
  })

  it('parses clock times today and tomorrow', () => {
    const today = parseScheduleIntent('remind me at 9am to stand up', NOW)
    expect(today?.cron).toBe('0 9 13 12 *')
    expect(today?.oneShot).toBe(true)

    const tomorrow = parseScheduleIntent('wake me at 8:30 tomorrow to review the PR', NOW)
    expect(tomorrow?.cron).toBe('30 8 14 12 *')
    expect(tomorrow?.prompt).toMatch(/review the PR/i)
  })

  it('parses recurring schedules', () => {
    expect(parseScheduleIntent('every weekday at 8:30 summarize my inbox', NOW)?.cron).toBe('30 8 * * 1-5')
    expect(parseScheduleIntent('schedule every day at 9pm to back up', NOW)?.cron).toBe('0 21 * * *')
    expect(parseScheduleIntent('remind me every hour to stretch', NOW)?.cron).toBe('0 * * * *')
    expect(parseScheduleIntent('every 15 minutes check the queue', NOW)?.cron).toBe('*/15 * * * *')
    expect(parseScheduleIntent('every monday at 9am to plan the week', NOW)?.cron).toBe('0 9 * * 1')
  })

  it('normalizes prompt variants to one dedupe key', () => {
    expect(normalizeSchedulePromptKey('Remind SelfImpulse to stretch and drink water')).toBe(
      normalizeSchedulePromptKey('stretch and drink water')
    )
    expect(normalizeSchedulePromptKey('Stretch and drink water.')).toBe('stretch and drink water')
  })

  it('returns null without intent or without a parseable time', () => {
    expect(parseScheduleIntent('hello there, how are you?', NOW)).toBeNull()
    expect(parseScheduleIntent('remind me to buy milk sometime', NOW)).toBeNull()
    expect(parseScheduleIntent('', NOW)).toBeNull()
  })
})
