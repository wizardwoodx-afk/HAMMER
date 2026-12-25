import { describe, expect, it } from 'vitest'
import {
  autonomyTierFor,
  decideWake,
  DismissalLearner,
  DISMISSAL_COOLDOWN_MS,
  isQuietHours,
  isTimeZone,
  localDayAndHour,
  scoreSignal,
  severityForWake,
  WATCH_DAILY_WAKES,
  WATCH_DEBOUNCE_MS,
  type QuietHours,
  type WatchWakeState
} from './watcherPolicy'

const baseState: WatchWakeState = {
  enabled: true,
  dailyBrief: true,
  briefTimezone: 'UTC',
  lastWakeAt: null,
  wakeDay: null,
  wakesOnDay: 0,
  lastBriefOn: null
}

/** 2026-12-11T10:00:00Z — after the 09:00 brief hour. */
const T10 = Date.parse('2026-12-11T10:00:00.000Z')

describe('localDayAndHour / isTimeZone', () => {
  it('reads day and hour in the given zone', () => {
    // 10:00 UTC is 15:30 in Asia/Kolkata (+5:30)
    expect(localDayAndHour(T10, 'Asia/Kolkata')).toEqual({ day: '2026-12-11', hour: 15 })
    expect(localDayAndHour(T10, 'UTC')).toEqual({ day: '2026-12-11', hour: 10 })
  })

  it('falls back to UTC for unknown zones', () => {
    expect(localDayAndHour(T10, 'Not/AZone')).toEqual({ day: '2026-12-11', hour: 10 })
    expect(isTimeZone('Europe/Berlin')).toBe(true)
    expect(isTimeZone('Not/AZone')).toBe(false)
  })
})

