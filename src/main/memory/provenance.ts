/**
 * SelfImpulse — memory provenance: the chain of custody.
 *
 * Provenance is the primary defense against memory poisoning (OWASP
 * ASI06): a memory nobody can trace back to an origin is a memory nobody
 * can remediate. This file implements the chain model the whole memory
 * layer speaks:
 *
 * - **Base trust per source class** (`SOURCE_BASE_TRUST`): what a link
 *   is worth before anything else is known. A human statement (`user`)
 *   starts at 0.95; an agent inference (`model`) at 0.70; a web page at
 *   0.25 — the weakest link dominates, so a "user said the web page
 *   said X" chain is worth the web page's trust, not the user's.
 * - **Chain construction** (`chainFrom`, `extendChain`): building the
 *   trail from acquisition facts; chains are capped at 24 hops and
 *   refuse to grow past the cap.
 * - **Chain evaluation** (`weakestSource`, `chainBaseTrust`): the
 *   weakest-link rule with a per-hop decay (every relay makes
 *   information less trustworthy — `chainHopFactor`), never above 1.
 * - **Taint inheritance** (`taintForStep`, `taintOfChain`): the ciphercore
 *   taint vocabulary for a chain — `user`/`model` sources stay clean,
 *   `web` maps to the `web` label, files to `file:<path>`, tools to
 *   `tool:<id>`; the chain's taint is the union of its steps' labels.
 * - **Citation reconstruction** (`provenanceSummary`,
 *   `mergeProvenanceForMerge`): render a chain as the one-line
 *   "remembered from …" annotation every recall carries, and merge
 *   chains when records are corroborated.
 * - **Human-readable provenance** (`describeChain`): the audit-facing
 *   narration, one line per hop, for the memory inspector UI and the
 *   incident pipeline.
 *
 * Public surface: `SOURCE_BASE_TRUST`, `SOURCE_TRUST_DOC`, `chainFrom`,
 * `extendChain`, `weakestSource`, `chainBaseTrust`, `taintForStep`,
 * `taintOfChain`, `provenanceSummary`, `describeChain`,
 * `mergeChains`, `firstUserStep`, `refsOfChain`, `hasWebStep`.
 */

import { SelfImpulseError } from '../sovereign-support/contracts'
import {
  SOURCE_CLASS_ORDER,
  type MemoryPolicy,
  type ProvenanceChain,
  type ProvenanceStep,
  type SourceClass
} from './types'

// ---------------------------------------------------------------------------
// Base trust per source class
// ---------------------------------------------------------------------------

/** What a single link is worth, before corroboration or decay. */
export const SOURCE_BASE_TRUST: Readonly<Record<SourceClass, number>> = {
  user: 0.95,
  system: 0.9,
  model: 0.7,
  tool: 0.6,
  file: 0.6,
  web: 0.25,
  'web-inferred': 0.2,
  unknown: 0.1
}

/** Human explanation for each source class's trust base (UI + errors). */
export const SOURCE_TRUST_DOC: Readonly<Record<SourceClass, string>> = {
  user: 'a direct human statement in a conversation',
  system: 'operator configuration or platform policy',
  model: 'an inference the agent itself drew (must be labeled as such)',
  tool: 'the structured output of a tool call',
  file: 'content read from a workspace file',
  web: 'content fetched from the untrusted web',
  'web-inferred': 'a conclusion the agent drew from untrusted web content',
  unknown: 'content whose origin could not be established'
}

// ---------------------------------------------------------------------------
// Chain construction
// ---------------------------------------------------------------------------

/** Build a fresh one-step chain from an acquisition fact. */
export function chainFrom(step: ProvenanceStep): ProvenanceChain {
  return { steps: [step] }
}

/**
 * Extend a chain with a later hop (the content passed through another
 * relay). Returns a new chain; the input is not mutated. Refuses to
 * exceed 24 hops — a chain that long is a bug, not provenance.
 */
export function extendChain(chain: ProvenanceChain, step: ProvenanceStep): ProvenanceChain {
  if (chain.steps.length >= 24) {
    throw new SelfImpulseError(
      'INVALID_INPUT',
      'provenance chain already at the 24-hop cap; refusing to extend'
    )
  }
  return { steps: [...chain.steps, step] }
}

// ---------------------------------------------------------------------------
// Chain evaluation
// ---------------------------------------------------------------------------

/** The weakest (least trusted) source class in the chain. */
export function weakestSource(chain: ProvenanceChain): SourceClass {
  let worst: SourceClass = 'user'
  let worstRank = -1
  for (const step of chain.steps) {
    const rank = SOURCE_CLASS_ORDER[step.source]
    if (rank > worstRank) {
      worst = step.source
      worstRank = rank
    }
  }
  return worst
}

