/**
 * PolicyVersion + RolloutGroup types (L2 GRPO).
 * A PolicyVersion captures a trained snapshot with its promotion evidence;
 * RolloutGroup is the GRPO group of episodes for one prompt.
 */
import { z } from 'zod';
import type { Episode } from './episode.js';
import type { Reward } from './reward.js';

/** Lifecycle of a policy version. */
export const PolicyStatusSchema = z.enum(['training', 'evaluating', 'champion', 'challenger', 'archived', 'rejected']);
export type PolicyStatus = z.infer<typeof PolicyStatusSchema>;

export const PolicyVersionSchema = z.object({
  id: z.string().min(1),
  version: z.number().int().positive(),
  status: PolicyStatusSchema,
  /** Model client id backing this policy. */
  modelId: z.string().min(1),
  /** Base checkpoint reference (infra-resolved; opaque here). */
  checkpointRef: z.string().min(1),
  /** Parent version this was trained from. */
  parentVersionId: z.string().optional(),
  /** Training statistics at freeze time. */
  trainStats: z.object({
    episodes: z.number().int().nonnegative(),
    meanReturn: z.number(),
    /** KL divergence vs the reference policy at freeze. */
    kl: z.number(),
    loss: z.number(),
    startedAt: z.number().int().nonnegative(),
    finishedAt: z.number().int().nonnegative(),
  }),
  /** Promotion evidence: benchmark results backing champion status. */
  promotion: z.object({
    /** Mean return of challenger on the gate suite. */
    challengerMeanReturn: z.number().optional(),
    /** Mean return of the incumbent it displaced. */
    incumbentMeanReturn: z.number().optional(),
    /** Margin by which it beat the incumbent. */
    margin: z.number().optional(),
    promotedAt: z.number().int().nonnegative().optional(),
  }).default({}),
  createdAt: z.number().int().nonnegative(),
});
export type PolicyVersion = z.infer<typeof PolicyVersionSchema>;

/** GRPO rollout group: k episodes for the same prompt, plus rewards. */
export const RolloutGroupSchema = z.object({
  id: z.string().min(1),
  taskId: z.string().min(1),
  /** Policy version that generated the rollouts. */
  policyVersionId: z.string().min(1),
  /** Episode ids in the group (k = rolloutGroupSize). */
  episodeIds: z.array(z.string()).min(1),
  /** Rewards aligned with episodes. */
  rewards: z.array(z.number()),
  /** Group-relative advantages (GRPO Eq.2: A_i = (r_i - mean) / std). */
  advantages: z.array(z.number()).optional(),
  /** Config snapshot affecting the group (temperature, max steps). */
  rolloutConfig: z.object({
    temperature: z.number().min(0).max(2),
    maxSteps: z.number().int().positive(),
    groupSize: z.number().int().positive(),
  }),
  createdAt: z.number().int().nonnegative(),
});
export type RolloutGroup = z.infer<typeof RolloutGroupSchema>;

/**
 * Compute GRPO group-relative advantages (Shao et al. 2024, DeepSeekMath,
 * group-normalized baseline). Handles zero-variance groups by returning zeros.
 */
export function computeAdvantages(rewards: readonly number[]): number[] {
  if (rewards.length === 0) return [];
  const mean = rewards.reduce((a, b) => a + b, 0) / rewards.length;
  const variance = rewards.reduce((acc, r) => acc + (r - mean) * (r - mean), 0) / rewards.length;
  const std = Math.sqrt(variance);
  if (std < 1e-12) return rewards.map(() => 0);
  return rewards.map((r) => (r - mean) / std);
}

/** Assemble a RolloutGroup from episodes + computed rewards. */
export function makeRolloutGroup(input: {
  id: string;
  taskId: string;
  policyVersionId: string;
  episodes: readonly Episode[];
  rewardsByEpisode: ReadonlyMap<string, Reward>;
  rolloutConfig: RolloutGroup['rolloutConfig'];
  createdAt: number;
}): RolloutGroup {
  const rewards = input.episodes.map((e) => input.rewardsByEpisode.get(e.id)?.total ?? 0);
  return RolloutGroupSchema.parse({
    id: input.id,
    taskId: input.taskId,
    policyVersionId: input.policyVersionId,
    episodeIds: input.episodes.map((e) => e.id),
    rewards,
    advantages: computeAdvantages(rewards),
    rolloutConfig: input.rolloutConfig,
    createdAt: input.createdAt,
  });
}
