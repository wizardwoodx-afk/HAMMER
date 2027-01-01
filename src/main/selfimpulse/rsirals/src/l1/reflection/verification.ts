/**
 * Lesson verification (Reflexion follow-through, arXiv:2607.13104 taxonomy):
 * extracted lessons are hypotheses — the LessonVerifier re-checks them against
 * subsequent episode evidence (did lessons correlate with improved outcomes?),
 * adjusts confidence, and flags contradicted lessons for the consolidator.
 */
import type { LongTermMemoryStore } from '../memory/store.js';
import type { ReplayStore } from '../memory/store.js';
import type { MemoryItem } from '../schemas/memory.js';
import type { EpisodeRecord } from '../schemas/episode.js';
import { clamp, tokenize, nowIso } from '../utils.js';

export interface VerificationOptions {
  /** Similarity (token overlap) required to treat a memory as relevant to an episode. */
  relevanceThreshold?: number;
  /** Lessons must be supported by at least this many corroborating episodes to be promoted. */
  corroborationForPromotion?: number;
  /** Confidence increment per corroboration. */
  confidenceStep?: number;
  /** Confidence decrement when contradicted. */
  contradictionStep?: number;
  /** Minimum episodes observed before any verdict is emitted. */
  minEpisodes?: number;
}

const DEFAULTS: Required<VerificationOptions> = {
  relevanceThreshold: 0.15,
  corroborationForPromotion: 2,
  confidenceStep: 0.1,
  contradictionStep: 0.25,
  minEpisodes: 2,
};

export type LessonVerdict = 'supported' | 'contradicted' | 'unverifiable';

export interface LessonVerification {
  memoryId: string;
  lesson: string;
  verdict: LessonVerdict;
  /** Supporting episodes (outcome success after applying the lesson). */
  corroboratingEpisodes: string[];
  /** Contradicting episodes (failure where the lesson was relevant). */
  contradictingEpisodes: string[];
  /** Confidence after adjustment, clamped to [0,1]. */
  adjustedConfidence: number;
  /** Whether the lesson should be promoted to 'pinned' (well-evidenced). */
  promote: boolean;
  /** Whether the lesson should be dropped by the consolidator. */
  drop: boolean;
  explanation: string;
}

/** Token-set overlap ratio used for lesson→episode relevance. */
function relevance(lesson: string, episode: EpisodeRecord): number {
  const lessonTokens = new Set(tokenize(lesson));
  const episodeTokens = new Set(tokenize(`${episode.taskInput} ${episode.taskOutput} ${episode.steps.map((s) => s.content).join(' ').slice(0, 4000)}`));
  if (lessonTokens.size === 0) return 0;
  let hit = 0;
  for (const t of lessonTokens) if (episodeTokens.has(t)) hit++;
  return hit / lessonTokens.size;
}

/** Symmetric token overlap between two texts (min-set intersection ratio). */
function textOverlap(a: string, b: string): number {
  const ta = new Set(tokenize(a));
  const tb = new Set(tokenize(b));
  if (ta.size === 0 || tb.size === 0) return 0;
  let inter = 0;
  for (const t of ta) if (tb.has(t)) inter++;
  return inter / Math.min(ta.size, tb.size);
}

/**
 * The verifier: correlate stored lessons with subsequent replay entries and
 * episodes to adjust confidence, promote strongly-evidenced lessons and flag
 * contradicted ones for eviction.
 */
export class LessonVerifier {
  private readonly opts: Required<VerificationOptions>;
  constructor(
    private readonly memory: LongTermMemoryStore,
    private readonly replay: ReplayStore,
    options: VerificationOptions = {},
  ) {
    this.opts = { ...DEFAULTS, ...options };
  }

  /**
   * Verify all unpinned 'lesson' memories against episodes that arrived after
   * each lesson's last source episode. Returns per-lesson verdicts and applies
   * confidence updates to the store.
   */
  async verify(episodes: EpisodeRecord[], signal?: AbortSignal): Promise<LessonVerification[]> {
    const lessons = (await this.memory.list({ kinds: ['lesson'], limit: 500 }, signal)).filter((m) => !m.pinned);
    const results: LessonVerification[] = [];
    for (const lesson of lessons) {
      signal?.throwIfAborted();
      const verification = await this.verifyOne(lesson, episodes, signal);
      await this.apply(verification, lesson, signal);
      results.push(verification);
    }
    return results;
  }

