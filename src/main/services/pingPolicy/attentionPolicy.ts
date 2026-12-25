/**
 * The derived attention policy: quiet hours, per-kind rates and backoff,
 * computed from what the ping policy has learned.
 *
 * This module is pure: same state + same clock => same policy, byte for byte.
 * Every number carries a reason string, so a settings surface can explain a
 * limit instead of just showing it. The bounds are deliberate ceilings, not
 * suggestions: the learner may narrow attention, never widen it past
 * {@link POLICY_MAX_PER_HOUR} / {@link POLICY_MAX_PER_DAY} or bury the day in
 * quiet hours past {@link QUIET_MAX_HOURS_TOTAL}.
 *
 * The proactive loop consumes this view next to its own quiet hours and
 * interruption budget (the human's explicit settings always outrank a
 * learned recommendation).
 */
import { PING_KINDS, type PingKind, type PingPolicyState } from './types'

/* ── Bounds (the "bounded" in bounded policy) ─────────────────────────── */

/** Never more than this many pings in one hour, whatever was learned. */
export const POLICY_MAX_PER_HOUR = 4
/** Never more than this many pings in one day, whatever was learned. */
export const POLICY_MAX_PER_DAY = 30
/** Quiet hours can never cover more than this much of a day. */
export const QUIET_MAX_HOURS_TOTAL = 10
/** One quiet window is at most this long. */
export const QUIET_MAX_WINDOW_HOURS = 8
/** A quiet hour needs at least this much evidence. */
export const QUIET_MIN_PINGS = 3
/** ...and at least this many non-accepted responses, with zero accepts. */
export const QUIET_MIN_NOT_ACCEPTED = 3
/**
 * Quiet evidence expires: an hour with no response for this long stops being
 * quiet. Without expiry a learned quiet hour could never gather new evidence
 * (it suppresses the very pings that would teach it otherwise) - a one-way
 * ratchet. After expiry the hour is pingable again and re-learns if ignored.
 */
export const QUIET_EVIDENCE_TTL_MS = 30 * 24 * 60 * 60 * 1000

/** Exponential backoff: base delay per level, the level cap and the delay cap. */
export const BACKOFF_BASE_MS = 5 * 60_000
export const BACKOFF_MAX_LEVEL = 5
export const BACKOFF_MAX_MS = 6 * 3_600_000

/** Per-kind daily rate the learner scales (before bounds). */
const BASE_KIND_PER_DAY: Readonly<Record<PingKind, number>> = {
  approval: 20,
  initiative: 8,
  nudge: 6,
  mention: 12,
  routine: 6,
  budget: 4
}
/** Rate for a kind with no base entry (a future kind is reminded, not spammed). */
const DEFAULT_KIND_PER_DAY = 6

/** A backoff level's delay in ms (bounded). */
export function backoffMsForLevel(level: number): number {
  if (!Number.isFinite(level) || level <= 0) return 0
  const bounded = Math.min(BACKOFF_MAX_LEVEL, Math.floor(level))
  return Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * 2 ** (bounded - 1))
}

/* ── Policy shapes ────────────────────────────────────────────────────── */

/** One learned quiet window (UTC hours, end exclusive, may wrap midnight). */
export interface QuietWindow {
  readonly startHourUtc: number
  readonly endHourUtc: number
  /** Hours covered (1..QUIET_MAX_WINDOW_HOURS). */
  readonly hours: number
  readonly pings: number
  readonly accepted: number
  readonly ignored: number
  readonly dismissed: number
  readonly snoozed: number
  readonly reason: string
}

/** One kind's learned rate and backoff. */
export interface KindRate {
  readonly kind: PingKind
  readonly perHour: number
  readonly perDay: number
  /** Delay owed after the last non-accepted response (0 when clear). */
  readonly backoffMs: number
  readonly backoffLevel: number
  readonly reason: string
}

