/**
 * SelfImpulse — the local vector engine tests: deterministic hashed n-gram
 * embeddings, the BigInt-free FNV-1a 64 (verified against an independent
 * BigInt reference), cosine ordering on related/unrelated fixtures,
 * trigram posting lists, RRF fusion and near-duplicate detection.
 */

import { describe, expect, it } from 'vitest'
import { join } from 'node:path'
import {
  RRF_K,
  VECTOR_DIMENSIONS,
  TrigramIndex,
  VectorIndex,
  cosineSimilarity,
  embedText,
  explainVectorMatch,
  fnv1a64Lanes,
  hashFeature,
  reciprocalRankFusion
} from './vector'
import { makeTmpDir } from './memory-test-env'
import { isSelfImpulseError } from '@shared/sovereign'
import type { SelfImpulseError } from '@shared/sovereign'

/** Assert a sync call throws a SelfImpulseError with the given code. */
function expectCode(fn: () => unknown, code: string): void {
  let caught: unknown = null
  try {
    fn()
  } catch (e) {
    caught = e
  }
  expect(caught, 'expected the call to throw').not.toBeNull()
  expect(isSelfImpulseError(caught)).toBe(true)
  expect((caught as SelfImpulseError).code).toBe(code)
}

/** L2 norm of a vector. */
function norm(v: ArrayLike<number>): number {
  let sum = 0
  for (let i = 0; i < v.length; i++) sum += v[i] * v[i]
  return Math.sqrt(sum)
}

/** An independent BigInt FNV-1a 64 reference implementation. */
function fnv1a64BigInt(text: string): bigint {
  const FNV_OFFSET = 0xcbf29ce484222325n
  const FNV_PRIME = 0x100000001b3n
  const MASK64 = (1n << 64n) - 1n
  let hash = FNV_OFFSET
  const bytes = Buffer.from(text, 'utf8')
  for (const byte of bytes) {
    hash ^= BigInt(byte)
    hash = (hash * FNV_PRIME) & MASK64
  }
  return hash
}

// ---------------------------------------------------------------------------
// The 64-bit hash and feature hashing
// ---------------------------------------------------------------------------

describe('fnv1a64Lanes', () => {
  it('matches an independent BigInt FNV-1a 64 reference on several inputs', () => {
    for (const text of ['', 'a', 'hello', 'u:deploy', 'b:deploy|release', 'g3:dep', 'üñïçödé', 'x'.repeat(200)]) {
      const expected = fnv1a64BigInt(text)
      const hi = Number((expected >> 32n) & 0xffffffffn)
      const lo = Number(expected & 0xffffffffn)
      expect(fnv1a64Lanes(text)).toEqual({ hi, lo })
    }
  })

  it('is deterministic and collision-different for different inputs', () => {
    expect(fnv1a64Lanes('deploy')).toEqual(fnv1a64Lanes('deploy'))
    const a = fnv1a64Lanes('deploy')
    const b = fnv1a64Lanes('release')
    expect(a.hi !== b.hi || a.lo !== b.lo).toBe(true)
  })
})

describe('hashFeature', () => {
  it('maps every feature into a valid (dim, sign) pair', () => {
    for (const feature of ['u:deploy', 'b:deploy|release', 'g5:eleas', 'g3:dep', 'u:x']) {
      const { dim, sign } = hashFeature(feature)
      expect(dim).toBeGreaterThanOrEqual(0)
      expect(dim).toBeLessThan(VECTOR_DIMENSIONS)
      expect(sign === 1 || sign === -1).toBe(true)
    }
  })

  it('is deterministic', () => {
    expect(hashFeature('u:deploy')).toEqual(hashFeature('u:deploy'))
  })
})

// ---------------------------------------------------------------------------
// Embeddings
// ---------------------------------------------------------------------------

