/**
 * EpisodeIndex — in-memory index over an EpisodeStore with fast lookup by
 * task type / outcome / recency, an embeddings-ready hook (pluggable
 * EmbeddingProvider port; falls back to lexical BM25-lite scoring), and
 * histogram/analytics helpers used by the reflection scheduler.
 */
import type { EmbeddingProvider } from '../ports.js';
import { cosine, tokenize, nowIso } from '../utils.js';
import type { EpisodeQuery, EpisodeRecord } from '../schemas/episode.js';
import type { EpisodeStore } from './store.js';

interface IndexEntry {
  record: EpisodeRecord;
  /** Cached token frequency map for lexical scoring. */
  tf: Map<string, number>;
  /** Cached embedding; empty when not computed. */
  embedding: number[];
}

/** Compact analytics snapshot used by schedulers and dashboards. */
export interface EpisodeAnalytics {
  total: number;
  byOutcome: Record<string, number>;
  byTaskType: Record<string, number>;
  meanReward: number;
  meanDurationMs: number;
  meanTokens: number;
  /** Sliding-window success rate over the most recent `window` episodes. */
  recentSuccessRate: (window: number) => number;
  generatedAt: string;
}

/**
 * Query interface richer than EpisodeQuery: adds semantic (embedding-backed)
 * search over episode text. When no EmbeddingProvider is wired, semantic
 * search degrades gracefully to token-overlap scoring.
 */
export interface SemanticEpisodeQuery extends EpisodeQuery {
  /** Free-text similarity query. */
  text?: string;
  /** Hybrid weight: 1 = semantic only, 0 = filter only. */
  semanticWeight?: number;
}

export class EpisodeIndex {
  private entries = new Map<string, IndexEntry>();

  constructor(
    private readonly store: EpisodeStore,
    private readonly embeddings?: EmbeddingProvider,
  ) {}

  /** Rebuild the in-memory index from the backing store. */
  async rebuild(signal?: AbortSignal): Promise<number> {
    const all = await this.store.list({}, signal);
    this.entries.clear();
    for (const record of all) {
      this.entries.set(record.id, { record, tf: termFreq(record), embedding: [] });
    }
    return this.entries.size;
  }

  /** Append one record to the index (call after store.append). */
  index(record: EpisodeRecord): void {
    this.entries.set(record.id, { record, tf: termFreq(record), embedding: [] });
  }

  remove(id: string): void {
    this.entries.delete(id);
  }

  get size(): number {
    return this.entries.size;
  }

  /** Structured query identical to EpisodeQuery semantics, served from cache. */
  query(query: EpisodeQuery): EpisodeRecord[] {
    const records = [...this.entries.values()].map((e) => e.record);
    return filterSort(records, query);
  }

  /**
   * Semantic query: combines structured filters with embedding cosine
   * similarity (when an EmbeddingProvider is wired) or token-overlap fallback.
   * Embeddings are computed lazily per record and cached.
   */
  async search(query: SemanticEpisodeQuery, signal?: AbortSignal): Promise<EpisodeRecord[]> {
    const structured = this.query(query);
    if (!query.text || query.semanticWeight === 0) return structured;
    const weight = query.semanticWeight ?? 0.7;
    let qvec: number[] = [];
    if (this.embeddings) {
      const res = await this.embeddings.embed([query.text], signal);
      if (res.ok && res.value.length === 1) qvec = res.value[0];
    }
    const qTokens = new Set(tokenize(query.text));
    const scored: Array<{ rec: EpisodeRecord; score: number }> = [];
    for (const rec of structured) {
      const entry = this.entries.get(rec.id);
      if (!entry) continue;
      let semantic: number;
      if (qvec.length > 0) {
        const evec = await this.embeddingFor(entry, signal);
        semantic = evec.length > 0 ? Math.max(0, cosine(qvec, evec)) : tokenOverlap(qTokens, entry.tf);
      } else {
        semantic = tokenOverlap(qTokens, entry.tf);
      }
      scored.push({ rec, score: weight * semantic + (1 - weight) * 0.5 });
    }
    scored.sort((a, b) => b.score - a.score);
    const limit = query.limit ?? 20;
    return scored.slice(0, limit).map((s) => s.rec);
  }

  /** Recency-ordered episode ids, newest first. */
  recentIds(limit = 50): string[] {
    return this.query({ sortBy: 'recency', limit })
      .map((r) => r.id);
  }

  /** Episodes of one task type ordered by recency — used by few-shot pickers. */
  byTaskType(taskType: string, limit = 20): EpisodeRecord[] {
    return this.query({ taskType, sortBy: 'recency', limit });
  }

  /** Most recent `n` failures (recency order) — failure-analyzer input. */
  recentFailures(n = 20): EpisodeRecord[] {
    return this.query({ outcome: 'failure', sortBy: 'recency', limit: n });
  }

