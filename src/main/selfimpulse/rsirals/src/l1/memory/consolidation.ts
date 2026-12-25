/**
 * MemoryConsolidation — periodic job merging near-duplicate long-term
 * memories (jaccard/embedding similarity), raising confidence of survivors
 * and keeping capacity bounded. Deterministic, model-free.
 */
import { nowIso, jaccard, cosine, clamp } from '../utils.js';
import type { MemoryItem } from '../schemas/memory.js';
import type { LongTermMemoryStore } from './store.js';

export interface ConsolidationOptions {
  /** Jaccard similarity above which two items are merged. */
  jaccardMergeThreshold?: number;
  /** Embedding cosine threshold for merging (when vectors present). */
  embeddingMergeThreshold?: number;
  /** Max pairs merged per run (bounded job). */
  maxMergesPerRun?: number;
  /** Prefer to keep the item with higher recallCount when merging. */
  keepHigherRecall?: boolean;
}

const DEFAULTS: Required<ConsolidationOptions> = {
  jaccardMergeThreshold: 0.7,
  embeddingMergeThreshold: 0.92,
  maxMergesPerRun: 32,
  keepHigherRecall: true,
};

export class MemoryConsolidator {
  private readonly opts: Required<ConsolidationOptions>;

  constructor(private readonly store: LongTermMemoryStore, options: ConsolidationOptions = {}) {
    this.opts = { ...DEFAULTS, ...options };
  }

  /**
   * One consolidation pass: greedy pairwise merge within each kind.
   * Survivor = higher-confidence (or higher-recall) item; its confidence and
   * mergeCount grow; the duplicate is deleted.
   */
  async consolidate(signal?: AbortSignal): Promise<import('../schemas/memory.js').ConsolidationReport> {
    const actions: string[] = [];
    let mergedPairs = 0;
    let evictedCount = 0;
    const all = await this.store.list({}, signal);
    const byKind = new Map<string, MemoryItem[]>();
    for (const m of all) {
      const arr = byKind.get(m.kind) ?? [];
      arr.push(m);
      byKind.set(m.kind, arr);
    }

    for (const [, items] of byKind) {
      signal?.throwIfAborted();
      // sort by confidence desc so survivors are strong items
      const sorted = [...items].sort((a, b) => b.confidence - a.confidence);
      const dead = new Set<string>();
      for (let i = 0; i < sorted.length && mergedPairs < this.opts.maxMergesPerRun; i++) {
        const a = sorted[i];
        if (dead.has(a.id) || a.pinned) continue;
        for (let j = i + 1; j < sorted.length && mergedPairs < this.opts.maxMergesPerRun; j++) {
          const b = sorted[j];
          if (dead.has(b.id) || b.pinned) continue;
          if (!this.isDuplicate(a, b)) continue;
          const [survivor, victim] =
            this.opts.keepHigherRecall && b.recallCount > a.recallCount ? [b, a] : [a, b];
          const mergedContent = preferLonger(survivor.content, victim.content);
          const updated: MemoryItem = {
            ...survivor,
            content: mergedContent,
            confidence: clamp(Math.max(survivor.confidence, victim.confidence) + 0.05, 0, 1),
            mergeCount: survivor.mergeCount + victim.mergeCount,
            recallCount: survivor.recallCount + victim.recallCount,
            sourceEpisodes: [...new Set([...survivor.sourceEpisodes, ...victim.sourceEpisodes])],
            updatedAt: nowIso(),
          };
          await this.store.upsert(updated, signal);
          await this.store.delete(victim.id, signal);
          dead.add(victim.id);
          evictedCount++;
          mergedPairs++;
          actions.push(`merged '${victim.id}' into '${survivor.id}' (${survivor.kind})`);
        }
      }
    }

    // Eviction is capacity-managed by LongTermMemory; here we only report.
    return {
      ranAt: nowIso(),
      scanned: all.length,
      mergedPairs,
      evicted: evictedCount,
      actions,
    };
  }

  private isDuplicate(a: MemoryItem, b: MemoryItem): boolean {
    if (a.embedding.length > 0 && a.embedding.length === b.embedding.length) {
      if (cosine(a.embedding, b.embedding) >= this.opts.embeddingMergeThreshold) return true;
    }
    return jaccard(a.content, b.content) >= this.opts.jaccardMergeThreshold;
  }
}

/** Keep the longer (usually richer) content when merging. */
function preferLonger(a: string, b: string): string {
  return a.length >= b.length ? a : b;
}

/** Schedule-friendly wrapper: run consolidation and return an action summary. */
export async function runConsolidationJob(
  store: LongTermMemoryStore,
  options?: ConsolidationOptions,
  signal?: AbortSignal,
): Promise<{ report: import('../schemas/memory.js').ConsolidationReport; summary: string }> {
  const consolidator = new MemoryConsolidator(store, options);
  const report = await consolidator.consolidate(signal);
  const summary = `consolidation: scanned ${report.scanned}, merged ${report.mergedPairs} pairs, ${report.evicted} removed`;
  return { report, summary };
}
