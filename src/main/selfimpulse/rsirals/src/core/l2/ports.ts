/**
 * L2 ports + GRPO math. The clipped surrogate objective and the k3 KL
 * estimator follow Schulman et al. 2017 (PPO) and GRPO (Shao et al. 2024,
 * DeepSeekMath) — implemented as pure functions for testability.
 */
import type { Episode } from '../types/episode.js';
import type { Reward } from '../types/reward.js';
import type { RolloutGroup, PolicyVersion } from '../types/policy.js';

/* ----------------------------- GRPO math ----------------------------- */

/** Per-token ratio holder for one episode's policy update. */
export interface TokenRatio {
  /** Ratio π_θ(a|s)/π_old(a|s). */
  ratio: number;
  /** Advantage from the group baseline. */
  advantage: number;
}

/** PPO/GRPO clipped surrogate for one token: min(r·A, clip(r,1±ε)·A). */
export function clippedSurrogate(ratio: number, advantage: number, clipRange: number): number {
  const unclipped = ratio * advantage;
  const clipped = Math.min(Math.max(ratio, 1 - clipRange), 1 + clipRange) * advantage;
  return Math.min(unclipped, clipped);
}

/** Aggregate policy-gradient loss: -mean(min(...)) over tokens. */
export function grpoLoss(tokens: readonly TokenRatio[], clipRange: number): number {
  if (tokens.length === 0) return 0;
  const objective = tokens.reduce((acc, t) => acc + clippedSurrogate(t.ratio, t.advantage, clipRange), 0) / tokens.length;
  return -objective;
}

/**
 * k3 KL estimator (Schulman, "approximating KL"): E[exp(lr) - lr - 1]
 * over token log-ratios vs the reference policy. Non-negative, low variance.
 */
export function klEstimator(logRatios: readonly number[]): number {
  if (logRatios.length === 0) return 0;
  const sum = logRatios.reduce((acc, lr) => acc + (Math.exp(lr) - lr - 1), 0);
  return Math.max(0, sum / logRatios.length);
}

/** Mean KL across a batch of token-log-ratio arrays. */
export function batchKl(batches: ReadonlyArray<readonly number[]>): number {
  if (batches.length === 0) return 0;
  return batches.reduce((acc, b) => acc + klEstimator(b), 0) / batches.length;
}

/** Promotion decision with margin requirement and KL guard. */
export function shouldPromote(
  challenger: { meanReturn: number; kl: number },
  incumbent: { meanReturn: number },
  promotionMargin: number,
  maxKl: number,
): { ok: boolean; reason?: string } {
  if (challenger.kl > maxKl) return { ok: false, reason: `KL ${challenger.kl.toFixed(4)} exceeds guard ${maxKl}` };
  const margin = challenger.meanReturn - incumbent.meanReturn;
  if (margin < promotionMargin) return { ok: false, reason: `margin ${margin.toFixed(4)} below required ${promotionMargin}` };
  return { ok: true };
}

/** Episode summary used by the training loop to bucket data. */
export interface RolloutSummary {
  episodeId: string;
  returnScore: number;
  stepCount: number;
  toolCallCount: number;
}

/** Project an episode into the loop's summary shape. */
export function summarizeEpisode(episode: Episode): RolloutSummary {
  return {
    episodeId: episode.id,
    returnScore: episode.returnScore,
    stepCount: episode.steps.length,
    toolCallCount: episode.steps.reduce((acc, s) => acc + s.toolCalls.length, 0),
  };
}

/* ----------------------------- ports ----------------------------- */

/** Rollout runner port: execute a group of episodes for one task. */
export interface RolloutRunner {
  /** Run `groupSize` episodes for a task; emits l2.rollout.finished on the bus. */
  runGroup(input: {
    taskId: string;
    policyVersionId: string;
    groupSize: number;
    maxSteps: number;
    temperature: number;
    signal?: AbortSignal;
  }): Promise<{ group: RolloutGroup; episodes: Episode[]; rewards: Reward[] }>;
}

/** Trainer port: apply a GRPO update from rollout groups. */
export interface PolicyTrainer {
  /** Train one step from groups; returns the new candidate policy version. */
  trainStep(input: {
    parent: PolicyVersion;
    groups: readonly RolloutGroup[];
    learningRate: number;
    clipRange: number;
    signal?: AbortSignal;
  }): Promise<PolicyVersion>;
}

/** Reward shaper port: compute the structured reward for an episode. */
export interface RewardShaper {
  shape(episode: Episode, signals: { success: number; skillUse: number; verifier: number }): Reward;
}
