/**
 * Episode, Step and Observation types: the atomic execution record of the
 * agent. An Episode is one full task attempt; Steps are its LLM/tool turns.
 */
import { z } from 'zod';
import { ToolCallSchema } from './tools.js';

/** A state observation captured after a tool call or environment update. */
export const ObservationSchema = z.object({
  id: z.string().min(1),
  kind: z.enum(['tool-output', 'environment', 'error', 'user', 'system']),
  /** Raw content (already size-capped by the sandbox). */
  content: z.string().max(1_048_576),
  /** Structured summary for reward/curation (e.g. parse success). */
  structured: z.record(z.string(), z.unknown()).optional(),
  timestamp: z.number().int().nonnegative(),
  /** Byte size for curation budgets. */
  sizeBytes: z.number().int().nonnegative(),
});
export type Observation = z.infer<typeof ObservationSchema>;

/** Terminal reason for an episode. */
export const EpisodeOutcomeSchema = z.enum([
  'success',
  'failure',
  'max-steps',
  'timeout',
  'cancelled',
  'policy-violation',
  'sandbox-error',
  'model-error',
]);
export type EpisodeOutcome = z.infer<typeof EpisodeOutcomeSchema>;

/** A single agent step: one model turn with its tool calls and observation. */
export const StepSchema = z.object({
  id: z.string().min(1),
  index: z.number().int().nonnegative(),
  /** Model client id that produced the turn. */
  modelId: z.string().min(1),
  /** Harness variant id active during this step (L4). */
  variantId: z.string().optional(),
  /** Skills injected into the context for this step (L1 retrieval). */
  skillIds: z.array(z.string()).default([]),
  /** Prompt text (post-template, pre-model). */
  prompt: z.string().max(512_000),
  /** Raw model output. */
  response: z.string().max(512_000),
  /** Parsed tool calls extracted from the response. */
  toolCalls: z.array(ToolCallSchema).max(32).default([]),
  /** Observation following this step. */
  observation: ObservationSchema.optional(),
  /** Token accounting. */
  usage: z.object({
    inputTokens: z.number().int().nonnegative(),
    outputTokens: z.number().int().nonnegative(),
    cacheReadTokens: z.number().int().nonnegative().default(0),
  }),
  startedAt: z.number().int().nonnegative(),
  finishedAt: z.number().int().nonnegative(),
});
export type Step = z.infer<typeof StepSchema>;

/** One full task attempt of the agent. */
export const EpisodeSchema = z.object({
  id: z.string().min(1),
  /** Trace id linking all events for this attempt. */
  traceId: z.string().min(1),
  /** Rollout group this episode belongs to (L2 GRPO grouping). */
  rolloutGroupId: z.string().optional(),
  /** Task/prompt identifier from the benchmark or environment. */
  taskId: z.string().min(1),
  /** Harness variant used (L4). */
  variantId: z.string().optional(),
  /** Policy version used (L2). */
  policyVersionId: z.string().optional(),
  /** Layer that ran this episode (1-4). */
  layer: z.number().int().min(1).max(4),
  /** Steps in execution order. */
  steps: z.array(StepSchema).max(10_000).default([]),
  outcome: EpisodeOutcomeSchema,
  /** Total episode return (sum of shaped per-step rewards); finalized by L2. */
  returnScore: z.number(),
  /** Total token usage. */
  totalUsage: z.object({
    inputTokens: z.number().int().nonnegative(),
    outputTokens: z.number().int().nonnegative(),
  }),
  startedAt: z.number().int().nonnegative(),
  finishedAt: z.number().int().nonnegative(),
  /** Free-form metadata (task params, env versions). */
  metadata: z.record(z.string(), z.unknown()).default({}),
});
export type Episode = z.infer<typeof EpisodeSchema>;

/** Build an empty Episode skeleton. */
export function makeEpisode(input: {
  id: string;
  traceId: string;
  taskId: string;
  layer: 1 | 2 | 3 | 4;
  rolloutGroupId?: string;
  variantId?: string;
  policyVersionId?: string;
  startedAt: number;
  metadata?: Record<string, unknown>;
}): Episode {
  return EpisodeSchema.parse({
    id: input.id,
    traceId: input.traceId,
    ...(input.rolloutGroupId !== undefined ? { rolloutGroupId: input.rolloutGroupId } : {}),
    taskId: input.taskId,
    ...(input.variantId !== undefined ? { variantId: input.variantId } : {}),
    ...(input.policyVersionId !== undefined ? { policyVersionId: input.policyVersionId } : {}),
    layer: input.layer,
    steps: [],
    outcome: 'failure',
    returnScore: 0,
    totalUsage: { inputTokens: 0, outputTokens: 0 },
    startedAt: input.startedAt,
    finishedAt: input.startedAt,
    metadata: input.metadata ?? {},
  });
}

/** Sum token usage across steps (used when finalizing episodes). */
export function sumUsage(steps: readonly Step[]): Episode['totalUsage'] {
  return steps.reduce(
    (acc, s) => ({
      inputTokens: acc.inputTokens + s.usage.inputTokens,
      outputTokens: acc.outputTokens + s.usage.outputTokens,
    }),
    { inputTokens: 0, outputTokens: 0 },
  );
}
