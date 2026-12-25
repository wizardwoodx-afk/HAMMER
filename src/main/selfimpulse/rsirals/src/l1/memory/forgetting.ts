/**
 * Forgetting policy for long-term memory (L1 memory lifecycle). Complements
 * consolidation (near-duplicate merge) with a time/value driven sweep:
 *   - recency decay lowers effective value of stale, never-recalled items,
 *   - interference demotes items whose content is dominated by a stronger item,
 *   - hard TTL evicts expired items outright.
 * Deterministic and model-free; runs as a scheduled job next to consolidation.
 */
import { nowIso, jaccard, clamp } from '../utils.js';
import type { MemoryItem } from '../schemas/memory.js';
import type { LongTermMemoryStore } from './store.js';

export interface ForgettingOptions {
  /** Items older than this ISO timestamp are TTL-evicted. Empty = no TTL. */
  ttlBefore?: string;
  /** Value below which stale unpinned items are archived/evicted. */
  valueFloor?: number;
  /** Half-life (in days) used for the recency decay factor. */
  decayHalfLifeDays?: number;
  /** Jaccard threshold above which a stronger item 'shadows' a weaker one. */
  interferenceThreshold?: number;
  /** When true, low-value items are kept with a demoted confidence instead of deleted. */
  demoteInsteadOfDelete?: boolean;
  /** Demotion target confidence (used with demoteInsteadOfDelete). */
  demoteConfidence?: number;
  /** Max evictions per run (bounded job). */
  maxEvictionsPerRun?: number;
}

export const DEFAULT_FORGETTING: Required<ForgettingOptions> = {
  ttlBefore: '',
  valueFloor: 0.12,
  decayHalfLifeDays: 21,
  interferenceThreshold: 0.85,
  demoteInsteadOfDelete: false,
  demoteConfidence: 0.1,
  maxEvictionsPerRun: 64,
};

export interface ForgettingReport {
  ranAt: string;
  scanned: number;
  ttlEvicted: string[];
  valueEvicted: string[];
  demoted: string[];
  shadowed: string[];
}

/** Effective value of a memory item: confidence × recency × recall mass. */
export function memoryValue(item: MemoryItem, nowMs: number, halfLifeDays: number): number {
  const created = Date.parse(item.createdAt);
  const ageDays = Number.isFinite(created) ? Math.max(0, (nowMs - created) / 86_400_000) : 0;
  const recency = Math.pow(0.5, ageDays / Math.max(1, halfLifeDays));
  const recallMass = Math.log1p(item.recallCount);
  const mergeMass = Math.log1p(item.mergeCount);
  return clamp(item.confidence * (0.3 + 0.7 * recency) * (1 + 0.2 * recallMass + 0.1 * mergeMass), 0, 1);
}

/**
 * ForgettingSweep — runs the forgetting policy over a LongTermMemoryStore.
 * Pinned items are never evicted. Bounded by maxEvictionsPerRun + AbortSignal.
 */
export class ForgettingSweep {
  private readonly opts: Required<ForgettingOptions>;

  constructor(private readonly store: LongTermMemoryStore, options: ForgettingOptions = {}) {
    this.opts = { ...DEFAULT_FORGETTING, ...options };
  }

  /** One sweep pass; returns the report (ids of affected items per policy). */
  async sweep(signal?: AbortSignal): Promise<ForgettingReport> {
    const report: ForgettingReport = {
      ranAt: nowIso(),
      scanned: 0,
      ttlEvicted: [],
      valueEvicted: [],
      demoted: [],
      shadowed: [],
    };
    const all = await this.store.list({}, signal);
    report.scanned = all.length;
    const nowMs = Date.now();
    let budget = this.opts.maxEvictionsPerRun;

    // 1. TTL eviction.
    if (this.opts.ttlBefore) {
      for (const item of all) {
        signal?.throwIfAborted();
        if (budget <= 0) break;
        const stamp = item.updatedAt || item.createdAt;
        if (!item.pinned && stamp < this.opts.ttlBefore) {
          if (await this.store.delete(item.id, signal)) {
            report.ttlEvicted.push(item.id);
            budget--;
          }
        }
      }
    }

    const survivors = (await this.store.list({}, signal)).filter((m) => !report.ttlEvicted.includes(m.id));

    // 2. Interference: weak items dominated by a near-identical stronger one.
    const byKind = new Map<string, MemoryItem[]>();
    for (const m of survivors) {
      const arr = byKind.get(m.kind) ?? [];
      arr.push(m);
      byKind.set(m.kind, arr);
    }
    const dead = new Set<string>();
    for (const [, items] of byKind) {
      signal?.throwIfAborted();
      const sorted = [...items].sort((a, b) => memoryValue(b, nowMs, this.opts.decayHalfLifeDays) - memoryValue(a, nowMs, this.opts.decayHalfLifeDays));
      for (let i = 0; i < sorted.length; i++) {
        const strong = sorted[i];
        if (dead.has(strong.id) || strong.pinned) continue;
        for (let j = i + 1; j < sorted.length; j++) {
          const weak = sorted[j];
          if (dead.has(weak.id) || weak.pinned) continue;
          if (jaccard(strong.content, weak.content) >= this.opts.interferenceThreshold) {
            report.shadowed.push(weak.id);
            dead.add(weak.id);
          }
        }
      }
    }
    for (const id of report.shadowed) {
      if (budget <= 0) break;
      if (await this.store.delete(id, signal)) budget--;
    }

    // 3. Value floor: evict (or demote) stale low-value items.
    const remaining = (await this.store.list({}, signal)).filter((m) => !dead.has(m.id));
    for (const item of remaining) {
      signal?.throwIfAborted();
      if (budget <= 0) break;
      if (item.pinned) continue;
      const value = memoryValue(item, nowMs, this.opts.decayHalfLifeDays);
      if (value >= this.opts.valueFloor) continue;
      if (this.opts.demoteInsteadOfDelete) {
        if (item.confidence > this.opts.demoteConfidence) {
          await this.store.upsert(
            { ...item, confidence: this.opts.demoteConfidence, updatedAt: nowIso() },
            signal,
          );
          report.demoted.push(item.id);
        }
        continue;
      }
      if (await this.store.delete(item.id, signal)) {
        report.valueEvicted.push(item.id);
        budget--;
      }
    }

    return report;
  }
}

/** Merge a forgetting report into a one-line summary (scheduler logs). */
export function forgettingSummary(report: ForgettingReport): string {
  const total = report.ttlEvicted.length + report.valueEvicted.length + report.shadowed.length;
  return `forgetting: scanned ${report.scanned}, removed ${total} (ttl=${report.ttlEvicted.length}, value=${report.valueEvicted.length}, shadowed=${report.shadowed.length}), demoted ${report.demoted.length}`;
}
