/**
 * LongTermMemory — capacity-managed store of facts, preferences and lessons.
 * Write side dedupes against existing items (embedding/Jaccard), applies
 * confidence from evidence, and enforces capacity by evicting low-confidence,
 * unpinned, rarely-recalled items. Consolidation (near-duplicate merging) is
 * implemented in consolidation.ts and runs as a job against this store.
 */
import type { EmbeddingProvider } from '../ports.js';
import { clamp, jaccard, cosine, l1Id, nowIso } from '../utils.js';
import type { MemoryItem, MemoryKind, LongTermMemoryQueryInput } from '../schemas/memory.js';
import type { LongTermMemoryStore } from './store.js';

export interface LongTermMemoryOptions {
  /** Max items per kind (capacity management). */
  capacityPerKind?: number;
  /** Jaccard threshold for write-time dedupe (no embeddings available). */
  dedupeJaccardThreshold?: number;
  /** Cosine threshold for write-time dedupe (embeddings available). */
  dedupeEmbeddingThreshold?: number;
  /** Raise dedupe confidence by this amount when a near-duplicate arrives. */
  duplicateConfidenceBoost?: number;
  autoEmbed?: boolean;
}

const DEFAULTS: Required<LongTermMemoryOptions> = {
  capacityPerKind: 500,
  dedupeJaccardThreshold: 0.9,
  dedupeEmbeddingThreshold: 0.95,
  duplicateConfidenceBoost: 0.1,
  autoEmbed: true,
};

/** Input for writing a memory item. */
export interface MemoryWriteInput {
  kind: MemoryKind;
  content: string;
  taskType?: string;
  confidence?: number;
  sourceEpisodes?: string[];
  pinned?: boolean;
}

export interface MemoryWriteResult {
  item: MemoryItem;
  /** 'created' | 'duplicated' (confidence boosted) | 'rejected' (capacity). */
  result: 'created' | 'duplicated' | 'rejected';
  reason?: string;
}

export class LongTermMemory {
  private readonly opts: Required<LongTermMemoryOptions>;

  constructor(
    private readonly store: LongTermMemoryStore,
    private readonly embeddings?: EmbeddingProvider,
    options: LongTermMemoryOptions = {},
  ) {
    this.opts = { ...DEFAULTS, ...options };
  }

  /**
   * Write a memory item: dedupe check first; on near-duplicate, boost the
   * existing item's confidence instead of inserting. Capacity per kind is
   * enforced with eviction of the weakest items.
   */
  async write(input: MemoryWriteInput, signal?: AbortSignal): Promise<MemoryWriteResult> {
    const content = input.content.trim();
    if (content.length === 0) {
      return { item: emptyItem(), result: 'rejected', reason: 'empty content' };
    }
    const dupe = await this.findDuplicate(content, input.kind, signal);
    if (dupe) {
      const updated: MemoryItem = {
        ...dupe,
        confidence: clamp(dupe.confidence + this.opts.duplicateConfidenceBoost, 0, 1),
        recallCount: dupe.recallCount + 1,
        sourceEpisodes: [...new Set([...dupe.sourceEpisodes, ...(input.sourceEpisodes ?? [])])],
        updatedAt: nowIso(),
      };
      await this.store.upsert(updated, signal);
      return { item: updated, result: 'duplicated' };
    }

    let embedding: number[] = [];
    if (this.opts.autoEmbed && this.embeddings) {
      const res = await this.embeddings.embed([content], signal);
      if (res.ok && res.value.length === 1) embedding = res.value[0];
    }
    const now = nowIso();
    const item: MemoryItem = {
      id: l1Id('mem'),
      kind: input.kind,
      content,
      taskType: input.taskType,
      confidence: clamp(input.confidence ?? 0.5, 0, 1),
      recallCount: 0,
      mergeCount: 1,
      sourceEpisodes: input.sourceEpisodes ?? [],
      createdAt: now,
      updatedAt: now,
      pinned: input.pinned ?? false,
      embedding,
    };
    await this.enforceCapacity(input.kind, signal);
    await this.store.upsert(item, signal);
    return { item, result: 'created' };
  }

