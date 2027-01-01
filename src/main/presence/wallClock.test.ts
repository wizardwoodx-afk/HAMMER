/**
 * Wall-clock projection contract: timezone resolution, `HH:MM` parsing and
 * window math (including overnight wrap).
 */
import { describe, expect, it } from 'vitest'
import {
  assertValidTimezone,
  isValidTimezone,
  localWallClock,
  minutesInWindow,
  parseHhMm
} from './wallClock'

describe('localWallClock', () => {
  it('projects an instant onto the zone wall clock', () => {
    const at = Date.parse('2026-01-15T12:00:00.000Z')
    expect(localWallClock(at, 'UTC')).toEqual({
      weekday: 'thu',
      minutes: 720,
      dateKey: '2026-01-15'
    })
    expect(localWallClock(at, 'America/New_York')).toMatchObject({ weekday: 'thu', minutes: 420 })
    expect(localWallClock(at, 'Asia/Kolkata')).toMatchObject({ weekday: 'thu', minutes: 1050 })
  })

  it('is DST-aware (the platform tz database, not a fixed offset)', () => {
    const winter = Date.parse('2026-01-15T12:00:00.000Z')
    const summer = Date.parse('2026-07-15T12:00:00.000Z')
    expect(localWallClock(winter, 'America/New_York').minutes).toBe(420) // EST
    expect(localWallClock(summer, 'America/New_York').minutes).toBe(480) // EDT
  })

  it('rejects an unknown timezone', () => {
    expect(() => localWallClock(0, 'Mars/Olympus')).toThrow(/unknown timezone/)
    expect(isValidTimezone('UTC')).toBe(true)
    expect(isValidTimezone('Mars/Olympus')).toBe(false)
    expect(() => assertValidTimezone('Mars/Olympus')).toThrow(/unknown timezone/)
    expect(() => assertValidTimezone('Europe/Berlin')).not.toThrow()
  })
})

describe('parseHhMm', () => {
  it('reads real clock times only', () => {
    expect(parseHhMm('00:00')).toBe(0)
    expect(parseHhMm('9:05')).toBe(545)
    expect(parseHhMm('23:59')).toBe(1439)
    expect(parseHhMm(' 09:30 ')).toBe(570)
    for (const bad of ['24:00', '12:60', '12', 'noon', '-1:00', '1:2']) {
      expect(parseHhMm(bad), bad).toBeNull()
    }
  })
})

describe('minutesInWindow', () => {
  it('handles same-day windows inclusively at the start, exclusively at the end', () => {
    const window = { start: 540, end: 1020 } // 09:00–17:00
    expect(minutesInWindow(540, window)).toBe(true)
    expect(minutesInWindow(1019, window)).toBe(true)
    expect(minutesInWindow(1020, window)).toBe(false)
    expect(minutesInWindow(539, window)).toBe(false)
  })

  it('wraps overnight windows', () => {
    const window = { start: 1320, end: 360 } // 22:00–06:00
    expect(minutesInWindow(1380, window)).toBe(true)
    expect(minutesInWindow(0, window)).toBe(true)
    expect(minutesInWindow(359, window)).toBe(true)
    expect(minutesInWindow(360, window)).toBe(false)
    expect(minutesInWindow(720, window)).toBe(false)
  })
})
