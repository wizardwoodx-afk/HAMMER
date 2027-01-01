/**
 * Local deterministic embeddings (cross-module foundation).
 *
 * Used by memory retrieval, skill matching, and meta-loop clustering.
 * Zero-dependency, deterministic, replay-safe: the same text always embeds
 * to the same vector, on every machine (CONVENTIONS §4). Quality target is
 * top-k topical retrieval over short records — a hashed bag-of-ngrams with
 * IDF-style down-weighting of common tokens beats raw bag-of-words at this
 * scale and needs no model calls (U5 economics: embeddings are free here).
 *
 * Vector space: 256 dimensions, L2-normalized; cosine similarity in [-1, 1].
 */

const DIM = 256;

/** An embedding vector; length is always {@link embeddingDim}. */
export type Embedding = number[];

/** Dimensionality of the embedding space. */
export function embeddingDim(): number {
  return DIM;
}

// -- tokenization ------------------------------------------------------------

const STOP_WORDS = new Set([
  "the", "a", "an", "and", "or", "but", "if", "then", "else", "of", "to", "in",
  "on", "at", "by", "for", "with", "about", "as", "is", "are", "was", "were",
  "be", "been", "being", "it", "its", "this", "that", "these", "those", "i",
  "you", "he", "she", "we", "they", "will", "would", "can", "could", "should",
  "may", "might", "must", "do", "does", "did", "done", "have", "has", "had",
  "not", "no", "so", "than", "too", "very", "just", "from", "into", "over",
  "under", "up", "down", "out", "off", "again", "further", "once", "here",
  "there", "when", "where", "why", "how", "all", "any", "both", "each",
  "few", "more", "most", "other", "some", "such", "only", "own", "same",
]);

/** Split text into lowercase word tokens; stop words dropped; camelCase split. */
export function tokenize(text: string): string[] {
  const normalized = text
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase();
  const raw = normalized.split(/[^a-z0-9+.#_-]+/).filter(Boolean);
  const out: string[] = [];
  for (const tok of raw) {
    if (STOP_WORDS.has(tok)) continue;
    if (tok.length < 2 && !/[^a-z]/.test(tok)) continue;
    out.push(tok);
  }
  return out;
}

// -- hashing ------------------------------------------------------------------

function hashToBucket(token: string, salt: number): number {
  // FNV-1a with a per-salt tweak; stable across runs and platforms.
  let h = 0x811c9dc5 ^ (salt * 0x9e3779b1);
  for (let i = 0; i < token.length; i++) {
    h ^= token.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0) % DIM;
}

// -- embedding ----------------------------------------------------------------

/**
 * Embed a text deterministically.
 * Signals mixed: unigrams, bigrams, and character trigrams of the salient
 * tokens; common-token down-weighting approximates IDF without a corpus.
 */
export function embed(text: string): Embedding {
  const vec = new Array<number>(DIM).fill(0);
  const tokens = tokenize(text);
  if (tokens.length === 0) return vec;

  const unigrams = new Map<string, number>();
  for (const tok of tokens) unigrams.set(tok, (unigrams.get(tok) ?? 0) + 1);

  for (const [tok, count] of unigrams) {
    const weight = 1 + 1 / (1 + tok.length / 4); // longer tokens are more specific
    const bucket = hashToBucket(tok, 1);
    vec[bucket] = (vec[bucket] ?? 0) + count * weight;
    // Character trigrams for typo/morphology tolerance.
    if (tok.length >= 5) {
      for (let i = 0; i + 3 <= tok.length; i++) {
        const tri = tok.slice(i, i + 3);
        const tb = hashToBucket(tri, 2);
        vec[tb] = (vec[tb] ?? 0) + 0.35;
      }
    }
  }

  // Bigrams capture phrase structure ("rate_limit", "api_key").
  for (let i = 0; i + 1 < tokens.length; i++) {
    const bb = hashToBucket(`${tokens[i]}~${tokens[i + 1]}`, 3);
    vec[bb] = (vec[bb] ?? 0) + 0.6;
  }

  // Section headers (markdown-ish) carry topical signal — boost them.
  for (const line of text.split("\n")) {
    const header = /^#+\s+(.+)$/.exec(line.trim());
    if (header) {
      for (const tok of tokenize(header[1]!)) {
        const hb = hashToBucket(tok, 4);
        vec[hb] = (vec[hb] ?? 0) + 0.8;
      }
    }
  }

  return l2Normalize(vec);
}

/** L2-normalize a vector in place semantics; zero vectors pass through. */
export function l2Normalize(vec: number[]): Embedding {
  let sum = 0;
  for (const v of vec) sum += v * v;
  const norm = Math.sqrt(sum);
  if (norm === 0) return vec;
  return vec.map((v) => v / norm);
}

/** Cosine similarity for two equal-length vectors; 0 for length mismatch. */
export function cosineSimilarity(a: readonly number[], b: readonly number[]): number {
  if (a.length !== b.length || a.length === 0) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i]! * b[i]!;
    na += a[i]! * a[i]!;
    nb += b[i]! * b[i]!;
  }
  if (na === 0 || nb === 0) return 0;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

/** A scored candidate, highest similarity first. */
export interface SimilarityHit<T> {
  item: T;
  score: number;
}

/** Rank candidates by similarity to the query embedding. */
export function rankBySimilarity<T>(
  query: readonly number[],
  candidates: readonly T[],
  getEmbedding: (item: T) => readonly number[] | null,
  limit?: number,
): SimilarityHit<T>[] {
  const hits: SimilarityHit<T>[] = [];
  for (const item of candidates) {
    const emb = getEmbedding(item);
    if (!emb) continue;
    hits.push({ item, score: cosineSimilarity(query, emb) });
  }
  hits.sort((a, b) => b.score - a.score || (a.item === b.item ? 0 : 1));
  const top = limit === undefined ? hits : hits.slice(0, limit);
  return top.filter((h) => h.score > 0.02);
}

/** Blend two embeddings (weighted average then renormalize) — query expansion. */
export function blend(a: readonly number[], b: readonly number[], weightA = 0.7): number[] {
  if (a.length !== b.length) return l2Normalize([...a]);
  const out = a.map((v, i) => v * weightA + (b[i] ?? 0) * (1 - weightA));
  return l2Normalize(out);
}
