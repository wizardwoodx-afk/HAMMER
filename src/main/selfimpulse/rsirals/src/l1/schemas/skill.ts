/**
 * Zod schemas for the versioned skill library (SAGE, arXiv:2512.17102).
 * A skill is a markdown-body ("skill.md style") procedure with versioned
 * metadata, trigger conditions, subskill links and an embeddings vector slot.
 */
import { z } from 'zod';

export const SkillStatusSchema = z.enum(['draft', 'active', 'deprecated', 'merged', 'quarantined']);
export type SkillStatus = z.infer<typeof SkillStatusSchema>;

/** Origin of a skill, per SAGE's generation sources. */
export const SkillOriginSchema = z.enum(['extraction', 'composition', 'manual', 'meta']);
export type SkillOrigin = z.infer<typeof SkillOriginSchema>;

export const SkillMetadataSchema = z.object({
  name: z.string().min(3).max(80).regex(/^[a-z0-9][a-z0-9-]*$/),
  description: z.string().min(10).max(4000),
  /** Trigger condition — when to apply this skill (natural language). */
  trigger: z.string().min(5).max(4000),
  taskType: z.string().max(120).optional(),
  tags: z.array(z.string().min(1).max(40)).max(16).default([]),
  origin: SkillOriginSchema.default('extraction'),
  /** Ids of subskills this skill is composed from (composition DAG). */
  subskillIds: z.array(z.string()).default([]),
  /** Ids of skills merged into this one (merge provenance). */
  mergedFrom: z.array(z.string()).default([]),
  /** True for Skill∞-style meta-skills (change how skills are generated). */
  isMeta: z.boolean().default(false),
  /** Applicable meta-operation for meta-skills: 'generate' | 'update' | 'filter'. */
  metaOperation: z.enum(['generate', 'update', 'filter']).optional(),
  author: z.string().default('l1-reflector'),
  schemaVersion: z.number().int().nonnegative().default(1),
});
export type SkillMetadata = z.infer<typeof SkillMetadataSchema>;

/** Usage statistics tracked by the SAGE Usage operation. */
export const SkillUsageStatsSchema = z.object({
  /** Total times this skill was retrieved and injected into a rollout. */
  retrievals: z.number().int().nonnegative().default(0),
  /** Times its guidance was actually applied (rollout recorded usage). */
  applications: z.number().int().nonnegative().default(0),
  successes: z.number().int().nonnegative().default(0),
  failures: z.number().int().nonnegative().default(0),
  /** Decayed success rate (SAGE Eq.: recency-weighted success ratio). */
  decayedSuccessRate: z.number().min(0).max(1).default(0),
  /** Raw success rate over the last N applications. */
  recentSuccessRate: z.number().min(0).max(1).default(0),
  /** EDGE rollout-gain estimate: mean reward delta when reused vs baseline. */
  meanRolloutGain: z.number().default(0),
  /** Timestamp of the most recent reuse (ISO). */
  lastUsedAt: z.string().optional(),
  /** History of (epoch, success) pairs, bounded by maxHistory. */
  history: z
    .array(z.object({ at: z.string(), success: z.boolean(), gain: z.number().optional() }))
    .default([]),
});
export type SkillUsageStats = z.infer<typeof SkillUsageStatsSchema>;

/** One version of a skill body. Immutable once written. */
export const SkillVersionSchema = z.object({
  version: z.number().int().positive(),
  /** skill.md-style body: full markdown procedure. */
  body: z.string().min(20).max(100_000),
  createdAt: z.string(),
  /** Episode ids whose evidence supports this version (Save policy input). */
  evidenceEpisodes: z.array(z.string()).default([]),
  /** Short changelog describing what changed vs the previous version. */
  changelog: z.string().max(2000).default(''),
  /** Digest of the body for change detection. */
  digest: z.string().min(8),
});
export type SkillVersionRecord = z.infer<typeof SkillVersionSchema>;

/** Full stored skill = metadata + all versions + usage stats + embedding slot. */
export const SkillEntrySchema = z.object({
  id: z.string().min(1),
  metadata: SkillMetadataSchema,
  status: SkillStatusSchema.default('draft'),
  /** Currently active version number. */
  version: z.number().int().positive().default(1),
  versions: z.array(SkillVersionSchema).min(1),
  usage: SkillUsageStatsSchema.prefault({}),
  /** Embedding vector of trigger+description+body head; empty when not embedded. */
  embedding: z.array(z.number()).default([]),
  /** Epoch counter used for recency decay. */
  epoch: z.number().int().nonnegative().default(0),
  createdAt: z.string(),
  updatedAt: z.string(),
  /** Deprecation/merge pointer when status is deprecated/merged. */
  supersededBy: z.string().optional(),
});
export type SkillEntry = z.infer<typeof SkillEntrySchema>;

/** Retrieval query for the hybrid (embedding + BM25) skill retriever. */
export const SkillQuerySchema = z.object({
  /** Natural-language task/situation description. */
  text: z.string().min(1),
  taskType: z.string().optional(),
  tags: z.array(z.string()).optional(),
  limit: z.number().int().positive().max(64).default(5),
  /** Minimum decayedSuccessRate for 'active' skills to be eligible. */
  minSuccessRate: z.number().min(0).max(1).default(0),
  includeDeprecated: z.boolean().default(false),
  includeMeta: z.boolean().default(false),
  /** Hybrid weight of embedding score vs BM25 score in [0,1] (1 = embedding only). */
  semanticWeight: z.number().min(0).max(1).default(0.7),
});
export type SkillQuery = z.infer<typeof SkillQuerySchema>;
/** Input form (fields with defaults optional) — accepted by retriever APIs. */
export type SkillQueryInput = z.input<typeof SkillQuerySchema>;

/** A retrieved skill with its match score. */
export const SkillMatchSchema = z.object({
  skillId: z.string(),
  score: z.number().min(0),
  semanticScore: z.number().min(0),
  lexicalScore: z.number().min(0),
  version: z.number().int().positive(),
});
export type SkillMatch = z.infer<typeof SkillMatchSchema>;

/** Skill∞-style meta-skill gate: config must explicitly enable meta-skills. */
export const MetaSkillConfigSchema = z.object({
  enabled: z.boolean().default(false),
  /** Max meta-skills the library may hold (small by design). */
  maxMetaSkills: z.number().int().positive().max(50).default(8),
  /** Whether meta-skills may modify the Generation prompt itself. */
  allowGenerationMutation: z.boolean().default(false),
});
export type MetaSkillConfig = z.infer<typeof MetaSkillConfigSchema>;

/** Serialization helpers. */
export function parseSkillEntry(raw: unknown): SkillEntry {
  const res = SkillEntrySchema.safeParse(raw);
  if (!res.success) {
    const issues = res.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`invalid skill entry: ${issues}`);
  }
  return res.data;
}
