// Local lexical embeddings for memory retrieval.
//
// A hashing-trick TF-IDF vectorizer over a tokenizer that handles latin words
// and CJK text (adjacent character bigrams), projected into a fixed sparse
// space with two independent hash seeds and signed bucket folding. All math is
// pure; document frequencies are supplied by the caller.

import type { IdfLookup, SparseEntry, SparseVector } from './types';
import { roundTo } from './types';

/** Default embedding dimensionality. */
export const EMBED_DIM = 256;

/** Two independent FNV-1a offset bases. */
export const EMBED_SEEDS: readonly [number, number] = Object.freeze([0x811c9dc5, 0x9747b28c]);

/** Weights are rounded to this many decimals when stored. */
const WEIGHT_DECIMALS = 6;

const CJK_PATTERN = /[\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF]/;
const WORD_PATTERN = /[a-z0-9][a-z0-9_.-]*/g;

const STOPWORDS: ReadonlySet<string> = new Set([
  'a', 'an', 'the', 'and', 'or', 'but', 'if', 'then', 'else', 'when', 'while',
  'of', 'to', 'in', 'on', 'at', 'by', 'for', 'with', 'from', 'into', 'is',
  'are', 'was', 'were', 'be', 'been', 'being', 'do', 'does', 'did', 'have',
  'has', 'had', 'will', 'would', 'should', 'can', 'could', 'may', 'might',
  'must', 'it', 'its', 'this', 'that', 'these', 'those', 'there', 'here',
  'what', 'which', 'who', 'how', 'why', 'not', 'no', 'as', 'we', 'you',
  'they', 'he', 'she', 'his', 'her', 'their', 'our', 'your', 'so', 'than',
  'too', 'very', 'just', 'also', 'some', 'any', 'all', 'each', 'every',
]);

/** Split text into embedding tokens, including CJK bigrams. */
export function tokenizeForEmbedding(text: string): readonly string[] {
  if (typeof text !== 'string' || text.length === 0) return Object.freeze([]);
  const lower = text.toLowerCase();
  const out: string[] = [];
  const cjkRun = /[\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF]+/g;
  for (const match of lower.matchAll(cjkRun)) {
    const run = match[0];
    if (run === undefined || run.length < 2) continue;
    for (let i = 0; i < run.length - 1; i++) out.push(run.slice(i, i + 2));
  }
  for (const match of lower.matchAll(WORD_PATTERN)) {
    const word = match[0];
    if (word === undefined || word.length < 2 || STOPWORDS.has(word)) continue;
    if (/[.\-_]/.test(word) && word.length > 4) {
      const parts = word.split(/[.\-_]/).filter((part) => part.length >= 2 && !STOPWORDS.has(part));
      out.push(word, ...parts);
    } else {
      out.push(word);
    }
  }
  return Object.freeze(out);
}

/** True when the text contains characters that benefit from bigrams. */
export function containsCjk(text: string): boolean {
  return CJK_PATTERN.test(text);
}

