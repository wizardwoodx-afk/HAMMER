/**
 * Hierarchical memory summarization: compresses clusters of related long-term
 * memories into a single budgeted summary. Uses the ModelClient when wired
 * (abstractive) and falls back to an extractive leading-sentence compressor so
 * offline mode still shrinks memory. Summaries inherit merged provenance.
 */
import type { ModelClient } from '../ports.js';
import type { LongTermMemoryStore } from './store.js';
import type { MemoryItem } from '../schemas/memory.js';
import { tokenize } from '../utils.js';
import { MemoryStoreFailureError } from '../errors.js';

export interface SummarizerOptions {
  /** Target token budget per summary. */
  summaryTokens?: number;
  /** Minimum cluster size before summarizing. */
  minClusterSize?: number;
  /** Temperature for abstractive calls. */
  temperature?: number;
}

const DEFAULTS: Required<SummarizerOptions> = {
  summaryTokens: 120,
  minClusterSize: 3,
  temperature: 0.2,
};

/** Simple token estimate shared with token-budget (kept local to avoid a cycle). */
function estTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}

/** Truncate to a token budget on word boundaries. */
function fitTokens(text: string, budget: number): string {
  if (estTokens(text) <= budget) return text;
  const words = text.split(/\s+/);
  const out: string[] = [];
  let used = 0;
  for (const w of words) {
    const t = estTokens(w + ' ');
    if (used + t > budget) break;
    out.push(w);
    used += t;
  }
  return out.join(' ') + '…';
}

export interface SummaryCluster {
  /** Representative summary content. */
  summary: string;
  /** All source memory ids folded into the summary. */
  sourceIds: string[];
  /** Kind shared by the cluster members. */
  kind: MemoryItem['kind'];
  taskType?: string;
  /** Provenance-weighted confidence (max of members, boosted by count). */
  confidence: number;
}

/**
 * The MemorySummarizer: cluster (by taskType + kind + token overlap), compress
 * each cluster into a budgeted summary, optionally write back replacing the
 * folded members.
 */
export class MemorySummarizer {
  private readonly opts: Required<SummarizerOptions>;
  constructor(
    private readonly model: ModelClient | null,
    options: SummarizerOptions = {},
  ) {
    this.opts = { ...DEFAULTS, ...options };
  }

  /**
   * Group memories into summarizable clusters: same kind + taskType scope with
   * pairwise token overlap ≥ threshold (greedy single-pass, representative
   * = first member).
   */
  cluster(items: MemoryItem[], overlapThreshold = 0.35): MemoryItem[][] {
    const clusters: MemoryItem[][] = [];
    for (const item of items) {
      let placed = false;
      for (const c of clusters) {
        const rep = c[0];
        if (rep.kind !== item.kind || (rep.taskType ?? '') !== (item.taskType ?? '')) continue;
        if (overlap(rep.content, item.content) >= overlapThreshold) {
          c.push(item);
          placed = true;
          break;
        }
      }
      if (!placed) clusters.push([item]);
    }
    return clusters;
  }

  /**
   * Summarize the store's 'fact' and 'lesson' items whose clusters exceed
   * minClusterSize; when `writeBack` is true, folded members are deleted and a
   * single summary item (id prefixed 'summ_') is upserted.
   */
  async summarizeStore(
    store: LongTermMemoryStore,
    writeBack = false,
    signal?: AbortSignal,
  ): Promise<SummaryCluster[]> {
    let items: MemoryItem[];
    try {
      items = await store.list({ kinds: ['fact', 'lesson'], limit: 1000 }, signal);
    } catch (err) {
      throw new MemoryStoreFailureError('failed to list memories for summarization', err);
    }
    const clusters = this.cluster(items).filter((c) => c.length >= this.opts.minClusterSize);
    const out: SummaryCluster[] = [];
    for (const cluster of clusters) {
      signal?.throwIfAborted();
      const summary = await this.summarize(cluster, signal);
      const outCluster: SummaryCluster = {
        summary: summary,
        sourceIds: cluster.map((m) => m.id),
        kind: cluster[0].kind,
        taskType: cluster[0].taskType,
        confidence: Math.min(
          1,
          Math.max(...cluster.map((m) => m.confidence)) + 0.05 * (cluster.length - 1),
        ),
      };
      out.push(outCluster);
      if (writeBack) {
        for (const m of cluster) await store.delete(m.id, signal);
        await store.upsert(
          {
            id: `summ_${cluster[0].id}`,
            kind: cluster[0].kind,
            content: summary,
            taskType: cluster[0].taskType,
            confidence: outCluster.confidence,
            recallCount: cluster.reduce((s, m) => s + m.recallCount, 0),
            mergeCount: cluster.reduce((s, m) => s + m.mergeCount, 0),
            sourceEpisodes: cluster.flatMap((m) => m.sourceEpisodes),
            createdAt: now(),
            updatedAt: now(),
            pinned: cluster.some((m) => m.pinned),
            embedding: [],
          },
          signal,
        );
      }
    }
    return out;
  }

  /** Compress one cluster: abstractive when a model is wired, else extractive. */
  async summarize(cluster: MemoryItem[], signal?: AbortSignal): Promise<string> {
    const joined = cluster.map((m, i) => `[${i + 1}] ${m.content}`).join('\n');
    if (this.model) {
      const res = await this.model.complete(
        {
          system:
            'You compress agent memory. Produce one dense paragraph merging the items; ' +
            'keep concrete specifics, drop repetition. No preamble.',
          messages: [{ role: 'user', content: `Items:\n${joined}\n\nTarget length: ≤ ${this.opts.summaryTokens} tokens.` }],
          temperature: this.opts.temperature,
          maxTokens: this.opts.summaryTokens + 64,
        },
        signal,
      );
      if (res.ok && res.value.text.trim().length > 0) {
        return fitTokens(res.value.text.trim(), this.opts.summaryTokens);
      }
    }
    return extractiveSummary(cluster, this.opts.summaryTokens);
  }
}

/** Extractive fallback: dedupe sentences across the cluster, keep informative-first. */
export function extractiveSummary(cluster: MemoryItem[], tokenBudget: number): string {
  const seenSentences = new Set<string>();
  const sentences: string[] = [];
  // Prefer higher-confidence items first, then earliest.
  const ordered = [...cluster].sort((a, b) => b.confidence - a.confidence);
  for (const m of ordered) {
    for (const raw of m.content.split(/(?<=[.!?])\s+/)) {
      const s = raw.trim();
      if (s.length < 12) continue;
      const key = tokenize(s).slice(0, 8).join(' ');
      if (key.length === 0 || seenSentences.has(key)) continue;
      seenSentences.add(key);
      sentences.push(s);
    }
  }
  let text = '';
  for (const s of sentences) {
    const candidate = text.length === 0 ? s : `${text} ${s}`;
    if (estTokens(candidate) > tokenBudget) break;
    text = candidate;
  }
  return text || fitTokens(ordered[0]?.content ?? '', tokenBudget);
}

/** Pairwise token-overlap ratio (Jaccard-lite on min-set). */
function overlap(a: string, b: string): number {
  const ta = new Set(tokenize(a));
  const tb = new Set(tokenize(b));
  if (ta.size === 0 || tb.size === 0) return 0;
  let inter = 0;
  for (const t of ta) if (tb.has(t)) inter++;
  return inter / Math.min(ta.size, tb.size);
}

function now(): string {
  return new Date().toISOString();
}
