/**
 * SelfImpulse OS — memory/embeddings
 *
 * The deterministic local embedding driver. No network, no model: text goes
 * in, a fixed-dimension TF-hash vector comes out — the same text ALWAYS
 * yields the same vector, which is what makes memory conflict detection and
 * recall scoring reproducible across restarts and across spaces.
 *
 * Algorithm (token → signed hashed bucket → L2 norm):
 *   1. tokenize: lowercase, split on non-word runs, drop ~120 English
 *      stopwords (plus the contraction fragments the splitter leaves behind).
 *   2. each token is folded through a seeded 32-bit FNV-1a hash; the low
 *      bits pick a bucket (`hash % dim`), the sign bit flips the direction
 *      (`(hash >>> 31) & 1 ? -1 : +1`), and the magnitude is
 *      `1 + 0.25 × token length` so longer, more specific words weigh more.
 *   3. the accumulated vector is L2-normalized, so cosine similarity is a
 *      pure angle comparison regardless of text length.
 *
 * Also exports the two pure similarity helpers the memory service scores
 * recall with: `cosine` (semantic angle) and `jaccard` (keyword overlap), plus
 * `tokenize` so both signals run over an identical token stream.
 */

import { LOCAL_EMBEDDING_DEFAULTS } from "./types";
import type { EmbeddingDriver, LocalEmbeddingConfig } from "./types";

/* ---------------------------------------------------------------- */
/* Tokenization                                                      */
/* ---------------------------------------------------------------- */

/**
 * ~120-word English stopword set. Stored lowercase; applied after
 * tokenization, so contraction fragments the non-word splitter leaves behind
 * ("t", "s", "don", "isn", …) are listed as separate entries — dropping them
 * keeps the surviving tokens maximally discriminative for both the semantic
 * and the keyword signals.
 */
const STOPWORDS: ReadonlySet<string> = new Set([
  // Core English stopwords (~120 words).
  "a", "about", "above", "after", "again", "against", "all", "am", "an",
  "and", "any", "are", "as", "at", "be", "because", "been", "before",
  "being", "below", "between", "both", "but", "by", "can", "did", "do",
  "does", "doing", "down", "during", "each", "few", "for", "from",
  "further", "had", "has", "have", "having", "he", "her", "here", "hers",
  "herself", "him", "himself", "his", "how", "i", "if", "in", "into", "is",
  "it", "its", "itself", "just", "me", "more", "most", "my", "myself",
  "no", "nor", "not", "now", "of", "off", "on", "once", "only", "or",
  "other", "our", "ours", "ourselves", "out", "over", "own", "same",
  "she", "should", "so", "some", "such", "than", "that", "the", "their",
  "theirs", "them", "themselves", "then", "there", "these", "they",
  "this", "those", "through", "to", "too", "under", "until", "up",
  "very", "was", "we", "were", "what", "when", "where", "which", "while",
  "who", "whom", "why", "will", "with", "you", "your", "yours",
  "yourself", "yourselves",
  // Contraction fragments left behind by splitting on non-word characters.
  "s", "t", "d", "ll", "m", "re", "ve", "o", "y", "ain", "aren", "couldn",
  "didn", "doesn", "don", "hadn", "hasn", "haven", "isn", "mightn",
  "mustn", "needn", "shan", "shouldn", "wasn", "weren", "won", "wouldn",
]);

/**
 * Tokenize free text for the memory similarity signals: lowercase, split on
 * non-word runs, drop empty fragments and stopwords. Order is preserved
 * (callers that need sets build them); duplicates are kept — term frequency
 * is intentional, the embedding accumulates one contribution per occurrence.
 */
export function tokenize(text: string): string[] {
  if (typeof text !== "string" || text.length === 0) return [];
  const raw = text.toLowerCase().split(/\W+/);
  const out: string[] = [];
  for (const token of raw) {
    if (token.length === 0) continue;
    if (STOPWORDS.has(token)) continue;
    out.push(token);
  }
  return out;
}

