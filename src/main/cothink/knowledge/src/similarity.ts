/**
 * Claim similarity and near-duplicate detection.
 *
 * Two claims that say the same thing under different words are a fact stated
 * twice - noise in retrieval, a stale duplicate waiting to contradict. This
 * module compares two claims on a normalized statement plus token overlap and
 * flags near-duplicates above a threshold. Pure over `ContextClaim` records:
 * no DB, no clock, deterministic.
 */

import type { ContextClaim } from '@co-think/contracts'

/** Lowercase word tokens; numbers and short codes survive, punctuation does not. */
function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9_-]+/u)
    .filter((token) => token.length > 0)
}

/** Collapse whitespace and case so trivial formatting differences do not count. */
export function canonicalizeStatement(text: string): string {
  return text.toLowerCase().replace(/\s+/gu, ' ').trim()
}

export interface Similarity {
  /** 0..1; 1 means the statements are identical after normalization. */
  readonly score: number
  readonly sameStatement: boolean
  /** Jaccard overlap of the two token sets (0..1). */
  readonly tokenOverlap: number
  readonly sharedTokens: readonly string[]
}

/**
 * Similarity between two claims in 0..1. When the normalized statements match
 * exactly the score is 1; otherwise it is the blend of token overlap and a
 * containment term, so a short claim fully contained in a longer one still
 * scores high.
 */
export function claimSimilarity(a: ContextClaim, b: ContextClaim): Similarity {
  const left = canonicalizeStatement(a.statement)
  const right = canonicalizeStatement(b.statement)
  if (left === right) {
    return { score: 1, sameStatement: true, tokenOverlap: 1, sharedTokens: tokenize(left) }
  }

  const leftTokens = new Set(tokenize(left))
  const rightTokens = new Set(tokenize(right))
  let shared = 0
  for (const token of leftTokens) {
    if (rightTokens.has(token)) shared += 1
  }
  const union = new Set([...leftTokens, ...rightTokens])
  const tokenOverlap = union.size === 0 ? 0 : shared / union.size
  const containment =
    leftTokens.size === 0 || rightTokens.size === 0
      ? 0
      : shared / Math.min(leftTokens.size, rightTokens.size)
  const score = Math.max(tokenOverlap, containment * 0.9)
  const sharedTokens = [...leftTokens].filter((token) => rightTokens.has(token)).sort()

  return { score, sameStatement: false, tokenOverlap, sharedTokens }
}

export interface DuplicateOptions {
  /** Similarity at or above this is treated as a duplicate. Default 0.82. */
  readonly threshold?: number
  /** Skip pairs where either claim is forgotten. Default true. */
  readonly skipForgotten?: boolean
}

export interface DuplicatePair {
  readonly a: ContextClaim
  readonly b: ContextClaim
  readonly similarity: Similarity
}

/**
 * Find near-duplicate pairs in a claim set. Each unordered pair is reported at
 * most once (a before b by id), strongest first. This is O(n^2) by design: the
 * vault is bounded (thousands of claims), and a deterministic pass beats an
 * approximate index for a surface that needs to show "these two look alike".
 */
export function findNearDuplicates(
  claims: readonly ContextClaim[],
  options: DuplicateOptions = {}
): readonly DuplicatePair[] {
  const threshold = options.threshold ?? 0.82
  const skipForgotten = options.skipForgotten !== false
  const pool = claims.filter((claim) => (skipForgotten ? claim.status !== 'forgotten' : true))
  const pairs: DuplicatePair[] = []

  for (let i = 0; i < pool.length; i += 1) {
    for (let j = i + 1; j < pool.length; j += 1) {
      const a = pool[i]!
      const b = pool[j]!
      const similarity = claimSimilarity(a, b)
      if (similarity.score >= threshold) {
        pairs.push({ a, b, similarity })
      }
    }
  }

  return pairs.sort((x, y) => y.similarity.score - x.similarity.score)
}

/**
 * For a candidate statement, the existing claim it most resembles (at or above
 * the threshold), or null. Used by the write path to warn before storing a
 * duplicate.
 */
export function bestMatch(
  statement: string,
  claims: readonly ContextClaim[],
  threshold = 0.82
): { claim: ContextClaim; similarity: Similarity } | null {
  const probe = canonicalizeStatement(statement)
  let best: { claim: ContextClaim; similarity: Similarity } | null = null
  for (const claim of claims) {
    if (claim.status === 'forgotten') continue
    const similarity = claimSimilarity({ ...claim, statement: probe }, claim)
    if (similarity.score >= threshold && (best === null || similarity.score > best.similarity.score)) {
      best = { claim, similarity }
    }
  }
  return best
}