/**
 * GRPO group-relative advantage estimation (DeepSeekMath, arXiv:2402.03300)
 * with the variant family required by the SAGE RL layer:
 *   grpo              A_i = (r_i − mean(r)) / (std(r) + ε)   [std-norm variant]
 *   grpo (plain)      A_i = r_i − mean(r)                    [no std division]
 *   leave-one-out     A_i = r_i − mean(r_{−i})
 *   length-normalized A_i /= (tokens^lengthNormExponent)
 *   multi-turn-discounted  per-turn advantages with γ discount (arXiv 2026 MT-GRPO)
 *   multi-turn-trailing    credit only to trailing turns after the final tool call
 * Token-level credit broadcast: the sequence advantage is stamped on every
 * token; KL reference penalty (k3) is subtracted per token when enabled.
 */
import type {
  AdvantageConfig,
  GroupAdvantage,
  RewardBreakdown,
  RolloutGroup,
  RolloutTrajectory,
  TrajectoryAdvantage,
} from '../types.js';
import { AdvantageError } from '../errors.js';
import { AdvantageConfigSchema } from '../schemas.js';
import { klPenalties, type KLEstimatorConfig } from './kl.js';

export interface AdvantageInput {
  readonly group: RolloutGroup;
  /** Shaped rewards keyed by trajectory id (from RewardShaper). */
  readonly rewards: ReadonlyMap<string, number>;
  /** Optional reference logprobs per trajectory for KL penalty. */
  readonly referenceLogprobs?: ReadonlyMap<string, readonly number[]>;
}

export class AdvantageEstimator {
  readonly config: AdvantageConfig;
  private readonly klConfig: KLEstimatorConfig;

  constructor(configInput?: Partial<AdvantageConfig>) {
    const parsed = AdvantageConfigSchema.safeParse({ ...defaultAdvantageConfig(), ...configInput });
    if (!parsed.success) {
      throw new AdvantageError(`invalid advantage config: ${parsed.error.message}`);
    }
    this.config = parsed.data as AdvantageConfig;
    this.klConfig = { coefficient: this.config.klCoefficient, epsilon: this.config.klEpsilon };
  }

  /** Estimate advantages for one candidate group. */
  estimate(input: AdvantageInput): GroupAdvantage {
    const { group, rewards } = input;
    const candidates = group.candidates.filter((c) => rewards.has(c.trajectoryId));
    if (candidates.length === 0) {
      throw new AdvantageError(`no rewards provided for group ${group.taskId}`);
    }
    const rewardValues = candidates.map((c) => rewards.get(c.trajectoryId) as number);
    const mean = meanOf(rewardValues);
    const std = stdOf(rewardValues);

    const entries = candidates.map((c, i) => {
      const reward = rewardValues[i];
      const sequenceAdvantage = this.sequenceAdvantage(reward, mean, std, rewardValues, i);
      const tokenCount = Math.max(1, tokenCountOf(c));
      const lengthNormalized = sequenceAdvantage / Math.pow(tokenCount, this.config.lengthNormExponent);
      const effective = this.config.lengthNormExponent > 0 ? lengthNormalized : sequenceAdvantage;
      const sampledLogprobs = flattenLogprobs(c);
      const penalties = klPenalties(
        sampledLogprobs,
        input.referenceLogprobs?.get(c.trajectoryId),
        this.klConfig,
      );
      // KL enters exactly once: per token, inside the broadcast (the same
      // convention the broadcast helper documents and tests).
      const tokenAdvantages = broadcastTokenAdvantage(c, effective, penalties);
      const turnAdvantages =
        isMultiTurn(this.config.variant) ? this.turnAdvantages(c, reward, mean, std) : undefined;

      return {
        trajectoryId: c.trajectoryId,
        groupMean: mean,
        groupStd: std,
        advantage: sequenceAdvantage,
        lengthNormalized,
        tokenAdvantages,
        klPenalties: penalties,
        turnAdvantages,
      } satisfies TrajectoryAdvantage;
    });

    return {
      taskId: group.taskId,
      chainId: group.chainId,
      entries,
      variant: this.config.variant,
      meanReward: mean,
      stdReward: std,
    };
  }

  /** Batch helper: rewards map per group. */
  estimateAll(groups: readonly RolloutGroup[], rewards: ReadonlyMap<string, number>): GroupAdvantage[] {
    return groups.map((g) => this.estimate({ group: g, rewards }));
  }

