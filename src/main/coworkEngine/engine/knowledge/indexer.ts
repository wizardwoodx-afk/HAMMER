/**
 * Lexical (BM25) and vector (hashed TF-IDF) indexes.
 *
 * Both indexes are in-process and cached on globalThis so hot reloads keep a
 * single instance. They are rebuilt from the chunks exposed by the bound
 * repository; a full rebuild is one bounded scan and invalidation drops the
 * whole workspace entry because postings, document frequencies, IDF and the
 * average length are interdependent.
 */

import { domainError } from '../shared/wireErrors';
import {
  knowledgeRepository,
  unboundKnowledgeRepository,
  type Result,
} from './types';
import { err, ok } from './types';
import { analyze, contentTokens, stem } from './tokenizer';

// ---------------------------------------------------------------------------
// Public hit shapes
// ---------------------------------------------------------------------------

/** One scored chunk from the lexical index. */
export interface LexHit {
  readonly chunkId: string;
  readonly score: number;
  readonly matchedTerms: readonly string[];
}

/** One scored chunk from the vector index. */
export interface VecHit {
  readonly chunkId: string;
  readonly score: number;
}

/** Dimensionality of the hashed TF-IDF vectors. */
export const VECTOR_DIMS = 512;

/** A sparse vector: dimension index -> L2-normalized weight. */
export type SparseVector = Readonly<Record<number, number>>;

// ---------------------------------------------------------------------------
// globalThis cache
// ---------------------------------------------------------------------------

interface PostingEntry {
  readonly chunkId: string;
  readonly tf: number;
}

interface LexWorkspaceIndex {
  readonly postings: ReadonlyMap<string, ReadonlyArray<PostingEntry>>;
  readonly idf: ReadonlyMap<string, number>;
  readonly docLengths: ReadonlyMap<string, number>;
  readonly avgLength: number;
  readonly chunkCount: number;
  readonly documentCount: number;
  readonly builtAt: number;
}

interface VecWorkspaceIndex {
  readonly vectors: ReadonlyMap<string, SparseVector>;
  readonly chunkCount: number;
  readonly builtAt: number;
}

interface IndexerGlobal {
  __knowledgeLexIndex?: Map<string, LexWorkspaceIndex>;
  __knowledgeVecIndex?: Map<string, VecWorkspaceIndex>;
  __knowledgeLexBuildInFlight?: Map<string, Promise<Result<LexBuildStats>>>;
}

const indexerGlobal = globalThis as unknown as IndexerGlobal;

function lexCache(): Map<string, LexWorkspaceIndex> {
  indexerGlobal.__knowledgeLexIndex ??= new Map();
  return indexerGlobal.__knowledgeLexIndex;
}

function vecCache(): Map<string, VecWorkspaceIndex> {
  indexerGlobal.__knowledgeVecIndex ??= new Map();
  return indexerGlobal.__knowledgeVecIndex;
}

function lexInFlight(): Map<string, Promise<Result<LexBuildStats>>> {
  indexerGlobal.__knowledgeLexBuildInFlight ??= new Map();
  return indexerGlobal.__knowledgeLexBuildInFlight;
}

// ---------------------------------------------------------------------------
// BM25 parameters
// ---------------------------------------------------------------------------

/** k1 caps term saturation; b controls length normalization pressure. */
const BM25_K1 = 1.2;
const BM25_B = 0.75;

/** Smoothed IDF: ln(1 + (N - df + 0.5) / (df + 0.5)). */
export function computeIdf(totalDocs: number, docFrequency: number): number {
  return Math.log(1 + (totalDocs - docFrequency + 0.5) / (docFrequency + 0.5));
}

// ---------------------------------------------------------------------------
// lexIndex
// ---------------------------------------------------------------------------

export interface LexBuildStats {
  readonly documents: number;
  readonly chunks: number;
  readonly terms: number;
}

