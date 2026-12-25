/**
 * Feedback learning.
 *
 * The only learning the engine is allowed: each observer carries a trust
 * multiplier that the person's own decisions move. Dismissing costs trust —
 * "wrong" costs the most, "later" barely any — and acting on a finding is a
 * reward. Restoring partially reverses a penalty, because taking back a
 * dismissal should not keep charging for it.
 *
 * Weights are clamped: an observer can go quiet, never to zero, and can gain a
 * modest boost, never to a runaway. This is deliberately not a model-training
 * loop; it is the same bounded-credit rule the attendant store uses for its
 * observations (no evidence, no change).
 */
import { WEIGHT_CEILING, WEIGHT_FLOOR } from './constants'
import type { DismissReason, InsightRecord, ProactiveLevel } from './types'

export type Weights = Record<string, number>

/** How much each dismissal reason costs its observer, as a multiplier. */
export const DISMISS_PENALTY: Record<DismissReason, number> = {
  not_useful: 0.85,
  noisy: 0.75,
  wrong: 0.7,
  later: 0.95
}

/** Acting on a finding is the strongest "this was worth raising" there is. */
export const ACT_REWARD = 1.15
/** Restoring partially reverses the last penalty. */
export const RESTORE_RELIEF = 1.1

function clampWeight(value: number): number {
  if (!Number.isFinite(value)) return 1
  return Math.min(WEIGHT_CEILING, Math.max(WEIGHT_FLOOR, value))
}

export function weightFor(weights: Weights, origin: string): number {
  const value = weights[origin]
  return typeof value === 'number' && Number.isFinite(value) ? clampWeight(value) : 1
}

export function applyDismiss(weights: Weights, origin: string, reason: DismissReason): Weights {
  const penalty = DISMISS_PENALTY[reason] ?? DISMISS_PENALTY.not_useful
  return { ...weights, [origin]: clampWeight(weightFor(weights, origin) * penalty) }
}

export function applyRestore(weights: Weights, origin: string): Weights {
  return { ...weights, [origin]: clampWeight(Math.min(1, weightFor(weights, origin) * RESTORE_RELIEF)) }
}

export function applyAct(weights: Weights, origin: string): Weights {
  return { ...weights, [origin]: clampWeight(weightFor(weights, origin) * ACT_REWARD) }
}

/** Severity alone, before confidence or trust moves it. The floor of the
 *  ladder matters more than its shape: `warning` clears the balanced gate on
 *  its own evidence, `info` mostly needs the `high` level or a proven origin. */
export function baseSeverityScore(severity: InsightRecord['severity']): number {
  return severity === 'warning' ? 0.8 : severity === 'suggestion' ? 0.55 : 0.35
}

/** What each level accepts. `off` accepts nothing — the engine does not run. */
export const LEVEL_THRESHOLDS: Record<ProactiveLevel, { accept: number; confidenceFloor: number }> = {
  off: { accept: Number.POSITIVE_INFINITY, confidenceFloor: 1 },
  balanced: { accept: 0.5, confidenceFloor: 0.45 },
  high: { accept: 0.3, confidenceFloor: 0.2 }
}
