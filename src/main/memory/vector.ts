/**
 * SelfImpulse — the local vector engine for the memory stack.
 *
 * A real embedding and retrieval engine with zero external models,
 * zero native deps, full determinism. The design:
 *
 * - **Hashed n-gram embeddings.** A document is tokenized with the
 *   shared memory tokenizer (notes.ts — one definition of a word for
 *   the whole stack), then expanded into a feature bag: char 3-5 grams
 *   of every token, word unigrams and word bigrams. Each feature is
 *   hashed with a real 64-bit FNV-1a implemented in BigInt-free
 *   arithmetic (two 32-bit lanes with explicit carry propagation —
 *   see `fnv1a64Lanes`) and feature-hashed into a 256-dimension
 *   Int32 accumulator: the low bits pick the dimension, a high bit
 *   picks the sign. The accumulated vector is L2-normalized into a
 *   Float32Array — a deterministic embedding of the text.
 * - **Cosine top-k over a persisted index.** `VectorIndex` keeps an
 *   in-memory matrix of vectors, mirrored into an `AtomicJsonFile`
 *   document, and answers `topK` by exact cosine scan (the memory
 *   layer is thousands of documents, not millions — exact beats
 *   approximate).
 * - **Trigram FTS with posting lists + tf-idf.** `TrigramIndex` is an
 *   inverted index from char trigrams to document posting lists,
 *   ranked with real tf-idf (log(1 + N/df) inverse document
 *   frequency), rebuilt from the owning documents on boot — the
 *   trigrams are never a second source of truth.
 * - **Hybrid ranking via reciprocal-rank fusion.** `reciprocalRankFusion`
 *   fuses the dense (cosine) and sparse (trigram) rankings with the
 *   standard RRF formula Σ 1/(k + rank), k = 60 — rank-based, so the
 *   two scoring scales never have to be comparable.
 * - **Explainability.** `explainVectorMatch` reports which query
 *   tokens hashed onto non-zero same-sign dimensions of a stored
 *   vector; the trigram index reports the trigrams that matched —
 *   every retrieval can be explained per layer.
 *
 * Determinism contract: the same text always embeds to the identical
 * vector, in the same process or after a full persistence round trip
 * (vectors are stored as exact doubles, JSON round trips them
 * losslessly).
 *
 * Public surface: `VECTOR_DIMENSIONS`, `fnv1a64Lanes`, `hashFeature`,
 * `embedText`, `cosineSimilarity`, `reciprocalRankFusion`,
 * `VectorIndex`, `TrigramIndex`, `explainVectorMatch`,
 * `VectorSearchHit`, `TrigramSearchHit`, `FusedDoc`.
 */

import { z } from 'zod'
import { SelfImpulseError } from '@shared/sovereign'
import { AtomicJsonFile } from '../sovereign-support'
import { tokenizeText, trigramsOfToken } from './notes'

/** Embedding dimensionality. 256 dims × float32 = 1 KB per document. */
export const VECTOR_DIMENSIONS = 256

/** The standard RRF damping constant (k = 60, from Cormack et al.). */
export const RRF_K = 60

/**
 * FNV-1a 64-bit parameters: offset basis and prime, split into two
 * 32-bit lanes. 0xcbf29ce484222325 = (0xcbf29ce4 << 32) | 0x84222325;
 * the prime 0x100000001b3 = 2^40 + 0x1b3.
 */
const FNV_OFFSET_HI = 0xcbf29ce4
const FNV_OFFSET_LO = 0x84222325
const FNV_PRIME_LOW = 0x1b3
/** 2^32 as a plain number (exactly representable — it is a power of two). */
const TWO_32 = 4294967296

/** A 64-bit hash as two 32-bit lanes: value = hi * 2^32 + lo. */
export interface Hash64 {
  hi: number
  lo: number
}

/**
 * FNV-1a 64 over the UTF-8 bytes of `text`, BigInt-free.
 *
 * The 64-bit state lives in two 32-bit lanes. Each step is
 * `state ^= byte` (only the low lane can change — a byte is 8 bits),
 * then `state *= 0x100000001b3 mod 2^64`, which decomposes exactly into
 * 32-bit-safe arithmetic:
 *
 * - `lo * 0x1b3` fits in a double (< 2^41): low half = it mod 2^32,
 *   its carry joins the high half;
 * - `lo * 2^40 mod 2^64` contributes `(lo & 0xffffff) << 8` to the high
 *   lane and nothing to the low lane;
 * - `hi * 0x1b3` mod 2^32 joins the high lane;
 * - `hi * 2^72` vanishes mod 2^64.
 *
 * Every intermediate is an exact integer below 2^53, so plain JS
 * numbers compute the true 64-bit FNV-1a without BigInt.
 */
