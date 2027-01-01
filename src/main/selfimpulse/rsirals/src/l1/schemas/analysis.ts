/**
 * Zod schemas for L1 analysis subsystems: the capability self-model,
 * prospective memory (intentions), skill benchmark test cases and the
 * windowed improvement report. All persistence/IPC boundaries validate here.
 */
import { z } from 'zod';

// ---- capability self-model -------------------------------------------------

/** Per-task-type competence estimate maintained by the CapabilitySelfModel. */
export const CompetenceSchema = z.object({
  taskType: z.string().min(1),
  /** EMA of success indicator (1 success / 0 failure / 0.5 partial). */
  emaSuccess: z.number().min(0).max(1),
  /** Number of episodes contributing to the estimate. */
  episodesSeen: z.number().int().nonnegative(),
  /** Mean reward of contributing episodes. */
  meanReward: z.number().min(0).max(1),
  /** Mean episode duration of contributing episodes. */
  meanDurationMs: z.number().nonnegative(),
  /** Failure streak length ending at the latest observation. */
  currentFailureStreak: z.number().int().nonnegative(),
  /** When this estimate was last updated (ISO). */
  updatedAt: z.string(),
});
export type Competence = z.infer<typeof CompetenceSchema>;

export const SelfModelSnapshotSchema = z.object({
  generatedAt: z.string(),
  /** Competence per observed task type, sorted by competence desc. */
  competencies: z.array(CompetenceSchema),
  /** Global EMA success across all task types. */
  overallSuccess: z.number().min(0).max(1),
  /** Task types flagged as regressing (competence dropped ≥ threshold). */
  regressing: z.array(z.string()),
  /** Task types the agent has not attempted long enough to estimate. */
  underobserved: z.array(z.string()),
});
export type SelfModelSnapshot = z.infer<typeof SelfModelSnapshotSchema>;

// ---- prospective memory ----------------------------------------------------

/** Trigger conditions for a prospective-memory intention. */
export const IntentionTriggerSchema = z.object({
  /** Fire when the incoming episode's task type equals this value. */
  taskTypeEquals: z.string().optional(),
  /** Fire when the task input contains this substring (case-insensitive). */
  textContains: z.string().min(3).optional(),
  /** Fire when the episode carries this tag. */
  hasTag: z.string().optional(),
  /** Fire when a tool with this name appears in the planned steps. */
  toolNamed: z.string().optional(),
});
export type IntentionTrigger = z.infer<typeof IntentionTriggerSchema>;

export const IntentionSchema = z.object({
  id: z.string().min(1),
  /** Actionable reminder text injected into the rollout prompt. */
  action: z.string().min(5).max(2000),
  trigger: IntentionTriggerSchema,
  /** Source episode that created the intention (provenance). */
  sourceEpisodeId: z.string().optional(),
  /** ISO instant after which the intention expires and is pruned. */
  expiresAt: z.string().optional(),
  /** Max firings before auto-removal (0 = unlimited). */
  maxFirings: z.number().int().nonnegative().default(0),
  firings: z.number().int().nonnegative().default(0),
  /** Lower = checked/matched first. */
  priority: z.number().min(0).max(1).default(0.5),
  createdAt: z.string(),
  lastFiredAt: z.string().optional(),
});
export type Intention = z.infer<typeof IntentionSchema>;

// ---- skill benchmarks ------------------------------------------------------

/** A stored test case for one skill (EDGE-style gain evaluation input). */
export const SkillTestCaseSchema = z.object({
  id: z.string().min(1),
  skillId: z.string().min(1),
  /** The situation the skill should handle. */
  input: z.string().min(1).max(8000),
  /** Expected observable outcome (substring check or judge prompt target). */
  expected: z.string().min(1).max(4000),
  /** Free-text scoring rubric for model-judged checks. */
  rubric: z.string().max(2000).optional(),
  createdAt: z.string(),
});
export type SkillTestCase = z.infer<typeof SkillTestCaseSchema>;

export const SkillBenchResultSchema = z.object({
  skillId: z.string(),
  version: z.number().int().positive(),
  ranAt: z.string(),
  cases: z.number().int().nonnegative(),
  passed: z.number().int().nonnegative(),
  /** Fraction passed in [0,1]; 0 when no cases exist. */
  passRate: z.number().min(0).max(1),
  /** Per-case detail. */
  details: z.array(
    z.object({
      caseId: z.string(),
      passed: z.boolean(),
      score: z.number().min(0).max(1),
      reason: z.string().max(1000),
    }),
  ),
  /** True when passRate dropped ≥ regressionThreshold vs the previous run. */
  regressed: z.boolean(),
});
export type SkillBenchResult = z.infer<typeof SkillBenchResultSchema>;

// ---- improvement report ----------------------------------------------------

export const ImprovementReportSchema = z.object({
  generatedAt: z.string(),
  /** Inclusive window bounds (ISO). */
  windowStart: z.string(),
  windowEnd: z.string(),
  episodes: z.number().int().nonnegative(),
  successRate: z.number().min(0).max(1),
  /** Success rate over the first half of the window (baseline). */
  baselineSuccessRate: z.number().min(0).max(1),
  /** Net improvement = latest-half − baseline (may be negative). */
  deltaSuccess: z.number(),
  skillsCreated: z.number().int().nonnegative(),
  skillsDeprecated: z.number().int().nonnegative(),
  lessonsLearned: z.number().int().nonnegative(),
  meanTokensPerEpisode: z.number().nonnegative(),
  /** Top failing task types with their counts. */
  topFailureTaskTypes: z.array(z.object({ taskType: z.string(), count: z.number().int().nonnegative() })),
  /** Narrative markdown rendering is provided by the reporter, not stored here. */
});
export type ImprovementReport = z.infer<typeof ImprovementReportSchema>;

/** Validation helper for untrusted intention payloads. */
export function parseIntention(raw: unknown): Intention {
  const res = IntentionSchema.safeParse(raw);
  if (!res.success) {
    const issues = res.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`invalid intention: ${issues}`);
  }
  return res.data;
}