describe('decideWake', () => {
  it('never wakes when off', () => {
    const d = decideWake({
      nowMs: T10,
      state: { ...baseState, enabled: false },
      pending: { count: 5, urgent: true, lastDay: 5 }
    })
    expect(d).toEqual({ wake: false, reason: 'off' })
  })

  it('wakes for new events past the debounce', () => {
    const d = decideWake({ nowMs: T10, state: baseState, pending: { count: 2, urgent: false, lastDay: 2 } })
    expect(d.wake).toBe(true)
    if (d.wake) expect(d.reason).toBe('brief') // 10:00 ≥ 09:00 and brief not sent today
  })

  it('holds inside the debounce window, but urgent bypasses it', () => {
    const state = { ...baseState, dailyBrief: false, lastWakeAt: T10 - 60_000 }
    expect(
      decideWake({ nowMs: T10, state, pending: { count: 1, urgent: false, lastDay: 1 } })
    ).toEqual({ wake: false, reason: 'debounce' })
    const urgent = decideWake({ nowMs: T10, state, pending: { count: 1, urgent: true, lastDay: 1 } })
    expect(urgent.wake && urgent.reason).toBe('urgent')
  })

  it('skips the brief on a quiet day and after it was sent', () => {
    expect(
      decideWake({
        nowMs: T10,
        state: { ...baseState, dailyBrief: false },
        pending: { count: 0, urgent: false, lastDay: 0 }
      })
    ).toEqual({ wake: false, reason: 'nothing_new' })
    expect(
      decideWake({
        nowMs: T10,
        state: { ...baseState, lastBriefOn: '2026-12-11' },
        pending: { count: 0, urgent: false, lastDay: 3 }
      })
    ).toEqual({ wake: false, reason: 'nothing_new' })
  })

  it('spends the daily budget and then refuses every wake', () => {
    const state: WatchWakeState = {
      ...baseState,
      dailyBrief: false,
      wakeDay: '2026-12-11',
      wakesOnDay: WATCH_DAILY_WAKES
    }
    expect(
      decideWake({ nowMs: T10, state, pending: { count: 3, urgent: true, lastDay: 3 } })
    ).toEqual({ wake: false, reason: 'budget' })
  })

  it('counts wakes per UTC day and resets across days', () => {
    const d = decideWake({
      nowMs: T10,
      state: { ...baseState, dailyBrief: false, wakeDay: '2026-12-10', wakesOnDay: 20 },
      pending: { count: 1, urgent: false, lastDay: 1 }
    })
    expect(d.wake && d.wakesOnDay).toBe(1)
  })

  it('defers events and briefs inside quiet hours; urgent still breaks through', () => {
    const night: QuietHours = { start: 22, end: 7 }
    const t23 = Date.parse('2026-12-11T23:00:00.000Z')
    const quietState: WatchWakeState = { ...baseState, dailyBrief: false }
    expect(
      decideWake({ nowMs: t23, state: quietState, pending: { count: 2, urgent: false, lastDay: 2 }, quietHours: night })
    ).toEqual({ wake: false, reason: 'quiet_hours' })
    // The brief is deferred, not dropped: after the window it is still due.
    expect(
      decideWake({
        nowMs: t23,
        state: { ...baseState, briefTimezone: 'UTC' },
        pending: { count: 0, urgent: false, lastDay: 3 },
        quietHours: night
      })
    ).toEqual({ wake: false, reason: 'quiet_hours' })
    const urgent = decideWake({
      nowMs: t23,
      state: quietState,
      pending: { count: 1, urgent: true, lastDay: 1 },
      quietHours: night
    })
    expect(urgent.wake && urgent.reason).toBe('urgent')
    // Outside the window the same pending wakes normally.
    const morning = decideWake({
      nowMs: Date.parse('2026-12-12T08:00:00.000Z'),
      state: quietState,
      pending: { count: 1, urgent: false, lastDay: 1 },
      quietHours: night
    })
    expect(morning.wake).toBe(true)
  })

  it('reads quiet windows that wrap past midnight, and empty windows as never quiet', () => {
    const night: QuietHours = { start: 22, end: 7 }
    expect(isQuietHours(Date.parse('2026-12-11T23:30:00.000Z'), 'UTC', night)).toBe(true)
    expect(isQuietHours(Date.parse('2026-12-12T03:00:00.000Z'), 'UTC', night)).toBe(true)
    expect(isQuietHours(Date.parse('2026-12-12T07:00:00.000Z'), 'UTC', night)).toBe(false)
    expect(isQuietHours(Date.parse('2026-12-12T21:59:00.000Z'), 'UTC', night)).toBe(false)
    expect(isQuietHours(T10, 'UTC', { start: 9, end: 17 })).toBe(true)
    expect(isQuietHours(T10, 'UTC', { start: 10, end: 10 })).toBe(false)
    expect(isQuietHours(T10, 'UTC', { start: Number.NaN, end: 7 })).toBe(false)
  })

  it('widens the events debounce as the day budget fills (attention pressure)', () => {
    // Budget 10: at 8 wakes (80%) the debounce doubles; at 9 (90%) it quadruples.
    const base = {
      ...baseState,
      dailyBrief: false,
      wakeDay: '2026-12-11',
      lastWakeAt: T10 - WATCH_DEBOUNCE_MS - 1 // past the base debounce, inside the widened ones
    }
    const pending = { count: 1, urgent: false, lastDay: 1 }
    expect(decideWake({ nowMs: T10, state: { ...base, wakesOnDay: 0 }, pending, budget: 10 }).wake).toBe(true)
    expect(
      decideWake({ nowMs: T10, state: { ...base, wakesOnDay: 8 }, pending, budget: 10 })
    ).toEqual({ wake: false, reason: 'debounce' })
    expect(
      decideWake({
        nowMs: T10,
        state: { ...base, wakesOnDay: 8, lastWakeAt: T10 - WATCH_DEBOUNCE_MS * 2 - 1 },
        pending,
        budget: 10
      }).wake
    ).toBe(true)
    expect(
      decideWake({
        nowMs: T10,
        state: { ...base, wakesOnDay: 9, lastWakeAt: T10 - WATCH_DEBOUNCE_MS * 3 },
        pending,
        budget: 10
      })
    ).toEqual({ wake: false, reason: 'debounce' })
    // Urgent bypasses the widened debounce too.
    const urgent = decideWake({
      nowMs: T10,
      state: { ...base, wakesOnDay: 9 },
      pending: { count: 1, urgent: true, lastDay: 1 },
      budget: 10
    })
    expect(urgent.wake && urgent.reason).toBe('urgent')
  })

  it('defers low-score event wakes to the digest, never urgent or brief wakes', () => {
    const state: WatchWakeState = { ...baseState, dailyBrief: false }
    const pending = { count: 2, urgent: false, lastDay: 2 }
    expect(
      decideWake({ nowMs: T10, state, pending, score: 20, digestBelowScore: 40 })
    ).toEqual({ wake: false, reason: 'deferred_to_digest' })
    expect(decideWake({ nowMs: T10, state, pending, score: 40, digestBelowScore: 40 }).wake).toBe(true)
    // Without both inputs there is no deferral (the old behaviour).
    expect(decideWake({ nowMs: T10, state, pending, score: 20 }).wake).toBe(true)
    expect(decideWake({ nowMs: T10, state, pending, digestBelowScore: 40 }).wake).toBe(true)
    const urgent = decideWake({
      nowMs: T10,
      state,
      pending: { count: 1, urgent: true, lastDay: 1 },
      score: 1,
      digestBelowScore: 99
    })
    expect(urgent.wake && urgent.reason).toBe('urgent')
  })
})

