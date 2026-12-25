/**
 * Reward component types (L2).
 * Implements the SAGE (arXiv:2512.17102) Eq.1 skill-integrated reward as a
 * structured, auditable decomposition: success + skill-use + verifier,
 * with shaped per-step components and discounting.
 */
import { z } from 'zod';

/** Individual reward component with provenance. */
export const RewardComponentSchema = z.object({
  name: z.enum(['success', 'skill', 'verifier', 'length-penalty', 'curiosity', 'format']),
  /** Raw score in [0,1] (penalties may be negative contributions). */
  raw: z.number(),
  /** Weight applied in the aggregate. */
  weight: z.number().min(0).max(10),
  /** Weighted contribution to the total (raw * weight, signed). */
  contribution: z.number(),
  /** Verifier/evaluator that produced the raw score. */
  source: z.string().min(1),
});
export type RewardComponent = z.infer<typeof RewardComponentSchema>;

/** Complete reward for one episode. */
export const RewardSchema = z.object({
  episodeId: z.string().min(1),
  /** Aggregated return: sum of contributions, in [0,1] before shaping. */
  total: z.number(),
  components: z.array(RewardComponentSchema).min(1),
  /** Per-step shaped rewards after discounting. */
  stepRewards: z.array(z.object({
    stepIndex: z.number().int().nonnegative(),
    value: z.number(),
  })),
  /** Diagnostic: whether aggregation passed sanity checks. */
  sanity: z.object({
    nanFree: z.boolean(),
    inRange: z.boolean(),
    checkedAt: z.number().int().nonnegative(),
  }),
});
export type Reward = z.infer<typeof RewardSchema>;

export interface AggregateRewardInput {
  episodeId: string;
  /** Task success 0/1. */
  success: number;
  /** Skill-use score 0..1 (fraction of steps where a relevant skill was applied). */
  skillUse: number;
  /** Verifier score 0..1. */
  verifier: number;
  /** Step count and max steps for the length penalty. */
  stepCount: number;
  maxSteps: number;
  /** Weights (from L2 config). */
  weights: { success: number; skill: number; verifier: number; lengthPenalty: number };
  /** Discount for step shaping. */
  gamma: number;
  /** Timestamp of reward computation. */
  now: number;
}

/**
 * SAGE (arXiv:2512.17102) Eq.1: skill-integrated reward aggregation.
 * total = w_s*success + w_k*skillUse + w_v*verifier - w_l*lengthPenalty
 * with per-step shaping: r_t discounted toward the final outcome.
 */
export function aggregateReward(input: AggregateRewardInput): Reward {
  const components: RewardComponent[] = [];
  const addComponent = (
    name: RewardComponent['name'],
    raw: number,
    weight: number,
    source: string,
    signed = false,
  ): void => {
    const contribution = signed ? -raw * weight : raw * weight;
    components.push({ name, raw, weight, contribution, source });
  };

  addComponent('success', input.success, input.weights.success, 'task-verifier');
  addComponent('skill', input.skillUse, input.weights.skill, 'l1.skill-tracker');
  addComponent('verifier', input.verifier, input.weights.verifier, 'safety.verifiers');
  const lengthPenalty = Math.max(0, input.stepCount / Math.max(1, input.maxSteps) - 0.5) * 2;
  addComponent('length-penalty', lengthPenalty, input.weights.lengthPenalty, 'l2.length-shaping', true);

  const total = components.reduce((acc, c) => acc + c.contribution, 0);

  // Per-step shaping: exponential decay of the terminal reward across steps.
  const stepRewards = Array.from({ length: input.stepCount }, (_, i) => ({
    stepIndex: i,
    value: Math.pow(input.gamma, input.stepCount - 1 - i) * total,
  }));

  const nanFree = components.every((c) => Number.isFinite(c.raw) && Number.isFinite(c.contribution)) && Number.isFinite(total);
  const inRange = total >= -1 && total <= 1.01;
  return {
    episodeId: input.episodeId,
    total,
    components,
    stepRewards,
    sanity: { nanFree, inRange, checkedAt: input.now },
  };
}
