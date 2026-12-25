/**
 * Advantage diagnostics — variance accounting and signal-quality metrics for
 * GRPO batches (DeepSeekMath arXiv:2402.03300 §optimization; MT-GRPO 2026).
 * Answers "is this batch learnable?": variance explained, effective sample
 * size, per-group signal entropy, and degenerate-group flags.
 */
import type { GroupAdvantage } from '../types.js';
import { AdvantageError } from '../errors.js';

export interface GroupDiagnostics {
  readonly taskId: string;
  readonly n: number;
  readonly meanReward: number;
  readonly stdReward: number;
  /** Sample variance of advantages within the group. */
  readonly advantageVariance: number;
  /** Ratio of between-group variance used by the update (mean |A|). */
  readonly meanAbsAdvantage: number;
  /** Fraction of candidates with advantage ≈ 0 (no credit). */
  readonly zeroAdvantageFraction: number;
  /** Degenerate: std ≈ 0 → the group carries no relative signal. */
  readonly degenerate: boolean;
}

export interface BatchDiagnostics {
  readonly groups: readonly GroupDiagnostics[];
  /** Pooled advantage variance across all groups. */
  readonly pooledAdvantageVariance: number;
  /**
   * Effective sample size under importance weights: (Σw)² / Σw²  — a batch
   * dominated by a few high-|A| trajectories has small ESS.
   */
  readonly effectiveSampleSize: number;
  /** Groups flagged degenerate (no learning signal). */
  readonly degenerateGroups: readonly string[];
  /** Fraction of trajectories that will actually move the policy (|A|>ε). */
  readonly activeFraction: number;
}

/** Variance of a numeric sample (n−1 denominator; 0 for n ≤ 1). */
export function varianceOf(xs: readonly number[]): number {
  if (xs.length <= 1) return 0;
  const m = xs.reduce((a, x) => a + x, 0) / xs.length;
  return xs.reduce((a, x) => a + (x - m) ** 2, 0) / (xs.length - 1);
}

/** Effective sample size of a weight vector: (Σw)² / Σw². */
export function effectiveSampleSize(weights: readonly number[]): number {
  const sum = weights.reduce((a, w) => a + w, 0);
  const sumSq = weights.reduce((a, w) => a + w * w, 0);
  if (sumSq === 0) return 0;
  return (sum * sum) / sumSq;
}

const EPS = 1e-9;

/** Diagnoses one group's advantage distribution. */
export function diagnoseGroup(group: GroupAdvantage, zeroEpsilon = 1e-6): GroupDiagnostics {
  const advantages = group.entries.map((e) => e.advantage);
  if (advantages.length === 0) {
    throw new AdvantageError(`diagnoseGroup: empty advantage set for ${group.taskId}`);
  }
  const n = advantages.length;
  const zeroFraction = advantages.filter((a) => Math.abs(a) < zeroEpsilon).length / n;
  const degenerate = group.stdReward < EPS || n < 2;
  return {
    taskId: group.taskId,
    n,
    meanReward: group.meanReward,
    stdReward: group.stdReward,
    advantageVariance: varianceOf(advantages),
    meanAbsAdvantage: advantages.reduce((a, x) => a + Math.abs(x), 0) / n,
    zeroAdvantageFraction: zeroFraction,
    degenerate,
  };
}

/** Diagnoses a whole batch of group advantages. */
export function diagnoseBatch(
  groups: readonly GroupAdvantage[],
  importanceWeights?: readonly number[],
  zeroEpsilon = 1e-6,
): BatchDiagnostics {
  const perGroup = groups.map((g) => diagnoseGroup(g, zeroEpsilon));
  const allAdvantages = groups.flatMap((g) => g.entries.map((e) => e.advantage));
  const ess =
    importanceWeights !== undefined && importanceWeights.length > 0
      ? effectiveSampleSize(importanceWeights)
      : allAdvantages.length;
  return {
    groups: perGroup,
    pooledAdvantageVariance: varianceOf(allAdvantages),
    effectiveSampleSize: ess,
    degenerateGroups: perGroup.filter((g) => g.degenerate).map((g) => g.taskId),
    activeFraction:
      allAdvantages.length === 0
        ? 0
        : allAdvantages.filter((a) => Math.abs(a) > zeroEpsilon).length / allAdvantages.length,
  };
}

/**
 * Variance-reduction gate: multi-turn GRPO literature recommends skipping the
 * update when the pooled advantage variance falls below a floor (the gradient
 * is then pure noise amplified by the learning rate).
 */
export function shouldSkipUpdate(diagnostics: BatchDiagnostics, minVariance: number): { skip: boolean; reason?: string } {
  if (diagnostics.groups.length === 0) {
    return { skip: true, reason: 'no advantage groups in batch' };
  }
  if (diagnostics.pooledAdvantageVariance < minVariance) {
    return {
      skip: true,
      reason: `pooled advantage variance ${diagnostics.pooledAdvantageVariance.toExponential(3)} below floor ${minVariance}`,
    };
  }
  if (diagnostics.activeFraction === 0) {
    return { skip: true, reason: 'all advantages are zero — nothing to reinforce' };
  }
  return { skip: false };
}

/**
 *KL-drift tracker across epochs: EWMA of the approximate KL between the
 * sampling policy and the reference policy. Drift above `warnThreshold`
 * indicates the policy has moved far enough that on-policy assumptions weaken.
 */
export class KlDriftTracker {
  private ewma: number | undefined;
  private readonly alpha: number;

  constructor(alpha = 0.2, private readonly warnThreshold = 0.1) {
    this.alpha = Math.min(1, Math.max(0.01, alpha));
  }

  record(approxKl: number): number {
    this.ewma = this.ewma === undefined ? approxKl : (1 - this.alpha) * this.ewma + this.alpha * approxKl;
    return this.ewma;
  }

  get current(): number | undefined {
    return this.ewma;
  }

  get warning(): boolean {
    return this.ewma !== undefined && this.ewma > this.warnThreshold;
  }

  reset(): void {
    this.ewma = undefined;
  }
}