describe('autonomyTierFor', () => {
  it('is silent only at 0.8+ confidence with low risk', () => {
    expect(autonomyTierFor({ confidence: 0.8, risk: 'low' })).toBe('silent')
    expect(autonomyTierFor({ confidence: 1, risk: 'low' })).toBe('silent')
    expect(autonomyTierFor({ confidence: 0.79, risk: 'low' })).toBe('notify')
    expect(autonomyTierFor({ confidence: 0.9, risk: 'medium' })).toBe('notify')
  })

  it('escalates on high risk at any confidence, and below 0.5 confidence', () => {
    expect(autonomyTierFor({ confidence: 0.99, risk: 'high' })).toBe('escalate')
    expect(autonomyTierFor({ confidence: 0.8, risk: 'high' })).toBe('escalate')
    expect(autonomyTierFor({ confidence: 0.49, risk: 'low' })).toBe('escalate')
    expect(autonomyTierFor({ confidence: 0, risk: 'low' })).toBe('escalate')
    // 0.5 itself is not below the floor, so it lands in notify.
    expect(autonomyTierFor({ confidence: 0.5, risk: 'low' })).toBe('notify')
  })

  it('clamps confidence to 0..1 and does not let value move the tier', () => {
    expect(autonomyTierFor({ confidence: 1.5, risk: 'low' })).toBe('silent')
    expect(autonomyTierFor({ confidence: -1, risk: 'low' })).toBe('escalate')
    expect(autonomyTierFor({ confidence: Number.NaN, risk: 'medium' })).toBe('escalate')
    expect(autonomyTierFor({ confidence: 0.6, risk: 'medium', value: 0 })).toBe('notify')
    expect(autonomyTierFor({ confidence: 0.6, risk: 'medium', value: 1 })).toBe('notify')
  })
})

describe('scoreSignal', () => {
  it('applies confidence*70 plus the value contribution (15 by default)', () => {
    expect(scoreSignal({ confidence: 0.5 })).toBe(50) // 35 + 15 default
    expect(scoreSignal({ confidence: 0.5, value: 0 })).toBe(35)
    expect(scoreSignal({ confidence: 0.5, value: 0.5 })).toBe(50) // 35 + 15
    expect(scoreSignal({ confidence: 0.5, value: 1 })).toBe(65) // 35 + 30
    expect(scoreSignal({ confidence: 0, value: 0 })).toBe(0)
    expect(scoreSignal({ confidence: 0.79, value: 0 })).toBeCloseTo(55.3)
  })

  it('adds the urgent bonus and caps the total at 100', () => {
    expect(scoreSignal({ confidence: 0.5, value: 0, urgent: true })).toBe(55)
    expect(scoreSignal({ confidence: 0.5, value: 0, urgent: false })).toBe(35)
    expect(scoreSignal({ confidence: 1, value: 1, urgent: true })).toBe(100) // 120 capped
    expect(scoreSignal({ confidence: 1, urgent: true })).toBe(100) // 105 capped
  })

  it('clamps out-of-range inputs instead of running away', () => {
    expect(scoreSignal({ confidence: 2, value: 0 })).toBe(70)
    expect(scoreSignal({ confidence: -1, value: 0 })).toBe(0)
    expect(scoreSignal({ confidence: 0, value: 99 })).toBe(30)
    expect(scoreSignal({ confidence: 0, value: -1 })).toBe(0)
  })
})

