/**
 * SkillRetriever — hybrid similarity retrieval over the skill registry:
 * embedding cosine (via the EmbeddingProvider port) fused with BM25 lexical
 * scores; BM25-only fallback when embeddings are unavailable. Applies
 * eligibility filters (status, success-rate floor, tags, task type).
 */
import type { EmbeddingProvider } from '../ports.js';
import { RetrievalFailedError } from '../errors.js';
import { cosine, normalizeSimilarity, clamp } from '../utils.js';
import type { SkillMatch, SkillQueryInput, SkillEntry } from '../schemas/skill.js';
import type { SkillRegistry } from './registry.js';
import { normalizeBm25Scores } from './bm25.js';

export interface RetrieverOptions {
  /** Hard cap on semantic call failures before falling back to BM25-only. */
  maxEmbeddingFailures?: number;
  /** Boost applied to skills previously applied successfully (SAGE usage prior). */
  successPriorBoost?: number;
}

const DEFAULTS: Required<RetrieverOptions> = {
  maxEmbeddingFailures: 3,
  successPriorBoost: 0.1,
};

export class SkillRetriever {
  private readonly opts: Required<RetrieverOptions>;
  private embeddingFailures = 0;

  constructor(
    private readonly registry: SkillRegistry,
    private readonly embeddings?: EmbeddingProvider,
    options: RetrieverOptions = {},
  ) {
    this.opts = { ...DEFAULTS, ...options };
  }

  /**
   * Hybrid retrieval. Returns top-k matches with fused scores in [0,1].
   * Fusion: score = w*semantic + (1-w)*lexical + usagePrior.
   */
  async retrieve(query: SkillQueryInput, signal?: AbortSignal): Promise<SkillMatch[]> {
    const candidates = await this.eligible(query, signal);
    if (candidates.length === 0) return [];
    const limit = query.limit ?? 5;

    const semanticScores = new Map<string, number>();
    if (this.embeddings && this.embeddingFailures < this.opts.maxEmbeddingFailures) {
      // Retry transient embedding failures within one call; each failed attempt
      // advances the failure budget so repeated outages degrade to BM25-only.
      const qvec = await this.tryEmbed(query.text, signal);
      if (qvec) {
        for (const entry of candidates) {
          if (entry.embedding.length === 0) continue;
          semanticScores.set(entry.id, normalizeSimilarity(cosine(qvec, entry.embedding)));
        }
      }
    }

    const lexical = normalizeBm25Scores(
      this.registry.lexicalIndex().search(query.text, candidates.length + limit),
    );
    const lexicalScores = new Map(lexical.map((r) => [r.id, r.score]));

    const weight = clamp(query.semanticWeight ?? 0.7, 0, 1);
    const matches: SkillMatch[] = [];
    for (const entry of candidates) {
      const semantic = semanticScores.get(entry.id) ?? 0;
      const lex = lexicalScores.get(entry.id) ?? 0;
      const usagePrior = usagePriorOf(entry, this.opts.successPriorBoost);
      const fused = clamp(weight * semantic + (1 - weight) * lex + usagePrior, 0, 1);
      matches.push({
        skillId: entry.id,
        score: fused,
        semanticScore: semantic,
        lexicalScore: lex,
        version: entry.version,
      });
    }
    matches.sort((a, b) => b.score - a.score);
    // Zero-score matches carry no usable signal; drop them so callers treat
    // the result as "no applicable skill" rather than an arbitrary top-k.
    return matches.filter((m) => m.score > 0).slice(0, limit);
  }

  /** Embed with bounded retries; returns null when the budget is exhausted. */
  private async tryEmbed(text: string, signal?: AbortSignal): Promise<number[] | null> {
    for (let attempt = 0; attempt < this.opts.maxEmbeddingFailures; attempt++) {
      signal?.throwIfAborted();
      try {
        const res = await this.embeddings!.embed([text], signal);
        if (res.ok && res.value.length === 1) return res.value[0];
        this.embeddingFailures++;
      } catch (err) {
        if (signal?.aborted) throw err;
        this.embeddingFailures++;
      }
      if (this.embeddingFailures >= this.opts.maxEmbeddingFailures) return null;
    }
    return null;
  }

