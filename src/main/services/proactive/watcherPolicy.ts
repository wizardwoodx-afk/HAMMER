/**
 * The watcher wake policy: pure rules for WHEN a look may wake, and the
 * daily brief's clock. No I/O, no store — every input is a value the caller
 * read, every output is a decision. The engine and service stay free to
 * change how moments are observed; this file owns only the arithmetic of
 * "now, or not, and why".
 *
 * Rule order (first match decides):
 *   1. off            — the level is off; never wake.
 *   2. budget         — the day's wake budget is spent; nothing wakes.
 *   3. urgent         — an urgent event is pending (something waiting on a
 *                       person too long): wake at once, debounce be damned,
 *                       and the only thing allowed to break quiet hours.
 *   4. quiet hours    — inside the configured local quiet window, event and
 *                       brief wakes are deferred (the brief simply fires
 *                       after the window ends, since it is still unsent).
 *   5. brief          — the daily brief is due (on, at/after the mode's
 *                       brief hour — 09:00 by default — in the configured
 *                       zone, not yet sent today, and something happened
 *                       in the last 24 h): wake.
 *   6. digest deferral — an events wake whose best score sits below the
 *                       caller's digest line is batched into the brief
 *                       instead of interrupting now.
 *   7. events         — new events exist and the debounce window has passed.
 *
 * Attention posture (per-mode, see shared/modes.ts): the wake budget and
 * quiet window come from the active mode's capabilities. As the day's
 * wakes approach the budget, the events debounce widens (×2 at 75%, ×4 at
 * 90%): the more the person has already been interrupted today, the
 * stronger the reason to interrupt again must be.
 *
 * Two budgets live side by side on purpose: this one caps LOOKS (wakes of
 * the watcher, bounded here), while the surface budget in budget.ts caps
 * INTERRUPTIONS (toasts). A quiet look costs the person nothing.
 *
 * Beside the wake rules sit three more pure helpers in the same spirit
 * (observe → reason → bound → initiate → track): `scoreSignal` ranks a
 * signal 0..100, `autonomyTierFor` maps confidence+risk onto a
 * silent/notify/escalate dial, and `DismissalLearner` turns repeated
 * dismissals into a cooldown during which a pattern stays suppressed.
 * None of them wakes anything on its own; the engine/service decide what
 * to do with them.
 */

/** At most this many wakes per UTC day: a runaway feed stops here. */
export const WATCH_DAILY_WAKES = 24
/** The daily brief's local hour (in the configured brief zone). */
export const WATCH_BRIEF_HOUR = 9
/** Default quiet between event-driven wakes (urgent events bypass it). */
export const WATCH_DEBOUNCE_MS = 10 * 60_000
/** How long a thing may wait on a person before it counts as overdue. */
export const OVERDUE_AFTER_MS = 2 * 3_600_000

export interface WatchWakeState {
  enabled: boolean
  dailyBrief: boolean
  briefTimezone: string
  lastWakeAt: number | null
  /** UTC day (`YYYY-MM-DD`) of `wakesOnDay`. */
  wakeDay: string | null
  wakesOnDay: number
  /** Local day of the last brief. */
  lastBriefOn: string | null
}

export interface WakePending {
  count: number
  urgent: boolean
  /** Events in the last 24 h, cursor or not: a brief on a quiet day is skipped. */
  lastDay: number
}

export type WakeReason = 'events' | 'urgent' | 'brief'

export type WakeDecision =
  | {
      wake: true
      reason: WakeReason
      utcDay: string
      localDay: string
      wakesOnDay: number
      budgetReached: boolean
      /** Present only when the caller opted in via `includeTier` (see decideWake). */
      autonomyTier?: AutonomyTier
      /** Present only when the caller opted in via `includeSeverity` (see decideWake). */
      severity?: WakeSeverity
    }
  | {
      wake: false
      reason: 'off' | 'nothing_new' | 'debounce' | 'budget' | 'quiet_hours' | 'deferred_to_digest'
    }

/**
 * A local quiet window in the brief's time zone; may wrap past midnight.
 * Same {start,end} shape as the engine's persisted quiet hours
 * (proactive/types.ts) so a mode posture and a person's own setting are
 * the same value, not two dialects of one idea.
 */
export interface QuietHours {
  start: number
  end: number
}

/** At/after this share of the daily budget, the events debounce doubles. */
export const ATTENTION_PRESSURE_DEBOUNCE_AT = 0.75
/** At/after this share, it quadruples. */
export const ATTENTION_PRESSURE_DEBOUNCE_HARD_AT = 0.9

