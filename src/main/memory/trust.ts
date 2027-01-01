/**
 * SelfImpulse — memory trust: scoring what a memory is worth.
 *
 * Trust is the number the retrieval layer ranks by and the poisoning
 * defense acts on. This file is the model:
 *
 * - **`normalizeClaim`** — canonical form of a remembered statement:
 *   lowercase, punctuation stripped, whitespace collapsed, simple
 *   suffix lemmatization, token-sorted. "The reports ARE late." and
 *   "reports are late" are the same claim.
 * - **`tokenSet` / `trigramSet` / `claimSimilarity`** — set + character
 *   trigram similarity (Sørensen–Dice), blended. Powers both
 *   corroboration (same claim from another source?) and contradiction
 *   detection (similar subject, opposite polarity).
 * - **`polarity`** — does the claim assert or negate? `not`, `never`,
 *   `no`, `cannot`, `isn't`… flip polarity; two highly similar claims
 *   with opposite polarity are a contradiction pair.
 * - **`effectiveTrust`** — the full computation: base (from the chain,
 *   weakest link) + corroboration bonus (capped) − contradiction
 *   penalty (capped), then time decay toward the floor for
 *   unconfirmed records (half-life from policy), then the demotion cap
 *   for incident-flagged records, clamped to [0,1].
 * - **`corroborationOf`** — how many *independent* (distinct origin
 *   refs, distinct source classes where possible) records state the
 *   same claim; independence is what makes corroboration real.
 * - **`decayFactor`** — exponential decay with half-life `T`:
 *   `0.5^(age/T)`, floored so ancient unconfirmed memories never hit
 *   absolute zero (a 0.05 residue keeps them reviewable, not erased).
 * - **`trustBand`** — the qualitative band (fresh/established/stale/
 *   suspect/demoted) the inspector UI shows.
 *
 * Everything is pure: same inputs → same outputs, no clock, no random.
 *
 * Public surface: `normalizeClaim`, `tokenSet`, `trigramSet`,
 * `claimSimilarity`, `polarity`, `Polarity`, `effectiveTrust`,
 * `corroborationOf`, `decayFactor`, `trustBand`, `TrustBand`,
 * `TRUST_BAND_DOC`, `independenceKey`.
 */

import {
  type MemoryPolicy,
  type MemoryRecord,
  type ProvenanceChain
} from './types'
import { chainBaseTrust, weakestSource } from './provenance'

// ---------------------------------------------------------------------------
// Claim canonicalization
// ---------------------------------------------------------------------------

/** Suffixes the normalizer strips for a light lemmatization. */
const STRIP_SUFFIXES = ['ing', 'ed', 'es', 's']

/** Stopwords removed before token comparison (kept for polarity words). */
const STOPWORDS = new Set([
  'the', 'a', 'an', 'is', 'are', 'was', 'were', 'be', 'been', 'being',
  'to', 'of', 'in', 'on', 'at', 'by', 'for', 'with', 'about', 'as',
  'and', 'or', 'but', 'if', 'then', 'than', 'so', 'that', 'this', 'these',
  'those', 'it', 'its', 'their', 'his', 'her', 'our', 'your', 'my',
  'from', 'into', 'over', 'under', 'after', 'before', 'again', 'up',
  'down', 'out', 'off', 'will', 'just', 'should', 'now', 'very'
])

/** Negation tokens that flip a claim's polarity. */
const NEGATIONS = new Set([
  'not', 'never', 'no', 'cannot', 'cant', 'can\'t', 'isnt', 'isn\'t',
  'arent', 'aren\'t', 'wasnt', 'wasn\'t', 'dont', 'don\'t', 'doesnt',
  'doesn\'t', 'didnt', 'didn\'t', 'wont', 'won\'t', 'without', 'stops',
  'stopped', 'refuses', 'refused', 'lacks', 'lacked', 'zero', 'none',
  'nobody', 'nothing', 'neither', 'nor', 'unlikely', 'impossible'
])

