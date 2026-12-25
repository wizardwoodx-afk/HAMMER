/**
 * BM25 (Okapi) lexical scorer — the lexical half of the hybrid skill
 * retriever. Self-contained, no external deps; used as fallback when the
 * EmbeddingProvider port is unavailable.
 */
import { tokenize } from '../utils.js';

export interface Bm25Doc {
  id: string;
  text: string;
}

export interface Bm25Options {
  k1?: number;
  b?: number;
}

const DEFAULT_BM25: Required<Bm25Options> = { k1: 1.5, b: 0.75 };

/** Indexed BM25 corpus over skill text (trigger + description + body head). */
export class Bm25Index {
  private readonly opts: Required<Bm25Options>;
  private docs = new Map<string, { tf: Map<string, number>; length: number; text: string }>();
  private df = new Map<string, number>();
  private totalLength = 0;
  private avgLength = 1;

  constructor(options: Bm25Options = {}) {
    this.opts = { ...DEFAULT_BM25, ...options };
  }

  get size(): number {
    return this.docs.size;
  }

  /** Add or replace a document. */
  add(id: string, text: string): void {
    this.remove(id);
    const tokens = tokenize(text);
    const tf = new Map<string, number>();
    for (const t of tokens) tf.set(t, (tf.get(t) ?? 0) + 1);
    this.docs.set(id, { tf, length: tokens.length, text });
    this.totalLength += tokens.length;
    for (const t of tf.keys()) this.df.set(t, (this.df.get(t) ?? 0) + 1);
    this.avgLength = this.docs.size === 0 ? 1 : this.totalLength / this.docs.size;
  }

  remove(id: string): void {
    const doc = this.docs.get(id);
    if (!doc) return;
    for (const t of doc.tf.keys()) {
      const v = (this.df.get(t) ?? 0) - 1;
      if (v <= 0) this.df.delete(t);
      else this.df.set(t, v);
    }
    this.totalLength -= doc.length;
    this.docs.delete(id);
    this.avgLength = this.docs.size === 0 ? 1 : this.totalLength / this.docs.size;
  }

  has(id: string): boolean {
    return this.docs.has(id);
  }

  /**
   * Score one query against all docs; returns id -> score (non-negative),
   * sorted descending. Okapi BM25: sum over query terms of
   * idf(t) * tf * (k1+1) / (tf + k1*(1-b+b*len/avgLen)).
   */
  search(query: string, limit = 10): Array<{ id: string; score: number }> {
    const queryTokens = tokenize(query);
    if (queryTokens.length === 0 || this.docs.size === 0) return [];
    const n = this.docs.size;
    const scores = new Map<string, number>();
    for (const t of queryTokens) {
      const df = this.df.get(t);
      if (!df) continue;
      // BM25 idf (Lucene-style non-negative variant).
      const idf = Math.log(1 + (n - df + 0.5) / (df + 0.5));
      for (const [id, doc] of this.docs) {
        const f = doc.tf.get(t);
        if (!f) continue;
        const norm = this.opts.k1 * (1 - this.opts.b + this.opts.b * (doc.length / this.avgLength));
        const s = idf * ((f * (this.opts.k1 + 1)) / (f + norm));
        scores.set(id, (scores.get(id) ?? 0) + s);
      }
    }
    return [...scores]
      .map(([id, score]) => ({ id, score }))
      .sort((a, b) => b.score - a.score)
      .slice(0, limit);
  }

  /** Raw score of one doc for one query (0 when unindexed). */
  scoreOne(query: string, id: string): number {
    return this.search(query, Number.MAX_SAFE_INTEGER).find((r) => r.id === id)?.score ?? 0;
  }

  /** All doc ids. */
  ids(): string[] {
    return [...this.docs.keys()];
  }

  /** Clear the index. */
  clear(): void {
    this.docs.clear();
    this.df.clear();
    this.totalLength = 0;
    this.avgLength = 1;
  }
}

/** Build searchable text for a skill from its parts. */
export function skillTextParts(input: { name: string; trigger: string; description: string; body: string; tags?: string[] }): string {
  const bodyHead = input.body.slice(0, 1200);
  return [input.name.replace(/-/g, ' '), input.description, input.trigger, bodyHead, (input.tags ?? []).join(' ')].join('\n');
}

/**
 * Normalize BM25 scores into [0,1] relative to the max score of the result
 * set (BM25 is unbounded; relative normalization keeps hybrid weights stable).
 */
export function normalizeBm25Scores(results: Array<{ id: string; score: number }>): Array<{ id: string; score: number }> {
  const max = results.reduce((m, r) => Math.max(m, r.score), 0);
  if (max <= 0) return results.map((r) => ({ ...r, score: 0 }));
  return results.map((r) => ({ ...r, score: r.score / max }));
}