/**
 * True when `atMs` falls inside the local quiet window [start, end) in
 * `timeZone`. A window with start > end wraps past midnight (22 → 7
 * covers 22:00–06:59). start === end is an empty window: never quiet.
 * NaN reads as "not quiet" rather than guessing.
 */
export function isQuietHours(atMs: number, timeZone: string, quiet: QuietHours): boolean {
  const { start, end } = quiet
  if (!Number.isFinite(start) || !Number.isFinite(end)) return false
  if (start === end) return false
  const { hour } = localDayAndHour(atMs, timeZone)
  return start < end ? hour >= start && hour < end : hour >= start || hour < end
}

/** `YYYY-MM-DD` and the hour of `at` in `timeZone`; UTC when the zone is unknown. */
export function localDayAndHour(atMs: number, timeZone: string): { day: string; hour: number } {
  let parts: Intl.DateTimeFormatPart[]
  try {
    parts = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      hourCycle: 'h23'
    }).formatToParts(new Date(atMs))
  } catch {
    parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'UTC',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      hourCycle: 'h23'
    }).formatToParts(new Date(atMs))
  }
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '00'
  return { day: `${get('year')}-${get('month')}-${get('day')}`, hour: Number(get('hour')) % 24 }
}

/** True when `timeZone` is an IANA zone this runtime knows. */
export function isTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone })
    return true
  } catch {
    return false
  }
}

/** The runtime's own zone, for defaults. */
export function localTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
  } catch {
    return 'UTC'
  }
}

/* ── Signal scoring, autonomy tiers, dismissal learning ────────────────────
 * Pure and deterministic like the wake rules above: no I/O, and every clock
 * can be injected, so the engine can be tested against fixed times. */

/** How far a signal may act on its own, from quietest to loudest. */
export type AutonomyTier = 'silent' | 'notify' | 'escalate'

/** The risk of letting a signal proceed without a person looking first. */
export type SignalRisk = 'low' | 'medium' | 'high'

/** Below this (clamped) confidence a signal always escalates. */
export const AUTONOMY_ESCALATE_BELOW_CONFIDENCE = 0.5
/** At or above this (clamped) confidence — with low risk — a signal is silent. */
export const AUTONOMY_SILENT_AT_CONFIDENCE = 0.8
/** How long a dismissed pattern stays suppressed by default: seven days. */
export const DISMISSAL_COOLDOWN_MS = 7 * 24 * 3_600_000

/** How loud a wake is allowed to be, from digest-quiet to full interrupt. */
export type WakeSeverity = 'critical' | 'warning' | 'info'

/**
 * The severity routing for one wake, in the order the checks run:
 *   1. critical — urgent pending, high risk, or a best score at/above 90:
 *      the one class allowed to interrupt at once, quiet hours included.
 *   2. warning  — the daily brief, or a score at/above the caller's digest
 *      line: prompt and visible, but never disguised as an emergency.
 *   3. info     — everything else: batch into the digest/inbox; it earns a
 *      look, not an interruption.
 * Pure and deterministic like the rest of this file; `decideWake` attaches
 * it only on explicit opt-in (`includeSeverity`), exactly like the tier.
 */
export function severityForWake(input: {
  reason: WakeReason
  urgent?: boolean
  score?: number
  digestBelowScore?: number
  risk?: SignalRisk
}): WakeSeverity {
  if (input.urgent || input.risk === 'high') return 'critical'
  if (input.score !== undefined && Number.isFinite(input.score) && input.score >= 90) return 'critical'
  if (input.reason === 'brief') return 'warning'
  const digestLine = input.digestBelowScore
  if (
    input.score !== undefined &&
    Number.isFinite(input.score) &&
    digestLine !== undefined &&
    Number.isFinite(digestLine) &&
    input.score >= digestLine
  ) {
    return 'warning'
  }
  return 'info'
}

/** Clamp to 0..1. NaN reads as 0 — no evidence is the least confidence there is. */
function clamp01(value: number): number {
  if (Number.isNaN(value)) return 0
  return Math.min(1, Math.max(0, value))
}

/**
 * The autonomy dial for one signal. Thresholds, in order:
 *   1. escalate — risk is 'high', or clamped confidence is below 0.5:
 *      a person should see this before anything acts on it.
 *   2. silent   — clamped confidence is at least 0.8 and risk is 'low':
 *      confident enough, and nothing much at stake, to not interrupt.
 *   3. notify   — everything else: worth surfacing, not worth escalating.
 * Confidence is clamped to 0..1 first (NaN counts as 0). `value` is accepted
 * for symmetry with `scoreSignal` but deliberately does not move the tier:
 * how much a signal is worth is the score's job; this dial is only about
 * how sure we are and what a mistake would cost.
 */