describe('DismissalLearner', () => {
  const DAY_MS = 86_400_000
  const T0 = new Date('2026-12-01T10:00:00.000Z')
  const atDays = (days: number): Date => new Date(T0.getTime() + days * DAY_MS)

  it('never suppresses an unknown pattern', () => {
    const learner = new DismissalLearner()
    expect(learner.isSuppressed('never-seen', T0)).toBe(false)
    expect(learner.recordFor('never-seen')).toBeNull()
  })

  it('suppresses within the default seven-day cooldown, and not at or after expiry', () => {
    expect(DISMISSAL_COOLDOWN_MS).toBe(7 * DAY_MS)
    const learner = new DismissalLearner()
    expect(learner.record('pattern-a', T0)).toEqual({
      patternKey: 'pattern-a',
      dismissedAt: T0.toISOString(),
      count: 1
    })
    expect(learner.isSuppressed('pattern-a', T0)).toBe(true)
    expect(learner.isSuppressed('pattern-a', atDays(6))).toBe(true)
    expect(learner.isSuppressed('pattern-a', atDays(7))).toBe(false)
    expect(learner.isSuppressed('pattern-a', atDays(8))).toBe(false)
  })

  it('extends suppression from the latest dismissal when a pattern is re-dismissed', () => {
    const learner = new DismissalLearner()
    learner.record('pattern-a', T0)
    expect(learner.record('pattern-a', atDays(6))).toEqual({
      patternKey: 'pattern-a',
      dismissedAt: atDays(6).toISOString(),
      count: 2
    })
    // Expiry is now day 13, not day 7.
    expect(learner.isSuppressed('pattern-a', atDays(12))).toBe(true)
    expect(learner.isSuppressed('pattern-a', atDays(13))).toBe(false)
    expect(learner.recordFor('pattern-a')?.count).toBe(2)
  })

  it('honours a custom cooldown', () => {
    const learner = new DismissalLearner({ cooldownMs: 1_000 })
    learner.record('pattern-a', T0)
    expect(learner.isSuppressed('pattern-a', new Date(T0.getTime() + 999))).toBe(true)
    expect(learner.isSuppressed('pattern-a', new Date(T0.getTime() + 1_000))).toBe(false)
  })

  it('prunes only the expired records and reports how many went', () => {
    const learner = new DismissalLearner()
    learner.record('old', T0)
    learner.record('fresh', atDays(6))
    expect(learner.prune(atDays(7))).toBe(1)
    expect(learner.recordFor('old')).toBeNull()
    expect(learner.isSuppressed('fresh', atDays(7))).toBe(true)
    expect(learner.prune(atDays(7))).toBe(0)
  })

  it('hands out copies, so caller mutation cannot corrupt its state', () => {
    const learner = new DismissalLearner()
    const handed = learner.record('pattern-a', T0)
    handed.count = 99
    const fetched = learner.recordFor('pattern-a')
    expect(fetched?.count).toBe(1)
    if (fetched) fetched.count = 42
    expect(learner.recordFor('pattern-a')?.count).toBe(1)
  })
})

