/**
 * ExperienceRecord + ReflectionRecord types (L1/L3).
 * ExperienceRecords are the append-only memory stream the reflection loop
 * consumes; ReflectionRecords are L1's structured post-mortems.
 */
import { z } from 'zod';

/** Memory stream record with TTL/decay metadata. */
export const ExperienceRecordSchema = z.object({
  id: z.string().min(1),
  traceId: z.string().min(1),
  kind: z.enum(['episode', 'reflection', 'skill-use', 'reward-event', 'harness-event', 'human-feedback']),
  /** Reference to the payload entity (episode id, reflection id, ...). */
  refId: z.string().min(1),
  /** Short natural-language gist for fast retrieval. */
  gist: z.string().max(2000),
  /** Importance in [0,1]; drives retention prioritization. */
  importance: z.number().min(0).max(1),
  /** Recency-weighted salience computed at retrieval time. */
  salience: z.number().min(0).max(1).optional(),
  /** Structured tags for filtering. */
  tags: z.array(z.string().max(64)).max(32).default([]),
  /** Embedding reference resolved by infra. */
  embeddingRef: z.string().optional(),
  /** Decay: records below the retention floor are archived. */
  retentionFloor: z.number().min(0).max(1).default(0.1),
  createdAt: z.number().int().nonnegative(),
});
export type ExperienceRecord = z.infer<typeof ExperienceRecordSchema>;

/** Failure-mode taxonomy for reflections (drives skill proposals). */
export const FailureModeSchema = z.enum([
  'wrong-tool',
  'bad-tool-args',
  'missing-context',
  'loop-repeat',
  'premature-stop',
  'overreach',
  'format-error',
  'hallucination',
  'external-failure',
  'none',
]);
export type FailureMode = z.infer<typeof FailureModeSchema>;

export const ReflectionRecordSchema = z.object({
  id: z.string().min(1),
  traceId: z.string().min(1),
  episodeId: z.string().min(1),
  /** What went well, verbatim-cited from steps. */
  positives: z.array(z.object({
    stepIndex: z.number().int().nonnegative(),
    note: z.string().max(2000),
  })).max(50).default([]),
  /** What went wrong + diagnosed failure mode. */
  negatives: z.array(z.object({
    stepIndex: z.number().int().nonnegative(),
    note: z.string().max(2000),
    failureMode: FailureModeSchema,
  })).max(50).default([]),
  /** Root-cause narrative. */
  rootCause: z.string().max(8000),
  /** Concrete improvement proposal (may become a skill or harness mutation). */
  proposal: z.object({
    kind: z.enum(['skill', 'harness-mutation', 'policy-note', 'none']),
    /** Draft body for skills / description for mutations. */
    draft: z.string().max(8000),
    /** Expected impact estimate in [0,1]. */
    expectedImpact: z.number().min(0).max(1),
  }),
  /** Model id that generated the reflection. */
  modelId: z.string().min(1),
  /** Episode return for weighting reflection quality. */
  episodeReturn: z.number(),
  createdAt: z.number().int().nonnegative(),
});
export type ReflectionRecord = z.infer<typeof ReflectionRecordSchema>;

/** Recency × importance salience used by L1 memory retrieval. */
export function computeSalience(record: ExperienceRecord, nowMs: number, halfLifeMs = 7 * 24 * 3600 * 1000): number {
  const age = Math.max(0, nowMs - record.createdAt);
  const recency = Math.pow(0.5, age / Math.max(1, halfLifeMs));
  return Math.min(1, record.importance * (0.4 + 0.6 * recency));
}