/** The whole derived policy. */
export interface AttentionPolicy {
  readonly quietHours: ReadonlyArray<QuietWindow>
  readonly kindRates: Readonly<Record<string, KindRate>>
  /** Aggregate ceiling the loop may apply. */
  readonly maxPerHour: number
  readonly maxPerDay: number
  readonly generatedAt: number
  readonly reasons: ReadonlyArray<string>
}

/* ── Quiet hours ──────────────────────────────────────────────────────── */

function hourStatsAt(state: PingPolicyState, hour: number): {
  pings: number
  accepted: number
  ignored: number
  dismissed: number
  snoozed: number
  lastAt: number
} {
  const row = state.hourStats[String(hour)]
  return {
    pings: row?.pings ?? 0,
    accepted: row?.accepted ?? 0,
    ignored: row?.ignored ?? 0,
    dismissed: row?.dismissed ?? 0,
    snoozed: row?.snoozed ?? 0,
    lastAt: row?.lastAt ?? 0
  }
}

/** One hour is a quiet candidate when it was busy, never welcome, and fresh. */
function isQuietCandidate(state: PingPolicyState, hour: number, now: number): boolean {
  const row = hourStatsAt(state, hour)
  if (row.lastAt > 0 && now - row.lastAt > QUIET_EVIDENCE_TTL_MS) return false
  return (
    row.pings >= QUIET_MIN_PINGS &&
    row.accepted === 0 &&
    row.ignored + row.dismissed + row.snoozed >= QUIET_MIN_NOT_ACCEPTED
  )
}

function windowEvidence(
  state: PingPolicyState,
  startHour: number,
  hours: number
): { pings: number; accepted: number; ignored: number; dismissed: number; snoozed: number } {
  const sum = { pings: 0, accepted: 0, ignored: 0, dismissed: 0, snoozed: 0 }
  for (let offset = 0; offset < hours; offset += 1) {
    const row = hourStatsAt(state, (startHour + offset) % 24)
    sum.pings += row.pings
    sum.accepted += row.accepted
    sum.ignored += row.ignored
    sum.dismissed += row.dismissed
    sum.snoozed += row.snoozed
  }
  return sum
}

function deriveQuietHours(state: PingPolicyState, now: number): QuietWindow[] {
  const candidates = Array.from({ length: 24 }, (_, hour) => isQuietCandidate(state, hour, now))
  if (!candidates.some(Boolean)) return []
  // Anchor scanning on a non-candidate hour so a run wrapping midnight is one
  // run, not two half-runs at the edges.
  let anchor = candidates.findIndex((value) => !value)
  if (anchor === -1) anchor = 0 // all 24 hours are candidates: bounded below
  const runs: Array<{ start: number; length: number }> = []
  let runStart = -1
  let runLength = 0
  for (let step = 0; step < 24; step += 1) {
    const hour = (anchor + step) % 24
    if (candidates[hour] === true) {
      if (runStart === -1) {
        runStart = hour
        runLength = 0
      }
      runLength += 1
    } else if (runStart !== -1) {
      runs.push({ start: runStart, length: runLength })
      runStart = -1
      runLength = 0
    }
  }
  if (runStart !== -1) runs.push({ start: runStart, length: runLength })
  // Apply the budget in start-hour order so the trimming is deterministic and
  // does not depend on where the scan happened to be anchored.
  runs.sort((a, b) => a.start - b.start)
  const windows: QuietWindow[] = []
  let remaining = QUIET_MAX_HOURS_TOTAL
  for (const run of runs) {
    const hours = Math.min(run.length, QUIET_MAX_WINDOW_HOURS, remaining)
    if (hours <= 0) break
    remaining -= hours
    const evidence = windowEvidence(state, run.start, hours)
    const end = (run.start + hours) % 24
    windows.push({
      startHourUtc: run.start,
      endHourUtc: end,
      hours,
      ...evidence,
      reason: `quiet ${padHour(run.start)}-${padHour(end)} UTC: ${evidence.pings} ping(s), 0 accepted, ${
        evidence.ignored + evidence.dismissed + evidence.snoozed
      } not accepted`
    })
  }
  return windows.sort((a, b) => a.startHourUtc - b.startHourUtc)
}

