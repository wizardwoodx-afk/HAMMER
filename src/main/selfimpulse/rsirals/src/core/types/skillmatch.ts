/**
 * Skill retrieval query/match types + scoring (L1).
 * Combines embedding-free lexical signals with utility and trigger matching
 * into a single retrieval score; infra may pass an embedding cosine.
 */
import { z } from 'zod';
import type { Skill } from './skill.js';

/** A retrieval query issued per agent step. */
export const SkillQuerySchema = z.object({
  /** Current task description. */
  task: z.string().max(8000),
  /** Recent step summary (what just happened). */
  recentContext: z.string().max(4000).optional(),
  /** Tool name being considered, to match tool-recipe skills. */
  toolName: z.string().optional(),
  /** Hard cap on matches returned. */
  topK: z.number().int().positive().max(50).default(5),
  /** Minimum score to include a skill. */
  threshold: z.number().min(0).max(1).default(0.55),
});
export type SkillQuery = z.infer<typeof SkillQuerySchema>;

/** One scored match. */
export interface SkillMatch {
  skill: Skill;
  /** Combined score in [0,1]. */
  score: number;
  /** Lexical overlap component. */
  lexicalScore: number;
  /** Utility component. */
  utilityScore: number;
  /** Trigger-text match component. */
  triggerScore: number;
  /** Embedding cosine provided by infra (undefined when unavailable). */
  embeddingScore?: number;
}

export interface ScoreSkillOptions {
  /** Embedding cosine supplied by infra, if any. */
  embeddingScore?: number;
}

/**
 * Combined skill score (SAGE §3.3 retrieval). Weights renormalize so the
 * absence of an embedding signal does not bias against the skill.
 */
export function scoreSkill(
  skill: Skill,
  query: SkillQuery,
  opts: ScoreSkillOptions,
  lexical: (a: string, b: string) => number,
): SkillMatch {
  const context = query.task + ' ' + (query.recentContext ?? '');
  const lexicalScore = Math.max(
    lexical(skill.name + ' ' + skill.description, context),
    lexical(skill.body, query.task),
  );
  const triggerScore = skill.triggers.reduce((best, t) => {
    if (t.toolName && query.toolName && t.toolName !== query.toolName) return best;
    return Math.max(best, lexical(t.when, context));
  }, 0);
  const utilityScore = skill.utility;
  const hasEmbedding = opts.embeddingScore !== undefined;
  const weights = hasEmbedding
    ? { lexical: 0.25, trigger: 0.2, embedding: 0.3, utility: 0.25 }
    : { lexical: 0.35, trigger: 0.25, embedding: 0, utility: 0.4 };
  const score =
    weights.lexical * lexicalScore +
    weights.trigger * triggerScore +
    weights.embedding * (opts.embeddingScore ?? 0) +
    weights.utility * utilityScore;
  return {
    skill,
    score,
    lexicalScore,
    utilityScore,
    triggerScore,
    ...(hasEmbedding ? { embeddingScore: opts.embeddingScore } : {}),
  };
}

/** Rank matches and cut at topK/threshold. */
export function rankMatches(matches: SkillMatch[], query: SkillQuery): SkillMatch[] {
  return matches
    .filter((m) => m.score >= query.threshold)
    .sort((a, b) => b.score - a.score)
    .slice(0, query.topK);
}
