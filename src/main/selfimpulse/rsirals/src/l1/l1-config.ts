/**
 * L1 configuration schema: one Zod-validated config for the whole Reflect /
 * Memory / Skill layer. Validates engine options, scheduler schedules, save
 * policy, EDGE thresholds, meta-skills, budgets and cost models with sane
 * defaults; `resolveL1Config` merges user config over defaults and narrows the
 * types so the engine needs no defensive re-validation.
 */
import { z } from 'zod';

export const SchedulerScheduleSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('every-episodes'), count: z.number().int().positive().max(10_000) }),
  z.object({ kind: z.literal('failure-streak'), length: z.number().int().positive().max(1000) }),
  z.object({ kind: z.literal('interval'), spec: z.string().min(2).max(20) }),
]);
export type SchedulerSchedule = z.infer<typeof SchedulerScheduleSchema>;

export const SchedulerConfigSchema = z.object({
  schedules: z.array(SchedulerScheduleSchema).max(16).default([]),
  /** Pause the scheduler after N consecutive processing errors (0 = never). */
  errorBreakerLimit: z.number().int().nonnegative().default(5),
});
export type L1SchedulerConfig = z.infer<typeof SchedulerConfigSchema>;

export const SavePolicySchema = z.object({
  /** Require at least this many supporting episodes for Save. */
  minEvidenceEpisodes: z.number().int().nonnegative().default(1),
  /** Require a positive reward on at least one evidence episode. */
  requirePositiveEvidence: z.boolean().default(false),
  /** Reject bodies longer than this. */
  maxBodyLength: z.number().int().positive().max(100_000).default(20_000),
  /** Max skills saved per episode (anti-library-bloat). */
  maxSavesPerEpisode: z.number().int().positive().default(5),
  /** Auto-quarantine skills whose validation fails post-save. */
  quarantineOnInvalid: z.boolean().default(true),
});
export type L1SavePolicy = z.infer<typeof SavePolicySchema>;

export const EdgeConfigSchema = z.object({
  /** Rollout-gain threshold: skills below it after minApplications are downweighted. */
  minRolloutGain: z.number().min(-1).max(1).default(0.05),
  /** Applications before a skill becomes eligible for EDGE evaluation. */
  minApplications: z.number().int().nonnegative().default(5),
  /** Epochs of zero retrievals before a skill is deprecated. */
  staleEpochs: z.number().int().positive().default(30),
  /** Delete (true) vs only deprecate/downweight (false) on severe failure. */
  allowDelete: z.boolean().default(false),
  /** Cap on downweights per sweep (bounds blast radius). */
  maxActionsPerSweep: z.number().int().positive().default(8),
});
export type L1EdgeConfig = z.infer<typeof EdgeConfigSchema>;

export const MetaSkillSettingsSchema = z.object({
  enabled: z.boolean().default(false),
  maxMetaSkills: z.number().int().positive().max(50).default(8),
  allowGenerationMutation: z.boolean().default(false),
  /** Reflect on the library at least this often (epochs). */
  reflectEveryEpochs: z.number().int().positive().default(10),
});
export type L1MetaSkillSettings = z.infer<typeof MetaSkillSettingsSchema>;

export const CostModelSchema = z.object({
  inputCostPerK: z.number().min(0).default(0),
  outputCostPerK: z.number().min(0).default(0),
  cachedInputCostPerK: z.number().min(0).default(0),
  cachedInputFraction: z.number().min(0).max(1).default(0),
});
export type L1CostModel = z.infer<typeof CostModelSchema>;

export const L1ConfigSchema = z.object({
  offline: z.boolean().default(false),
  /** Reflection scheduler. */
  scheduler: SchedulerConfigSchema.prefault({
    schedules: [
      { kind: 'every-episodes', count: 10 },
      { kind: 'failure-streak', length: 3 },
    ],
  }),
  savePolicy: SavePolicySchema.prefault({}),
  edge: EdgeConfigSchema.prefault({}),
  metaSkills: MetaSkillSettingsSchema.prefault({ enabled: false }),
  /** Episode compaction threshold (0 = manual only). */
  compactionThreshold: z.number().int().nonnegative().default(300),
  /** Memory consolidation cadence (episodes between runs; 0 = manual). */
  consolidationEvery: z.number().int().nonnegative().default(25),
  /** Working memory budget in tokens. */
  workingMemoryTokens: z.number().int().positive().default(8000),
  /** Guidance pack token budget. */
  guidanceTokens: z.number().int().positive().default(1500),
  /** Per-episode spend budget (all optional; unset = unchecked). */
  episodeBudget: z
    .object({
      maxTokensPerEpisode: z.number().int().positive().optional(),
      maxDurationMs: z.number().nonnegative().optional(),
      maxSteps: z.number().int().positive().optional(),
      maxCostUsd: z.number().nonnegative().optional(),
    })
    .prefault({}),
  costModel: CostModelSchema.prefault({}),
  /** Verifier options for lesson verification. */
  verification: z
    .object({
      relevanceThreshold: z.number().min(0).max(1).default(0.15),
      minEpisodes: z.number().int().positive().default(2),
    })
    .prefault({}),
});
export type L1ConfigInput = z.input<typeof L1ConfigSchema>;
export type L1Config = z.infer<typeof L1ConfigSchema>;

/** Parse + validate an L1 config; throws a descriptive error on invalid input. */
export function parseL1Config(raw: unknown): L1Config {
  const res = L1ConfigSchema.safeParse(raw ?? {});
  if (!res.success) {
    const issues = res.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`invalid L1 config: ${issues}`);
  }
  return res.data;
}

/**
 * Merge a partial user config over the resolved defaults. Deep-merges one
 * level for the nested policy objects (user overrides win field-by-field).
 */
export function resolveL1Config(user: L1ConfigInput = {}): L1Config {
  const base = parseL1Config({});
  const res = L1ConfigSchema.safeParse({
    ...base,
    ...user,
    scheduler: { ...base.scheduler, ...(user.scheduler ?? {}) },
    savePolicy: { ...base.savePolicy, ...(user.savePolicy ?? {}) },
    edge: { ...base.edge, ...(user.edge ?? {}) },
    metaSkills: { ...base.metaSkills, ...(user.metaSkills ?? {}) },
    episodeBudget: { ...base.episodeBudget, ...(user.episodeBudget ?? {}) },
    costModel: { ...base.costModel, ...(user.costModel ?? {}) },
    verification: { ...base.verification, ...(user.verification ?? {}) },
  });
  if (!res.success) {
    const issues = res.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`invalid merged L1 config: ${issues}`);
  }
  return res.data;
}

/** Convert the resolved config into the engine's constructor inputs. */
export function toEngineConfig(cfg: L1Config): {
  scheduler: { schedules: SchedulerSchedule[] };
  savePolicy: L1SavePolicy;
  edge: L1EdgeConfig;
  metaSkills: L1MetaSkillSettings;
  compactionThreshold: number;
  consolidationEvery: number;
} {
  return {
    scheduler: cfg.scheduler,
    savePolicy: cfg.savePolicy,
    edge: cfg.edge,
    metaSkills: cfg.metaSkills,
    compactionThreshold: cfg.compactionThreshold,
    consolidationEvery: cfg.consolidationEvery,
  };
}

/** Serialize the config for persistence (JSON-safe). */
export function serializeL1Config(cfg: L1Config): string {
  return JSON.stringify(cfg, null, 2);
}
