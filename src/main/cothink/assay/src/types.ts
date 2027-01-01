/**
 * Types for structured experiments: a hypothesis, one small reversible
 * change, a measurement window, and the log that makes each decision
 * reviewable.
 */

/** Milliseconds since the UNIX epoch. */
export type EpochMs = number;

export type ExperimentId = string;
export type WindowId = string;

/** Deterministic 32-bit hash used for local ids. */
export function stableHash(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** The state machine of an experiment. */
export const ExperimentState = {
  Draft: "draft",
  Running: "running",
  Measuring: "measuring",
  Decided: "decided",
  RolledBack: "rolled-back",
} as const;

export type ExperimentStateValue = (typeof ExperimentState)[keyof typeof ExperimentState];

/** One experiment, from hypothesis to verdict. */
export interface Experiment {
  readonly id: ExperimentId;
  readonly hypothesis: string;
  readonly changeSpec: string;
  readonly reversible: boolean;
  readonly metricKey: string;
  readonly baseline: number;
  readonly windowDays: number;
  readonly startedAt: EpochMs;
  readonly state: ExperimentStateValue;
  readonly samples: readonly Measurement[];
  readonly verdict: "kept" | "rolled-back" | "extended" | null;
  readonly rationale: string;
}

/** One measurement sample. */
export interface Measurement {
  readonly at: EpochMs;
  readonly value: number;
  readonly note: string;
}

/** A measurement window definition. */
export interface AssayWindow {
  readonly id: WindowId;
  readonly name: string;
  readonly description: string;
  readonly days: number;
  readonly minSamples: number;
  readonly whenToUse: string;
}

/** One line of the assay log. */
export interface AssayLogEntry {
  readonly at: EpochMs;
  readonly experimentId: ExperimentId;
  readonly kind: "started" | "sample" | "decided" | "rolled-back";
  readonly text: string;
}

/** A review of a finished window. */
export interface AssayReview {
  readonly experimentId: ExperimentId;
  readonly mean: number;
  readonly deltaFromBaseline: number;
  readonly sampleCount: number;
  readonly enoughSamples: boolean;
  readonly recommendation: "keep" | "rollback" | "extend";
  readonly reason: string;
}

/** Diagnostics. */
export interface AssayDiagnostics {
  readonly experiments: number;
  readonly running: number;
  readonly decided: number;
  readonly rolledBack: number;
  readonly kept: number;
}