export function fnv1a64Lanes(text: string): Hash64 {
  let hi = FNV_OFFSET_HI
  let lo = FNV_OFFSET_LO
  const bytes = Buffer.from(text, 'utf8')
  for (let i = 0; i < bytes.length; i++) {
    // XOR the byte into the low lane (both are < 2^32, XOR is lane-local).
    lo = (lo ^ bytes[i]) >>> 0
    // lo * 0x1b3 < 2^32 * 0x1b3 < 2^41 — exact in a double.
    const lowProduct = lo * FNV_PRIME_LOW
    const newLo = lowProduct % TWO_32
    const carry = Math.floor(lowProduct / TWO_32)
    // (lo & 0xffffff) << 8 < 2^32 — the high-lane contribution of
    // multiplying by 2^40.
    const midLane = ((lo & 0xffffff) * 0x100) >>> 0
    // hi * 0x1b3 < 2^41 — exact; ToUint32 of the double is its true mod.
    const hiProduct = (hi * FNV_PRIME_LOW) >>> 0
    hi = (hiProduct + midLane + carry) % TWO_32
    lo = newLo
  }
  return { hi, lo }
}

/**
 * Feature-hash a feature string into a (dimension, sign) pair. The
 * dimension is `(lo ^ hi) mod 256`; the sign flips when the top bit of
 * the high lane is set — two independent-ish bits of one real hash.
 */
export function hashFeature(feature: string): { dim: number; sign: 1 | -1 } {
  const { hi, lo } = fnv1a64Lanes(feature)
  const dim = ((lo ^ hi) % VECTOR_DIMENSIONS + VECTOR_DIMENSIONS) % VECTOR_DIMENSIONS
  const sign: 1 | -1 = (hi >>> 31) & 1 ? -1 : 1
  return { dim, sign }
}

/** Upper bound on tokens embedded per document — guards pathological input. */
const EMBED_MAX_TOKENS = 4096

/**
 * The deterministic hashed-n-gram embedding of a text.
 *
 * Features: word unigrams, word bigrams (`w|a|b` joined), and char
 * 3/4/5-grams of every token. Each feature occurrence contributes +1
 * or −1 (by hash sign) to its hashed dimension in an Int32
 * accumulator; the result is L2-normalized into a Float32Array of
 * `VECTOR_DIMENSIONS`. Text with no tokens (empty, or all stopwords)
 * yields the zero vector.
 */
export function embedText(text: string): Float32Array {
  const acc = new Int32Array(VECTOR_DIMENSIONS)
  const tokens = tokenizeText(text).slice(0, EMBED_MAX_TOKENS)
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]
    addFeatureTo(acc, `u:${token}`)
    if (i + 1 < tokens.length) addFeatureTo(acc, `b:${token}|${tokens[i + 1]}`)
    for (let n = 3; n <= 5; n++) {
      if (token.length < n) continue
      for (let start = 0; start + n <= token.length; start++) {
        addFeatureTo(acc, `g${n}:${token.slice(start, start + n)}`)
      }
    }
  }
  const out = new Float32Array(VECTOR_DIMENSIONS)
  let norm = 0
  for (let i = 0; i < VECTOR_DIMENSIONS; i++) {
    norm += acc[i] * acc[i]
  }
  if (norm === 0) return out
  const inv = 1 / Math.sqrt(norm)
  for (let i = 0; i < VECTOR_DIMENSIONS; i++) {
    out[i] = acc[i] * inv
  }
  return out
}

function addFeatureTo(acc: Int32Array, feature: string): void {
  const { dim, sign } = hashFeature(feature)
  acc[dim] += sign
}

/**
 * Cosine similarity of two equal-length vectors (any typed array or
 * plain number array). Returns 0 when either vector is zero. The
 * result is clamped to [-1, 1] to absorb float rounding.
 */
export function cosineSimilarity(
  a: ArrayLike<number>,
  b: ArrayLike<number>
): number {
  if (a.length !== b.length) {
    throw new SelfImpulseError('INVALID_INPUT', `cosine: length mismatch ${a.length} vs ${b.length}`)
  }
  let dot = 0
  let na = 0
  let nb = 0
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i]
    na += a[i] * a[i]
    nb += b[i] * b[i]
  }
  if (na === 0 || nb === 0) return 0
  const sim = dot / Math.sqrt(na * nb)
  return Math.max(-1, Math.min(1, sim))
}

