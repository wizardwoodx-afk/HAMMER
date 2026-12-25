/**
 * Verifier result cache: memoizes deterministic verifier outcomes keyed by a
 * canonical hash of (verifierId, options, trajectory essentials). Verifiers
 * re-run across epochs and between reward shaping passes and sanity checks;
 * unit-test execution is the dominant training-time cost (SAGE §exp reports
 * verifier CPU as the bottleneck). TTL + capacity-bounded LRU.
 */
import { createHash } from 'node:crypto';
import type { RolloutTrajectory, VerifierOutcome } from '../types.js';

export interface VerifierCacheConfig {
  readonly maxEntries: number;
  /** Entries older than this (ms) are recomputed (guards against config drift). */
  readonly ttlMs: number;
}

export const DEFAULT_VERIFIER_CACHE_CONFIG: VerifierCacheConfig = {
  maxEntries: 5_000,
  ttlMs: 15 * 60_000,
};

interface CacheRecord {
  readonly outcome: VerifierOutcome;
  readonly insertedAt: number;
  hits: number;
}

/** Canonical JSON with sorted keys (stable across property order). */
function canonicalize(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalize).join(',')}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalize(obj[k])}`).join(',')}}`;
}

/** Cache key over verifier identity + trajectory essentials (turn contents). */
export function verifierCacheKey(
  verifierId: string,
  options: Readonly<Record<string, unknown>> | undefined,
  traj: RolloutTrajectory,
): string {
  const essence = {
    verifierId,
    options: options ?? {},
    taskId: traj.taskId,
    finalAnswer: traj.finalAnswer,
    turns: traj.turns.map((t) => ({ role: t.role, content: t.content, calls: t.toolCalls ?? null })),
  };
  return createHash('sha256').update(canonicalize(essence)).digest('hex');
}

export interface VerifierCacheStats {
  readonly hits: number;
  readonly misses: number;
  readonly evictions: number;
  readonly size: number;
}

/** LRU+TTL cache over VerifierOutcome records. */
export class VerifierCache {
  private readonly store = new Map<string, CacheRecord>();
  private readonly config: VerifierCacheConfig;
  private hits = 0;
  private misses = 0;
  private evictions = 0;

  constructor(config: Partial<VerifierCacheConfig> = {}) {
    this.config = { ...DEFAULT_VERIFIER_CACHE_CONFIG, ...config };
  }

  /** Looks up a cached outcome; refreshes recency and TTL-checks. */
  get(key: string, now = Date.now()): VerifierOutcome | undefined {
    const record = this.store.get(key);
    if (record === undefined) {
      this.misses += 1;
      return undefined;
    }
    if (now - record.insertedAt > this.config.ttlMs) {
      this.store.delete(key);
      this.evictions += 1;
      this.misses += 1;
      return undefined;
    }
    record.hits += 1;
    // LRU refresh: delete + reinsert moves the entry to the end of the map.
    this.store.delete(key);
    this.store.set(key, record);
    this.hits += 1;
    return record.outcome;
  }

  set(key: string, outcome: VerifierOutcome, now = Date.now()): void {
    if (this.store.size >= this.config.maxEntries) {
      // Evict the least-recently-used (first inserted, oldest entry).
      const oldest = this.store.keys().next().value;
      if (oldest !== undefined) {
        this.store.delete(oldest);
        this.evictions += 1;
      }
    }
    this.store.set(key, { outcome, insertedAt: now, hits: 0 });
  }

  /** Clears all entries (call after verifier-config mutation). */
  clear(): void {
    this.store.clear();
  }

  stats(): VerifierCacheStats {
    return { hits: this.hits, misses: this.misses, evictions: this.evictions, size: this.store.size };
  }

  /** Hit ratio over resolved lookups (0 when nothing resolved yet). */
  hitRatio(): number {
    const total = this.hits + this.misses;
    return total === 0 ? 0 : this.hits / total;
  }
}

/**
 * Wraps an async verifier function with the cache. Non-deterministic verifiers
 * (wall-clock-dependent test runners) should bypass this wrapper.
 */
export async function cachedVerify(
  cache: VerifierCache,
  verifierId: string,
  options: Readonly<Record<string, unknown>> | undefined,
  traj: RolloutTrajectory,
  run: () => Promise<VerifierOutcome>,
): Promise<VerifierOutcome> {
  const key = verifierCacheKey(verifierId, options, traj);
  const cached = cache.get(key);
  if (cached !== undefined) return cached;
  const outcome = await run();
  cache.set(key, outcome);
  return outcome;
}
