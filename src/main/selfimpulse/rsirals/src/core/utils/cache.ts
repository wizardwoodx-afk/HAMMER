/**
 * LRU + TTL cache. Used for observation dedup, embedding caches and
 * skill-lookup memoization. Size-bounded and time-bounded, with
 * single-flight async loading.
 */

export interface CacheEntry<V> {
  value: V;
  expiresAt: number;
  createdAt: number;
}

export interface CacheOptions {
  /** Max entries (default 1024). */
  maxEntries?: number;
  /** Default TTL in ms; 0 = no expiry (default 0). */
  ttlMs?: number;
  /** Clock injection for tests. */
  now?: () => number;
  /** Called when an entry is evicted (LRU, TTL, or overwritten). */
  onEvict?: (key: string, value: unknown, reason: 'lru' | 'ttl' | 'overwrite') => void;
}

export class LruTtlCache<V> {
  private readonly map = new Map<string, CacheEntry<V>>();
  private readonly maxEntries: number;
  private readonly ttlMs: number;
  private readonly now: () => number;
  private readonly onEvict?: CacheOptions['onEvict'];
  private readonly inflight = new Map<string, Promise<V>>();
  hits = 0;
  misses = 0;

  constructor(opts: CacheOptions = {}) {
    this.maxEntries = opts.maxEntries ?? 1024;
    this.ttlMs = opts.ttlMs ?? 0;
    this.now = opts.now ?? Date.now;
    this.onEvict = opts.onEvict;
  }

  get size(): number {
    this.sweepExpired();
    return this.map.size;
  }

  has(key: string): boolean {
    return this.peek(key) !== undefined;
  }

  /** Get without touching recency. */
  peek(key: string): V | undefined {
    const e = this.map.get(key);
    if (!e) return undefined;
    if (this.ttlMs > 0 && this.now() >= e.expiresAt) return undefined;
    return e.value;
  }

  get(key: string): V | undefined {
    const e = this.map.get(key);
    if (!e) {
      this.misses++;
      return undefined;
    }
    if (this.ttlMs > 0 && this.now() >= e.expiresAt) {
      this.map.delete(key);
      this.onEvict?.(key, e.value, 'ttl');
      this.misses++;
      return undefined;
    }
    // refresh recency
    this.map.delete(key);
    this.map.set(key, e);
    this.hits++;
    return e.value;
  }

  set(key: string, value: V, ttlMs?: number): this {
    const now = this.now();
    const ttl = ttlMs ?? this.ttlMs;
    const existing = this.map.get(key);
    if (existing) this.onEvict?.(key, existing.value, 'overwrite');
    this.map.delete(key);
    this.map.set(key, {
      value,
      createdAt: now,
      expiresAt: ttl > 0 ? now + ttl : Number.POSITIVE_INFINITY,
    });
    this.sweepExpired();
    while (this.map.size > this.maxEntries) {
      const oldest = this.map.keys().next().value;
      if (oldest === undefined) break;
      const e = this.map.get(oldest)!;
      this.map.delete(oldest);
      this.onEvict?.(oldest, e.value, 'lru');
    }
    return this;
  }

  delete(key: string): boolean {
    return this.map.delete(key);
  }

  clear(): void {
    this.map.clear();
    this.inflight.clear();
  }

  /** Async get-or-load with single-flight dedup (concurrent loads share one promise). */
  async getOrLoad(key: string, loader: (key: string) => Promise<V>): Promise<V> {
    const cached = this.get(key);
    if (cached !== undefined) return cached;
    const pending = this.inflight.get(key);
    if (pending) return pending;
    const p = loader(key)
      .then((v) => {
        this.set(key, v);
        return v;
      })
      .finally(() => this.inflight.delete(key));
    this.inflight.set(key, p);
    return p;
  }

  private sweepExpired(): void {
    if (this.ttlMs <= 0) return;
    const now = this.now();
    for (const [k, e] of this.map) {
      if (now >= e.expiresAt) {
        this.map.delete(k);
        this.onEvict?.(k, e.value, 'ttl');
      }
    }
  }
}