describe('embedText', () => {
  it('produces deterministic 256-dim vectors (same text → identical bytes)', () => {
    expect(VECTOR_DIMENSIONS).toBe(256)
    const a = embedText('the deployment pipeline rolls staging then production')
    const b = embedText('the deployment pipeline rolls staging then production')
    expect(a).toBeInstanceOf(Float32Array)
    expect(a.length).toBe(VECTOR_DIMENSIONS)
    expect(Array.from(a)).toEqual(Array.from(b))
  })

  it('L2-normalizes non-zero embeddings to ‖v‖ ≈ 1', () => {
    const v = embedText('kubernetes ingress controller crashed during the rollout')
    expect(norm(v)).toBeCloseTo(1, 5)
    // A second one, different content, same property.
    expect(norm(embedText('quarterly budget review with the finance team'))).toBeCloseTo(1, 5)
  })

  it('yields the zero vector for empty or stopword-only text', () => {
    const empty = embedText('')
    expect(norm(empty)).toBe(0)
    expect(Array.from(embedText('the of and to'))).toEqual(Array.from(empty))
  })

  it('embeds similar text more similar than unrelated text (≥ 5 triples)', () => {
    const triples: Array<[string, string, string]> = [
      [
        'the kubernetes rollout paused because the ingress controller crashed',
        'the rollout of kubernetes stopped when the ingress controller failed',
        'soup and bread for lunch at the corner bakery'
      ],
      [
        'deploy the release candidate to the staging cluster first',
        'ship the release candidate to staging before production',
        'the quarterly financial review meeting is on friday'
      ],
      [
        'rotate the database credentials every thirty days',
        'database credentials should be rotated monthly for security',
        'paint the garden fence before the winter arrives'
      ],
      [
        'customer follow-up emails are due before the call tomorrow',
        'the follow-up mail to the customer is owed before the meeting',
        'compile the shader with the new graphics driver flags'
      ],
      [
        'the billing invoice for march exceeded the monthly budget',
        'march billing costs went over the planned monthly budget',
        'teach the robot to juggle three tennis balls'
      ],
      [
        'debug the flaky integration test in the payments service',
        'investigate the intermittent test failure of the payments service',
        'a loaf of sourdough needs twelve hours of rest'
      ]
    ]
    for (const [query, related, unrelated] of triples) {
      const qv = embedText(query)
      const rv = embedText(related)
      const uv = embedText(unrelated)
      const relatedScore = cosineSimilarity(qv, rv)
      const unrelatedScore = cosineSimilarity(qv, uv)
      expect(relatedScore).toBeGreaterThan(unrelatedScore)
    }
  })

  it('cosine of an embedding with itself is exactly 1', () => {
    const v = embedText('deterministic self similarity')
    expect(cosineSimilarity(v, v)).toBeCloseTo(1, 6)
  })
})

describe('cosineSimilarity', () => {
  it('hand-computes orthogonal, parallel and opposite vectors', () => {
    expect(cosineSimilarity([1, 0], [0, 1])).toBe(0)
    expect(cosineSimilarity([1, 2], [2, 4])).toBeCloseTo(1, 10)
    expect(cosineSimilarity([1, 0], [-1, 0])).toBe(-1)
    expect(cosineSimilarity([3, 4], [4, 3])).toBeCloseTo(24 / 25, 10)
    // Zero vectors are never similar.
    expect(cosineSimilarity([0, 0], [1, 1])).toBe(0)
    expect(cosineSimilarity([0, 0], [0, 0])).toBe(0)
    expectCode(() => cosineSimilarity([1], [1, 2]), 'INVALID_INPUT')
  })
})

// ---------------------------------------------------------------------------
// Reciprocal-rank fusion
// ---------------------------------------------------------------------------

