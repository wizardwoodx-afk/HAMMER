/**
 * SelfImpulse — presence: timezone wall-clock projection.
 *
 * Working hours, standup windows and quiet hours are all expressed in a
 * person's *local* clock, but every stored instant is epoch milliseconds.
 * This module is the single projection between the two:
 *
 * - `localWallClock(at, timeZone)` uses `Intl.DateTimeFormat` (the platform
 *   tz database — no dependency, fully DST-aware, deterministic for a given
 *   instant) to resolve a weekday, minutes since local midnight and the
 *   local calendar date. An unknown timezone is `INVALID_INPUT`.
 * - `parseHhMm` reads an `HH:MM` wall-clock time into minutes since
 *   midnight (rejecting impossible clock times).
 * - `minutesInWindow` answers whether a minute lies inside a window,
 *   wrapping overnight windows (`22:00`–`06:00`) correctly.
 */

import { SelfImpulseError } from '@shared/contracts'

/** The weekdays, ISO order, lowercase. */
export const WEEKDAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const
export type Weekday = (typeof WEEKDAYS)[number]

const WEEKDAY_ALIASES: Readonly<Record<string, Weekday>> = {
  mon: 'mon',
  tue: 'tue',
  tues: 'tue',
  wed: 'wed',
  thu: 'thu',
  thur: 'thu',
  thurs: 'thu',
  fri: 'fri',
  sat: 'sat',
  sun: 'sun',
  sunday: 'sun',
  monday: 'mon',
  tuesday: 'tue',
  wednesday: 'wed',
  thursday: 'thu',
  friday: 'fri',
  saturday: 'sat'
}

/** The local wall clock of an instant inside a timezone. */
export interface WallClock {
  weekday: Weekday
  /** Minutes since local midnight (0..1439). */
  minutes: number
  /** Local calendar date, `YYYY-MM-DD`. */
  dateKey: string
}

/** True when `timeZone` is an IANA zone this platform's tz database knows. */
export function isValidTimezone(timeZone: string): boolean {
  if (typeof timeZone !== 'string' || timeZone.length === 0) return false
  try {
    new Intl.DateTimeFormat('en-US', { timeZone })
    return true
  } catch {
    return false
  }
}

/** Assert the timezone is known; throws `INVALID_INPUT` otherwise. */
export function assertValidTimezone(timeZone: string): void {
  if (!isValidTimezone(timeZone)) {
    throw new SelfImpulseError('INVALID_INPUT', `presence: unknown timezone ${String(timeZone)}`)
  }
}

/**
 * Project an epoch-ms instant onto the wall clock of an IANA timezone using
 * `Intl.DateTimeFormat` (the platform tz database — no dependency, fully
 * DST-aware, deterministic for a given instant). Throws `INVALID_INPUT`
 * for an unknown timezone.
 */
export function localWallClock(at: number, timeZone: string): WallClock {
  let parts: Intl.DateTimeFormatPart[]
  try {
    const fmt = new Intl.DateTimeFormat('en-US', {
      timeZone,
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    })
    parts = fmt.formatToParts(new Date(at))
  } catch {
    throw new SelfImpulseError('INVALID_INPUT', `presence: unknown timezone ${timeZone}`)
  }
  const by: Record<string, string> = {}
  for (const part of parts) by[part.type] = part.value
  const weekday = WEEKDAY_ALIASES[(by.weekday ?? '').toLowerCase()]
  const hour = Number.parseInt(by.hour ?? '', 10)
  const minute = Number.parseInt(by.minute ?? '', 10)
  if (weekday === undefined || !Number.isInteger(hour) || !Number.isInteger(minute)) {
    throw new SelfImpulseError('INTERNAL', `presence: unexpected Intl output for ${timeZone}`)
  }
  return {
    weekday,
    minutes: hour * 60 + minute,
    dateKey: `${by.year}-${by.month}-${by.day}`
  }
}

/**
 * Parse an `HH:MM` wall-clock time into minutes since midnight. Returns
 * `null` for anything that is not a real clock time (24:00+ rejected).
 */
export function parseHhMm(value: string): number | null {
  const match = /^([0-9]{1,2}):([0-9]{2})$/.exec(value.trim())
  if (match === null) return null
  const hour = Number.parseInt(match[1], 10)
  const minute = Number.parseInt(match[2], 10)
  if (hour > 23 || minute > 59) return null
  return hour * 60 + minute
}

/** Is `minutes` inside the window? Overnight windows (start > end) wrap. */
export function minutesInWindow(minutes: number, window: { start: number; end: number }): boolean {
  if (window.start <= window.end) {
    return minutes >= window.start && minutes < window.end
  }
  return minutes >= window.start || minutes < window.end
}