/** A document id as used by the fusion layer. */
export type VectorDocId = string

/** One fused candidate. */
export interface FusedDoc {
  id: VectorDocId
  score: number
}

/**
 * Reciprocal-rank fusion of several ranked id lists.
 *
 * `score(d) = Σ_rankings 1 / (k + rank(d))` with 1-based ranks; ids not
 * present in a ranking contribute nothing from it. Ties break by id
 * (ascending) so the output order is fully deterministic.
 */
export function reciprocalRankFusion(
  rankings: readonly (readonly VectorDocId[])[],
  k: number = RRF_K
): FusedDoc[] {
  if (k <= 0) {
    throw new SelfImpulseError('INVALID_INPUT', 'RRF k must be positive')
  }
  const scores = new Map<VectorDocId, number>()
  for (const ranking of rankings) {
    for (let rank = 0; rank < ranking.length; rank++) {
      const id = ranking[rank]
      scores.set(id, (scores.get(id) ?? 0) + 1 / (k + rank + 1))
    }
  }
  return [...scores.entries()]
    .map(([id, score]) => ({ id, score: Math.round(score * 1e12) / 1e12 }))
    .sort((a, b) => (b.score !== a.score ? b.score - a.score : a.id < b.id ? -1 : 1))
}

/** A cosine search hit. */
export interface VectorSearchHit {
  id: VectorDocId
  score: number
}

/** A trigram tf-idf hit with its matched trigrams. */
export interface TrigramSearchHit {
  id: VectorDocId
  score: number
  matchedTrigrams: string[]
}

/** The persisted vector index document: one exact double per dimension. */
interface VectorDoc {
  entries: Array<{ id: VectorDocId; vector: number[] }>
}

const zVectorDoc = z.object({
  entries: z.array(
    z.object({
      id: z.string().min(1).max(256),
      vector: z.array(z.number()).length(VECTOR_DIMENSIONS)
    })
  )
})

function validateVectorDoc(raw: unknown): VectorDoc {
  const parsed = zVectorDoc.safeParse(raw)
  if (!parsed.success) {
    throw new SelfImpulseError('STORAGE_CORRUPT', 'vector index failed validation', {
      details: { issues: parsed.error.issues.map((i: { path: PropertyKey[]; message: string }) => ({ path: i.path.join('.'), message: i.message })) }
    })
  }
  return parsed.data
}

/**
 * A persisted, exact-scan cosine index.
 *
 * The in-memory matrix (`Float32Array` rows in a plain array) is the
 * query path; every mutation rewrites the `AtomicJsonFile` document so
 * a fresh process rebuilds the identical matrix (JSON round trips
 * doubles losslessly). Re-adding an existing id replaces its vector —
 * the index is always one-vector-per-doc.
 */
export class VectorIndex {
  private readonly file: AtomicJsonFile<VectorDoc> | null
  private readonly ids: VectorDocId[] = []
  private readonly vectors: Float32Array[] = []
  private readonly posOf: Map<VectorDocId, number> = new Map()
  private ready: Promise<void> | null = null

  constructor(file?: string) {
    this.file =
      file === undefined
        ? null
        : new AtomicJsonFile<VectorDoc>(file, validateVectorDoc, () => ({ entries: [] }))
  }

  /** Load (or lazily create) the persisted matrix. No-op without a file. */
  async initialize(): Promise<void> {
    if (this.file === null) {
      this.ready = Promise.resolve()
      return
    }
    if (this.ready === null) {
      const loading = this.load()
      loading.catch(() => undefined)
      this.ready = loading
    }
    await this.ready
  }

  private async load(): Promise<void> {
    const file = this.file
    if (file === null) return
    const doc = await file.read()
    this.ids.length = 0
    this.vectors.length = 0
    this.posOf.clear()
    for (const entry of doc.entries) {
      this.ids.push(entry.id)
      this.vectors.push(Float32Array.from(entry.vector))
      this.posOf.set(entry.id, this.ids.length - 1)
    }
  }

  /** Upsert a document: embed `text` and store it under `id`. */
  async add(id: VectorDocId, text: string): Promise<void> {
    await this.initialize()
    this.assertId(id)
    const vector = embedText(text)
    const existing = this.posOf.get(id)
    if (existing !== undefined) {
      this.vectors[existing] = vector
    } else {
      this.ids.push(id)
      this.vectors.push(vector)
      this.posOf.set(id, this.ids.length - 1)
    }
    await this.persist()
  }

