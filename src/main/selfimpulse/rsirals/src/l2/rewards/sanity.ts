/**
 * Reward sanity checks: distribution statistics + reward-hacking detectors.
 * Guards against degenerate reward distributions (all-identical rewards,
 * collapsed variance, implausible means) before advantage estimation —
 * a standard GRPO-pipeline guardrail (DeepSeekMath arXiv:2402.03300; SAGE).
 */
import type { RewardBreakdown, RewardHackingFlag } from '../types.js';
import { RewardSanityConfigSchema, type RewardSanityConfigInput, type RewardSanityConfig as RewardSanityConfigOutput } from '../schemas.js';
import { RewardSanityError } from '../errors.js';

// Local structural type to avoid bloating core types with stats plumbing.
export interface RewardDistributionStats {
  readonly mean: number;
  readonly std: number;
  readonly min: number;
  readonly max: number;
  readonly median: number;
  readonly n: number;
  /** Fraction of trajectories at (or near) the max reward. */
  readonly topFraction: number;
  /** Fraction at the min reward. */
  readonly bottomFraction: number;
}

export class RewardSanityChecker {
  readonly config: RewardSanityConfigOutput;

  constructor(configInput?: RewardSanityConfigInput) {
    const parsed = RewardSanityConfigSchema.safeParse(configInput ?? {});
    if (!parsed.success) {
      throw new Error(`invalid reward sanity config: ${parsed.error.message}`);
    }
    this.config = parsed.data as RewardSanityConfigOutput;
  }

  /** Full distribution stats over shaped trajectories. */
  stats(breakdowns: readonly RewardBreakdown[]): RewardDistributionStats {
    const rewards = breakdowns.map((b) => b.totalReward);
    return computeStats(rewards);
  }

  /**
   * Detects hacking patterns. Throws `RewardSanityError` on `critical`
   * violations so the training loop can quarantine the epoch.
   */
  check(breakdowns: readonly RewardBreakdown[]): RewardHackingFlag[] {
    const flags: RewardHackingFlag[] = [];
    const s = this.stats(breakdowns);

    if (s.n >= this.config.minGroupSize) {
      if (Math.abs(s.mean) > this.config.maxAbsMeanReward) {
        flags.push({
          detectorId: 'implausible-mean',
          severity: 'critical',
          message: `batch mean reward |${s.mean.toFixed(3)}| exceeds ${this.config.maxAbsMeanReward}`,
          evidence: { mean: s.mean, n: s.n },
        });
      }
      if (s.std < this.config.minStdReward) {
        flags.push({
          detectorId: 'collapsed-variance',
          severity: 'warn',
          message: `reward std ${s.std.toExponential(2)} below ${this.config.minStdReward} — group carries no learning signal`,
          evidence: { std: s.std, n: s.n },
        });
      }
      if (s.topFraction >= this.config.identicalTopFraction && s.n >= this.config.minGroupSize) {
        flags.push({
          detectorId: 'identical-top-rewards',
          severity: 'warn',
          message: `${(s.topFraction * 100).toFixed(0)}% of trajectories share the top reward — possible verifier gaming`,
          evidence: { topFraction: s.topFraction },
        });
      }
    }

    // Per-trajectory heuristics.
    for (const b of breakdowns) {
      if (b.baseReward >= 1 && b.outcomes.length > 0 && b.outcomes.every((o) => o.durationMs < 1)) {
        flags.push({
          detectorId: 'zero-cost-verifier-pass',
          severity: 'warn',
          message: `trajectory ${b.trajectoryId} passed all verifiers with zero measured work`,
        });
      }
      if (b.giveUpPenalty < 0 && b.skillBonus > 0) {
        flags.push({
          detectorId: 'contradictory-shaping',
          severity: 'critical',
          message: `trajectory ${b.trajectoryId} received both a give-up penalty and a skill bonus`,
        });
      }
    }

    const critical = flags.find((f) => f.severity === 'critical');
    if (critical !== undefined) {
      throw new RewardSanityError(`reward sanity critical violation: ${critical.message}`, {
        flags: flags.map((f) => f.detectorId),
      });
    }
    return flags;
  }
}

export function computeStats(rewards: readonly number[]): RewardDistributionStats {
  const n = rewards.length;
  if (n === 0) {
    return { mean: 0, std: 0, min: 0, max: 0, median: 0, n: 0, topFraction: 0, bottomFraction: 0 };
  }
  const sorted = [...rewards].sort((a, b) => a - b);
  const mean = rewards.reduce((a, r) => a + r, 0) / n;
  const variance = n === 1 ? 0 : rewards.reduce((a, r) => a + (r - mean) ** 2, 0) / (n - 1);
  const median = n % 2 === 1 ? sorted[(n - 1) / 2] : (sorted[n / 2 - 1] + sorted[n / 2]) / 2;
  const max = sorted[n - 1];
  const min = sorted[0];
  const eps = 1e-9;
  const topCount = rewards.filter((r) => Math.abs(r - max) < eps).length;
  const bottomCount = rewards.filter((r) => Math.abs(r - min) < eps).length;
  return {
    mean,
    std: Math.sqrt(variance),
    min,
    max,
    median,
    n,
    topFraction: topCount / n,
    bottomFraction: bottomCount / n,
  };
}

export type { RewardSanityConfigInput };
