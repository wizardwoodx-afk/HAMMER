/**
 * Zod schemas for episode serialization (L1 episodes module).
 * These validate the on-disk/on-wire form of core domain types (Episode, Step,
 * Trajectory) as captured by the EpisodeRecorder. Core re-exports the domain
 * interfaces; these schemas gate persistence and IPC boundaries.
 */
import { z } from 'zod';

/** Outcome of a single step inside a trajectory. */
export const StepKindSchema = z.enum(['thought', 'tool_call', 'observation', 'action', 'answer']);

/** Terminal classification of a step — drives credit assignment. */
export const StepVerdictSchema = z.enum(['ok', 'error', 'skipped']);

export const StepSchema = z.object({
  index: z.number().int().nonnegative(),
  kind: StepKindSchema,
  /** Model-generated content (thought/action) or tool name for tool_call steps. */
  content: z.string().max(200_000),
  toolName: z.string().optional(),
  /** JSON-serialized tool input arguments. */
  toolInput: z.string().optional(),
  /** JSON-serialized raw tool output / observation payload. */
  toolOutput: z.string().optional(),
  verdict: StepVerdictSchema.default('ok'),
  /** Error text when verdict === 'error'. */
  error: z.string().optional(),
  tokensIn: z.number().int().nonnegative().default(0),
  tokensOut: z.number().int().nonnegative().default(0),
  latencyMs: z.number().nonnegative().default(0),
  startedAt: z.string(),
  endedAt: z.string().optional(),
  /** Free-form per-step metadata (attempt number, retries, etc.). */
  meta: z.record(z.string(), z.unknown()).optional(),
});
export type StepRecord = z.infer<typeof StepSchema>;

export const EpisodeOutcomeSchema = z.enum(['success', 'failure', 'partial']);
export type EpisodeOutcome = z.infer<typeof EpisodeOutcomeSchema>;

export const EpisodeRecordSchema = z.object({
  id: z.string().min(1),
  runId: z.string().min(1),
  taskType: z.string().min(1),
  /** Serialized task input (prompt / task description). */
  taskInput: z.string(),
  /** Serialized final agent output (if any). */
  taskOutput: z.string().default(''),
  outcome: EpisodeOutcomeSchema,
  /** Scalar reward in [0,1] when reported by the environment. */
  reward: z.number().min(0).max(1).optional(),
  steps: z.array(StepSchema).min(0),
  totalTokensIn: z.number().int().nonnegative().default(0),
  totalTokensOut: z.number().int().nonnegative().default(0),
  durationMs: z.number().nonnegative().default(0),
  startedAt: z.string(),
  endedAt: z.string().optional(),
  tags: z.array(z.string()).default([]),
  /** LLM-generated compaction summary set by the lifecycle manager. */
  summary: z.string().optional(),
  /** Compaction state: 'live' | 'summarized' | 'archived'. */
  lifecycle: z.enum(['live', 'summarized', 'archived']).default('live'),
  /** Schema version for forward-compatible migrations. */
  schemaVersion: z.number().int().nonnegative().default(1),
});
export type EpisodeRecord = z.infer<typeof EpisodeRecordSchema>;

export const TrajectoryRecordSchema = z.object({
  episodeId: z.string().min(1),
  steps: z.array(StepSchema),
});
export type TrajectoryRecord = z.infer<typeof TrajectoryRecordSchema>;

/** Filter accepted by EpisodeStore.list / EpisodeIndex.query. */
export const EpisodeQuerySchema = z.object({
  taskType: z.string().optional(),
  outcome: EpisodeOutcomeSchema.optional(),
  tags: z.array(z.string()).optional(),
  /** All-tags-required matching when true (default: any tag matches). */
  requireAllTags: z.boolean().optional(),
  startedAfter: z.string().optional(),
  startedBefore: z.string().optional(),
  minReward: z.number().optional(),
  maxReward: z.number().optional(),
  lifecycle: z.enum(['live', 'summarized', 'archived']).optional(),
  limit: z.number().int().positive().max(10_000).optional(),
  /** 'recency' sorts newest first; 'reward' sorts reward desc; 'duration' longest first. */
  sortBy: z.enum(['recency', 'reward', 'duration', 'tokens']).optional(),
});
export type EpisodeQuery = z.infer<typeof EpisodeQuerySchema>;

/** Validation helpers shared by recorder and stores. */
export function parseEpisodeRecord(raw: unknown): EpisodeRecord {
  const res = EpisodeRecordSchema.safeParse(raw);
  if (!res.success) {
    const issues = res.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`invalid episode record: ${issues}`);
  }
  return res.data;
}

export function parseStepRecord(raw: unknown): StepRecord {
  const res = StepSchema.safeParse(raw);
  if (!res.success) {
    const issues = res.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`invalid step record: ${issues}`);
  }
  return res.data;
}
