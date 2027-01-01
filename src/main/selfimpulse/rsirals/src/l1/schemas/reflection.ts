/**
 * Zod schemas for reflection artifacts (L1 reflection module).
 * Implements the structured reflection taxonomy of arXiv:2607.13104:
 * reflection records carry a trigger, an analysis, and (for successful
 * episodes) trigger->procedure skill candidates in Reflexion style
 * (arXiv:2303.11366).
 */
import { z } from 'zod';

/** What caused the reflection to fire. */
export const ReflectionTriggerSchema = z.enum([
  'episode_end',
  'failure',
  'success_reuse',
  'periodic',
  'manual',
]);
export type ReflectionTrigger = z.infer<typeof ReflectionTriggerSchema>;

/** Taxonomy slot from the survey (arXiv:2607.13104): what kind of self-critique ran. */
export const ReflectionKindSchema = z.enum([
  'post_episode',       // Reflexion-style full-episode self-critique
  'failure_analysis',   // root-cause clustering over failed episodes
  'credit_assignment',  // per-step responsibility estimate
  'skill_extraction',   // trigger->procedure candidate extraction
  'meta_reflection',    // Skill∞-style reflection about the skill library itself
]);
export type ReflectionKind = z.infer<typeof ReflectionKindSchema>;

export const ReflectionRecordSchema = z.object({
  id: z.string().min(1),
  episodeId: z.string().min(1),
  runId: z.string().min(1),
  kind: ReflectionKindSchema,
  trigger: ReflectionTriggerSchema,
  createdAt: z.string(),
  /** The raw self-critique text produced by the ModelClient. */
  critique: z.string(),
  /** Structured verdict on the episode as a whole. */
  verdict: z.enum(['success_confirmed', 'failure_diagnosed', 'needs_retry', 'uncertain']),
  /** Short natural-language lessons (1 per bullet) to feed LongTermMemory. */
  lessons: z.array(z.string().min(3).max(2000)).default([]),
  /** Structured trigger->procedure skill candidates proposed by this reflection. */
  skillCandidates: z.array(z.string()).default([]),
  /** Step indices flagged as responsible for the outcome (credit assignment output). */
  blamedSteps: z.array(z.number().int().nonnegative()).default([]),
  creditedSteps: z.array(z.number().int().nonnegative()).default([]),
  /** Root-cause cluster label assigned by the failure analyzer, if any. */
  rootCause: z.string().optional(),
  /** Token usage of the reflection call(s). */
  tokensUsed: z.number().int().nonnegative().default(0),
  schemaVersion: z.number().int().nonnegative().default(1),
});
export type ReflectionArtifact = z.infer<typeof ReflectionRecordSchema>;

/**
 * Structured trigger->procedure candidate returned by the model.
 * The model must emit JSON matching this shape; the extractor repairs +
 * validates with this schema.
 */
export const SkillCandidateSchema = z.object({
  /** Stable human-readable name, e.g. "retry-http-429-with-backoff". */
  name: z
    .string()
    .min(3)
    .max(80)
    .regex(/^[a-z0-9][a-z0-9-]*$/, 'name must be lowercase kebab-case'),
  description: z.string().min(10).max(2000),
  /** Trigger: the situation in which the skill applies. */
  trigger: z.string().min(5).max(2000),
  /** Procedure: the reusable step-by-step procedure to follow. */
  procedure: z.string().min(10).max(20_000),
  /** Optional task-type tag the candidate is scoped to. */
  taskType: z.string().min(1).max(120).optional(),
  /** Model's own confidence in [0,1]. */
  confidence: z.number().min(0).max(1).default(0.5),
  /** Whether the candidate came from a failure or a success. */
  origin: z.enum(['success', 'failure']).default('success'),
  /** Step indices in the source episode supporting this candidate (evidence). */
  evidenceSteps: z.array(z.number().int().nonnegative()).default([]),
  /** Candidate tags for lexical retrieval. */
  tags: z.array(z.string().min(1).max(40)).max(12).default([]),
});
export type SkillCandidate = z.infer<typeof SkillCandidateSchema>;

/** Envelope the model is asked to emit for candidate extraction. */
export const SkillCandidateBatchSchema = z.object({
  candidates: z.array(SkillCandidateSchema).max(10).default([]),
  lessons: z.array(z.string().min(3).max(2000)).max(20).default([]),
  verdict: z.enum(['success_confirmed', 'failure_diagnosed', 'needs_retry', 'uncertain']),
});
export type SkillCandidateBatch = z.infer<typeof SkillCandidateBatchSchema>;

/** One root-cause cluster over failed episodes. */
export const RootCauseClusterSchema = z.object({
  label: z.string().min(3).max(120),
  description: z.string().min(10).max(4000),
  episodeIds: z.array(z.string().min(1)).min(1),
  /** Normalized frequency of this cause among failures analyzed. */
  frequency: z.number().min(0).max(1),
  /** Suggested remediation(s), may reference skill candidates. */
  remediations: z.array(z.string()).default([]),
});
export type RootCauseCluster = z.infer<typeof RootCauseClusterSchema>;

/** Per-step credit assignment result. */
export const StepCreditSchema = z.object({
  stepIndex: z.number().int().nonnegative(),
  /** Attribution in [-1, 1]: positive = contributed to success, negative = caused failure. */
  credit: z.number().min(-1).max(1),
  rationale: z.string().max(2000).default(''),
  /** Whether the credit was assigned heuristically (fast path) or via the model. */
  method: z.enum(['heuristic', 'model']).default('heuristic'),
});
export type StepCredit = z.infer<typeof StepCreditSchema>;

/** Output of a full credit-assignment pass over one episode. */
export const CreditAssignmentSchema = z.object({
  episodeId: z.string().min(1),
  credits: z.array(StepCreditSchema),
  /** Steps with the most negative credit — actionable blame set. */
  blameSet: z.array(z.number().int().nonnegative()).default([]),
  /** Steps with the most positive credit — reusable success set. */
  creditSet: z.array(z.number().int().nonnegative()).default([]),
});
export type CreditAssignmentResult = z.infer<typeof CreditAssignmentSchema>;