/** Canonical form: lowercase, strip punctuation, lemmatize, sort. */
export function normalizeClaim(text: string): string {
  const lowered = text.toLowerCase().replace(/[^\p{L}\p{N}\s'-]/gu, ' ')
  const rawTokens = lowered.split(/\s+/).filter((t) => t.length > 0)
  const kept: string[] = []
  for (const token of rawTokens) {
    const bare = token.replace(/'/g, '')
    if (STOPWORDS.has(bare)) continue
    kept.push(lemmatize(bare))
  }
  return [...new Set(kept)].sort().join(' ')
}

function lemmatize(token: string): string {
  if (token.length <= 3) return token
  for (const suffix of STRIP_SUFFIXES) {
    if (token.length - suffix.length >= 3 && token.endsWith(suffix)) {
      return token.slice(0, token.length - suffix.length)
    }
  }
  return token
}

/** The content-token set of a claim (post-normalization). */
export function tokenSet(text: string): Set<string> {
  return new Set(normalizeClaim(text).split(' ').filter(Boolean))
}

/** The character-trigram set of a claim, for fuzzy similarity. */
export function trigramSet(text: string): Set<string> {
  const flat = text.toLowerCase().replace(/\s+/g, ' ').trim()
  const padded = `  ${flat} `
  const grams = new Set<string>()
  for (let i = 0; i + 3 <= padded.length; i++) {
    grams.add(padded.slice(i, i + 3))
  }
  return grams
}

/** Sørensen–Dice coefficient of two sets. */
function dice<T>(a: Set<T>, b: Set<T>): number {
  if (a.size === 0 && b.size === 0) return 1
  if (a.size === 0 || b.size === 0) return 0
  let shared = 0
  for (const item of a) if (b.has(item)) shared++
  return (2 * shared) / (a.size + b.size)
}

/**
 * Claim similarity in [0,1]: a 60/40 blend of token-set and trigram
 * similarity. High only when both the words and their arrangement
 * agree — "send the report to Bob" and "send the report to Eve"
 * share most tokens but differ in trigram detail.
 */
export function claimSimilarity(a: string, b: string): number {
  const tokenScore = dice(tokenSet(a), tokenSet(b))
  const gramScore = dice(trigramSet(a), trigramSet(b))
  return 0.6 * tokenScore + 0.4 * gramScore
}

// ---------------------------------------------------------------------------
// Polarity
// ---------------------------------------------------------------------------

/** The polarity of a claim: asserting, negating, or neutral. */
export type Polarity = 'assert' | 'negate' | 'neutral'

/** Measure the polarity: negation tokens flip it. */
export function polarity(text: string): Polarity {
  const tokens = text.toLowerCase().replace(/[^\p{L}\p{N}'\s-]/gu, ' ').split(/\s+/).filter(Boolean)
  let negations = 0
  for (const token of tokens) {
    const bare = token.replace(/'/g, '')
    if (NEGATIONS.has(bare) || NEGATIONS.has(token)) negations++
  }
  if (negations === 0) return 'assert'
  return negations % 2 === 1 ? 'negate' : 'assert'
}

/**
 * Do two claims contradict? Same claim (high similarity) with opposite
 * polarity — "invoices are paid net-30" vs "invoices are not paid
 * net-30" — is the contradiction pattern the poisoning defense scans
 * for. Different claims (low similarity) never contradict, however
 * negative they read.
 */
export function isContradictionPair(a: string, b: string, policy: MemoryPolicy): boolean {
  const similarity = claimSimilarity(a, b)
  if (similarity < policy.sameClaimSimilarity) return false
  const pa = polarity(a)
  const pb = polarity(b)
  return (pa === 'assert' && pb === 'negate') || (pa === 'negate' && pb === 'assert')
}

// ---------------------------------------------------------------------------
// Independence + corroboration
// ---------------------------------------------------------------------------

/**
 * The independence key of a record: the origin identity a corroborator
 * must NOT share for its confirmation to count. Two memories that both
 * originate from the same URL are one source seen twice, not two
 * sources — the classic poisoning amplification trick.
 */
export function independenceKey(record: MemoryRecord): string {
  const first = record.provenance.steps[0]
  return `${first.source}::${first.ref}`
}

/**
 * Count independent corroborations of `claim` among the candidate
 * records: distinct independence keys, similarity above the same-claim
 * threshold, lifecycle active.
 */
export function corroborationOf(
  claim: string,
  candidates: readonly MemoryRecord[],
  policy: MemoryPolicy
): { count: number; keys: string[] } {
  const keys = new Set<string>()
  let count = 0
  for (const candidate of candidates) {
    if (candidate.lifecycle !== 'active') continue
    if (claimSimilarity(claim, candidate.content) < policy.sameClaimSimilarity) continue
    const key = independenceKey(candidate)
    if (keys.has(key)) continue
    keys.add(key)
    count++
  }
  return { count, keys: [...keys].sort() }
}

// ---------------------------------------------------------------------------
// Decay
// ---------------------------------------------------------------------------

/**
 * Exponential decay with half-life `T`: `0.5^(age/T)`, but with a 0.05
 * residue floor — unconfirmed memories age toward irrelevance, never
 * toward deletion. Confirmed memories use `lastConfirmedAt` as their
 * anchor, so re-confirmation genuinely refreshes trust.
 */
export function decayFactor(record: MemoryRecord, now: number, policy: MemoryPolicy): number {
  const anchor = record.confirmations > 0 ? record.lastConfirmedAt : record.createdAt
  const age = Math.max(0, now - anchor)
  const raw = Math.pow(0.5, age / policy.decayHalfLifeMs)
  return Math.max(0.05, raw)
}

// ---------------------------------------------------------------------------
// The effective trust computation
// ---------------------------------------------------------------------------

/** Qualitative trust bands for the inspector UI. */
export type TrustBand = 'fresh' | 'established' | 'stale' | 'suspect' | 'demoted'

/** Human explanation per band. */
export const TRUST_BAND_DOC: Readonly<Record<TrustBand, string>> = {
  fresh: 'recently confirmed by an independent source',
  established: 'confirmed and holding trust through corroboration',
  stale: 'unconfirmed for longer than the decay half-life',
  suspect: 'below the trust floor — suppressed from recall pending review',
  demoted: 'incident-flagged: hard-capped until a human rehabilitates it'
}

/** Which band an effective trust value sits in. */
export function trustBand(trust: { effective: number; demoted: boolean; confirmations: number }, policy: MemoryPolicy): TrustBand {
  if (trust.demoted) return 'demoted'
  if (trust.effective < policy.trustFloor) return 'suspect'
  if (trust.confirmations >= 2 && trust.effective >= 0.6) return 'established'
  if (trust.effective >= 0.6) return 'fresh'
  return 'stale'
}

/**
 * The full trust computation for a record. Pure: the caller supplies
 * `now` and the corroborating/contradicting record sets; the result is
 * deterministic.
 *
 * effective = clamp(
 *   (base − contradictionPenalty + corroborationBonus) · decay,
 *   0, 1
 * ) with the demotion cap applied last (it can only lower).
 */
export function effectiveTrust(input: {
  record: MemoryRecord
  now: number
  policy: MemoryPolicy
}): {
  base: number
  corroboration: number
  penalty: number
  effective: number
  demoted: boolean
} {
  const { record, now, policy } = input
  const base = chainBaseTrust(record.provenance, policy)
  const corroboration = Math.min(
    policy.corroborationCap,
    record.confirmations * policy.corroborationBonus
  )
  const penalty = Math.min(
    policy.contradictionCap,
    record.contradictions * policy.contradictionPenalty
  )
  const demoted = record.trust.demoted
  const decay = decayFactor(record, now, policy)
  let effective = (base - penalty + corroboration) * decay
  if (demoted) effective = Math.min(effective, policy.demotionCap)
  effective = Math.min(1, Math.max(0, effective))
  return { base, corroboration, penalty, effective, demoted }
}

/**
 * Recompute trust for one record against the full active corpus: finds
 * corroborators (same claim, independent origins) and contradictors
 * (same claim, opposite polarity) among the other active records.
 * Returns the trust envelope the store persists.
 */
export function recomputeTrust(
  record: MemoryRecord,
  corpus: readonly MemoryRecord[],
  now: number,
  policy: MemoryPolicy
): { base: number; corroboration: number; penalty: number; effective: number; demoted: boolean } {
  const others = corpus.filter((r) => r.id !== record.id && r.lifecycle === 'active')
  const corroborators = corroborationOf(record.content, others, policy).count
  let contradictors = 0
  for (const other of others) {
    if (isContradictionPair(record.content, other.content, policy)) contradictors++
  }
  const synthetic: MemoryRecord = {
    ...record,
    confirmations: Math.max(record.confirmations, corroborators > 0 ? 1 : 0) + Math.max(0, corroborators - (record.confirmations > 0 ? 1 : 0)),
    contradictions: Math.max(record.contradictions, contradictors)
  }
  return effectiveTrust({ record: synthetic, now, policy })
}
/**
 * Which origin sources corroborate a claim — the citation set the
 * recall surface shows ("user statement + tool output agree").
 */
export function corroboratingSources(
  claim: string,
  corpus: readonly MemoryRecord[],
  policy: MemoryPolicy
): { source: string; ref: string }[] {
  const seen = new Set<string>()
  const out: { source: string; ref: string }[] = []
  for (const candidate of corpus) {
    if (candidate.lifecycle !== 'active') continue
    if (claimSimilarity(claim, candidate.content) < policy.sameClaimSimilarity) continue
    const first = candidate.provenance.steps[0]
    const key = `${first.source}::${first.ref}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push({ source: first.source, ref: first.ref })
  }
  return out.sort((a, b) => a.source.localeCompare(b.source))
}

/** Weakest source of a record's chain, for quick sorting in the UI. */
export function recordWeakestSource(record: { provenance: ProvenanceChain }): string {
  return weakestSource(record.provenance)
}
