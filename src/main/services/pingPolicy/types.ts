/**
 * Shared vocabulary for the learned ping policy.
 *
 * The closed sets here are the whole input space of the learner: a situation
 * is one (kind, risk band, time band, novelty) tuple, a response is one of
 * four human reactions. Anything outside these sets is a typed refusal -
 * a learner fed unknown labels would "learn" nonsense.
 */

/** The closed ping-kind vocabulary (what the interruption is about). */
export const PING_KINDS = ['approval', 'initiative', 'nudge', 'mention', 'routine', 'budget'] as const
export type PingKind = (typeof PING_KINDS)[number]

/** Risk bands, matching the app's risk vocabulary. */
export const PING_RISK_BANDS = ['routine', 'sensitive', 'critical'] as const
export type PingRiskBand = (typeof PING_RISK_BANDS)[number]

/** Time bands derived from the UTC hour (the caller may pass a local band). */
export const PING_TIME_BANDS = ['deep-night', 'morning', 'workday', 'evening'] as const
export type PingTimeBand = (typeof PING_TIME_BANDS)[number]

/** First sighting of this situation, or a repeat. */
export type PingNovelty = 'first' | 'repeat'

/** One live situation the policy decides on. */
export interface PingSituation {
  readonly kind: PingKind
  readonly riskBand: PingRiskBand
  readonly timeBand: PingTimeBand
  readonly novelty: PingNovelty
}

/** The four human responses the learner records. */
export const PING_RESPONSES = ['accepted', 'ignored', 'dismissed', 'snoozed'] as const
export type PingResponse = (typeof PING_RESPONSES)[number]

/** The mode a decision can carry (matches the proactive surfaces' consent shape). */
export type PingMode = 'auto' | 'ask' | 'off'

/** The hard floor a dismissal places on a cell. `none` = not floored. */
export type PingCellFloor = 'none' | 'ask' | 'off'

/**
 * Map a UTC hour (0..23) to its time band. Bands are UTC because the main
 * process has no timezone service: a local-time surface derives the band
 * itself and passes it in - the policy trusts the caller's band, never a guess.
 */
export function timeBandOfHourUtc(hour: number): PingTimeBand {
  const normalized = ((Math.trunc(hour) % 24) + 24) % 24
  if (normalized <= 5) return 'deep-night'
  if (normalized <= 11) return 'morning'
  if (normalized <= 17) return 'workday'
  return 'evening'
}

/** Everything the learner knows about one situation signature. */
export interface PingCellRecord {
  /** sha256 over the canonical situation tuple - the closed cell key. */
  readonly cellKey: string
  /** The ping kind this situation belongs to (the per-kind rate evidence). */
  readonly kind: PingKind
  /** Live score on the x100 scale (decay is applied at read time). */
  readonly score100: number
  /** Consecutive `accepted` responses (anything else resets it). */
  readonly consecutiveAccepted: number
  readonly accepted: number
  readonly ignored: number
  readonly dismissed: number
  readonly snoozed: number
  readonly floor: PingCellFloor
  /** The mode this cell last decided (drives the direction of a rejection floor). */
  readonly lastDecisionMode: PingMode | 'never'
  /** Reference time for decay: the last RESPONSE, never a mere decision. */
  readonly lastTouchedAt: number
  /** How many times this situation has been decided. */
  readonly decisions: number
  /** Exponential backoff level (snoozes, ignores and dismissals raise it). */
  readonly backoffLevel: number
}

/** Response totals for one ping kind (the per-kind rate evidence). */
export interface PingKindStats {
  readonly pings: number
  readonly accepted: number
  readonly ignored: number
  readonly dismissed: number
  readonly snoozed: number
  /** Consecutive non-accepted responses (drives the kind's backoff). */
  readonly consecutiveNotAccepted: number
  readonly lastResponseAt: number
  /** UTC day key (`YYYY-MM-DD`) of the counters below. */
  readonly dayKey: string
  readonly pingsToday: number
  /** UTC hour key (`YYYY-MM-DD-HH`) of the counter below. */
  readonly hourKey: string
  readonly pingsThisHour: number
}

/** Response totals for one UTC hour of the day (the quiet-hours evidence). */
export interface PingHourStats {
  readonly pings: number
  readonly accepted: number
  readonly ignored: number
  readonly dismissed: number
  readonly snoozed: number
  /** The last response in this hour (quiet evidence expires; see the policy). */
  readonly lastAt: number
}

/** One decision in the bounded explanation ring. */
export interface PingDecisionRecord {
  readonly at: number
  readonly cellKey: string
  readonly kind: PingKind
  readonly mode: PingMode
  readonly confidence: number
  readonly reason: string
}

/** The persisted document. */
export interface PingPolicyState {
  readonly version: 1
  readonly cells: Readonly<Record<string, PingCellRecord>>
  readonly kindStats: Readonly<Record<string, PingKindStats>>
  readonly hourStats: Readonly<Record<string, PingHourStats>>
  readonly decisions: number
  readonly recent: ReadonlyArray<PingDecisionRecord>
}
