/**
 * Interruption budget and quiet hours.
 *
 * Horvitz's rule (see PROACTIVE_PRINCIPLES.md §3): the value of speaking must
 * beat the cost of the interruption, and attention is a channel with a daily
 * allowance. Everything here is a pure function of `(state, clock)` so the
 * counters survive restarts, roll over at local midnight, and can be tested
 * with a fake clock without ever calling `Date`.
 *
 * The durable proposal inbox is NOT budget-gated — it is always complete. Only
 * the *active* surface (the toast) spends the budget.
 */
import type { EngineState, ProactiveLevel, QuietHours } from './types'

/** Surfaces per day the person may be actively interrupted with. */
export const LEVEL_SURFACE_BUDGET: Record<ProactiveLevel, number> = {
  off: 0,
  balanced: 3,
  high: 8
}

/** LLM gate calls per day and per cycle — the token budget of the engine. */
export const LLM_CALLS_PER_DAY = 40
export const LLM_CALLS_PER_CYCLE = 6

export function dayKeyOf(nowMs: number, timezone: 'local' = 'local'): string {
  const date = new Date(nowMs)
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  void timezone
  return `${year}-${month}-${day}`
}

/** Roll the day windows before anything reads or spends them. */
export function ensureDay(state: EngineState, nowMs: number): void {
  const key = dayKeyOf(nowMs)
  if (state.dayKey !== key) {
    state.dayKey = key
    state.spentDay = 0
  }
  if (state.llmCallsDayKey !== key) {
    state.llmCallsDayKey = key
    state.llmCallsDay = 0
  }
}

/** Quiet hours with wrap-around: 22 → 7 is quiet at 23:00 and at 06:00, loud at
 *  12:00. `start === end` (or null) is "no quiet window", never "silence all
 *  day" — an all-day mute is what `off` is for. */
export function inQuietHours(nowMs: number, quiet: QuietHours | null): boolean {
  if (!quiet || quiet.start === quiet.end) return false
  const hour = new Date(nowMs).getHours()
  if (quiet.start < quiet.end) return hour >= quiet.start && hour < quiet.end
  return hour >= quiet.start || hour < quiet.end
}

/**
 * The day's active-interruption allowance, in precedence order:
 *   1. the person's own explicit budget (`budgetPerDay`) — always wins;
 *   2. the active mode's surface budget (the posture default when the person
 *      has set nothing — a small, start-quiet allowance);
 *   3. the level preset.
 * A malformed mode budget (non-finite, negative) is ignored, never guessed.
 */
export function surfaceBudget(state: EngineState, modeBudget?: number): number {
  if (state.budgetPerDay != null) return state.budgetPerDay
  if (modeBudget !== undefined && Number.isFinite(modeBudget) && modeBudget >= 0) {
    return Math.round(modeBudget)
  }
  return LEVEL_SURFACE_BUDGET[state.level]
}

export type SurfaceDecision = 'surface' | 'queue_quiet' | 'queue_budget'

/** Whether a fresh finding may also actively interrupt, or only land in the
 *  inbox. Queueing is not losing: the proposal is durable either way. */
export function decideSurface(state: EngineState, nowMs: number, modeBudget?: number): SurfaceDecision {
  ensureDay(state, nowMs)
  if (inQuietHours(nowMs, state.quietHours)) return 'queue_quiet'
  if (state.spentDay >= surfaceBudget(state, modeBudget)) return 'queue_budget'
  return 'surface'
}

export function spendSurface(state: EngineState, nowMs: number): void {
  ensureDay(state, nowMs)
  state.spentDay += 1
}

export function canSpendLlmCall(state: EngineState, nowMs: number): boolean {
  ensureDay(state, nowMs)
  return state.llmCallsDay < LLM_CALLS_PER_DAY
}

export function spendLlmCall(state: EngineState, nowMs: number): void {
  ensureDay(state, nowMs)
  state.llmCallsDay += 1
}
