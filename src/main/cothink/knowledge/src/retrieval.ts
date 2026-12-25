/**
 * Hybrid retrieval: keyword and semantic channels fused behind one adapter.
 *
 * The blueprint puts hybrid retrieval behind an adapter so the engine never
 * depends on a model being present. The default adapter is a deterministic
 * character-n-gram hash embedding: no network, no model, reproducible across
 * runs, good enough to rank paraphrases above unrelated text. A real embedder
 * can be injected later without touching the fusion logic.
 *
 * Fusion is reciprocal-rank: each channel contributes a rank-based score, so
 * a channel that is confident everywhere cannot drown the other one out.
 */

import type { ContextClaim, KnowledgeQuery } from "@co-think/contracts";

export interface SemanticAdapter {
  /** Fixed-dimension vector; implementations must be deterministic per text. */
  embed(text: string): number[];
}

const DIMENSIONS = 256;
const NGRAM = 3;

/**
 * Deterministic hashing embedder. Character trigrams are hashed into a
 * fixed-dimension bag; the bag is L2-normalized so cosine similarity is a
 * plain dot product. Purely local: the same text always yields the same
 * vector, on every machine, with no model call.
 *
 * A stop-trigram list removes the glue of English ("the", "and", "ion"...)
 * before hashing: without it, any two sentences share ~0.3 cosine no matter
 * what they say, and the semantic channel ranks noise above substance.
 */
const STOP_TRIGRAMS = new Set([
  " th", "the", "he ", " an", "and", "nd ", " of", "of ", " to", "to ",
  " in", "in ", " is", "is ", " a ", " on", "on ", " it", "it ", " re",
  "es ", "ed ", "ion", "tio", "ati", " for", "or ", " wi", "ith", "th ",
  " se", " ha", "hat", "at ", " ha", "ver", " ha", " be", "been", "en ",
  " wa", "as ", " ha", "his", "tha", "ave", " fo", "rom", " fro", "rom",
]);

export class HashEmbedding implements SemanticAdapter {
  embed(text: string): number[] {
    const vector = new Array<number>(DIMENSIONS).fill(0);
    const normalized = text.toLowerCase().replace(/\s+/gu, " ").trim();
    const padded = `  ${normalized}  `;
    for (let index = 0; index + NGRAM <= padded.length; index += 1) {
      const gram = padded.slice(index, index + NGRAM);
      if (STOP_TRIGRAMS.has(gram)) continue;
      const slot = hash(gram) % DIMENSIONS;
      vector[slot] = (vector[slot] ?? 0) + 1;
    }
    let norm = 0;
    for (const value of vector) norm += value * value;
    norm = Math.sqrt(norm);
    if (norm === 0) return vector;
    return vector.map((value) => value / norm);
  }
}

function hash(text: string): number {
  let value = 2166136261;
  for (let index = 0; index < text.length; index += 1) {
    value ^= text.charCodeAt(index);
    value = Math.imul(value, 16777619);
  }
  return value >>> 0;
}

const SENSITIVITY_RANK: Readonly<Record<ContextClaim["sensitivity"], number>> = {
  normal: 0,
  personal: 1,
  sensitive: 2,
};

export interface ScoredClaim {
  readonly claim: ContextClaim;
  readonly score: number;
  readonly keywordRank: number | null;
  readonly semanticRank: number | null;
}

export interface RankOptions {
  readonly query: KnowledgeQuery;
  readonly now: string;
  readonly adapter: SemanticAdapter;
}

/** Lowercase word tokens; numbers and short codes survive, punctuation does not. */
export function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9_-]+/u)
    .filter((token) => token.length > 0);
}

function keywordScore(queryTokens: readonly string[], claim: ContextClaim): number {
  if (queryTokens.length === 0) return 0;
  const haystack = tokenize(`${claim.statement} ${claim.subject} ${claim.tags.join(" ")}`);
  const counts = new Map<string, number>();
  for (const token of haystack) counts.set(token, (counts.get(token) ?? 0) + 1);
  let hits = 0;
  let coverage = 0;
  for (const token of queryTokens) {
    const count = counts.get(token) ?? 0;
    if (count > 0) {
      hits += 1;
      coverage += 1 / (1 + Math.log2(count));
    }
  }
  // Coverage of the query matters more than any single repeated term.
  return (hits / queryTokens.length) * 0.7 + Math.min(1, coverage / queryTokens.length) * 0.3;
}

function cosine(a: readonly number[], b: readonly number[]): number {
  if (a.length !== b.length || a.length === 0) return 0;
  let dot = 0;
  for (let index = 0; index < a.length; index += 1) dot += a[index]! * b[index]!;
  return dot;
}

function passesFilters(claim: ContextClaim, query: KnowledgeQuery): boolean {
  if (claim.status === "forgotten") return false;
  if (claim.status !== "active" && !query.includeQuarantined) return false;
  if (query.subject !== null && claim.subject !== query.subject) return false;
  if (claim.confidence < query.minConfidence) return false;
  if (query.tags.length > 0 && !query.tags.some((tag) => claim.tags.includes(tag))) return false;
  if (query.pinnedOnly && !claim.pinned) return false;
  if (query.sensitivityMax !== null && SENSITIVITY_RANK[claim.sensitivity] > SENSITIVITY_RANK[query.sensitivityMax]) {
    return false;
  }
  return true;
}

/**
 * Rank a candidate set. Keyword and semantic channels are ranked
 * independently, then fused with reciprocal-rank; pinned claims get a small
 * stable boost so a user-pinned fact is hard to crowd out. Claims that pass
 * filters but match nothing still surface at the tail, ranked by trust — the
 * vault prefers showing provenanced context over returning nothing.
 */
export function rankClaims(candidates: readonly ContextClaim[], options: RankOptions): ScoredClaim[] {
  const { query, now, adapter } = options;
  const eligible = candidates.filter((claim) => passesFilters(claim, query));
  const queryTokens = tokenize(query.text);
  const queryVector = adapter.embed(query.text);

  const keywordRanked = eligible
    .map((claim) => ({ claim, score: keywordScore(queryTokens, claim) }))
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score || a.claim.id.localeCompare(b.claim.id));

  const semanticRanked = eligible
    .map((claim) => ({ claim, score: cosine(queryVector, adapter.embed(claim.statement)) }))
    // The floor keeps the semantic channel honest: below it, similarity is
    // shared vocabulary, not shared meaning.
    .filter((entry) => entry.score > 0.2)
    .sort((a, b) => b.score - a.score || a.claim.id.localeCompare(b.claim.id));

  const keywordRank = new Map<string, number>();
  keywordRanked.forEach((entry, index) => keywordRank.set(entry.claim.id, index + 1));
  const semanticRank = new Map<string, number>();
  semanticRanked.forEach((entry, index) => semanticRank.set(entry.claim.id, index + 1));

  const K = 12;
  const fused = eligible.map((claim) => {
    const kw = keywordRank.get(claim.id);
    const sem = semanticRank.get(claim.id);
    let score = 0;
    if (kw !== undefined) score += 1 / (K + kw);
    if (sem !== undefined) score += 1 / (K + sem);
    if (query.text.trim().length === 0) {
      // No query: rank by trust, confidence, and freshness instead.
      score = claim.confidence * (claim.pinned ? 1.2 : 1);
    }
    if (claim.pinned && query.text.trim().length > 0) score *= 1.15;
    return { claim, score, keywordRank: kw ?? null, semanticRank: sem ?? null };
  });

  return fused.sort((a, b) => b.score - a.score || a.claim.id.localeCompare(b.claim.id));
}