/* ---------------------------------------------------------------- */
/* Vector math                                                       */
/* ---------------------------------------------------------------- */

/**
 * Cosine similarity of two equal-length vectors in [-1, 1]. Zero vectors or
 * length mismatches score 0 — never NaN, never a crash: recall must degrade
 * gracefully on a degenerate record, not die on it.
 */
export function cosine(a: readonly number[], b: readonly number[]): number {
  if (a.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i += 1) {
    const av = a[i];
    const bv = b[i];
    dot += av * bv;
    normA += av * av;
    normB += bv * bv;
  }
  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

/**
 * Jaccard overlap of two token LISTS (treated as sets): |A ∩ B| / |A ∪ B|.
 * Both empty → 0 (no information, not perfect match); one empty → 0.
 */
export function jaccard(a: readonly string[], b: readonly string[]): number {
  if (a.length === 0 || b.length === 0) return 0;
  const setA = new Set(a);
  const setB = new Set(b);
  let shared = 0;
  for (const token of setA) {
    if (setB.has(token)) shared += 1;
  }
  const union = setA.size + setB.size - shared;
  return union === 0 ? 0 : shared / union;
}

/* ---------------------------------------------------------------- */
/* FNV-1a token fingerprint                                          */
/* ---------------------------------------------------------------- */

/**
 * Seeded 32-bit FNV-1a hash of one token (returns an UNSIGNED int via `>>> 0`).
 * The seed comes from `LocalEmbeddingConfig.seed`, so two configurations are
 * different hash families over the same vocabulary — deterministic per
 * config, never per call.
 */
function fnv1a32(token: string, seed: number): number {
  let hash = seed >>> 0; // FNV offset basis replaced by the config seed
  for (let i = 0; i < token.length; i += 1) {
    hash ^= token.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0; // FNV-1a prime (32-bit multiply)
  }
  return hash >>> 0;
}

/* ---------------------------------------------------------------- */
/* LocalEmbedding driver                                             */
/* ---------------------------------------------------------------- */

/**
 * The default EmbeddingDriver for both spaces: a deterministic token-hash
 * TF vector. `embed` is synchronous math wrapped in the async interface so
 * remote drivers can be swapped in without touching any caller. Sealed at
 * rest by the memory service (`…Enc` envelope) — never persisted raw.
 */
export class LocalEmbedding implements EmbeddingDriver {
  readonly id: string;
  readonly dim: number;
  private readonly seed: number;

  /** @param config dim + hash seed; each field defaults to LOCAL_EMBEDDING_DEFAULTS. */
  constructor(config: Partial<LocalEmbeddingConfig> = {}) {
    this.dim = config.dim ?? LOCAL_EMBEDDING_DEFAULTS.dim;
    this.seed = (config.seed ?? LOCAL_EMBEDDING_DEFAULTS.seed) >>> 0;
    this.id = `local-hash-tf-${this.dim}`;
  }

  /** Deterministic embedding of one text (see module header for the recipe). */
  async embed(text: string): Promise<number[]> {
    const vector = new Float64Array(this.dim);
    for (const token of tokenize(text)) {
      const hash = fnv1a32(token, this.seed);
      const index = hash % this.dim;
      const sign = ((hash >>> 31) & 1) === 1 ? -1 : 1;
      const weight = 1 + 0.25 * token.length;
      vector[index] += sign * weight;
    }
    // L2-normalize: cosine then compares directions only.
    let normSq = 0;
    for (let i = 0; i < vector.length; i += 1) normSq += vector[i] * vector[i];
    if (normSq === 0) return Array.from(vector);
    const norm = Math.sqrt(normSq);
    const out = new Array<number>(this.dim);
    for (let i = 0; i < vector.length; i += 1) out[i] = vector[i] / norm;
    return out;
  }

  /** Embed many texts, preserving input order (pure map — no batching state). */
  async embedBatch(texts: readonly string[]): Promise<number[][]> {
    const out: number[][] = [];
    for (const text of texts) {
      out.push(await this.embed(text));
    }
    return out;
  }
}
