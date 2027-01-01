/**
 * Two-tier cache: hot in-process LRU fronting a slower/durable backing store.
 * Includes single-flight stampede protection so concurrent misses for the
 * same key trigger exactly one backing-store read.
 */
import { LruTtlCache } from './cache.js';

/** Backing store port (e.g. JSONL-backed or SQLite-backed store). */
export interface BackingCacheStore<V> {
  get(key: string): V | undefined | Promise<V | undefined>;
  set(key: string, value: V): void | Promise<void>;
  delete?(key: string): void | Promise<void>;
}

/** Options for the two-tier cache. */
export interface TwoTierOptions<V> {
  /** Max entries in the hot tier. */
  hotMax: number;
  /** Hot-tier TTL in ms (0/null = none). */
  hotTtlMs?: number;
  /** Backing store (cold tier). */
  backing?: BackingCacheStore<V>;
  /** Injectable clock for hot-tier TTL. */
  clock?: { now(): number };
}

/**
 * LRU+TTL fronting an optional backing store with single-flight.
 */
export class TwoTierCache<V> {
  private hot: LruTtlCache<V>;
  private inflight = new Map<string, Promise<V | undefined>>();

  constructor(private readonly opts: TwoTierOptions<V>) {
    this.hot = new LruTtlCache<V>({ maxEntries: opts.hotMax, ttlMs: opts.hotTtlMs ?? 0 });
  }

  /** Synchronous hot-tier peek (no backing-store access). */
  peek(key: string): V | undefined {
    return this.hot.get(key);
  }

  /**
   * Async get: hot tier first, then backing store (single-flight per key),
   * then populate hot tier.
   */
  async get(key: string): Promise<V | undefined> {
    const local = this.hot.get(key);
    if (local !== undefined) return local;
    if (!this.opts.backing) return undefined;
    const existing = this.inflight.get(key);
    if (existing) return existing;
    const p = (async () => {
      try {
        const v = await this.opts.backing!.get(key);
        if (v !== undefined) this.hot.set(key, v);
        return v;
      } finally {
        this.inflight.delete(key);
      }
    })();
    this.inflight.set(key, p);
    return p;
  }

  /** Write to both tiers. */
  async set(key: string, value: V): Promise<void> {
    this.hot.set(key, value);
    if (this.opts.backing) await this.opts.backing.set(key, value);
  }

  /** Remove from both tiers. */
  async delete(key: string): Promise<void> {
    this.hot.delete(key);
    if (this.opts.backing?.delete) await this.opts.backing.delete(key);
  }

  /** Clear the hot tier only (backing store retains data). */
  clearHot(): void {
    this.hot.clear();
  }

  /** Hot-tier size. */
  get hotSize(): number {
    return this.hot.size;
  }

  /** Number of in-flight single-flight loads. */
  get inflightCount(): number {
    return this.inflight.size;
  }
}