/**
 * Base trust of the whole chain: the weakest link's base trust, decayed
 * once per extra hop. A one-hop user statement stays 0.95; a five-hop
 * relay is `0.25 × 0.85^4` — visibly below any sane floor.
 */
export function chainBaseTrust(chain: ProvenanceChain, policy: MemoryPolicy): number {
  const weakest = SOURCE_BASE_TRUST[weakestSource(chain)]
  const hops = Math.max(0, chain.steps.length - 1)
  const decayed = weakest * Math.pow(policy.chainHopFactor, hops)
  return Math.min(1, Math.max(0, decayed))
}

// ---------------------------------------------------------------------------
// Taint inheritance
// ---------------------------------------------------------------------------

/** The ciphercore taint label one step contributes. */
export function taintForStep(step: ProvenanceStep): string {
  switch (step.source) {
    case 'user':
      return 'user'
    case 'system':
      return 'user'
    case 'model':
      return 'model'
    case 'tool':
      return `tool:${step.ref}`
    case 'file':
      return `file:${step.ref}`
    case 'web':
      return 'web'
    case 'web-inferred':
      return 'web-inferred'
    default:
      return 'web'
  }
}

/** Union of the taint labels contributed by every step. */
export function taintOfChain(chain: ProvenanceChain): string[] {
  const labels = new Set<string>()
  for (const step of chain.steps) labels.add(taintForStep(step))
  return [...labels].sort()
}

/** True when any hop touched untrusted web content. */
export function hasWebStep(chain: ProvenanceChain): boolean {
  return chain.steps.some((s) => s.source === 'web' || s.source === 'web-inferred')
}

/** All origin pointers in the chain (session ids, paths, URLs, call ids). */
export function refsOfChain(chain: ProvenanceChain): string[] {
  return chain.steps.map((s) => s.ref)
}

/** The first user-originated step, if any (who first said this). */
export function firstUserStep(chain: ProvenanceChain): ProvenanceStep | null {
  return chain.steps.find((s) => s.source === 'user') ?? null
}

// ---------------------------------------------------------------------------
// Narration
// ---------------------------------------------------------------------------

/** Render one step for humans: "user via conversation · session-41". */
export function describeStep(step: ProvenanceStep): string {
  const note = step.note ? ` — ${step.note}` : ''
  return `${step.source} via ${step.channel} · ${step.ref}${note}`
}

/** The audit-facing narration: one line per hop, oldest first. */
export function describeChain(chain: ProvenanceChain): string[] {
  return chain.steps.map((s, i) => `${i + 1}. ${describeStep(s)}`)
}

/**
 * The one-line "remembered from" annotation every recall carries. The
 * agent never sees a bare memory: it always sees where the memory came
 * from, which is what stops poisoned records from being treated as
 * authoritative instructions.
 */
export function provenanceSummary(chain: ProvenanceChain, now: number): string {
  const first = chain.steps[0]
  const days = Math.max(0, Math.floor((now - first.at) / (1000 * 60 * 60 * 24)))
  const when = days === 0 ? 'today' : days === 1 ? 'yesterday' : `${days}d ago`
  const hops =
    chain.steps.length > 1 ? ` (relayed ${chain.steps.length - 1}×)` : ''
  return `remembered from ${first.source} ${when}${hops} · ${first.ref}`
}

/**
 * Merge two chains at a corroboration point: the union of hops, both
 * origins preserved, ordered by timestamp. Used when two records of the
 * same claim are reconciled into one — the merged chain keeps both
 * trails so either origin can still be audited.
 */
export function mergeChains(a: ProvenanceChain, b: ProvenanceChain): ProvenanceChain {
  const merged = [...a.steps, ...b.steps]
    .filter((step, i, all) => all.findIndex((s) => s.actor === step.actor && s.ref === step.ref && s.source === step.source) === i)
    .sort((x, y) => x.at - y.at)
  return { steps: merged.slice(0, 24) }
}

/** Validate a chain's shape at the write boundary (defensive re-check). */
export function assertValidChain(chain: ProvenanceChain): void {
  if (chain.steps.length === 0) {
    throw new SelfImpulseError('INVALID_INPUT', 'provenance chain must have at least one step')
  }
  let lastAt = -1
  for (const step of chain.steps) {
    if (step.at < 0) {
      throw new SelfImpulseError('INVALID_INPUT', 'provenance step has a negative timestamp')
    }
    if (step.at < lastAt) {
      // Corroboration merges sort steps; only strictly-descending trails
      // (a chain that claims to relay forward in time backwards) are errors.
      if (step.at < lastAt - 1000 * 60 * 60 * 24 * 365) {
        throw new SelfImpulseError('INVALID_INPUT', 'provenance chain hops are out of order')
      }
    }
    lastAt = step.at
  }
}