describe('decideWake autonomyTier opt-in', () => {
  const wakingState: WatchWakeState = { ...baseState, dailyBrief: false }
  const pending = { count: 1, urgent: false, lastDay: 1 }
  const plainWake = {
    wake: true,
    reason: 'events',
    utcDay: '2026-12-11',
    localDay: '2026-12-11',
    wakesOnDay: 1,
    budgetReached: false
  }

  it('carries no tier unless the caller opts in, keeping the old shape', () => {
    expect(decideWake({ nowMs: T10, state: wakingState, pending })).toEqual(plainWake)
    expect(
      decideWake({ nowMs: T10, state: wakingState, pending, confidence: 0.9, risk: 'low' })
    ).toEqual(plainWake)
    expect(
      decideWake({
        nowMs: T10,
        state: wakingState,
        pending,
        includeTier: false,
        confidence: 0.9,
        risk: 'low'
      })
    ).toEqual(plainWake)
  })

  it('attaches the tier to waking decisions when opted in with confidence and risk', () => {
    const silent = decideWake({
      nowMs: T10,
      state: wakingState,
      pending,
      includeTier: true,
      confidence: 0.9,
      risk: 'low'
    })
    expect(silent.wake ? silent.autonomyTier : undefined).toBe('silent')

    const escalate = decideWake({
      nowMs: T10,
      state: wakingState,
      pending,
      includeTier: true,
      confidence: 0.4,
      risk: 'low'
    })
    expect(escalate.wake ? escalate.autonomyTier : undefined).toBe('escalate')

    const notify = decideWake({
      nowMs: T10,
      state: wakingState,
      pending,
      includeTier: true,
      confidence: 0.6,
      risk: 'medium'
    })
    expect(notify.wake ? notify.autonomyTier : undefined).toBe('notify')
  })

  it('attaches nothing when includeTier is set without confidence and risk', () => {
    expect(decideWake({ nowMs: T10, state: wakingState, pending, includeTier: true })).toEqual(plainWake)
  })

  it('never attaches a tier to a non-waking decision', () => {
    expect(
      decideWake({
        nowMs: T10,
        state: { ...wakingState, enabled: false },
        pending,
        includeTier: true,
        confidence: 0.9,
        risk: 'low'
      })
    ).toEqual({ wake: false, reason: 'off' })
  })
})

describe('decideWake briefHour and severity (mode posture)', () => {
  /** 2026-12-11T08:30:00Z: before the 09:00 default, after an 08:00 posture.
   *  count 0 so only the brief path can wake (events need a pending count). */
  const T0830 = Date.parse('2026-12-11T08:30:00.000Z')
  const briefPending = { count: 0, urgent: false, lastDay: 2 }

  it('the brief is not due before the default hour, and is due at an earlier mode hour', () => {
    expect(decideWake({ nowMs: T0830, state: baseState, pending: briefPending }).wake).toBe(false)
    const early = decideWake({ nowMs: T0830, state: baseState, pending: briefPending, briefHour: 8 })
    expect(early.wake && early.reason).toBe('brief')
  })

  it('a malformed brief hour falls back to the 09:00 default instead of redefining the brief', () => {
    expect(decideWake({ nowMs: T0830, state: baseState, pending: briefPending, briefHour: 24 }).wake).toBe(false)
    expect(decideWake({ nowMs: T0830, state: baseState, pending: briefPending, briefHour: 8.5 }).wake).toBe(false)
    expect(decideWake({ nowMs: T10, state: baseState, pending: briefPending, briefHour: -3 }).wake).toBe(true)
  })

  it('severityForWake routes critical / warning / info in order', () => {
    expect(severityForWake({ reason: 'events', urgent: true, score: 10 })).toBe('critical')
    expect(severityForWake({ reason: 'events', risk: 'high', score: 10 })).toBe('critical')
    expect(severityForWake({ reason: 'events', score: 95, digestBelowScore: 40 })).toBe('critical')
    expect(severityForWake({ reason: 'brief', score: 10 })).toBe('warning')
    expect(severityForWake({ reason: 'events', score: 40, digestBelowScore: 40 })).toBe('warning')
    expect(severityForWake({ reason: 'events', score: 39, digestBelowScore: 40 })).toBe('info')
    expect(severityForWake({ reason: 'events' })).toBe('info')
  })

  it('attaches severity only on opt-in, and never to a non-waking decision', () => {
    const pending = { count: 1, urgent: true, lastDay: 1 }
    const plain = decideWake({ nowMs: T10, state: baseState, pending })
    expect(plain.wake && 'severity' in plain).toBe(false)
    const loud = decideWake({ nowMs: T10, state: baseState, pending, includeSeverity: true })
    expect(loud.wake && loud.severity).toBe('critical')
    expect(
      decideWake({
        nowMs: T10,
        state: { ...baseState, enabled: false },
        pending,
        includeSeverity: true
      })
    ).toEqual({ wake: false, reason: 'off' })
  })
})