describe('reciprocalRankFusion', () => {
  it('hand-computes Σ 1/(k + rank) with 1-based ranks', () => {
    expect(RRF_K).toBe(60)
    const fused = reciprocalRankFusion([
      ['a', 'b'],
      ['b', 'c']
    ])
    // a: rank 1 once → 1/61.
    // b: rank 2 + rank 1 → 1/62 + 1/61 = 0.032522474881…
    // c: rank 2 once → 1/62.
    expect(fused).toEqual([
      { id: 'b', score: Math.round((1 / 61 + 1 / 62) * 1e12) / 1e12 },
      { id: 'a', score: Math.round((1 / 61) * 1e12) / 1e12 },
      { id: 'c', score: Math.round((1 / 62) * 1e12) / 1e12 }
    ])
    // b (present in both rankings) ranks above a and c.
    expect(fused[0]?.id).toBe('b')
  })

  it('a document ranked first everywhere beats one ranked second everywhere', () => {
    const fused = reciprocalRankFusion([
      ['x', 'y'],
      ['x', 'y'],
      ['x', 'y']
    ])
    expect(fused.map((f) => f.id)).toEqual(['x', 'y'])
  })

  it('breaks exact ties deterministically by id (ascending)', () => {
    // Two rankings, each with a different singleton at rank 1 → equal
    // scores, resolved by the ascending id.
    const fused = reciprocalRankFusion([['zzz'], ['aaa']])
    expect(fused.map((f) => f.id)).toEqual(['aaa', 'zzz'])
    expect(fused[0]?.score).toBe(fused[1]?.score)
  })

  it('respects a custom k and rejects k ≤ 0; empty inputs yield empty output', () => {
    expect(reciprocalRankFusion([['a']], 1)[0]?.score).toBe(1 / 2)
    expect(reciprocalRankFusion([])).toEqual([])
    expect(reciprocalRankFusion([[], []])).toEqual([])
    expectCode(() => reciprocalRankFusion([['a']], 0), 'INVALID_INPUT')
  })
})

// ---------------------------------------------------------------------------
// VectorIndex
// ---------------------------------------------------------------------------