/** Seeded FNV-1a over the UTF-16 code units of a token. */
export function hashToken(token: string, seed: number): number {
  let hash = seed | 0;
  for (let i = 0; i < token.length; i++) {
    hash ^= token.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/** Resolve a token to a bucket index and a folded sign. */
export function bucketFor(
  token: string,
  dim: number,
  seeds: readonly [number, number],
): { readonly index: number; readonly sign: 1 | -1 } {
  const h1 = hashToken(token, seeds[0]);
  const h2 = hashToken(token, seeds[1]);
  return { index: h1 % dim, sign: (h2 & 1) === 0 ? 1 : -1 };
}

/** Smoothed inverse document frequency. */
export function idfWeight(totalDocs: number, docFreq: number): number {
  return Math.log((Math.max(0, totalDocs) + 1) / (Math.max(0, docFreq) + 1)) + 1;
}

/** Sublinear term frequency. */
export function sublinearTf(count: number): number {
  return count <= 0 ? 0 : 1 + Math.log(count);
}

/** Accumulate signed bucket weights from tokens. */
export function accumulateWeights(
  tokens: readonly string[],
  idf: IdfLookup,
  dim: number,
  seeds: readonly [number, number],
  maxTokens: number,
): Map<number, number> {
  const buckets = new Map<number, number>();
  const counts = new Map<string, number>();
  const effective = tokens.length > maxTokens ? tokens.slice(0, maxTokens) : tokens;
  for (const token of effective) counts.set(token, (counts.get(token) ?? 0) + 1);
  for (const [token, count] of counts) {
    const weight = sublinearTf(count) * idfWeight(idf.totalDocs(), idf.docFreq(token));
    if (weight <= 0) continue;
    const { index, sign } = bucketFor(token, dim, seeds);
    buckets.set(index, (buckets.get(index) ?? 0) + sign * weight);
  }
  return buckets;
}

/** Euclidean norm of a sparse accumulation map. */
export function sparseNorm(buckets: ReadonlyMap<number, number>): number {
  let sum = 0;
  for (const weight of buckets.values()) sum += weight * weight;
  return Math.sqrt(sum);
}

/** Embed text into a normalized sparse vector, or null when there are no tokens. */
export function embedText(
  text: string,
  idf: IdfLookup,
  dim: number = EMBED_DIM,
  seeds: readonly [number, number] = EMBED_SEEDS,
  maxTokens: number = 512,
): SparseVector | null {
  const tokens = tokenizeForEmbedding(text);
  if (tokens.length === 0) return null;
  const buckets = accumulateWeights(tokens, idf, dim, seeds, maxTokens);
  const norm = sparseNorm(buckets);
  if (norm <= 0) return null;
  const entries: SparseEntry[] = [];
  for (const [index, weight] of buckets) {
    const normalized = weight / norm;
    if (Math.abs(normalized) < 1e-9) continue;
    entries.push({ index, weight: roundTo(normalized, WEIGHT_DECIMALS) });
  }
  if (entries.length === 0) return null;
  entries.sort((a, b) => a.index - b.index);
  return { dim, entries: Object.freeze(entries) };
}

/** Cosine similarity of two normalized sparse vectors. */
export function cosineSimilarity(a: SparseVector | null, b: SparseVector | null): number {
  if (a === null || b === null) return 0;
  const mapA = new Map(a.entries.map((entry) => [entry.index, entry.weight] as const));
  const mapB = new Map(b.entries.map((entry) => [entry.index, entry.weight] as const));
  const [small, large] = mapA.size <= mapB.size ? [mapA, mapB] : [mapB, mapA];
  let dot = 0;
  for (const [index, weight] of small) {
    const other = large.get(index);
    if (other !== undefined) dot += weight * other;
  }
  return roundTo(Math.min(1, Math.max(-1, dot)), 6);
}

/** Serialize a vector to a compact JSON string. */
export function serializeVector(vector: SparseVector | null): string | null {
  if (vector === null) return null;
  return JSON.stringify({ d: vector.dim, e: vector.entries.map((entry) => [entry.index, entry.weight]) });
}

/** Inverse of serializeVector; null when the payload is malformed. */
export function parseVector(raw: string | null | undefined): SparseVector | null {
  if (raw === null || raw === undefined || raw.length === 0) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null) return null;
  // SAFETY: JSON.parse returned a non-null object; every field is narrowed below.
  const record = parsed as Record<string, unknown>;
  const dim = record['d'];
  const pairs = record['e'];
  if (typeof dim !== 'number' || dim <= 0 || !Array.isArray(pairs)) return null;
  const entries: SparseEntry[] = [];
  for (const pair of pairs) {
    if (!Array.isArray(pair) || pair.length !== 2) continue;
    const index = pair[0];
    const weight = pair[1];
    if (typeof index !== 'number' || !Number.isInteger(index) || index < 0 || index >= dim) continue;
    if (typeof weight !== 'number' || !Number.isFinite(weight)) continue;
    entries.push({ index, weight });
  }
  if (entries.length === 0) return null;
  entries.sort((a, b) => a.index - b.index);
  return { dim, entries: Object.freeze(entries) };
}

/** Caching facade over the pure embedding functions. */
export class LexicalEmbedder {
  private readonly cache = new Map<string, SparseVector | null>();

  constructor(
    private readonly idf: IdfLookup,
    private readonly dim: number = EMBED_DIM,
    private readonly seeds: readonly [number, number] = EMBED_SEEDS,
    private readonly maxTokens: number = 512,
    private readonly cacheLimit: number = 2048,
  ) {}

  /** Embed a text, caching repeated inputs. */
  embed(text: string): SparseVector | null {
    const cached = this.cache.get(text);
    if (cached !== undefined) return cached;
    const vector = embedText(text, this.idf, this.dim, this.seeds, this.maxTokens);
    if (this.cache.size >= this.cacheLimit) {
      const keys = [...this.cache.keys()];
      for (const key of keys.slice(0, Math.max(1, Math.floor(this.cacheLimit / 4)))) this.cache.delete(key);
    }
    this.cache.set(text, vector);
    return vector;
  }

  /** Cosine similarity between two texts. */
  similarity(a: string, b: string): number {
    return cosineSimilarity(this.embed(a), this.embed(b));
  }

  /** Drop the memoization cache. */
  clearCache(): void {
    this.cache.clear();
  }

  /** Number of cached entries. */
  cacheSize(): number {
    return this.cache.size;
  }
}
