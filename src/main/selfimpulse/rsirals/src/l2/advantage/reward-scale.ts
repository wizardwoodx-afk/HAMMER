/**
 * Reward-scale calibration: GRPO's std-normalization is invariant to affine
 * reward scaling, but the KL reference penalty, value losses and DPO's β are
 * not — mis-scaled rewards make those terms silently dominant or vanishing.
 * This module measures a batch's reward distribution and recommends a scale
 * correction so the std lands near a target (standard reward-scaling practice
 * in RLHF pipelines; complements running-normalizer.ts which applies
 * per-token normalization at advantage time).
 */
import type { RewardBreakdown } from '../types.js';
import { AdvantageError } from '../errors.js';

export interface RewardScaleConfig {
  /** Desired std of the shaped rewards before advantage estimation. */
  readonly targetStd: number;
  /** Std below which the batch is considered degenerate (all-same rewards). */
  readonly degenerateStd: number;
  /** Max scale multiplier the calibration may recommend (stability bound). */
  readonly maxScale: number;
}

export const DEFAULT_REWARD_SCALE_CONFIG: RewardScaleConfig = {
  targetStd: 1.0,
  degenerateStd: 1e-4,
  maxScale: 10,
};

export interface RewardScaleReport {
  readonly meanReward: number;
  readonly stdReward: number;
  /** Recommended multiplier for the reward function's output. */
  readonly recommendedScale: number;
  /** Recommended affine offset (centers rewards at 0). */
  readonly recommendedOffset: number;
  /** True when the batch's std is below degenerateStd (cannot calibrate). */
  readonly degenerate: boolean;
  /** Fraction of rewards clamped at the shaper's bounds (saturation signal). */
  readonly saturationRate: number;
}

function mean(xs: readonly number[]): number {
  return xs.length === 0 ? 0 : xs.reduce((a, b) => a + b, 0) / xs.length;
}

function populationStd(xs: readonly number[]): number {
  if (xs.length < 2) return 0;
  const m = mean(xs);
  return Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / xs.length);
}

/** Saturated rewards sit exactly at the shaper's clamp (± bound detection). */
function saturationRate(rewards: readonly number[], bound: number): number {
  if (rewards.length === 0 || bound <= 0) return 0;
  const saturated = rewards.filter((r) => Math.abs(r) >= bound - 1e-9).length;
  return saturated / rewards.length;
}

/**
 * Computes the scale report over one epoch's shaped rewards. `shaperBound` is
 * the |clamp| applied by the RewardShaper (0 = unknown → no saturation check).
 */
export function rewardScaleReport(
  breakdowns: readonly RewardBreakdown[],
  config: Partial<RewardScaleConfig> = {},
  shaperBound = 0,
): RewardScaleReport {
  if (breakdowns.length === 0) throw new AdvantageError('reward scale calibration requires ≥ 1 breakdown');
  const cfg = { ...DEFAULT_REWARD_SCALE_CONFIG, ...config };
  const rewards = breakdowns.map((b) => b.totalReward);
  const m = mean(rewards);
  const std = populationStd(rewards);
  const degenerate = std < cfg.degenerateStd;
  const rawScale = degenerate ? 1 : cfg.targetStd / std;
  return {
    meanReward: m,
    stdReward: std,
    recommendedScale: Math.min(cfg.maxScale, Math.max(1 / cfg.maxScale, rawScale)),
    // Offset chosen so that scale·r + offset has mean 0 (offset applied to the
    // scaled value, not the raw one).
    recommendedOffset: -Math.min(cfg.maxScale, Math.max(1 / cfg.maxScale, rawScale)) * m,
    degenerate,
    saturationRate: saturationRate(rewards, shaperBound),
  };
}

/** Applies a scale+offset affine correction: r' = scale·r + offset. */
export function applyRewardScale(reward: number, report: RewardScaleReport): number {
  if (!Number.isFinite(reward)) throw new AdvantageError('cannot scale a non-finite reward');
  return report.recommendedScale * reward + report.recommendedOffset;
}