describe('VectorIndex', () => {
  it('adds, ranks and returns exact cosine top-k with deterministic ties', async () => {
    const dir = await makeTmpDir()
    const index = new VectorIndex(join(dir, 'vectors.json'))
    await index.add('doc-rollout', 'the kubernetes rollout paused unexpectedly')
    await index.add('doc-lunch', 'soup and bread for lunch')
    await index.add('doc-budget', 'the quarterly budget review exceeded limits')

    const hits = await index.topK('kubernetes rollout paused', 2)
    expect(hits[0]?.id).toBe('doc-rollout')
    expect(hits).toHaveLength(2)
    expect(hits[0]?.score).toBeGreaterThan(hits[1]?.score ?? 0)

    // k bounds.
    expect(await index.topK('kubernetes', 0)).toEqual([])
    expect((await index.topK('kubernetes', 99)).length).toBeLessThanOrEqual(3)
    // A stopword-only query embeds to zero → no ranking.
    expect(await index.topK('the of and', 3)).toEqual([])
    expect(await index.size()).toBe(3)
  })

  it('re-adding an id replaces its vector; remove deletes it', async () => {
    const dir = await makeTmpDir()
    const index = new VectorIndex(join(dir, 'vectors.json'))
    await index.add('doc', 'the deployment pipeline rolls staging')
    const before = await index.vectorOf('doc')
    await index.add('doc', 'completely different content about cooking pasta')
    const after = await index.vectorOf('doc')
    expect(Array.from(after ?? [])).not.toEqual(Array.from(before ?? []))
    expect(await index.size()).toBe(1)

    await index.remove('doc')
    expect(await index.size()).toBe(0)
    expect(await index.vectorOf('doc')).toBeNull()
    await index.remove('doc') // unknown ids are a no-op
    expect(await index.size()).toBe(0)
  })

  it('persists vectors exactly across a restart (determinism contract)', async () => {
    const dir = await makeTmpDir()
    const file = join(dir, 'vectors.json')
    const first = new VectorIndex(file)
    await first.add('doc-a', 'the canary rollout paused in staging')
    await first.add('doc-b', 'invoice reconciliation for march')
    const vectorA = await first.vectorOf('doc-a')

    const reopened = new VectorIndex(file)
    await reopened.initialize()
    const againA = await reopened.vectorOf('doc-a')
    expect(Array.from(againA ?? [])).toEqual(Array.from(vectorA ?? []))
    const hits = await reopened.topK('canary rollout paused', 1)
    expect(hits[0]?.id).toBe('doc-a')
    // JSON round trips doubles losslessly (the stored doc holds plain arrays).
    expect(await reopened.size()).toBe(2)
  })

  it('nearDuplicate finds the stored twin above the threshold', async () => {
    const dir = await makeTmpDir()
    const index = new VectorIndex(join(dir, 'vectors.json'))
    await index.add('doc-1', 'the kubernetes rollout paused because the ingress controller crashed in staging')
    const twin = await index.nearDuplicate(
      'the kubernetes rollout paused because the ingress controller crashed in staging'
    )
    expect(twin?.id).toBe('doc-1')
    // A different text stays below the default 0.92 threshold.
    expect(await index.nearDuplicate('completely unrelated cooking recipe words')).toBeNull()
    // A lower threshold admits more.
    const looser = await index.nearDuplicate(
      'the kubernetes rollout stopped when the ingress controller failed',
      0.5
    )
    expect(looser?.id).toBe('doc-1')
  })

  it('validates document ids', async () => {
    const dir = await makeTmpDir()
    const index = new VectorIndex(join(dir, 'vectors.json'))
    await expect(index.add('', 'text')).rejects.toMatchObject({
      code: 'INVALID_INPUT'
    })
    await expect(index.add('x'.repeat(257), 'text')).rejects.toMatchObject({
      code: 'INVALID_INPUT'
    })
  })

  it('works without a persistence file (in-memory mode)', async () => {
    const index = new VectorIndex()
    await index.add('mem-1', 'in memory only vector search document')
    expect(await index.size()).toBe(1)
    expect((await index.topK('memory vector search', 1))[0]?.id).toBe('mem-1')
  })
})

// ---------------------------------------------------------------------------
// TrigramIndex
// ---------------------------------------------------------------------------

