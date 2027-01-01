/**
 * Knowledge summary.
 *
 * A deterministic overview of a set of claims - counts by status, trust, and
 * sensitivity, the subjects in play, what is expiring soon, and a one-line
 * headline. Pure over `ContextClaim` records: it opens nothing and stores
 * nothing, so the same claims and the same `now` always produce the same
 * summary. This is what a memory or vault surface renders.
 */

import type { ClaimStatus, ClaimTrust, ContextClaim } from '@co-think/contracts'

export const CLAIM_STATUSES: readonly ClaimStatus[] = ['active', 'quarantined', 'expired', 'forgotten']
export const CLAIM_TRUSTS: readonly ClaimTrust[] = ['user-stated', 'verified', 'inferred', 'untrusted']

const DAY_MS = 86_400_000

export interface ClaimSummary {
  readonly total: number
  readonly byStatus: Readonly<Record<ClaimStatus, number>>
  readonly byTrust: Readonly<Record<ClaimTrust, number>>
  readonly bySensitivity: Readonly<Record<ContextClaim['sensitivity'], number>>
  readonly subjects: readonly string[]
  readonly pinned: number
  readonly expiringSoon: readonly ContextClaim[]
  readonly headline: string
  readonly summary: string
}

export interface SummaryOptions {
  /** How far ahead counts as "expiring soon". Default 7 days. */
  readonly expiringSoonDays?: number
}

/**
 * Build a summary of a claim set. Only active claims are bucketed by urgency;
 * quarantined / expired / forgotten claims are counted but not flagged as
 * expiring - they need a decision, not a refresh.
 */
export function claimSummary(
  claims: readonly ContextClaim[],
  now: string,
  options: SummaryOptions = {}
): ClaimSummary {
  const nowMs = Date.parse(now)
  const horizonMs = Number.isFinite(nowMs)
    ? nowMs + (options.expiringSoonDays ?? 7) * DAY_MS
    : nowMs

  const byStatus: Record<ClaimStatus, number> = { active: 0, quarantined: 0, expired: 0, forgotten: 0 }
  const byTrust: Record<ClaimTrust, number> = { 'user-stated': 0, verified: 0, inferred: 0, untrusted: 0 }
  const bySensitivity: Record<ContextClaim['sensitivity'], number> = { normal: 0, personal: 0, sensitive: 0 }
  const subjects = new Set<string>()
  const expiringSoon: ContextClaim[] = []
  let pinned = 0

  for (const claim of claims) {
    byStatus[claim.status] += 1
    byTrust[claim.trust] += 1
    bySensitivity[claim.sensitivity] += 1
    subjects.add(claim.subject)
    if (claim.pinned) pinned += 1
    if (claim.status === 'active' && claim.expiresAt !== null) {
      const expires = Date.parse(claim.expiresAt)
      if (Number.isFinite(expires) && Number.isFinite(nowMs) && expires <= horizonMs) {
        expiringSoon.push(claim)
      }
    }
  }

  expiringSoon.sort((a, b) => {
    const ae = a.expiresAt !== null ? Date.parse(a.expiresAt) : Number.POSITIVE_INFINITY
    const be = b.expiresAt !== null ? Date.parse(b.expiresAt) : Number.POSITIVE_INFINITY
    return ae - be
  })

  const attention = byStatus.quarantined
  const headline =
    claims.length === 0
      ? 'The vault is empty.'
      : attention > 0
        ? `${byStatus.active} active · ${attention} awaiting review · ${expiringSoon.length} expiring soon`
        : `${byStatus.active} active claim${byStatus.active === 1 ? '' : 's'} · ${expiringSoon.length} expiring soon`

  const parts: string[] = []
  if (byStatus.active > 0) parts.push(`${byStatus.active} active`)
  if (byStatus.quarantined > 0) parts.push(`${byStatus.quarantined} need review`)
  if (byStatus.expired > 0) parts.push(`${byStatus.expired} expired`)
  if (byStatus.forgotten > 0) parts.push(`${byStatus.forgotten} forgotten`)
  if (expiringSoon.length > 0) parts.push(`${expiringSoon.length} expiring soon`)
  if (parts.length === 0) parts.push('nothing stored')
  if (pinned > 0) parts.push(`${pinned} pinned`)

  return {
    total: claims.length,
    byStatus,
    byTrust,
    bySensitivity,
    subjects: [...subjects].sort(),
    pinned,
    expiringSoon,
    headline,
    summary: parts.join('; ') + '.'
  }
}

/** Claims that will expire within the window (active claims with an expiry). */
export function expiringClaims(
  claims: readonly ContextClaim[],
  now: string,
  days = 7
): readonly ContextClaim[] {
  return claimSummary(claims, now, { expiringSoonDays: days }).expiringSoon
}

/** Count of claims awaiting review (quarantined). */
export function reviewBacklog(claims: readonly ContextClaim[]): number {
  return claims.filter((claim) => claim.status === 'quarantined').length
}

/** The subject with the most active claims, or null when there are none. */
export function topSubject(claims: readonly ContextClaim[]): string | null {
  const counts = new Map<string, number>()
  for (const claim of claims) {
    if (claim.status !== 'active') continue
    counts.set(claim.subject, (counts.get(claim.subject) ?? 0) + 1)
  }
  let best: string | null = null
  let bestCount = 0
  for (const [subject, count] of counts) {
    if (count > bestCount) {
      best = subject
      bestCount = count
    }
  }
  return best
}

/** Group active claims by subject, each group sorted by confidence descending. */
export function groupBySubject(
  claims: readonly ContextClaim[]
): Readonly<Record<string, readonly ContextClaim[]>> {
  const groups = new Map<string, ContextClaim[]>()
  for (const claim of claims) {
    if (claim.status !== 'active') continue
    const list = groups.get(claim.subject) ?? []
    list.push(claim)
    groups.set(claim.subject, list)
  }
  const out: Record<string, readonly ContextClaim[]> = {}
  for (const [subject, list] of [...groups.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    out[subject] = [...list].sort(
      (a, b) => b.confidence - a.confidence || a.statement.localeCompare(b.statement)
    )
  }
  return out
}