  /**
   * Eligibility filter: status whitelist, task-type/tag affinity,
   * decayedSuccessRate floor, meta-skill inclusion flag.
   */
  private async eligible(query: SkillQueryInput, signal?: AbortSignal): Promise<SkillEntry[]> {
    const all = await this.registry.list(signal);
    return all.filter((e) => {
      if (!query.includeDeprecated && (e.status === 'deprecated' || e.status === 'merged')) return false;
      if (e.status === 'quarantined') return false;
      if (e.metadata.isMeta && !query.includeMeta) return false;
      if (query.taskType && e.metadata.taskType && e.metadata.taskType !== query.taskType) return false;
      if (query.tags && query.tags.length > 0) {
        const overlap = query.tags!.some((t: string) => e.metadata.tags.includes(t));
        if (!overlap && e.metadata.taskType === undefined) return false;
      }
      if (e.status === 'active' && e.usage.decayedSuccessRate < (query.minSuccessRate ?? 0)) return false;
      if (e.versions.length === 0) return false;
      return true;
    });
  }

  /** BM25-only retrieval path (embedding-free environments). */
  async retrieveLexical(query: SkillQueryInput, signal?: AbortSignal): Promise<SkillMatch[]> {
    const lexical = normalizeBm25Scores(this.registry.lexicalIndex().search(query.text, (query.limit ?? 5) * 3));
    const matches: SkillMatch[] = [];
    for (const r of lexical) {
      const entry = await this.registry.find(r.id, signal);
      if (!entry) continue;
      matches.push({
        skillId: entry.id,
        score: r.score,
        semanticScore: 0,
        lexicalScore: r.score,
        version: entry.version,
      });
    }
    return matches.slice(0, query.limit ?? 5);
  }

  /** True when this retriever is degraded to lexical-only mode. */
  get isLexicalOnly(): boolean {
    return !this.embeddings || this.embeddingFailures >= this.opts.maxEmbeddingFailures;
  }

  /** Guard for callers that require semantic retrieval. */
  requireSemantic(): void {
    if (this.isLexicalOnly) {
      throw new RetrievalFailedError('semantic retrieval unavailable: no embeddings or repeated failures');
    }
  }
}

/** SAGE usage prior: small boost for skills with proven success history. */
function usagePriorOf(entry: SkillEntry, boost: number): number {
  const { applications, successes } = entry.usage;
  if (applications === 0) return 0;
  const rate = successes / applications;
  return boost * rate;
}

/**
 * MMR-style diversification over retrieved matches (avoid near-duplicate
 * skills in one pack). Pure function; operates on match + entry pairs.
 */
export function diversify(
  matches: Array<{ match: SkillMatch; entry: SkillEntry }>,
  lambda = 0.7,
  limit = 5,
): Array<{ match: SkillMatch; entry: SkillEntry }> {
  const selected: Array<{ match: SkillMatch; entry: SkillEntry }> = [];
  const pool = [...matches].sort((a, b) => b.match.score - a.match.score);
  while (selected.length < limit && pool.length > 0) {
    let bestIdx = 0;
    let bestScore = -Infinity;
    for (let i = 0; i < pool.length; i++) {
      const cand = pool[i];
      let maxSim = 0;
      for (const s of selected) {
        const sim = similarityOf(cand.entry, s.entry);
        if (sim > maxSim) maxSim = sim;
      }
      const mmr = lambda * cand.match.score - (1 - lambda) * maxSim;
      if (mmr > bestScore) {
        bestScore = mmr;
        bestIdx = i;
      }
    }
    selected.push(pool[bestIdx]);
    pool.splice(bestIdx, 1);
  }
  return selected;
}

/** Cheap similarity between two entries: tag overlap + name-token overlap. */
function similarityOf(a: SkillEntry, b: SkillEntry): number {
  const tagOverlap = jaccardSet(new Set(a.metadata.tags), new Set(b.metadata.tags));
  const nameA = new Set(a.metadata.name.split('-'));
  const nameB = new Set(b.metadata.name.split('-'));
  const nameOverlap = jaccardSet(nameA, nameB);
  return Math.max(tagOverlap, nameOverlap * 0.8);
}

function jaccardSet(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 && b.size === 0) return 0;
  let inter = 0;
  for (const t of a) if (b.has(t)) inter++;
  return inter / (a.size + b.size - inter);
}
