/**
 * Retrieval eligibility explanation.
 *
 * The vault's ranker silently drops claims that fail a query's filters. This
 * module makes that decision legible: for one claim and one query it returns
 * whether the claim is eligible and, when it is not, the exact filters that
 * excluded it. It is the "why isn't this fact showing up?" answer for an
 * inspect surface. Pure over `ContextClaim` and `KnowledgeQuery`.
 */

import type { ClaimSensitivity, ContextClaim, KnowledgeQuery } from '@co-think/contracts'

const SENSITIVITY_RANK: Readonly<Record<ClaimSensitivity, number>> = {
  normal: 0,
  personal: 1,
  sensitive: 2
}

export interface EligibilityResult {
  readonly eligible: boolean
  /** One entry per filter that excluded the claim (empty when eligible). */
  readonly failed: readonly string[]
  /** How many filters the claim passed (for a "3 of 5 checks" display). */
  readonly passed: number
  readonly total: number
}

/**
 * Explain whether a claim passes a query's filters, mirroring the vault's
 * `passesFilters` rules exactly. The order of `failed` follows the order the
 * filters are checked, so the first reason is the most fundamental.
 */
export function explainEligibility(claim: ContextClaim, query: KnowledgeQuery): EligibilityResult {
  const failed: string[] = []
  let passed = 0
  let total = 0

  const check = (condition: boolean, reason: string): void => {
    total += 1
    if (condition) {
      passed += 1
    } else {
      failed.push(reason)
    }
  }

  check(claim.status !== 'forgotten', 'claim has been forgotten')
  check(
    claim.status === 'active' || query.includeQuarantined,
    'claim is not active and the query excludes quarantined claims'
  )
  check(
    query.subject === null || claim.subject === query.subject,
    `claim subject "${claim.subject}" does not match the requested subject "${query.subject ?? ''}"`
  )
  check(
    claim.confidence >= query.minConfidence,
    `confidence ${claim.confidence.toFixed(2)} is below the minimum ${query.minConfidence.toFixed(2)}`
  )
  check(
    query.tags.length === 0 || query.tags.some((tag) => claim.tags.includes(tag)),
    `claim has none of the requested tags (${query.tags.join(', ')})`
  )
  check(!query.pinnedOnly || claim.pinned, 'claim is not pinned and the query asks for pinned only')
  check(
    query.sensitivityMax === null ||
      SENSITIVITY_RANK[claim.sensitivity] <= SENSITIVITY_RANK[query.sensitivityMax],
    `claim sensitivity "${claim.sensitivity}" exceeds the query ceiling "${query.sensitivityMax ?? ''}"`
  )

  return { eligible: failed.length === 0, failed, passed, total }
}

/** Convenience: is this claim eligible for the query? */
export function isEligible(claim: ContextClaim, query: KnowledgeQuery): boolean {
  return explainEligibility(claim, query).eligible
}

/** Explain a whole candidate set, most-excludable first, for an inspect view. */
export function explainSet(
  claims: readonly ContextClaim[],
  query: KnowledgeQuery
): readonly { claim: ContextClaim; result: EligibilityResult }[] {
  return claims
    .map((claim) => ({ claim, result: explainEligibility(claim, query) }))
    .sort((a, b) => {
      if (a.result.eligible !== b.result.eligible) return a.result.eligible ? -1 : 1
      return b.result.failed.length - a.result.failed.length
    })
}