function padHour(hour: number): string {
  return `${String(hour).padStart(2, '0')}:00`
}

/** True when `hour` falls inside the window (end exclusive, wrap-aware). */
export function inQuietWindow(window: QuietWindow, hour: number): boolean {
  const normalized = ((Math.trunc(hour) % 24) + 24) % 24
  if (normalized === window.startHourUtc) return true
  const offset = (normalized - window.startHourUtc + 24) % 24
  return offset < window.hours
}

/** The quiet window covering `hour`, when any. */
export function quietWindowAt(policy: AttentionPolicy, hour: number): QuietWindow | undefined {
  return policy.quietHours.find((window) => inQuietWindow(window, hour))
}

/* ── Per-kind rates ──────────────────────────────────────────────────── */

function deriveKindRate(state: PingPolicyState, kind: PingKind): KindRate {
  const stats = state.kindStats[kind]
  const accepted = stats?.accepted ?? 0
  const ignored = stats?.ignored ?? 0
  const dismissed = stats?.dismissed ?? 0
  const snoozed = stats?.snoozed ?? 0
  const responses = accepted + ignored + dismissed + snoozed
  const base = BASE_KIND_PER_DAY[kind] ?? DEFAULT_KIND_PER_DAY
  // Fewer than three responses is not evidence: the base rate stands. Past
  // that, the acceptance ratio scales 0.5x..1.5x - a kind people act on is
  // allowed more, a kind people swat away is allowed less.
  const multiplier = responses < 3 ? 1 : Math.min(1.5, Math.max(0.5, 0.5 + accepted / responses))
  const perDay = Math.min(POLICY_MAX_PER_DAY, Math.max(1, Math.round(base * multiplier)))
  const perHour = Math.max(1, Math.min(POLICY_MAX_PER_HOUR, Math.ceil(perDay / 8)))
  const backoffLevel = Math.min(BACKOFF_MAX_LEVEL, stats?.consecutiveNotAccepted ?? 0)
  const backoffMs = backoffMsForLevel(backoffLevel)
  const ratio = responses === 0 ? 'no responses yet' : `${accepted}/${responses} accepted`
  return {
    kind,
    perHour,
    perDay,
    backoffMs,
    backoffLevel,
    reason: `${kind}: ${ratio}, base ${base}/day -> ${perDay}/day (${perHour}/hour)${
      backoffMs > 0 ? `, backoff ${Math.round(backoffMs / 60_000)}m after ${backoffLevel} unanswered` : ''
    }`
  }
}

/* ── The derivation ──────────────────────────────────────────────────── */

/**
 * Derive the whole attention policy. Pure and total: a fresh state yields the
 * base rates, no quiet hours and no backoff - the honest cold start.
 */
export function deriveAttentionPolicy(state: PingPolicyState, now: number): AttentionPolicy {
  const quietHours = deriveQuietHours(state, now)
  const kindRates: Record<string, KindRate> = {}
  for (const kind of PING_KINDS) kindRates[kind] = deriveKindRate(state, kind)
  const reasons: string[] = []
  reasons.push(
    quietHours.length === 0
      ? 'quiet hours: none learned (needs repeated unanswered pings in one UTC hour)'
      : `quiet hours: ${quietHours.map((window) => window.reason).join('; ')}`
  )
  reasons.push(`aggregate ceiling: ${POLICY_MAX_PER_HOUR}/hour, ${POLICY_MAX_PER_DAY}/day (hard bounds)`)
  for (const kind of PING_KINDS) reasons.push((kindRates[kind] as KindRate).reason)
  return {
    quietHours,
    kindRates,
    maxPerHour: POLICY_MAX_PER_HOUR,
    maxPerDay: POLICY_MAX_PER_DAY,
    generatedAt: now,
    reasons
  }
}
