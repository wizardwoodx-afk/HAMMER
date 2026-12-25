// Acceptance gate (MASS-style iterative distillation): accept a distilled
// candidate only if re-evaluation improves over baseline; otherwise roll back.

import type { AcceptanceDecision } from '../types.js';

export interface AcceptanceGateConfig {
  readonly minImprovement: number; // absolute score delta required
  /** Optional variance penalty: require improvement > k * stddev of scores. */
  readonly stdDevMultiplier?: number;
  readonly minEvalTasks?: number;
}

export class AcceptanceGate {
  private baselineScore = 0;
  private baselineStdDev = 0;

  constructor(private readonly config: AcceptanceGateConfig) {}

  /** Record the current champion's evaluation as the baseline. */
  setBaseline(scores: readonly number[]): void {
    if (scores.length === 0) return;
    const m = scores.reduce((a, b) => a + b, 0) / scores.length;
    const variance = scores.reduce((a, b) => a + (b - m) ** 2, 0) / scores.length;
    this.baselineScore = m;
    this.baselineStdDev = Math.sqrt(variance);
  }

  get currentBaseline(): number {
    return this.baselineScore;
  }

  /** Decide acceptance of a candidate score against the baseline. */
  evaluate(candidateScores: readonly number[]): AcceptanceDecision {
    if (candidateScores.length === 0) {
      return {
        accepted: false, baselineScore: this.baselineScore, candidateScore: 0,
        delta: -this.baselineScore, reason: 'no candidate evaluations',
      };
    }
    if ((this.config.minEvalTasks ?? 0) > candidateScores.length) {
      return {
        accepted: false, baselineScore: this.baselineScore,
        candidateScore: mean(candidateScores),
        delta: mean(candidateScores) - this.baselineScore,
        reason: `insufficient evaluations (${candidateScores.length} < ${this.config.minEvalTasks})`,
      };
    }
    const candidate = mean(candidateScores);
    const delta = candidate - this.baselineScore;
    const variance = candidateScores.reduce((a, b) => a + (b - candidate) ** 2, 0) / candidateScores.length;
    const stdDev = Math.sqrt(variance);
    const k = this.config.stdDevMultiplier ?? 0;
    const threshold = this.config.minImprovement + k * (stdDev + this.baselineStdDev) * 0.5;
    const accepted = delta >= threshold;
    return {
      accepted,
      baselineScore: this.baselineScore,
      candidateScore: candidate,
      delta,
      reason: accepted
        ? `improvement ${delta.toFixed(4)} >= threshold ${threshold.toFixed(4)}`
        : `regression or insufficient improvement ${delta.toFixed(4)} < threshold ${threshold.toFixed(4)}`,
    };
  }

  /** Promote a candidate: baseline moves to the accepted candidate score. */
  promote(candidateScores: readonly number[]): void {
    this.setBaseline(candidateScores);
  }

  /** Roll back after rejection is a no-op for scores (baseline unchanged) —
   * provided for explicit rollback call sites in the pipeline loop. */
  rollback(): void {
    // Baseline is intentionally untouched: the previous champion remains.
  }
}

function mean(xs: readonly number[]): number {
  return xs.length === 0 ? 0 : xs.reduce((a, b) => a + b, 0) / xs.length;
}