export function autonomyTierFor(input: {
  confidence: number
  risk: 'low' | 'medium' | 'high'
  value?: number
}): AutonomyTier {
  const confidence = clamp01(input.confidence)
  if (input.risk === 'high' || confidence < AUTONOMY_ESCALATE_BELOW_CONFIDENCE) return 'escalate'
  if (confidence >= AUTONOMY_SILENT_AT_CONFIDENCE && input.risk === 'low') return 'silent'
  return 'notify'
}

/**
 * A 0..100 score for one signal, deterministic by construction:
 *   score = clamp01(confidence) * 70
 *         + valueContribution            (0..30)
 *         + (urgent ? 20 : 0)
 * capped at 100.
 * `value` is a normalised 0..1 worth (the same scale as confidence): its
 * contribution is clamp01(value) * 30, so out-of-range values clamp rather
 * than run away. When `value` is omitted (or NaN) the contribution is the
 * 15-point midpoint of 0..30 — unknown worth is neither rewarded nor
 * punished. Confidence is clamped 0..1 as well (NaN counts as 0).
 */
export function scoreSignal(input: { confidence: number; value?: number; urgent?: boolean }): number {
  const valueContribution =
    input.value === undefined || Number.isNaN(input.value) ? 15 : clamp01(input.value) * 30
  const raw = clamp01(input.confidence) * 70 + valueContribution + (input.urgent ? 20 : 0)
  return Math.min(100, Math.max(0, raw))
}

/** One pattern's dismissal state, as handed back to (and persisted by) the caller. */
export interface DismissalRecord {
  patternKey: string
  /** ISO timestamp of the latest dismissal. */
  dismissedAt: string
  /** How many times this pattern has been dismissed. */
  count: number
}

/** The injected clock, or the wall clock (when no valid date was injected). */
function dismissalTimeMs(at?: Date): number {
  const ms = at?.getTime()
  return typeof ms === 'number' && Number.isFinite(ms) ? ms : Date.now()
}

/**
 * Dismissal learning, in memory only: the caller (the service) owns any
 * persistence of the records this hands back. A pattern is suppressed
 * while `now < dismissedAt + cooldownMs` (default cooldown seven days;
 * at exactly the expiry instant it is no longer suppressed). Re-dismissing
 * a pattern increments its count and extends the suppression from the
 * latest dismissal time. Records are handed out as copies, so a caller
 * mutating one cannot corrupt the learner. `patternKey` is matched
 * exactly — normalising a fingerprint is the caller's job.
 */
export class DismissalLearner {
  private readonly cooldownMs: number
  private readonly records = new Map<string, DismissalRecord>()

  constructor(opts?: { cooldownMs?: number }) {
    const requested = opts?.cooldownMs
    this.cooldownMs =
      typeof requested === 'number' && Number.isFinite(requested) && requested >= 0
        ? requested
        : DISMISSAL_COOLDOWN_MS
  }

  /** Note a dismissal of `patternKey` at `at` (default: now). Returns the updated record. */
  record(patternKey: string, at?: Date): DismissalRecord {
    const atMs = dismissalTimeMs(at)
    const existing = this.records.get(patternKey)
    const dismissedMs = existing ? Math.max(Date.parse(existing.dismissedAt), atMs) : atMs
    const record: DismissalRecord = {
      patternKey,
      dismissedAt: new Date(dismissedMs).toISOString(),
      count: (existing?.count ?? 0) + 1
    }
    this.records.set(patternKey, record)
    return { ...record }
  }

  /** The record for `patternKey`, or null when it was never dismissed here. */
  recordFor(patternKey: string): DismissalRecord | null {
    const record = this.records.get(patternKey)
    return record ? { ...record } : null
  }

  /** True while `at` (default: now) is inside the pattern's cooldown window. */
  isSuppressed(patternKey: string, at?: Date): boolean {
    const record = this.records.get(patternKey)
    if (!record) return false
    return dismissalTimeMs(at) < Date.parse(record.dismissedAt) + this.cooldownMs
  }

  /** Drop every record whose cooldown has expired by `at` (default: now). Returns how many were dropped. */
  prune(at?: Date): number {
    const atMs = dismissalTimeMs(at)
    let removed = 0
    for (const [key, record] of this.records) {
      if (atMs >= Date.parse(record.dismissedAt) + this.cooldownMs) {
        this.records.delete(key)
        removed += 1
      }
    }
    return removed
  }
}

/**
 * Wake now, or not, and why — see the rule order in the module header.
 *
 * Opt-in tier: only when the caller passes `includeTier: true` together
 * with `confidence` and `risk` does a waking decision also carry an
 * `autonomyTier` (from `autonomyTierFor`). Without that explicit opt-in
 * the result is exactly what it always was — same fields, same outcomes.
 * `includeTier` without confidence/risk attaches nothing: guessing a tier
 * would be worse than omitting one. Non-waking decisions never carry a tier.
 */