export interface LexIndexStats extends LexBuildStats {
  readonly avgChunkTokens: number;
  readonly builtAt: number;
}

export const lexIndex = {
  /** (Re)build the BM25 index for a workspace from the bound repository. */
  async build(workspaceId: string): Promise<Result<LexBuildStats>> {
    const inFlight = lexInFlight().get(workspaceId);
    if (inFlight) return inFlight;
    const promise = (async (): Promise<Result<LexBuildStats>> => {
      const repo = knowledgeRepository();
      if (!repo) return err(unboundKnowledgeRepository());
      try {
        const [chunks, documentCount] = await Promise.all([
          repo.findActiveChunks(workspaceId),
          repo.countActiveDocuments(workspaceId),
        ]);

        const postings = new Map<string, PostingEntry[]>();
        const docFrequency = new Map<string, number>();
        const docLengths = new Map<string, number>();
        let totalTokens = 0;

        for (const chunk of chunks) {
          const tokens = analyze(chunk.content);
          docLengths.set(chunk.id, tokens.length);
          totalTokens += tokens.length;
          const tf = new Map<string, number>();
          for (const term of tokens) {
            tf.set(term, (tf.get(term) ?? 0) + 1);
          }
          for (const [term, count] of tf) {
            let list = postings.get(term);
            if (list === undefined) {
              list = [];
              postings.set(term, list);
              docFrequency.set(term, 0);
            }
            list.push({ chunkId: chunk.id, tf: count });
            docFrequency.set(term, (docFrequency.get(term) ?? 0) + 1);
          }
        }

        const idf = new Map<string, number>();
        for (const [term, df] of docFrequency) {
          idf.set(term, computeIdf(chunks.length, df));
        }

        const index: LexWorkspaceIndex = {
          postings,
          idf,
          docLengths,
          avgLength: chunks.length > 0 ? totalTokens / chunks.length : 0,
          chunkCount: chunks.length,
          documentCount,
          builtAt: repo.now(),
        };
        lexCache().set(workspaceId, index);
        return ok({ documents: documentCount, chunks: chunks.length, terms: postings.size });
      } catch (thrown) {
        return err(normalizeThrown(thrown, 'lexical index build failed'));
      } finally {
        lexInFlight().delete(workspaceId);
      }
    })();
    lexInFlight().set(workspaceId, promise);
    return promise;
  },

  /** Build only when no cached index exists. */
  async ensure(workspaceId: string): Promise<Result<LexIndexStats>> {
    const cached = lexCache().get(workspaceId);
    if (cached) {
      return ok({
        documents: cached.documentCount,
        chunks: cached.chunkCount,
        terms: cached.idf.size,
        avgChunkTokens: cached.avgLength,
        builtAt: cached.builtAt,
      });
    }
    const built = await lexIndex.build(workspaceId);
    if (!built.ok) return built;
    const fresh = lexCache().get(workspaceId);
    const repo = knowledgeRepository();
    return ok({
      ...built.value,
      avgChunkTokens: fresh ? fresh.avgLength : 0,
      builtAt: fresh ? fresh.builtAt : (repo ? repo.now() : 0),
    });
  },

  /** BM25 search; both sides run the same analyze pipeline. */
  async search(workspaceId: string, query: string, limit: number): Promise<LexHit[]> {
    const ensured = await lexIndex.ensure(workspaceId);
    if (!ensured.ok || ensured.value.chunks === 0) return [];
    const index = lexCache().get(workspaceId);
    if (!index) return [];

    const rawTokens = contentTokens(query);
    if (rawTokens.length === 0) return [];
    const surfaceByStem = new Map<string, string>();
    const queryTerms: string[] = [];
    for (const raw of rawTokens) {
      const term = stem(raw);
      if (!surfaceByStem.has(term)) surfaceByStem.set(term, raw);
      queryTerms.push(term);
    }

    const scores = new Map<string, number>();
    const matched = new Map<string, Set<string>>();
    for (const term of queryTerms) {
      const postingList = index.postings.get(term);
      if (postingList === undefined) continue;
      const termIdf = index.idf.get(term) ?? computeIdf(index.chunkCount, 0);
      const surface = surfaceByStem.get(term) ?? term;
      for (const posting of postingList) {
        const length = index.docLengths.get(posting.chunkId) ?? index.avgLength;
        const denominator =
          posting.tf + BM25_K1 * (1 - BM25_B + (BM25_B * length) / (index.avgLength || 1));
        const contribution = (termIdf * posting.tf * (BM25_K1 + 1)) / (denominator || 1);
        scores.set(posting.chunkId, (scores.get(posting.chunkId) ?? 0) + contribution);
        const terms = matched.get(posting.chunkId) ?? new Set<string>();
        terms.add(surface);
        matched.set(posting.chunkId, terms);
      }
    }

    const hits: LexHit[] = [];
    for (const [chunkId, score] of scores) {
      hits.push({ chunkId, score, matchedTerms: [...(matched.get(chunkId) ?? [])] });
    }
    hits.sort((a, b) => b.score - a.score || (a.chunkId < b.chunkId ? -1 : 1));
    return hits.slice(0, Math.max(1, limit));
  },

  /** Drop the cached index for a workspace. */
  invalidate(workspaceId: string, _chunkId?: string): void {
    lexCache().delete(workspaceId);
  },

  /** Index stats; builds lazily when no cache exists. */
  async stats(workspaceId: string): Promise<Result<LexIndexStats>> {
    return lexIndex.ensure(workspaceId);
  },

  /** The workspace IDF as a term -> weight function, or null when cold. */
  idfFn(workspaceId: string): ((term: string) => number) | null {
    const index = lexCache().get(workspaceId);
    if (!index) return null;
    return (term: string): number => index.idf.get(term) ?? computeIdf(index.chunkCount, 0);
  },
};

