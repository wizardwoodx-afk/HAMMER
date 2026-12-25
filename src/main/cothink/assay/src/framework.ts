/**
 * The experiment framework: one change at a time, measured against a stated
 * baseline, then kept or rolled back on evidence. Every step is logged so
 * progress can be checked rather than assumed.
 */

import { stableHash, ExperimentState } from "./types.js";
import type {
  AssayDiagnostics,
  AssayLogEntry,
  AssayReview,
  EpochMs,
  Experiment,
  ExperimentStateValue,
  Measurement,
} from "./types.js";

export interface AssayOptions {
  now?: EpochMs;
}

/** One framework per process; owns experiments and the assay log. */
export class AssayFramework {
  private readonly experiments: Experiment[] = [];
  private readonly log: AssayLogEntry[] = [];
  private readonly now: EpochMs;

  constructor(options: AssayOptions = {}) {
    this.now = options.now ?? 0;
  }

  /** The clock this framework was created with. */
  currentTime(): EpochMs {
    return this.now;
  }

  /** Start an experiment; irreversible changes are refused outright. */
  start(
    hypothesis: string,
    changeSpec: string,
    reversible: boolean,
    metricKey: string,
    baseline: number,
    windowDays: number,
    at: EpochMs,
  ): Experiment | null {
    if (!reversible) return null;
    const id = `exp_${stableHash(hypothesis + "|" + changeSpec + "|" + at)}`;
    const experiment: Experiment = {
      id,
      hypothesis,
      changeSpec,
      reversible,
      metricKey,
      baseline,
      windowDays,
      startedAt: at,
      state: ExperimentState.Running,
      samples: [],
      verdict: null,
      rationale: "",
    };
    this.experiments.push(experiment);
    this.log.push({ at, experimentId: id, kind: "started", text: hypothesis + " — change: " + changeSpec });
    return experiment;
  }

  /** Record one measurement sample. */
  sample(experimentId: string, value: number, note: string, at: EpochMs): Measurement | null {
    const experiment = this.experiments.find((entry) => entry.id === experimentId);
    if (!experiment) return null;
    if (experiment.state !== ExperimentState.Running && experiment.state !== ExperimentState.Measuring) return null;
    const measurement: Measurement = { at, value, note };
    const updated: Experiment = {
      ...experiment,
      samples: [...experiment.samples, measurement],
      state: ExperimentState.Measuring,
    };
    this.experiments[this.experiments.indexOf(experiment)] = updated;
    this.log.push({
      at,
      experimentId,
      kind: "sample",
      text: value + " on " + experiment.metricKey + (note ? " — " + note : ""),
    });
    return measurement;
  }

  /** Review a window: mean, delta, and a recommendation. */
  review(experimentId: string, minSamples: number): AssayReview | null {
    const experiment = this.experiments.find((entry) => entry.id === experimentId);
    if (!experiment || experiment.samples.length === 0) return null;
    const mean = experiment.samples.reduce((sum, entry) => sum + entry.value, 0) / experiment.samples.length;
    const delta = Math.round((mean - experiment.baseline) * 100) / 100;
    const enough = experiment.samples.length >= minSamples;
    let recommendation: AssayReview["recommendation"] = "extend";
    if (enough && delta > 0) recommendation = "keep";
    else if (enough && delta < 0) recommendation = "rollback";
    const reason = enough
      ? delta > 0
        ? `mean ${Math.round(mean * 100) / 100} beats baseline ${experiment.baseline}: keep the change`
        : `mean ${Math.round(mean * 100) / 100} under baseline ${experiment.baseline}: roll it back`
      : `${experiment.samples.length} of ${minSamples} samples: extend the window once, then decide on the next close`;
    return {
      experimentId,
      mean: Math.round(mean * 100) / 100,
      deltaFromBaseline: delta,
      sampleCount: experiment.samples.length,
      enoughSamples: enough,
      recommendation,
      reason,
    };
  }

  /** Decide to keep a change. */
  keep(experimentId: string, rationale: string, at: EpochMs): boolean {
    return this.decide(experimentId, "kept", rationale, at);
  }

  /** Decide to roll a change back. */
  rollback(experimentId: string, rationale: string, at: EpochMs): boolean {
    return this.decide(experimentId, "rolled-back", rationale, at);
  }

  /** Record a final verdict. */
  decide(experimentId: string, verdict: "kept" | "rolled-back", rationale: string, at: EpochMs): boolean {
    const experiment = this.experiments.find((entry) => entry.id === experimentId);
    if (!experiment) return false;
    this.experiments[this.experiments.indexOf(experiment)] = {
      ...experiment,
      state: ExperimentState.Decided,
      verdict,
      rationale,
    };
    this.log.push({
      at,
      experimentId,
      kind: verdict === "kept" ? "decided" : "rolled-back",
      text: rationale,
    });
    return true;
  }

  /** The full assay log, in order. */
  allLog(): readonly AssayLogEntry[] {
    return [...this.log];
  }

  /** Experiments by state. */
  byState(state: ExperimentStateValue): readonly Experiment[] {
    return this.experiments.filter((entry) => entry.state === state);
  }

  /** One experiment by id. */
  get(experimentId: string): Experiment | undefined {
    return this.experiments.find((entry) => entry.id === experimentId);
  }

  /** Diagnostics. */
  diagnostics(): AssayDiagnostics {
    return {
      experiments: this.experiments.length,
      running: this.experiments.filter((entry) => entry.state === ExperimentState.Running).length,
      decided: this.experiments.filter((entry) => entry.state === ExperimentState.Decided).length,
      rolledBack: this.experiments.filter((entry) => entry.verdict === "rolled-back").length,
      kept: this.experiments.filter((entry) => entry.verdict === "kept").length,
    };
  }
}