export function decideWake(input: {
  nowMs: number
  state: WatchWakeState
  pending: WakePending
  debounceMs?: number
  budget?: number
  /** Local quiet window; only urgent wakes may break it. Null/absent = no quiet hours. */
  quietHours?: QuietHours | null
  /** Best pending signal score (0..100, see scoreSignal) for digest deferral. */
  score?: number
  /** Opt-in digest line: an events wake scoring below it waits for the brief. */
  digestBelowScore?: number
  /** Local hour the brief becomes due; an integer 0-23 from the mode posture.
   *  Absent or invalid reads as the module default (09:00) — the brief is
   *  never redefined by a malformed posture value. */
  briefHour?: number
  includeTier?: boolean
  /** Opt-in: attach `severityForWake` to a waking decision. */
  includeSeverity?: boolean
  confidence?: number
  risk?: SignalRisk
  value?: number
}): WakeDecision {
  const { nowMs, state, pending } = input
  const budget = input.budget ?? WATCH_DAILY_WAKES
  const baseDebounceMs = input.debounceMs ?? WATCH_DEBOUNCE_MS
  if (!state.enabled) return { wake: false, reason: 'off' }
  const utcDay = new Date(nowMs).toISOString().slice(0, 10)
  const wakesToday = state.wakeDay === utcDay ? state.wakesOnDay : 0
  const local = localDayAndHour(nowMs, state.briefTimezone)
  const briefHour =
    input.briefHour !== undefined &&
    Number.isFinite(input.briefHour) &&
    Math.trunc(input.briefHour) === input.briefHour &&
    input.briefHour >= 0 &&
    input.briefHour <= 23
      ? input.briefHour
      : WATCH_BRIEF_HOUR
  const briefDue =
    state.dailyBrief && local.hour >= briefHour && state.lastBriefOn !== local.day && pending.lastDay > 0
  const urgent = pending.urgent && pending.count > 0
  // Attention pressure: the closer the day's wakes are to the budget, the
  // longer the events path must wait between wakes. Urgent bypasses this
  // exactly as it bypasses the base debounce.
  const pressureShare = budget > 0 ? wakesToday / budget : 0
  const debounceMs =
    baseDebounceMs *
    (pressureShare >= ATTENTION_PRESSURE_DEBOUNCE_HARD_AT
      ? 4
      : pressureShare >= ATTENTION_PRESSURE_DEBOUNCE_AT
        ? 2
        : 1)
  const debounced = state.lastWakeAt !== null && nowMs - state.lastWakeAt < debounceMs
  const quiet =
    !urgent &&
    input.quietHours != null &&
    isQuietHours(nowMs, state.briefTimezone, input.quietHours)
  const wouldWake = urgent || briefDue || (pending.count > 0 && !debounced)
  const reason: WakeReason | null = quiet
    ? null
    : urgent
      ? 'urgent'
      : briefDue
        ? 'brief'
        : pending.count > 0 && !debounced
          ? 'events'
          : null
  if (!reason) {
    if (quiet && wouldWake) {
      // Budget outranks quiet in the reported reason: a spent day is the
      // more fundamental "nothing more today" either way.
      return { wake: false, reason: wakesToday >= budget ? 'budget' : 'quiet_hours' }
    }
    return { wake: false, reason: pending.count > 0 ? 'debounce' : 'nothing_new' }
  }
  if (wakesToday >= budget) return { wake: false, reason: 'budget' }
  // Digest deferral applies to the events path only: urgent and brief are
  // already above the bar by construction.
  if (
    reason === 'events' &&
    input.digestBelowScore !== undefined &&
    input.score !== undefined &&
    Number.isFinite(input.score) &&
    input.score < input.digestBelowScore
  ) {
    return { wake: false, reason: 'deferred_to_digest' }
  }
  const next = wakesToday + 1
  const autonomyTier =
    input.includeTier === true && input.confidence !== undefined && input.risk !== undefined
      ? autonomyTierFor({ confidence: input.confidence, risk: input.risk, value: input.value })
      : undefined
  const severity =
    input.includeSeverity === true
      ? severityForWake({
          reason,
          urgent,
          score: input.score,
          digestBelowScore: input.digestBelowScore,
          risk: input.risk
        })
      : undefined
  return {
    wake: true,
    reason,
    utcDay,
    localDay: local.day,
    wakesOnDay: next,
    budgetReached: next >= budget,
    ...(autonomyTier !== undefined ? { autonomyTier } : {}),
    ...(severity !== undefined ? { severity } : {})
  }
}
