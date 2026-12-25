/**
 * EmbeddingIndex — incremental in-memory vector index over skill (or memory)
 * embeddings. Maintains an L2-normalized copy of each vector for O(n·d) cosine
 * top-k search, an optional embedding cache, and dirty-state tracking so the
 * L1 engine can persist rebuilt vectors cheaply. Pure TypeScript, no deps.
 */
import { cosine, normalizeSimilarity } from '../utils.js';

export interface VectorRecord {
  id: string;
  vector: number[];
}

export interface EmbeddingIndexOptions {
  /** Max retained vectors (oldest-inserted evicted beyond this). */
  capacity?: number;
  /** Skip re-embedding for identical ids via this cache. */
  cacheVectors?: boolean;
}

export interface VectorMatch {
  id: string;
  score: number;
}

/** LRU-ish capacity-bounded vector index with normalized copies. */
export class EmbeddingIndex {
  private readonly vectors = new Map<string, number[]>();
  private readonly insertionOrder: string[] = [];
  private normalized = false;
  private revision = 0;

  constructor(private readonly opts: EmbeddingIndexOptions = {}) {}

  /** Monotonic revision counter (persist-layer dirty tracking). */
  get revisionCount(): number {
    return this.revision;
  }

  get size(): number {
    return this.vectors.size;
  }

  /** Insert or replace a vector. */
  upsert(id: string, vector: number[]): void {
    if (!this.vectors.has(id)) {
      this.insertionOrder.push(id);
      if (this.opts.capacity !== undefined && this.vectors.size >= this.opts.capacity) {
        const oldest = this.insertionOrder.shift();
        if (oldest !== undefined) this.vectors.delete(oldest);
      }
    }
    this.vectors.set(id, vector);
    this.normalized = false;
    this.revision++;
  }

  /** Remove a vector; returns true when present. */
  remove(id: string): boolean {
    const existed = this.vectors.delete(id);
    if (existed) {
      const idx = this.insertionOrder.indexOf(id);
      if (idx !== -1) this.insertionOrder.splice(idx, 1);
      this.normalized = false;
      this.revision++;
    }
    return existed;
  }

  has(id: string): boolean {
    return this.vectors.has(id);
  }

  get(id: string): number[] | undefined {
    return this.vectors.get(id);
  }

  clear(): void {
    this.vectors.clear();
    this.insertionOrder.length = 0;
    this.normalized = false;
    this.revision++;
  }

  /** Lazily L2-normalize all stored vectors (cached until mutation). */
  private ensureNormalized(): void {
    if (this.normalized) return;
    for (const [id, v] of this.vectors) {
      const norm = Math.sqrt(v.reduce((s, x) => s + x * x, 0));
      this.vectors.set(id, norm > 0 ? v.map((x) => x / norm) : v);
    }
    this.normalized = true;
  }

  /**
   * Top-k cosine search. Returns matches sorted by descending score; scores
   * are mapped into [0,1] via normalizeSimilarity (cosine ∈ [-1,1] → [0,1]).
   */
  search(query: number[], k = 5, minScore = 0): VectorMatch[] {
    if (this.vectors.size === 0) return [];
    this.ensureNormalized();
    const norm = Math.sqrt(query.reduce((s, x) => s + x * x, 0)) || 1;
    const q = norm > 0 ? query.map((x) => x / norm) : query;
    const matches: VectorMatch[] = [];
    for (const [id, v] of this.vectors) {
      const raw = cosine(q, v);
      const score = normalizeSimilarity(raw);
      if (score >= minScore) matches.push({ id, score });
    }
    matches.sort((a, b) => b.score - a.score);
    return matches.slice(0, k);
  }

  /** Bulk load (replaces nothing; upserts each). */
  load(records: VectorRecord[]): void {
    for (const r of records) this.upsert(r.id, r.vector);
  }

  /** Export for persistence. */
  dump(): VectorRecord[] {
    return [...this.vectors].map(([id, vector]) => ({ id, vector: [...vector] }));
  }
}

/**
 * Cache wrapper around an EmbeddingProvider-like embed function: identical
 * texts within one session are embedded once. Errors are not cached.
 */
export class EmbeddingCache {
  private readonly cache = new Map<string, number[]>();
  public hits = 0;
  public misses = 0;

  constructor(
    private readonly embedFn: (texts: string[], signal?: AbortSignal) => Promise<{ ok: true; value: number[][] } | { ok: false; error: unknown }>,
    private readonly maxEntries = 2048,
  ) {}

  /** Embed with caching; preserves batch order and dedupes repeats in-call. */
  async embed(texts: string[], signal?: AbortSignal): Promise<{ ok: true; value: number[][] } | { ok: false; error: unknown }> {
    const results: number[][] = new Array(texts.length);
    const pending: Array<{ idx: number; text: string; inCallDup: boolean }> = [];
    const inCallSeen = new Set<string>();
    for (let i = 0; i < texts.length; i++) {
      const cached = this.cache.get(texts[i]);
      if (cached) {
        results[i] = cached;
        this.hits++;
      } else {
        pending.push({ idx: i, text: texts[i], inCallDup: inCallSeen.has(texts[i]) });
        inCallSeen.add(texts[i]);
      }
    }
    if (pending.length > 0) {
      const uniqueTexts = [...new Set(pending.map((p) => p.text))];
      const res = await this.embedFn(uniqueTexts, signal);
      if (!res.ok) return res;
      const byText = new Map<string, number[]>();
      for (let j = 0; j < uniqueTexts.length; j++) byText.set(uniqueTexts[j], res.value[j]);
      for (const p of pending) {
        const vec = byText.get(p.text)!;
        results[p.idx] = vec;
        // One miss per unique text; in-call duplicates count as hits.
        if (p.inCallDup) this.hits++;
        else this.misses++;
        if (this.cache.size >= this.maxEntries) {
          // simple FIFO eviction
          const firstKey = this.cache.keys().next().value;
          if (firstKey !== undefined) this.cache.delete(firstKey);
        }
        this.cache.set(p.text, vec);
      }
    }
    return { ok: true as const, value: results };
  }

  get size(): number {
    return this.cache.size;
  }

  clear(): void {
    this.cache.clear();
    this.hits = 0;
    this.misses = 0;
  }
}