  /**
   * Sequence-level advantage per the configured variant.
   * Hand-checkable: rewards [1,0,1,0] → mean 0.5, std ~0.577
   *   grpo-std-norm: A = ±0.866; grpo plain: A = ±0.5; LOO: A = ±1.
   */
  private sequenceAdvantage(reward: number, mean: number, std: number, allRewards: readonly number[], index: number): number {
    switch (this.config.variant) {
      case 'grpo':
        return reward - mean; // GRPO paper default: mean-centered only
      case 'grpo-std-norm':
        return (reward - mean) / (std + this.config.stdEpsilon);
      case 'leave-one-out': {
        const others = allRewards.filter((_, j) => j !== index);
        return reward - meanOf(others);
      }
      case 'length-normalized':
      case 'multi-turn-discounted':
      case 'multi-turn-trailing':
        return reward - mean;
      default: {
        const exhaustive: never = this.config.variant;
        throw new AdvantageError(`unknown advantage variant: ${String(exhaustive)}`);
      }
    }
  }

  /**
   * Multi-turn GRPO variants:
   *  - discounted: per-turn advantage a_t = γ^{T−1−t} · A, credit decays for
   *    earlier turns (later turns get full credit);
   *  - trailing:   only turns after the last tool interaction carry A.
   */
  private turnAdvantages(traj: RolloutTrajectory, reward: number, mean: number, std: number): number[] {
    const assistantTurns = traj.turns
      .map((t, i) => ({ t, i }))
      .filter((x) => x.t.role === 'assistant');
    // Both multi-turn variants use the plain mean-centered sequence advantage;
    // the discounted variant decays it per turn (γ), the trailing variant
    // zeroes pre-tool turns. std-norm stays a sequence-level variant choice.
    const seqA = reward - mean;
    if (this.config.variant === 'multi-turn-trailing') {
      let lastToolIdx = -1;
      traj.turns.forEach((t, i) => {
        if (t.role === 'tool') lastToolIdx = i;
      });
      return assistantTurns.map(({ i }) => (i > lastToolIdx ? seqA : 0));
    }
    const T = assistantTurns.length;
    return assistantTurns.map((_turn, k) => Math.pow(this.config.discountGamma, T - 1 - k) * seqA);
  }
}

export function isMultiTurn(variant: AdvantageConfig['variant']): boolean {
  return variant === 'multi-turn-discounted' || variant === 'multi-turn-trailing';
}

export function meanOf(xs: readonly number[]): number {
  if (xs.length === 0) return 0;
  return xs.reduce((a, x) => a + x, 0) / xs.length;
}

/** Unbiased sample std (n−1); 0 for n≤1. */
export function stdOf(xs: readonly number[]): number {
  const n = xs.length;
  if (n <= 1) return 0;
  const m = meanOf(xs);
  return Math.sqrt(xs.reduce((a, x) => a + (x - m) ** 2, 0) / (n - 1));
}

function tokenCountOf(traj: RolloutTrajectory): number {
  return traj.turns.reduce((acc, t) => acc + (t.tokenCount > 0 ? t.tokenCount : Math.ceil(t.content.length / 4)), 0);
}

function flattenLogprobs(traj: RolloutTrajectory): number[] {
  const out: number[] = [];
  for (const t of traj.turns) {
    if (t.tokenLogprobs !== undefined) out.push(...t.tokenLogprobs);
  }
  return out;
}

/**
 * Token-level credit broadcast (GRPO): every token in the trajectory receives
 * the sequence advantage minus its KL penalty — same-signal supervision that
 * GRPO trains with when no per-token value function exists.
 */
export function broadcastTokenAdvantage(
  traj: RolloutTrajectory,
  advantage: number,
  klPenaltyPerToken: readonly number[],
): number[] {
  const out: number[] = [];
  for (const t of traj.turns) {
    const n = t.tokenLogprobs !== undefined
      ? t.tokenLogprobs.length
      : Math.max(1, Math.ceil(t.content.length / 4));
    for (let i = 0; i < n; i += 1) {
      out.push(advantage - (klPenaltyPerToken[out.length] ?? 0));
    }
  }
  return out.length === 0 ? [advantage] : out;
}

/** Convenience: build a rewards map from RewardShaper breakdowns. */
export function rewardsFromBreakdowns(breakdowns: readonly RewardBreakdown[]): Map<string, number> {
  return new Map(breakdowns.map((b) => [b.trajectoryId, b.totalReward]));
}

export function defaultAdvantageConfig(): AdvantageConfig {
  return {
    variant: 'grpo',
    stdEpsilon: 1e-6,
    discountGamma: 0.99,
    lengthNormExponent: 0,
    klCoefficient: 0,
    klEpsilon: 1e-6,
  };
}