  /** Remove a document. Unknown ids are a no-op. */
  async remove(id: VectorDocId): Promise<void> {
    await this.initialize()
    const pos = this.posOf.get(id)
    if (pos === undefined) return
    const last = this.ids.length - 1
    if (pos !== last) {
      this.ids[pos] = this.ids[last]
      this.vectors[pos] = this.vectors[last]
      this.posOf.set(this.ids[pos], pos)
    }
    this.ids.pop()
    this.vectors.pop()
    this.posOf.delete(id)
    await this.persist()
  }

  /** The raw stored vector for `id` (a copy), or null. */
  async vectorOf(id: VectorDocId): Promise<Float32Array | null> {
    await this.initialize()
    const pos = this.posOf.get(id)
    return pos === undefined ? null : new Float32Array(this.vectors[pos])
  }

  /** Number of indexed documents. */
  async size(): Promise<number> {
    await this.initialize()
    return this.ids.length
  }

  /**
   * Exact cosine top-k over the index. Zero vectors never match (a
   * zero query cannot be ranked). Ties break by id ascending — the
   * output order is deterministic.
   */
  async topK(query: string, k: number): Promise<VectorSearchHit[]> {
    await this.initialize()
    if (k <= 0) return []
    const qv = embedText(query)
    let qNorm = 0
    for (let i = 0; i < qv.length; i++) qNorm += qv[i] * qv[i]
    if (qNorm === 0) return []
    const hits: VectorSearchHit[] = []
    for (let i = 0; i < this.ids.length; i++) {
      const score = cosineSimilarity(qv, this.vectors[i])
      if (score <= 0) continue
      hits.push({ id: this.ids[i], score: Math.round(score * 1e9) / 1e9 })
    }
    hits.sort((a, b) => (b.score !== a.score ? b.score - a.score : a.id < b.id ? -1 : 1))
    return hits.slice(0, k)
  }

  /**
   * Near-duplicate detection: the stored document whose cosine to
   * `text` is ≥ `threshold` (default 0.92), or null. Deterministic tie
   * handling: highest score, then lowest id.
   */
  async nearDuplicate(text: string, threshold = 0.92): Promise<VectorSearchHit | null> {
    await this.initialize()
    const qv = embedText(text)
    let best: VectorSearchHit | null = null
    for (let i = 0; i < this.ids.length; i++) {
      const score = cosineSimilarity(qv, this.vectors[i])
      if (score < threshold) continue
      if (best === null || score > best.score || (score === best.score && this.ids[i] < best.id)) {
        best = { id: this.ids[i], score: Math.round(score * 1e9) / 1e9 }
      }
    }
    return best
  }

  private assertId(id: VectorDocId): void {
    if (typeof id !== 'string' || id.length === 0 || id.length > 256) {
      throw new SelfImpulseError('INVALID_INPUT', 'vector doc id must be a 1-256 char string')
    }
  }

  private async persist(): Promise<void> {
    if (this.file === null) return
    const doc: VectorDoc = {
      entries: this.ids.map((id, i) => ({ id, vector: Array.from(this.vectors[i]) }))
    }
    await this.file.write(doc)
  }
}

/**
 * Which query tokens actually landed on non-zero, same-sign dimensions
 * of a stored vector — the dense-layer explanation. A token "matched"
 * when at least one of its hashed features (unigram or a 3-5 gram)
 * coincides with a non-zero dimension of the document vector with the
 * same sign.
 */
export function explainVectorMatch(query: string, vector: ArrayLike<number>): string[] {
  const qv = embedText(query)
  // A query token only matched when the query itself is non-zero.
  let qNorm = 0
  for (let i = 0; i < qv.length; i++) qNorm += qv[i] * qv[i]
  if (qNorm === 0) return []
  const tokens = new Set(tokenizeText(query))
  const matched: string[] = []
  for (const token of tokens) {
    if (featureHits(token, vector, 'u:')) {
      matched.push(token)
      continue
    }
    let gramHit = false
    for (let n = 3; n <= 5 && !gramHit; n++) {
      if (token.length < n) continue
      for (let start = 0; start + n <= token.length && !gramHit; start++) {
        gramHit = featureHits(token.slice(start, start + n), vector, `g${n}:`)
      }
    }
    if (gramHit) matched.push(token)
  }
  return matched
}

