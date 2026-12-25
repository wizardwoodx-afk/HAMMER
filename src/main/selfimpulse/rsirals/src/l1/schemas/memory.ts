/**
 * Zod schemas for the L1 memory subsystem: WorkingMemory (per-run scratchpad),
 * LongTermMemory (facts / preferences / lessons) and the ExperienceReplayBuffer
 * with EDGE-style guidance packs.
 */
import { z } from 'zod';

/** Kind of long-term memory item. */
export const MemoryKindSchema = z.enum(['fact', 'preference', 'lesson']);
export type MemoryKind = z.infer<typeof MemoryKindSchema>;

export const MemoryItemSchema = z.object({
  id: z.string().min(1),
  kind: MemoryKindSchema,
  content: z.string().min(1).max(8000),
  /** Optional task-type scoping; empty = global. */
  taskType: z.string().optional(),
  /** Confidence in [0,1]; consolidation raises confidence of merged items. */
  confidence: z.number().min(0).max(1).default(0.5),
  /** Number of times this memory was recalled/injected. */
  recallCount: z.number().int().nonnegative().default(0),
  /** Number of distinct source memories merged into this one. */
  mergeCount: z.number().int().nonnegative().default(1),
  /** Episode ids that produced/validated this memory. */
  sourceEpisodes: z.array(z.string()).default([]),
  createdAt: z.string(),
  updatedAt: z.string(),
  /** Pin memories survive capacity eviction and consolidation merges. */
  pinned: z.boolean().default(false),
  /** Duplicate-detection vector (set by the consolidation job when embeddings exist). */
  embedding: z.array(z.number()).default([]),
});
export type MemoryItem = z.infer<typeof MemoryItemSchema>;

export const LongTermMemoryQuerySchema = z.object({
  kinds: z.array(MemoryKindSchema).optional(),
  taskType: z.string().optional(),
  /** Free-text filter (substring over content). */
  textContains: z.string().optional(),
  minConfidence: z.number().min(0).max(1).default(0),
  limit: z.number().int().positive().max(500).default(20),
});
export type LongTermMemoryQueryInput = z.input<typeof LongTermMemoryQuerySchema>;
export type LongTermMemoryQuery = z.infer<typeof LongTermMemoryQuerySchema>;

/** One entry in the prioritized experience replay buffer. */
export const ExperienceEntrySchema = z.object({
  id: z.string().min(1),
  episodeId: z.string().min(1),
  taskType: z.string(),
  /** Outcome-derived priority (see ExperienceReplayBuffer). */
  priority: z.number().min(0).default(0),
  /** Reward surprise |r - r̄| used for priority (EDGE). */
  surprise: z.number().min(0).default(0),
  reward: z.number().min(0).max(1).default(0),
  outcome: z.enum(['success', 'failure', 'partial']),
  /** Compacted transcript head used to build guidance packs. */
  transcriptHead: z.string().max(20_000).default(''),
  /** Lessons attached when the entry was captured. */
  lessons: z.array(z.string()).default([]),
  /** Times this entry was sampled into a guidance pack. */
  sampleCount: z.number().int().nonnegative().default(0),
  createdAt: z.string(),
  /** Alpha-scaled decay of priority each new arrival; keeps buffer non-stale. */
  epoch: z.number().int().nonnegative().default(0),
});
export type ExperienceEntry = z.infer<typeof ExperienceEntrySchema>;

/** EDGE-style "guidance pack": a compact retrieval-to-guidance artifact injected
 *  into future rollouts (prompt prefix) built from replayed experiences. */
export const GuidancePackSchema = z.object({
  id: z.string().min(1),
  builtAt: z.string(),
  query: z.string(),
  taskType: z.string().optional(),
  /** Skill bodies/snippets selected from the skill library. */
  skills: z
    .array(
      z.object({
        skillId: z.string(),
        name: z.string(),
        trigger: z.string(),
        bodyExcerpt: z.string().max(4000),
        score: z.number().min(0),
      }),
    )
    .default([]),
  /** Relevant replayed experiences (episode summaries + lessons). */
  experiences: z
    .array(
      z.object({
        episodeId: z.string(),
        outcome: z.enum(['success', 'failure', 'partial']),
        summary: z.string().max(4000),
        lessons: z.array(z.string()).default([]),
        priority: z.number().min(0),
      }),
    )
    .default([]),
  /** Long-term memory items relevant to the query. */
  memories: z
    .array(z.object({ id: z.string(), kind: z.string(), content: z.string().max(2000) }))
    .default([]),
  /** Token-budget estimate of the rendered pack. */
  estimatedTokens: z.number().int().nonnegative().default(0),
});
export type GuidancePack = z.infer<typeof GuidancePackSchema>;

/** WorkingMemory entry — per-run scratchpad with a hard budget. */
export const WorkingMemoryEntrySchema = z.object({
  id: z.string().min(1),
  role: z.enum(['system_note', 'observation', 'plan', 'skill_hint', 'retrieved', 'reflection']),
  content: z.string().max(64_000),
  /** Approximate token cost used against the budget. */
  tokens: z.number().int().nonnegative(),
  createdAt: z.string(),
  /** Optional key for lookup/overwrite semantics. */
  key: z.string().optional(),
  /** Lower = evicted first when budget is exceeded (importance × recency). */
  salience: z.number().min(0).max(1).default(0.5),
});
export type WorkingMemoryEntry = z.infer<typeof WorkingMemoryEntrySchema>;

/** Result of a consolidation merge operation over long-term memory. */
export const ConsolidationReportSchema = z.object({
  ranAt: z.string(),
  scanned: z.number().int().nonnegative(),
  mergedPairs: z.number().int().nonnegative(),
  evicted: z.number().int().nonnegative(),
  /** Human-readable list of merge actions taken. */
  actions: z.array(z.string()).default([]),
});
export type ConsolidationReport = z.infer<typeof ConsolidationReportSchema>;
