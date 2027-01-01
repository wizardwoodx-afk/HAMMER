/**
 * The user-model layer: what the app has come to understand about the person it
 * works with. This is deliberately separate from self-evolution, which is the
 * agent improving its own procedures. One is a picture of the user; the other is
 * a picture of the agent. They must never be stored or surfaced as one thing.
 *
 * Every observation is evidence-backed and revocable. The app never claims to
 * know something it only guessed at, and the person can see and delete any of it.
 */
export type AttendantCategory = 'role' | 'domain' | 'habit' | 'preference' | 'decision' | 'goal'

export const ATTENDANT_CATEGORIES: readonly AttendantCategory[] = [
  'role',
  'domain',
  'habit',
  'preference',
  'decision',
  'goal'
]

export interface AttendantObservation {
  id: string
  category: AttendantCategory
  /** One sentence, in the app's own words, safe to show the person. */
  claim: string
  /** Task or message ids this was inferred from. Empty is not allowed. */
  evidence: string[]
  /** 0..1. Low-confidence claims stay out of the prompt. */
  confidence: number
  /** How many times the pattern repeated before this was written. */
  sightings: number
  firstSeenAt: string
  lastSeenAt: string
  /** The person said this is wrong, or said it themselves. */
  source: 'inferred' | 'stated' | 'corrected'
  supersededById?: string
}

export interface AttendantProfile {
  version: 1
  /** The opening question the person answered, if any. */
  purpose?: string
  observations: AttendantObservation[]
  /** Minimum sightings before an inferred claim may enter the prompt. */
  rules: AttendantRules
  /** The off switch. Absent means on; when false nothing is recorded automatically. */
  recordingEnabled?: boolean
  updatedAt: string
}

export interface AttendantRules {
  /** Repeated this many times before the app believes it. */
  minSightings: number
  /** Below this confidence a claim is kept but never used. */
  minConfidence: number
  /** An observation untouched for this many days is dropped. */
  staleAfterDays: number
  /** Never write these categories from inference alone. */
  statedOnly: AttendantCategory[]
}

export const DEFAULT_ATTENDANT_RULES: AttendantRules = {
  minSightings: 3,
  minConfidence: 0.55,
  staleAfterDays: 90,
  statedOnly: ['role', 'goal']
}

export const ATTENDANT_MIN_OBSERVATIONS = 250

export function attendantUsable(observation: AttendantObservation, rules: AttendantRules): boolean {
  if (observation.source === 'inferred') {
    return observation.sightings >= rules.minSightings && observation.confidence >= rules.minConfidence
  }
  return true
}

export const DAY_MS = 86_400_000

export function isStale(observation: AttendantObservation, rules: AttendantRules, nowMs: number): boolean {
  return nowMs - Date.parse(observation.lastSeenAt) > rules.staleAfterDays * DAY_MS
}

/** The one staleness rule the surface and the store both use: an entry past
 *  `staleAfterDays` is marked, never silently dropped. Superseded rows carry
 *  their own marker instead. */
export function attendantMarkedStale(observation: AttendantObservation, rules: AttendantRules, nowMs: number): boolean {
  return !observation.supersededById && isStale(observation, rules, nowMs)
}

export type AttendantCorrectOutcome =
  | { action: 'corrected'; observation: AttendantObservation }
  | { action: 'rejected'; reason: string }