  /** Query items per LongTermMemoryQuery semantics. */
  async query(query: LongTermMemoryQueryInput, signal?: AbortSignal): Promise<MemoryItem[]> {
    let items = await this.store.list(
      { kinds: query.kinds, taskType: query.taskType, limit: undefined },
      signal,
    );
    if (query.textContains) {
      const needle = query.textContains.toLowerCase();
      items = items.filter((m) => m.content.toLowerCase().includes(needle));
    }
    items = items.filter((m) => m.confidence >= (query.minConfidence ?? 0));
    items.sort((a, b) => b.confidence * (b.mergeCount + 1) - a.confidence * (a.mergeCount + 1));
    return items.slice(0, query.limit ?? 20);
  }

  /** Record a recall (injection into a rollout) — boosts future ranking. */
  async recordRecall(id: string, signal?: AbortSignal): Promise<void> {
    const item = await this.store.get(id, signal);
    if (!item) return;
    await this.store.upsert({ ...item, recallCount: item.recallCount + 1, updatedAt: nowIso() }, signal);
  }

  /**
   * Capacity eviction: when a kind exceeds capacityPerKind, evict the least
   * valuable unpinned items (value = confidence × log(1+recallCount) × mergeCount).
   */
  private async enforceCapacity(kind: MemoryKind, signal?: AbortSignal): Promise<void> {
    const items = await this.store.list({ kinds: [kind] }, signal);
    if (items.length < this.opts.capacityPerKind) return;
    const ranked = items
      .filter((m) => !m.pinned)
      .sort((a, b) => valueOf(a) - valueOf(b));
    const toEvict = items.length - this.opts.capacityPerKind + 1;
    for (const victim of ranked.slice(0, Math.max(1, toEvict))) {
      await this.store.delete(victim.id, signal);
    }
  }

  private async findDuplicate(content: string, kind: MemoryKind, signal?: AbortSignal): Promise<MemoryItem | null> {
    const candidates = await this.store.list({ kinds: [kind] }, signal);
    if (this.embeddings) {
      const res = await this.embeddings.embed([content], signal);
      if (res.ok && res.value.length === 1) {
        const cvec = res.value[0];
        for (const c of candidates) {
          if (c.embedding.length > 0 && cosine(cvec, c.embedding) >= this.opts.dedupeEmbeddingThreshold) {
            return c;
          }
        }
      }
    }
    for (const c of candidates) {
      if (jaccard(content, c.content) >= this.opts.dedupeJaccardThreshold) return c;
    }
    return null;
  }

  /** Statistics snapshot (observability). */
  async stats(signal?: AbortSignal): Promise<MemoryStats> {
    const all = await this.store.list({}, signal);
    const byKind: Record<string, number> = {};
    let confidenceSum = 0;
    let recallSum = 0;
    for (const m of all) {
      byKind[m.kind] = (byKind[m.kind] ?? 0) + 1;
      confidenceSum += m.confidence;
      recallSum += m.recallCount;
    }
    return {
      total: all.length,
      byKind,
      meanConfidence: all.length === 0 ? 0 : confidenceSum / all.length,
      meanRecallCount: all.length === 0 ? 0 : recallSum / all.length,
      pinned: all.filter((m) => m.pinned).length,
    };
  }
}

export interface MemoryStats {
  total: number;
  byKind: Record<string, number>;
  meanConfidence: number;
  meanRecallCount: number;
  pinned: number;
}

function valueOf(m: MemoryItem): number {
  return m.confidence * Math.log(1 + m.recallCount) * Math.sqrt(m.mergeCount);
}

function emptyItem(): MemoryItem {
  const now = nowIso();
  return {
    id: '',
    kind: 'fact',
    content: '',
    confidence: 0,
    recallCount: 0,
    mergeCount: 1,
    sourceEpisodes: [],
    createdAt: now,
    updatedAt: now,
    pinned: false,
    embedding: [],
  };
}

/** Bulk write lessons from reflection records (L1 engine helper). */
export async function writeLessons(
  ltm: LongTermMemory,
  lessons: string[],
  taskType: string | undefined,
  sourceEpisodes: string[],
  signal?: AbortSignal,
): Promise<MemoryWriteResult[]> {
  const out: MemoryWriteResult[] = [];
  for (const lesson of lessons) {
    out.push(
      await ltm.write(
        { kind: 'lesson', content: lesson, taskType, confidence: 0.55, sourceEpisodes },
        signal,
      ),
    );
  }
  return out;
}
