/**
 * Shaping-term ablation analysis: recomputes reward breakdowns with subsets of
 * shaping terms disabled (skill bonus, format, step penalty, give-up penalty)
 * to quantify each term's contribution to group reward variance — the standard
 * ablation grid from SAGE's reward-design experiments (arXiv:2512.17102 §5.2).
 * Pure functions over RewardBreakdown records; no verifier re-execution.
 */
import type { RewardBreakdown } from '../types.js';
import { AdvantageError } from '../errors.js';

export type ShapingTerm = 'skillBonus' | 'formatReward' | 'stepPenalty' | 'giveUpPenalty';

export interface AblationSpec {
  /** Terms excluded from the recomputation. */
  readonly disabled: readonly ShapingTerm[];
  readonly label: string;
}

export const FULL_SHAPING: AblationSpec = { disabled: [], label: 'full' };

export const STANDARD_ABLATIONS: readonly AblationSpec[] = [
  FULL_SHAPING,
  { disabled: ['skillBonus'], label: 'no-skill-bonus' },
  { disabled: ['formatReward'], label: 'no-format' },
  { disabled: ['stepPenalty'], label: 'no-step-penalty' },
  { disabled: ['giveUpPenalty'], label: 'no-give-up' },
  { disabled: ['skillBonus', 'formatReward', 'stepPenalty', 'giveUpPenalty'], label: 'base-only' },
];

/** Recomputes the total reward with the given terms disabled. */
export function recomputeTotal(breakdown: RewardBreakdown, disabled: readonly ShapingTerm[]): number {
  const base = breakdown.baseReward;
  const bonus = disabled.includes('skillBonus') ? 0 : breakdown.skillBonus;
  const format = disabled.includes('formatReward') ? 0 : breakdown.formatReward;
  const step = disabled.includes('stepPenalty') ? 0 : breakdown.stepPenalty;
  const giveUp = disabled.includes('giveUpPenalty') ? 0 : breakdown.giveUpPenalty;
  const total = base + bonus + format + step + giveUp;
  if (!Number.isFinite(total)) throw new AdvantageError(`non-finite ablated reward for ${breakdown.trajectoryId}`);
  return total;
}

function variance(xs: readonly number[]): number {
  if (xs.length < 2) return 0;
  const m = xs.reduce((a, b) => a + b, 0) / xs.length;
  return xs.reduce((a, b) => a + (b - m) ** 2, 0) / xs.length;
}

export interface AblationResult {
  readonly label: string;
  readonly disabled: readonly ShapingTerm[];
  readonly meanReward: number;
  readonly rewardVariance: number;
  /** Mean absolute contribution of disabled terms (diagnostic). */
  readonly meanAblatedMagnitude: number;
}

export interface AblationStudy {
  readonly results: readonly AblationResult[];
  /** Full-shaping variance minus base-only variance (shaping's variance effect). */
  readonly varianceDelta: number;
  /** Term whose removal changes the mean reward most (largest driver). */
  readonly dominantTerm?: ShapingTerm;
}

/** Runs the ablation grid (or a custom one) over a batch of breakdowns. */
export function runAblationStudy(
  breakdowns: readonly RewardBreakdown[],
  specs: readonly AblationSpec[] = STANDARD_ABLATIONS,
): AblationStudy {
  if (breakdowns.length === 0) throw new AdvantageError('ablation study requires ≥ 1 breakdown');
  const results = specs.map((spec) => {
    const totals = breakdowns.map((b) => recomputeTotal(b, spec.disabled));
    const ablatedMagnitude = spec.disabled.length === 0
      ? 0
      : breakdowns.reduce((acc, b) => {
          return acc + spec.disabled.reduce((s, term) => s + Math.abs(b[term]), 0);
        }, 0) / breakdowns.length;
    return {
      label: spec.label,
      disabled: spec.disabled,
      meanReward: totals.reduce((a, b) => a + b, 0) / totals.length,
      rewardVariance: variance(totals),
      meanAblatedMagnitude: ablatedMagnitude,
    };
  });
  const full = results.find((r) => r.disabled.length === 0);
  const baseOnly = results.find((r) => r.disabled.length === 4);
  // Per-term dominance: mean |term| across breakdowns.
  const termMagnitudes = new Map<ShapingTerm, number>();
  for (const term of ['skillBonus', 'formatReward', 'stepPenalty', 'giveUpPenalty'] as const) {
    termMagnitudes.set(term, breakdowns.reduce((a, b) => a + Math.abs(b[term]), 0) / breakdowns.length);
  }
  const dominantEntry = [...termMagnitudes.entries()].sort((a, b) => b[1] - a[1])[0];
  return {
    results,
    varianceDelta: full !== undefined && baseOnly !== undefined ? full.rewardVariance - baseOnly.rewardVariance : 0,
    dominantTerm: dominantEntry !== undefined && dominantEntry[1] > 0 ? dominantEntry[0] : undefined,
  };
}

/**
 * Correlation of a single term with the final reward (Pearson). Terms highly
 * correlated with the total are redundant; anti-correlated terms may be
 * mis-calibrated — feeds the sanity checker's warnings.
 */
export function termRewardCorrelation(breakdowns: readonly RewardBreakdown[], term: ShapingTerm): number {
  if (breakdowns.length < 2) return 0;
  const xs = breakdowns.map((b) => b[term]);
  const ys = breakdowns.map((b) => b.totalReward);
  const mx = xs.reduce((a, b) => a + b, 0) / xs.length;
  const my = ys.reduce((a, b) => a + b, 0) / ys.length;
  let cov = 0;
  let vx = 0;
  let vy = 0;
  for (let i = 0; i < xs.length; i += 1) {
    cov += (xs[i] - mx) * (ys[i] - my);
    vx += (xs[i] - mx) ** 2;
    vy += (ys[i] - my) ** 2;
  }
  if (vx === 0 || vy === 0) return 0;
  return cov / Math.sqrt(vx * vy);
}