  /** Embedding retrieval hook for a single indexed record (cached, lazy). */
  private async embeddingFor(entry: IndexEntry, signal?: AbortSignal): Promise<number[]> {
    if (entry.embedding.length > 0 || !this.embeddings) return entry.embedding;
    const text = episodeText(entry.record);
    const res = await this.embeddings.embed([text], signal);
    if (res.ok && res.value.length === 1) {
      entry.embedding = res.value[0];
    }
    return entry.embedding;
  }

  /** Aggregated analytics over the whole index. */
  analytics(): EpisodeAnalytics {
    const records = [...this.entries.values()].map((e) => e.record);
    const byOutcome: Record<string, number> = {};
    const byTaskType: Record<string, number> = {};
    let rewardSum = 0;
    let rewardCount = 0;
    let durSum = 0;
    let tokSum = 0;
    for (const r of records) {
      byOutcome[r.outcome] = (byOutcome[r.outcome] ?? 0) + 1;
      byTaskType[r.taskType] = (byTaskType[r.taskType] ?? 0) + 1;
      if (r.reward !== undefined) {
        rewardSum += r.reward;
        rewardCount++;
      }
      durSum += r.durationMs;
      tokSum += r.totalTokensIn + r.totalTokensOut;
    }
    return {
      total: records.length,
      byOutcome,
      byTaskType,
      meanReward: rewardCount === 0 ? 0 : rewardSum / rewardCount,
      meanDurationMs: records.length === 0 ? 0 : durSum / records.length,
      meanTokens: records.length === 0 ? 0 : tokSum / records.length,
      recentSuccessRate(window: number): number {
        const recent = filterSort(records, { sortBy: 'recency', limit: window });
        if (recent.length === 0) return 0;
        return recent.filter((r) => r.outcome === 'success').length / recent.length;
      },
      generatedAt: nowIso(),
    };
  }

  /** Task-type histogram sorted by frequency desc. */
  taskTypeHistogram(): Array<{ taskType: string; count: number }> {
    const byTaskType: Record<string, number> = {};
    for (const e of this.entries.values()) {
      byTaskType[e.record.taskType] = (byTaskType[e.record.taskType] ?? 0) + 1;
    }
    return Object.entries(byTaskType)
      .map(([taskType, count]) => ({ taskType, count }))
      .sort((a, b) => b.count - a.count);
  }
}

// ---- local helpers ----------------------------------------------------------

function episodeText(r: EpisodeRecord): string {
  const stepText = r.steps
    .map((s) => [s.content, s.toolName ?? '', s.toolOutput ?? ''].join(' '))
    .join(' ');
  return `${r.taskType} ${r.taskInput} ${r.taskOutput} ${stepText}`;
}

function termFreq(r: EpisodeRecord): Map<string, number> {
  const tf = new Map<string, number>();
  for (const t of tokenize(episodeText(r))) {
    tf.set(t, (tf.get(t) ?? 0) + 1);
  }
  return tf;
}

function tokenOverlap(queryTokens: Set<string>, tf: Map<string, number>): number {
  let hits = 0;
  let total = 0;
  for (const [t, n] of tf) {
    total += n;
    if (queryTokens.has(t)) hits += n;
  }
  return total === 0 ? 0 : hits / total;
}

/** Filter+sort shared with store implementations (kept DRY at the index level). */
function filterSort(records: EpisodeRecord[], query: EpisodeQuery): EpisodeRecord[] {
  let out = records.filter((r) => {
    if (query.taskType && r.taskType !== query.taskType) return false;
    if (query.outcome && r.outcome !== query.outcome) return false;
    if (query.tags && query.tags.length > 0) {
      const has = query.requireAllTags
        ? query.tags.every((t) => r.tags.includes(t))
        : query.tags.some((t) => r.tags.includes(t));
      if (!has) return false;
    }
    if (query.startedAfter && r.startedAt <= query.startedAfter) return false;
    if (query.startedBefore && r.startedAt >= query.startedBefore) return false;
    if (query.minReward !== undefined && (r.reward ?? -1) < query.minReward) return false;
    if (query.maxReward !== undefined && (r.reward ?? 2) > query.maxReward) return false;
    if (query.lifecycle && r.lifecycle !== query.lifecycle) return false;
    return true;
  });
  const sortBy = query.sortBy ?? 'recency';
  out = [...out].sort((a, b) => {
    switch (sortBy) {
      case 'reward': return (b.reward ?? -1) - (a.reward ?? -1);
      case 'duration': return b.durationMs - a.durationMs;
      case 'tokens': return b.totalTokensIn + b.totalTokensOut - (a.totalTokensIn + a.totalTokensOut);
      default: return b.startedAt < a.startedAt ? -1 : b.startedAt > a.startedAt ? 1 : 0;
    }
  });
  return query.limit !== undefined ? out.slice(0, query.limit) : out;
}
