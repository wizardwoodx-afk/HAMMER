/**
 * Skill + skill library entry types (L1).
 * Skills are reusable, versioned procedure fragments the agent retrieves and
 * injects into context (SAGE arXiv:2512.17102 §3: skill library with
 * utility-based promotion and eviction).
 */
import { z } from 'zod';
import { ulid } from '../ids/ulid.js';

export const SkillIdSchema = z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/, 'expected ULID');

/** Lifecycle of a skill within the library. */
export const SkillStatusSchema = z.enum(['candidate', 'active', 'deprecated', 'retired']);
export type SkillStatus = z.infer<typeof SkillStatusSchema>;

/** What kind of capability the skill encodes. */
export const SkillKindSchema = z.enum(['procedure', 'heuristic', 'prompt-template', 'tool-recipe', 'guard']);
export type SkillKind = z.infer<typeof SkillKindSchema>;

/** A versioned skill: the atomic unit of L1 improvement. */
export const SkillSchema = z.object({
  id: SkillIdSchema,
  /** Stable human name; unique among active skills. */
  name: z.string().min(1).max(200),
  /** What the skill does and when to use it (retrieval-relevant). */
  description: z.string().max(4000),
  kind: SkillKindSchema,
  status: SkillStatusSchema,
  /** Monotonic version; bumped on edit. */
  version: z.number().int().positive(),
  /** Instruction body injected into prompts. */
  body: z.string().max(32000),
  /** Structured trigger conditions. */
  triggers: z.array(z.object({
    /** Natural-language trigger description. */
    when: z.string(),
    /** Optional tool name that gates this skill. */
    toolName: z.string().optional(),
  })).max(20).default([]),
  /** Tags for filtering/retrieval. */
  tags: z.array(z.string().min(1).max(64)).max(32).default([]),
  /** Utility score in [0,1], EMA over episodes that used the skill. */
  utility: z.number().min(0).max(1),
  /** Times the skill was retrieved. */
  retrievalCount: z.number().int().nonnegative(),
  /** Times the skill measurably improved an episode return. */
  successCount: z.number().int().nonnegative(),
  /** ULID of creation. */
  createdAt: z.string().length(26),
  /** ULID of last modification. */
  updatedAt: z.string().length(26),
  /** Parent skill this was derived from (skill composition chains). */
  derivedFrom: SkillIdSchema.optional(),
  /** Content hash of (name+version+body) for dedup. */
  contentHash: z.string().length(16),
});
export type Skill = z.infer<typeof SkillSchema>;

/** Library entry: skill + provenance linking it to its supporting evidence. */
export const SkillLibraryEntrySchema = z.object({
  skill: SkillSchema,
  /** Episode ids that supplied evidence for the current utility estimate. */
  evidenceEpisodeIds: z.array(z.string()).max(500).default([]),
  /** Reflection ids that proposed or refined the skill. */
  reflectionIds: z.array(z.string()).max(100).default([]),
  /** Storage-layer metadata. */
  libraryMeta: z.object({
    /** Embedding vector id, resolved by infra (never inline vectors here). */
    embeddingRef: z.string().optional(),
    /** Last eviction review ULID. */
    lastReviewedAt: z.string().length(26).optional(),
    evictionCandidate: z.boolean().default(false),
  }).prefault({}),
});
export type SkillLibraryEntry = z.infer<typeof SkillLibraryEntrySchema>;

/** Construct a Skill with generated ids and defaults. */
export function makeSkill(input: {
  name: string;
  description: string;
  kind: SkillKind;
  body: string;
  status?: SkillStatus;
  utility?: number;
  triggers?: Skill['triggers'];
  tags?: string[];
  derivedFrom?: string;
  contentHash: string;
}): Skill {
  const now = ulid();
  return SkillSchema.parse({
    id: now,
    name: input.name,
    description: input.description,
    kind: input.kind,
    status: input.status ?? 'candidate',
    version: 1,
    body: input.body,
    triggers: input.triggers ?? [],
    tags: input.tags ?? [],
    utility: input.utility ?? 0.5,
    retrievalCount: 0,
    successCount: 0,
    createdAt: now,
    updatedAt: now,
    ...(input.derivedFrom !== undefined ? { derivedFrom: input.derivedFrom } : {}),
    contentHash: input.contentHash,
  });
}

/** Utility decay per SAGE §3.2: exponential half-life per episode. */
export function decayUtility(current: number, episodesSinceUse: number, halfLifeEpisodes: number): number {
  return current * Math.pow(0.5, episodesSinceUse / Math.max(1, halfLifeEpisodes));
}

/** EMA utility update after an episode using the skill returned `score` in [0,1]. */
export function updateUtility(current: number, score: number, alpha = 0.2): number {
  const next = current + alpha * (Math.min(1, Math.max(0, score)) - current);
  return Math.min(1, Math.max(0, next));
}