// ---------------------------------------------------------------------------
// FNV-1a hash
// ---------------------------------------------------------------------------

/** 32-bit FNV-1a over UTF-16 code units. */
export function fnv1a(s: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < s.length; i += 1) {
    hash ^= s.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

// ---------------------------------------------------------------------------
// Sparse vector construction and similarity
// ---------------------------------------------------------------------------

/** Build an L2-normalized hashed TF-IDF vector. */
export function hashedTfIdf(
  chunkTokens: readonly string[],
  idf: (term: string) => number,
  dims: number = VECTOR_DIMS,
): Record<number, number> {
  const vector: Record<number, number> = {};
  if (chunkTokens.length === 0) return vector;

  const tf = new Map<string, number>();
  for (const term of chunkTokens) {
    tf.set(term, (tf.get(term) ?? 0) + 1);
  }
  for (const [term, count] of tf) {
    const bucket = fnv1a(term) % dims;
    vector[bucket] = (vector[bucket] ?? 0) + count * idf(term);
  }

  let normSquared = 0;
  for (const key of Object.keys(vector)) {
    const value = vector[Number(key)] ?? 0;
    normSquared += value * value;
  }
  const norm = Math.sqrt(normSquared);
  if (norm > 0) {
    for (const key of Object.keys(vector)) {
      const bucket = Number(key);
      vector[bucket] = (vector[bucket] ?? 0) / norm;
    }
  }
  return vector;
}

/** Cosine of two L2-normalized sparse vectors. */
export function cosineSparse(a: SparseVector, b: SparseVector): number {
  const aKeys = Object.keys(a);
  const bKeys = Object.keys(b);
  if (aKeys.length === 0 || bKeys.length === 0) return 0;
  const [small, large] = aKeys.length <= bKeys.length ? [a, b] : [b, a];
  let dot = 0;
  for (const key of Object.keys(small)) {
    const bucket = Number(key);
    const other = large[bucket];
    if (other !== undefined) dot += (small[bucket] ?? 0) * other;
  }
  return dot;
}

/** Parse a persisted vector payload; malformed data yields null. */
export function parseSparseVector(json: string): SparseVector | null {
  if (json.length === 0) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
  const source = parsed as Record<string, unknown>;
  const vector: Record<number, number> = {};
  for (const key of Object.keys(source)) {
    const bucket = Number(key);
    const value = source[key];
    if (!Number.isInteger(bucket) || bucket < 0 || typeof value !== 'number' || !Number.isFinite(value)) {
      continue;
    }
    if (value !== 0) vector[bucket] = value;
  }
  return vector;
}

// ---------------------------------------------------------------------------
// vecIndex
// ---------------------------------------------------------------------------

export const vecIndex = {
  /** Load and cache the sparse vectors of all active chunks. */
  async ensure(workspaceId: string): Promise<Result<{ chunks: number; builtAt: number }>> {
    const cached = vecCache().get(workspaceId);
    if (cached) return ok({ chunks: cached.chunkCount, builtAt: cached.builtAt });
    const repo = knowledgeRepository();
    if (!repo) return err(unboundKnowledgeRepository());
    try {
      const rows = await repo.findActiveChunkVectors(workspaceId);
      const vectors = new Map<string, SparseVector>();
      for (const row of rows) {
        const vector = parseSparseVector(row.vectorJson);
        if (vector && Object.keys(vector).length > 0) vectors.set(row.id, vector);
      }
      const entry: VecWorkspaceIndex = {
        vectors,
        chunkCount: rows.length,
        builtAt: repo.now(),
      };
      vecCache().set(workspaceId, entry);
      return ok({ chunks: rows.length, builtAt: entry.builtAt });
    } catch (thrown) {
      return err(normalizeThrown(thrown, 'vector index build failed'));
    }
  },

  /** Cosine search using the current workspace IDF for the query vector. */
  async search(workspaceId: string, queryTokens: readonly string[], limit: number): Promise<VecHit[]> {
    const lex = await lexIndex.ensure(workspaceId);
    if (!lex.ok || lex.value.chunks === 0) return [];
    const ensured = await vecIndex.ensure(workspaceId);
    if (!ensured.ok) return [];
    const entry = vecCache().get(workspaceId);
    if (!entry || entry.vectors.size === 0) return [];

    const idf = lexIndex.idfFn(workspaceId) ?? ((): number => 1);
    const queryVector = hashedTfIdf(queryTokens, idf, VECTOR_DIMS);
    if (Object.keys(queryVector).length === 0) return [];

    const hits: VecHit[] = [];
    for (const [chunkId, vector] of entry.vectors) {
      const score = cosineSparse(queryVector, vector);
      if (score > 0) hits.push({ chunkId, score });
    }
    hits.sort((a, b) => b.score - a.score || (a.chunkId < b.chunkId ? -1 : 1));
    return hits.slice(0, Math.max(1, limit));
  },

  /** Cached chunkId -> vector map, used by MMR diversity reranking. */
  async getVectors(workspaceId: string): Promise<ReadonlyMap<string, SparseVector>> {
    const ensured = await vecIndex.ensure(workspaceId);
    if (!ensured.ok) return new Map();
    return vecCache().get(workspaceId)?.vectors ?? new Map();
  },

  /** Drop the cached vectors for a workspace. */
  invalidate(workspaceId: string): void {
    vecCache().delete(workspaceId);
  },

  /** Cache stats for observability surfaces. */
  async stats(workspaceId: string): Promise<Result<{ chunks: number; builtAt: number }>> {
    return vecIndex.ensure(workspaceId);
  },
};

/** Normalize a thrown value into a domain error with a stable code. */
function normalizeThrown(thrown: unknown, context: string) {
  return domainError('INTERNAL', `${context}: ${thrown instanceof Error ? thrown.message : String(thrown)}`, {
    retryable: true,
  });
}
