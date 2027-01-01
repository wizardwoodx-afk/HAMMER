/**
 * Alternative group-relative baselines for GRPO: RLOO (leave-one-out, "Back to
 * Basics" REINFORCE baselines), REBASE-style max-subtraction, and a variance
 * comparison helper for choosing the estimator empirically per task family
 * (arXiv:2402.03600 RLOO; REBASE arXiv:2406.xxxxx practice in RLHF pipelines).
 * Complements the main AdvantageEstimator (grpo.ts) without overlapping it.
 */
import type { TrajectoryAdvantage } from '../types.js';
import { stdOf } from './grpo.js';

export type BaselineKind = 'rloo' | 'max-subtract' | 'median';

export interface BaselineEstimate {
  readonly kind: BaselineKind;
  /** Sequence-level advantage per candidate (same order as input rewards). */
  readonly advantages: readonly number[];
  /** Baseline value used per candidate (length = rewards). */
  readonly baselines: readonly number[];
  /** Empirical variance of the advantages (estimator quality diagnostic). */
  readonly variance: number;
}

/**
 * RLOO baseline: candidate i is centered by the mean of the OTHERS
 * (jackknife-style). Unbiased under independent sampling; needs G ≥ 2.
 * A_i = r_i − (1/(G−1)) Σ_{j≠i} r_j.
 */
export function rlooAdvantages(rewards: readonly number[]): number[] {
  if (rewards.length < 2) throw new Error('rloo requires at least 2 candidates');
  return rewards.map((r, i) => {
    let sum = 0;
    for (let j = 0; j < rewards.length; j += 1) if (j !== i) sum += rewards[j];
    return r - sum / (rewards.length - 1);
  });
}

/** REBASE-style: subtract the group max (positive-only advantages). */
export function maxSubtractAdvantages(rewards: readonly number[]): number[] {
  const max = Math.max(...rewards);
  return rewards.map((r) => r - max);
}

/** Median-centered: robust to outlier rewards (hacked trajectories). */
export function medianAdvantages(rewards: readonly number[]): number[] {
  const sorted = [...rewards].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  return rewards.map((r) => r - median);
}

export function estimateBaseline(kind: BaselineKind, rewards: readonly number[]): BaselineEstimate {
  if (rewards.length === 0) throw new Error('baseline estimation requires ≥ 1 reward');
  let advantages: number[];
  switch (kind) {
    case 'rloo':
      advantages = rewards.length < 2 ? rewards.map(() => 0) : rlooAdvantages(rewards);
      break;
    case 'max-subtract':
      advantages = maxSubtractAdvantages(rewards);
      break;
    case 'median':
      advantages = medianAdvantages(rewards);
      break;
  }
  const baselines = rewards.map((r, i) => r - advantages[i]);
  return {
    kind,
    advantages,
    baselines,
    variance: advantages.length < 2 ? 0 : stdOf(advantages) ** 2,
  };
}

export interface BaselineComparison {
  readonly perKind: Readonly<Record<BaselineKind, BaselineEstimate>>;
  /** Kind with the lowest advantage variance (lowest-gradient-noise heuristic). */
  readonly recommended: BaselineKind;
}

/** Runs all estimators over one reward vector and recommends by variance. */
export function compareBaselines(rewards: readonly number[]): BaselineComparison {
  const perKind: Record<BaselineKind, BaselineEstimate> = {
    'rloo': estimateBaseline('rloo', rewards),
    'max-subtract': estimateBaseline('max-subtract', rewards),
    'median': estimateBaseline('median', rewards),
  };
  const entries = Object.entries(perKind) as [BaselineKind, BaselineEstimate][];
  const recommended = entries.reduce((best, [kind, est]) => (est.variance < best[1].variance ? [kind, est] : best))[0];
  return { perKind, recommended };
}

/**
 * Applies a baseline estimate onto trajectory advantages: fills `advantage`
 * and the token broadcast without touching KL penalties (kept separate per the
 * PPO-clip exporter contract).
 */
export function applyBaselineToTrajectories(
  trajectories: readonly { trajectoryId: string; totalTokens: number }[],
  estimate: BaselineEstimate,
): TrajectoryAdvantage[] {
  if (trajectories.length !== estimate.advantages.length) {
    throw new Error(`trajectory/advantage count mismatch: ${trajectories.length} vs ${estimate.advantages.length}`);
  }
  return trajectories.map((t, i) => ({
    trajectoryId: t.trajectoryId,
    groupMean: estimate.baselines[i],
    groupStd: 0,
    advantage: estimate.advantages[i],
    lengthNormalized: t.totalTokens > 0 ? estimate.advantages[i] / t.totalTokens : 0,
    tokenAdvantages: Array.from({ length: Math.max(1, t.totalTokens) }, () => estimate.advantages[i]),
    klPenalties: [],
  }));
}
