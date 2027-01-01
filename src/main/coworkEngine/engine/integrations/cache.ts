// LRU-bounded cache for conditional responses.
//
// Keys are opaque strings; the host supplies the namespace (for example a
// connector id plus a URL). TTL guards against sources that never vary their
// validation token.

import type { Millis } from './types';

interface CacheEntry {
  readonly validator: string;
  readonly body: string;
  readonly status: number;
  readonly cachedAt: Millis;
}

export class ValidatorCache {
  private readonly entries = new Map<string, CacheEntry>();

  constructor(
    readonly capacity: number = 128,
    readonly ttlMs: number = 15 * 60_000,
  ) {
    if (!Number.isFinite(capacity) || capacity < 1) throw new Error('capacity must be >= 1');
    if (!Number.isFinite(ttlMs) || ttlMs <= 0) throw new Error('ttlMs must be > 0');
  }

  /** Current entry honoring TTL; touches the LRU position on a hit. */
  get(key: string, now: Millis): CacheEntry | null {
    const entry = this.entries.get(key);
    if (entry === undefined) return null;
    if (now - entry.cachedAt > this.ttlMs) {
      this.entries.delete(key);
      return null;
    }
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry;
  }

  put(
    key: string,
    entry: { readonly validator: string; readonly body: string; readonly status: number },
    now: Millis,
  ): void {
    this.entries.set(key, { ...entry, cachedAt: now });
    while (this.entries.size > this.capacity) {
      const oldest = this.entries.keys().next();
      if (oldest.done === true) break;
      this.entries.delete(oldest.value);
    }
  }

  invalidate(key: string): void {
    this.entries.delete(key);
  }

  clear(): void {
    this.entries.clear();
  }

  get size(): number {
    return this.entries.size;
  }
}