/** True when any feature of `atom` (with `prefix`) hits a live, same-sign dim. */
function featureHits(atom: string, vector: ArrayLike<number>, prefix: string): boolean {
  const { dim, sign } = hashFeature(`${prefix}${atom}`)
  const v = vector[dim]
  if (v === 0) return false
  return (v > 0 && sign === 1) || (v < 0 && sign === -1)
}

/** Internal posting entry: doc id + within-doc trigram count. */
interface PostingEntry {
  id: VectorDocId
  count: number
}

/**
 * Trigram full-text index: char trigrams → posting lists, tf-idf
 * ranking. Pure in-memory (rebuilt from the owning documents on boot —
 * never a second source of truth). Documents are keyed by id and
 * tokenized here, so callers pass the raw text once.
 */
export class TrigramIndex {
  private readonly postings: Map<string, PostingEntry[]> = new Map()
  private readonly docTrigramTotals: Map<VectorDocId, number> = new Map()
  private readonly known: Set<VectorDocId> = new Set()

  /** Number of indexed documents. */
  get size(): number {
    return this.known.size
  }

  /** Number of distinct trigram keys. */
  get keySize(): number {
    return this.postings.size
  }

  /** Index (or re-index) a document: tokenize, expand to trigrams, post. */
  add(id: VectorDocId, text: string): void {
    this.remove(id)
    const tokens = new Set(tokenizeText(text))
    const counts = new Map<string, number>()
    let total = 0
    for (const token of tokens) {
      for (const tri of trigramsOfToken(token)) {
        counts.set(tri, (counts.get(tri) ?? 0) + 1)
        total++
      }
    }
    if (total === 0) {
      // No trigram content: remember the doc so remove() stays sound,
      // but it will never surface in search.
      this.known.add(id)
      this.docTrigramTotals.set(id, 0)
      return
    }
    this.known.add(id)
    this.docTrigramTotals.set(id, total)
    for (const [tri, count] of counts) {
      const list = this.postings.get(tri)
      if (list) list.push({ id, count })
      else this.postings.set(tri, [{ id, count }])
    }
  }

  /** Remove a document and prune empty posting lists. */
  remove(id: VectorDocId): void {
    if (!this.known.has(id)) return
    this.known.delete(id)
    this.docTrigramTotals.delete(id)
    for (const [tri, list] of this.postings) {
      const filtered = list.filter((e) => e.id !== id)
      if (filtered.length === 0) this.postings.delete(tri)
      else if (filtered.length !== list.length) this.postings.set(tri, filtered)
    }
  }

  /** Whether `id` is currently indexed. */
  has(id: VectorDocId): boolean {
    return this.known.has(id)
  }

  /**
   * tf-idf search: `score(d) = Σ_matched-trigrams tf(tri, d) · idf(tri)`
   * where `tf = count / docTrigramTotal` and `idf = log(1 + N / df)`.
   * Returns hits ranked by score (ties by id), each with the matched
   * trigrams for explanation.
   */
  search(query: string, k: number): TrigramSearchHit[] {
    if (k <= 0) return []
    const queryTokens = new Set(tokenizeText(query))
    if (queryTokens.size === 0) return []
    const queryTrigrams = new Set<string>()
    for (const token of queryTokens) {
      for (const tri of trigramsOfToken(token)) queryTrigrams.add(tri)
    }
    if (queryTrigrams.size === 0) return []
    const n = this.known.size
    if (n === 0) return []

    const scores = new Map<VectorDocId, number>()
    const matched = new Map<VectorDocId, Set<string>>()
    for (const tri of queryTrigrams) {
      const list = this.postings.get(tri)
      if (list === undefined || list.length === 0) continue
      const idf = Math.log(1 + n / list.length)
      for (const entry of list) {
        const total = this.docTrigramTotals.get(entry.id) ?? 1
        const tf = entry.count / Math.max(1, total)
        scores.set(entry.id, (scores.get(entry.id) ?? 0) + tf * idf)
        const set = matched.get(entry.id)
        if (set) set.add(tri)
        else matched.set(entry.id, new Set([tri]))
      }
    }
    const hits: TrigramSearchHit[] = [...scores.entries()].map(([id, score]) => ({
      id,
      score: Math.round(score * 1e9) / 1e9,
      matchedTrigrams: [...(matched.get(id) ?? [])].sort()
    }))
    hits.sort((a, b) => (b.score !== a.score ? b.score - a.score : a.id < b.id ? -1 : 1))
    return hits.slice(0, k)
  }
}
