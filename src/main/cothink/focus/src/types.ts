/**
 * Primitives for goal-aware attention: branded goal ids, the focus-weighted
 * goal shape, and the numeric helpers the guardian uses.
 *
 * Failure values use the workspace contracts' Result and error model so a
 * rejected goal looks the same to callers as any other invalid input.
 */

import { errCode, workspaceId, type Result } from "@co-think/contracts";

export type { Result } from "@co-think/contracts";
export { ok, err, errCode, CoWorkError } from "@co-think/contracts";

/** Milliseconds since the UNIX epoch. */
export type EpochMs = number;

/** Branded id for a goal the guardian protects. */
export type FocusGoalId = string & { readonly __brand: "FocusGoalId" };

export const HOUR_MS = 3_600_000;
export const MINUTE_MS = 60_000;
export const DAY_MS = 86_400_000;

/** Five-level priority ladder; a lower number is more urgent. */
export const FocusPriority = {
  Critical: 1,
  High: 2,
  Medium: 3,
  Low: 4,
  Background: 5,
} as const;
export type FocusPriorityValue = (typeof FocusPriority)[keyof typeof FocusPriority];

/** A named checkpoint inside a goal. */
export interface FocusMilestone {
  readonly id: string;
  readonly title: string;
  readonly reached: boolean;
  readonly reachedAt?: EpochMs;
}

/**
 * A long-running objective the guardian allocates attention to. `focusWeight`
 * is the share of daily attention the goal deserves, and `progress` is 0..1.
 */
export interface FocusGoal {
  readonly id: FocusGoalId;
  readonly title: string;
  readonly description?: string;
  readonly createdAt: EpochMs;
  readonly targetDate?: EpochMs;
  readonly progress: number;
  readonly focusWeight: number;
  readonly archived: boolean;
  readonly milestones: readonly FocusMilestone[];
}

export function clamp(value: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, value));
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * clamp(t, 0, 1);
}

export function round(value: number, decimals = 2): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

/** Generate a stable engine-local id with a readable prefix. */
export function makeFocusId(prefix: string): string {
  return workspaceId(prefix);
}

/** Validate a goal before the guardian starts protecting it. */
export function validateFocusGoal(goal: FocusGoal): Result<FocusGoal> {
  if (typeof goal.id !== "string" || goal.id.length === 0 || goal.title.trim().length === 0) {
    return errCode("common/invalid-input", "A goal needs an id and a title.");
  }
  if (!Number.isFinite(goal.focusWeight) || goal.focusWeight < 0 || goal.focusWeight > 1) {
    return errCode("common/invalid-input", "A goal's focus weight must be between 0 and 1.");
  }
  if (!Number.isFinite(goal.progress) || goal.progress < 0 || goal.progress > 1) {
    return errCode("common/invalid-input", "A goal's progress must be between 0 and 1.");
  }
  return { ok: true, value: goal };
}

/** Translate a focus weight into a priority value. */
export function priorityFromWeight(focusWeight: number): FocusPriorityValue {
  if (focusWeight >= 0.66) return FocusPriority.Critical;
  if (focusWeight >= 0.4) return FocusPriority.High;
  if (focusWeight >= 0.2) return FocusPriority.Medium;
  if (focusWeight > 0) return FocusPriority.Low;
  return FocusPriority.Background;
}
