// Length-bias guard (distillation hygiene): long trajectories dominate SFT
// losses and skew the student toward verbosity. Scores trajectories by
// length-normalized quality and flags/penalizes verbose outliers.

import type { Trajectory } from '../base.js';
import { mean } from '../base.js';

export interface LengthStats {
  readonly count: number;
  readonly meanTokens: number;
  readonly medianTokens: number;
  readonly p90Tokens: number;
  readonly verboseThreshold: number;
}

export interface LengthAssessment {
  readonly trajectory: Trajectory;
  readonly tokens: number;
  readonly tokensPerScore: number; // efficiency: lower is denser signal
  readonly verbose: boolean;
  readonly penalty: number; // 0..1 multiplicative penalty on quality
}

/**
 * Compute length stats over a trajectory set; verboseThreshold defaults to
 * mean + 2 * MAD (robust outlier bound).
 */
export function lengthStats(trajectories: readonly Trajectory[]): LengthStats {
  const tokens = trajectories.map(tokensOf).sort((a, b) => a - b);
  const m = mean(tokens);
  const median = percentile(tokens, 50);
  const mad = mean(tokens.map((t) => Math.abs(t - median)));
  const p90 = percentile(tokens, 90);
  return {
    count: tokens.length,
    meanTokens: m,
    medianTokens: median,
    p90Tokens: p90,
    verboseThreshold: median + 2 * Math.max(mad, 1),
  };
}

/** Token cost of a trajectory (sum of per-step in/out tokens). */
export function tokensOf(t: Trajectory): number {
  return t.tokensSpent > 0
    ? t.tokensSpent
    : t.steps.reduce((s, step) => s + step.tokensIn + step.tokensOut, 0);
}

/**
 * Assess each trajectory against the set stats. Verbose trajectories (over
 * threshold) receive a penalty proportional to how far past the threshold
 * they are, so selection prefers dense, high-quality demonstrations.
 */
export function assessLengthBias(
  trajectories: readonly Trajectory[],
  qualityOf: (t: Trajectory) => number,
  options: { verboseThreshold?: number; maxPenalty?: number } = {},
): readonly LengthAssessment[] {
  const stats = lengthStats(trajectories);
  const threshold = options.verboseThreshold ?? stats.verboseThreshold;
  const maxPenalty = options.maxPenalty ?? 0.5;

  return trajectories.map((t) => {
    const tokens = tokensOf(t);
    const quality = Math.max(1e-6, qualityOf(t));
    const tokensPerScore = tokens / quality;
    const over = tokens > threshold ? (tokens - threshold) / Math.max(1, threshold) : 0;
    const penalty = Math.min(maxPenalty, over * 0.5);
    return { trajectory: t, tokens, tokensPerScore, verbose: tokens > threshold, penalty };
  });
}

/** Rank assessments by penalized quality density (best first). */
export function rankByDenseQuality(assessments: readonly LengthAssessment[]): readonly LengthAssessment[] {
  return [...assessments].sort((a, b) => denseScore(b) - denseScore(a));
}

/** Dense score: quality / (tokens ^ 0.5) with verbosity penalty applied. */
export function denseScore(a: LengthAssessment): number {
  const quality = (1 - a.penalty);
  const tokens = Math.max(1, a.tokens);
  return quality / Math.sqrt(tokens);
}

function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return sorted[idx]!;
}