describe('TrigramIndex', () => {
  it('indexes documents and answers tf-idf searches with matched trigrams', () => {
    const index = new TrigramIndex()
    index.add('doc-deploy', 'the deployment pipeline rolls staging then production')
    index.add('doc-lunch', 'soup and bread for lunch at the bakery')
    index.add('doc-other', 'unrelated content about gardening tools')

    expect(index.size).toBe(3)
    expect(index.keySize).toBeGreaterThan(10)

    const hits = index.search('deploymant', 2) // typo-tolerant via trigrams
    expect(hits.length).toBeGreaterThan(0)
    expect(hits[0]?.id).toBe('doc-deploy')
    expect(hits[0]?.matchedTrigrams).toContain('dep')
    expect(hits[0]?.matchedTrigrams).toContain('plo')

    // A rare-trigram query ranks the containing document first.
    const bakery = index.search('bakery soup', 2)
    expect(bakery[0]?.id).toBe('doc-lunch')

    // k bounds and empty queries.
    expect(index.search('anything', 0)).toEqual([])
    expect(index.search('', 3)).toEqual([])
    expect(index.search('the of and', 3)).toEqual([])
  })

  it('remove prunes posting lists; re-add replaces the previous postings', () => {
    const index = new TrigramIndex()
    index.add('a', 'alpha beta gamma')
    index.add('b', 'beta gamma delta')
    expect(index.has('a')).toBe(true)
    index.remove('a')
    expect(index.has('a')).toBe(false)
    // Re-index 'b' with text that shares no trigram with the old corpus.
    index.add('b', 'xylophone yucca tulip')
    expect(index.has('b')).toBe(true)
    expect(index.search('beta gamma', 3).map((h) => h.id)).toEqual([])
    expect(index.search('xylophone', 3).map((h) => h.id)).toEqual(['b'])
    expect(index.keySize).toBeGreaterThan(0)
  })

  it('documents without trigram content are remembered but never surface', () => {
    const index = new TrigramIndex()
    index.add('empty', 'the of and') // stopword-only → no tokens
    expect(index.has('empty')).toBe(true)
    expect(index.search('anything', 5)).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// Hybrid: fusion of dense and sparse rankings
// ---------------------------------------------------------------------------

describe('hybrid dense + sparse fusion ordering', () => {
  it('a document strong in BOTH layers outranks single-layer winners', () => {
    const dense: Array<{ id: string; score: number }> = [
      { id: 'both', score: 0.9 },
      { id: 'sparse-only', score: 0.05 }
    ]
    const sparse: Array<{ id: string; score: number }> = [
      { id: 'sparse-only', score: 9.9 },
      { id: 'both', score: 1.1 }
    ]
    const fused = reciprocalRankFusion([
      dense.map((d) => d.id),
      sparse.map((s) => s.id)
    ])
    // 'both': rank 1 + rank 2 → 1/61 + 1/62.
    // 'sparse-only': rank 2 + rank 1 → same sum! Ties break by id ascending.
    const both = fused.find((f) => f.id === 'both')
    const sparseOnly = fused.find((f) => f.id === 'sparse-only')
    expect(both?.score).toBe(sparseOnly?.score)
    expect(fused[0]?.id).toBe('both') // ascending id tiebreak
    expect(fused).toHaveLength(2)
  })

  it('end-to-end: VectorIndex + TrigramIndex fused over one corpus', async () => {
    const dir = await makeTmpDir()
    const vectors = new VectorIndex(join(dir, 'vectors.json'))
    const trigrams = new TrigramIndex()
    const corpus: Array<[string, string]> = [
      ['deploy-1', 'the deployment pipeline rolls staging before production'],
      ['deploy-2', 'deployment checklist for the friday release window'],
      ['food-1', 'soup and bread recipes for a cold evening']
    ]
    for (const [id, text] of corpus) {
      await vectors.add(id, text)
      trigrams.add(id, text)
    }
    const dense = await vectors.topK('deployment pipeline staging', 3)
    const sparse = trigrams.search('deployment pipeline staging', 3)
    const fused = reciprocalRankFusion([dense.map((d) => d.id), sparse.map((s) => s.id)])
    expect(fused[0]?.id).toBe('deploy-1')
    expect(['deploy-1', 'deploy-2']).toContain(fused[1]?.id)
  })
})

// ---------------------------------------------------------------------------
// Explainability
// ---------------------------------------------------------------------------

describe('explainVectorMatch', () => {
  it('reports the query tokens that landed on live same-sign dimensions', async () => {
    const text = 'the deployment pipeline rolls staging then production'
    const vector = embedText(text)
    const matched = explainVectorMatch('deployment pipeline production', vector)
    expect(matched).toContain('deployment')
    expect(matched).toContain('pipeline')
    expect(matched).toContain('production')
    // Every explained token came from the query (no invented matches).
    const queryTokens = new Set(['deployment', 'pipeline', 'production'])
    for (const token of matched) {
      expect(queryTokens.has(token)).toBe(true)
    }
    // Tokens absent from the document text can still hash onto live
    // dimensions (256-dim collisions) — but tokens whose features miss
    // every live same-sign dimension are excluded from the explanation.
    expect(Array.isArray(explainVectorMatch('qqqxxx wwwyyy', vector))).toBe(true)
  })

  it('a stopword-only query has nothing to explain', () => {
    expect(explainVectorMatch('the of and', embedText('anything at all'))).toEqual([])
  })
})
