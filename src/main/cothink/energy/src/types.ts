/**
 * Primitives for energy-aware planning: the "spoons" accounting model,
 * physiological signal samples, tasks and plans, and the numeric helpers the
 * engine needs.
 *
 * Failure values use the workspace contracts' Result and error model so a
 * rejected signal looks the same to callers as any other invalid input.
 */

import { errCode, type Result } from "@co-think/contracts";

export type { Result } from "@co-think/contracts";
export { ok, err, errCode, CoWorkError } from "@co-think/contracts";

/** Milliseconds since the UNIX epoch. */
export type EpochMs = number;

/** Branded id for a task the energy engine reasons about. */
export type EnergyTaskId = string & { readonly __brand: "EnergyTaskId" };

export const HOUR_MS = 3_600_000;
export const MINUTE_MS = 60_000;
export const DAY_MS = 86_400_000;

/** Cognitive cost measured in spoons: roughly one focused 45-minute block. */
export type Spoons = number;

export const BASELINE_DAILY_SPOONS = 12;
export const MIN_TASK_SPOONS = 1;
export const MAX_TASK_SPOONS = 3;

export const EnergyCognitiveLoad = {
  Heavy: "heavy",
  Medium: "medium",
  Light: "light",
  Passive: "passive",
} as const;
export type EnergyCognitiveLoadValue =
  (typeof EnergyCognitiveLoad)[keyof typeof EnergyCognitiveLoad];

/** Default spoon cost per cognitive load class. */
export const ENERGY_LOAD_SPOON_COST: Readonly<
  Record<EnergyCognitiveLoadValue, Spoons>
> = {
  heavy: 3,
  medium: 2,
  light: 1,
  passive: 0.5,
};

export const EnergySignalSource = {
  Sleep: "sleep",
  HeartRate: "heart_rate",
  Activity: "activity",
  Steps: "steps",
  SelfReport: "self_report",
  Calendar: "calendar",
  ScreenTime: "screen_time",
  Weather: "weather",
  Nutrition: "nutrition",
} as const;
export type EnergySignalSourceValue =
  (typeof EnergySignalSource)[keyof typeof EnergySignalSource];

export const EnergyTaskState = {
  Proposed: "proposed",
  Scheduled: "scheduled",
  Active: "active",
  Blocked: "blocked",
  Done: "done",
  Dropped: "dropped",
  Deferred: "deferred",
} as const;
export type EnergyTaskStateValue =
  (typeof EnergyTaskState)[keyof typeof EnergyTaskState];

/** Priority ladder for reshaping; a lower number is more important. */
export const EnergyPriority = {
  Critical: 1,
  High: 2,
  Medium: 3,
  Low: 4,
  Background: 5,
} as const;
export type EnergyPriorityValue =
  (typeof EnergyPriority)[keyof typeof EnergyPriority];

/** One observed physiological sample. */
export interface EnergySignalSample {
  readonly source: EnergySignalSourceValue;
  readonly confidence: number;
  readonly value: number;
  readonly unit: string;
  readonly observedAt: EpochMs;
}

/** One decomposed step of a task. */
export interface EnergyTaskStep {
  readonly index: number;
  readonly title: string;
  readonly spoonCost: Spoons;
  readonly load: EnergyCognitiveLoadValue;
  readonly done: boolean;
}

/** The smallest unit of executable work. */
export interface EnergyTask {
  readonly id: EnergyTaskId;
  readonly title: string;
  readonly detail?: string;
  readonly goalId?: string;
  readonly state: EnergyTaskStateValue;
  readonly priority: EnergyPriorityValue;
  readonly spoonCost: Spoons;
  readonly load: EnergyCognitiveLoadValue;
  readonly createdAt: EpochMs;
  readonly scheduledFor?: EpochMs;
  readonly deadline?: EpochMs;
  readonly steps?: readonly EnergyTaskStep[];
  readonly tags: readonly string[];
}

/** An ordered, energy-balanced arrangement of tasks. */
export interface EnergyPlan {
  readonly id: string;
  readonly title: string;
  readonly tasks: readonly EnergyTask[];
  readonly totalSpoons: Spoons;
  readonly createdAt: EpochMs;
  readonly horizonStart: EpochMs;
  readonly horizonEnd: EpochMs;
  readonly energyVerdict: EnergyVerdict | null;
}

/** Aggregated energy snapshot for a moment in time. */
export interface EnergySnapshot {
  readonly at: EpochMs;
  readonly availableSpoons: Spoons;
  readonly confidence: number;
  readonly contributors: readonly EnergySignalSourceValue[];
  /** Positive when energy is recovering versus the previous snapshot. */
  readonly trend: number;
  readonly narrative: string;
}

/** A directive to reshape one task to fit energy reality. */
export interface EnergyReshapeDirective {
  readonly taskId: EnergyTaskId;
  readonly action: "shrink" | "split" | "defer" | "swap" | "keep";
  readonly fromSpoons: Spoons;
  readonly toSpoons: Spoons;
  readonly reason: string;
}

/** Verdict attached to a plan after energy analysis. */
export interface EnergyVerdict {
  readonly budget: Spoons;
  readonly planned: Spoons;
  readonly balance: number;
  readonly warnings: readonly string[];
  readonly reshaping: readonly EnergyReshapeDirective[];
  readonly computedAt: EpochMs;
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

export function clampTaskSpoons(spoons: number): Spoons {
  if (!Number.isFinite(spoons)) return MIN_TASK_SPOONS;
  return Math.min(MAX_TASK_SPOONS, Math.max(MIN_TASK_SPOONS, Math.round(spoons)));
}

/** Validate a signal before the engine lets it influence the budget. */
export function validateEnergySignal(
  sample: EnergySignalSample,
): Result<EnergySignalSample> {
  if (!Number.isFinite(sample.value)) {
    return errCode("common/invalid-input", "A signal needs a finite value.");
  }
  if (!Number.isFinite(sample.confidence) || sample.confidence < 0 || sample.confidence > 1) {
    return errCode("common/invalid-input", "A signal's confidence must be between 0 and 1.");
  }
  const sources = Object.values(EnergySignalSource) as readonly string[];
  if (!sources.includes(sample.source) || sample.unit.trim().length === 0) {
    return errCode("common/invalid-input", "A signal needs a known source and a unit.");
  }
  if (!Number.isFinite(sample.observedAt)) {
    return errCode("common/invalid-input", "A signal needs a valid observation time.");
  }
  return { ok: true, value: sample };
}

/** Spoon cost for a load class. */
export function taskSpoonCost(load: EnergyCognitiveLoadValue): Spoons {
  return ENERGY_LOAD_SPOON_COST[load];
}

/** Build a task id from a stable seed. */
export function phantomTaskId(seed: string): EnergyTaskId {
  return `task_${seed}` as EnergyTaskId;
}
