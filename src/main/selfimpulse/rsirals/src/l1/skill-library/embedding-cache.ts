/**
 * Cached embedding layer: an EmbeddingProvider-port decorator that adds an
 * LRU content-hash cache in front of any provider (cost + latency reduction
 * for repeated trigger/description embeds in the retrieval hot path).
 */
import type { EmbeddingProvider } from '../ports.js';
import { contentDigest, clamp } from '../utils.js';

export interface EmbeddingCacheOptions {
  /** Max cached vectors. */
  maxSize?: number;
  /** Whether cache hits are counted (for tests/observability). */
  trackStats?: boolean;
}

const DEFAULTS: Required<EmbeddingCacheOptions> = { maxSize: 2048, trackStats: true };

export class CachedEmbeddingProvider implements EmbeddingProvider {
  private readonly cache = new Map<string, number[]>();
  private readonly opts: Required<EmbeddingCacheOptions>;
  /** Observability counters. */
  hits = 0;
  misses = 0;
  providerErrors = 0;

  constructor(private readonly inner: EmbeddingProvider, options: EmbeddingCacheOptions = {}) {
    this.opts = { ...DEFAULTS, ...options };
  }

  async embed(
    texts: string[],
    signal?: AbortSignal,
  ): Promise<{ ok: true; value: number[][] } | { ok: false; error: string }> {
    const keys = texts.map((t) => contentDigest(t));
    const results: Array<number[] | null> = keys.map((k) => this.cache.get(k) ?? null);
    const pendingIdx: number[] = [];
    for (let i = 0; i < texts.length; i++) {
      if (results[i] === null) pendingIdx.push(i);
      else if (this.opts.trackStats) this.hits++;
    }
    if (pendingIdx.length > 0) {
      const res = await this.inner.embed(pendingIdx.map((i) => texts[i]), signal);
      if (!res.ok) {
        if (this.opts.trackStats) this.providerErrors++;
        return { ok: false as const, error: String(res.error) };
      }
      for (let j = 0; j < pendingIdx.length; j++) {
        const idx = pendingIdx[j];
        results[idx] = res.value[j];
        if (this.opts.trackStats) this.misses++;
        this.remember(keys[idx], res.value[j]);
      }
    }
    return { ok: true, value: results.map((r) => r!) };
  }

  private remember(key: string, vector: number[]): void {
    if (this.cache.size >= this.opts.maxSize) {
      // LRU: Map preserves insertion order; evict the oldest key.
      const oldest = this.cache.keys().next().value;
      if (oldest !== undefined) this.cache.delete(oldest);
    }
    this.cache.set(key, vector);
  }

  get size(): number {
    return this.cache.size;
  }

  get hitRate(): number {
    const total = this.hits + this.misses;
    return total === 0 ? 0 : clamp(this.hits / total, 0, 1);
  }

  clear(): void {
    this.cache.clear();
    this.hits = 0;
    this.misses = 0;
  }
}

/**
 * Deterministic hashing embedding provider: a fallback EmbeddingPort
 * implementation for environments without a real embedding service.
 * Projects token hashes into a fixed-dimension bag-of-vector space.
 */
export class HashingEmbeddingProvider implements EmbeddingProvider {
  constructor(private readonly dim = 128) {}

  async embed(texts: string[], signal?: AbortSignal): Promise<{ ok: true; value: number[][] }> {
    signal?.throwIfAborted();
    return { ok: true, value: texts.map((t) => this.vectorOf(t)) };
  }

  private vectorOf(text: string): number[] {
    const v = new Array<number>(this.dim).fill(0);
    for (const token of text.toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length > 1)) {
      const h = hashToken(token);
      v[h % this.dim] += 1;
      // bigram-ish second bucket for better separation
      v[(h >>> 8) % this.dim] += 0.5;
    }
    const norm = Math.sqrt(v.reduce((s, x) => s + x * x, 0)) || 1;
    return v.map((x) => x / norm);
  }

  get dimension(): number {
    return this.dim;
  }
}

/** FNV-style token hash (stable across sessions). */
function hashToken(token: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < token.length; i++) {
    hash ^= token.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/** Wrap any provider with caching (helper for engine wiring). */
export function withEmbeddingCache(provider: EmbeddingProvider, options?: EmbeddingCacheOptions): CachedEmbeddingProvider {
  return new CachedEmbeddingProvider(provider, options);
}