  /** Verify a single lesson against the episode corpus. */
  async verifyOne(
    lesson: MemoryItem,
    episodes: EpisodeRecord[],
    signal?: AbortSignal,
  ): Promise<LessonVerification> {
    // Only consider episodes not already used as the lesson's own sources.
    const later = episodes.filter((e) => !lesson.sourceEpisodes.includes(e.id));
    const corroborating: string[] = [];
    const contradicting: string[] = [];
    let relevantCount = 0;
    for (const ep of later) {
      signal?.throwIfAborted();
      const rel = relevance(lesson.content, ep);
      if (rel < this.opts.relevanceThreshold) continue;
      relevantCount++;
      // Replay entry records whether the lesson was attached during that run.
      const replayed = await this.replayEntry(ep.id, signal);
      const lessonApplied = replayed?.lessons.some((l) => textOverlap(l, lesson.content) > 0.5) ?? false;
      if (ep.outcome === 'success') corroborating.push(ep.id);
      else if (ep.outcome === 'failure' && lessonApplied) contradicting.push(ep.id);
    }
    let verdict: LessonVerdict;
    let explanation: string;
    if (relevantCount < this.opts.minEpisodes) {
      verdict = 'unverifiable';
      explanation = `only ${relevantCount} relevant episode(s) since creation — insufficient evidence`;
    } else if (corroborating.length >= contradicting.length + this.opts.corroborationForPromotion - 1 && contradicting.length === 0) {
      verdict = 'supported';
      explanation = `${corroborating.length} corroborating episode(s), none contradicting`;
    } else if (contradicting.length > corroborating.length) {
      verdict = 'contradicted';
      explanation = `${contradicting.length} contradicting failure(s) vs ${corroborating.length} corroboration(s)`;
    } else {
      verdict = 'supported';
      explanation = `${corroborating.length} corroboration(s) vs ${contradicting.length} contradiction(s)`;
    }
    let adjusted = lesson.confidence;
    if (verdict === 'supported') adjusted += this.opts.confidenceStep * corroborating.length;
    if (verdict === 'contradicted') adjusted -= this.opts.contradictionStep * contradicting.length;
    adjusted = clamp(adjusted, 0, 1);
    return {
      memoryId: lesson.id,
      lesson: lesson.content,
      verdict,
      corroboratingEpisodes: corroborating,
      contradictingEpisodes: contradicting,
      adjustedConfidence: adjusted,
      promote: verdict === 'supported' && corroborating.length >= this.opts.corroborationForPromotion,
      drop: verdict === 'contradicted' && adjusted <= 0.1,
      explanation,
    };
  }

  /** Apply the verdict to the store (confidence update / pin). */
  private async apply(v: LessonVerification, lesson: MemoryItem, signal?: AbortSignal): Promise<void> {
    const updated: MemoryItem = {
      ...lesson,
      confidence: v.adjustedConfidence,
      pinned: v.promote ? true : lesson.pinned,
      updatedAt: nowIso(),
    };
    if (v.drop) await this.memory.delete(lesson.id, signal);
    else await this.memory.upsert(updated, signal);
  }

  private async replayEntry(episodeId: string, signal?: AbortSignal) {
    const all = await this.replay.list(signal);
    return all.find((e) => e.episodeId === episodeId) ?? null;
  }
}

/** Convenience: verify a fresh batch of lessons before they are written. */
export function preWriteLessonCheck(
  candidateLessons: string[],
  existing: MemoryItem[],
  similarityThreshold = 0.6,
): { accepted: string[]; duplicatesOf: string[] } {
  const accepted: string[] = [];
  const duplicatesOf: string[] = [];
  const existingLessons = existing.filter((m) => m.kind === 'lesson');
  for (const lesson of candidateLessons) {
    const lessonTokens = new Set(tokenize(lesson));
    let dup: MemoryItem | null = null;
    for (const m of existingLessons) {
      const mTokens = new Set(tokenize(m.content));
      if (mTokens.size === 0 || lessonTokens.size === 0) continue;
      let inter = 0;
      for (const t of lessonTokens) if (mTokens.has(t)) inter++;
      if (inter / Math.min(mTokens.size, lessonTokens.size) >= similarityThreshold) {
        dup = m;
        break;
      }
    }
    if (dup) duplicatesOf.push(dup.id);
    else accepted.push(lesson);
  }
  return { accepted, duplicatesOf };
}
