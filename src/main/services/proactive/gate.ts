/**
 * The relevance gate: where noise dies.
 *
 * Order of operations is the whole design (PROACTIVE_PRINCIPLES.md §2): rules
 * run first and are free, the cheap LLM only ever scores what the rules left
 * alive, and the LLM is optional by construction — no provider, no spend. The
 * blended score then has to clear the level's threshold.
 *
 * Decisions, not just scores: a fingerprint the person already dismissed or
 * acted is rejected here and *stays* rejected — re-raising a decision they made
 * is the fastest way to get this feature switched off (the old service knew
 * this; the engine keeps it).
 */
import { createHash } from 'node:crypto'
import { LLM_CALLS_PER_CYCLE } from './budget'
import { baseSeverityScore, LEVEL_THRESHOLDS, weightFor } from './feedback'
import type { EngineState, InsightCandidate, InsightRecord } from './types'

export type SeverityRank = 'info' | 'suggestion' | 'warning'

const SEVERITY_RANK: Record<SeverityRank, number> = { info: 0, suggestion: 1, warning: 2 }

export function severityRank(severity: SeverityRank): number {
  return SEVERITY_RANK[severity] ?? 0
}

/** Same normalisation the shipped `insightFingerprint` uses, so a migrated row
 *  keeps its identity across the upgrade. Kept local on purpose: importing the
 *  mneme module would drag its graph indexer into the engine's dependency set
 *  and out of test range. */
export function fingerprintOf(
  workspacePath: string,
  title: string,
  severity: SeverityRank,
  sourceFile?: string
): string {
  const wsKey = workspacePath.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
  const material = [wsKey, title.trim().toLowerCase(), severity, (sourceFile ?? '').replace(/\\/g, '/').toLowerCase()].join('|')
  return `fp_${createHash('sha256').update(material).digest('hex').slice(0, 32)}`
}

/** The optional cheap-LLM relevance read. Returns 0..1, or null for "no
 *  opinion" — a scorer that fails, times out, or has no provider must never
 *  block a finding on its own account. */
export type Scorer = (candidate: InsightCandidate) => Promise<number | null>

export type GateVerdict =
  | { verdict: 'reject'; reason: string }
  | { verdict: 'accept'; score: number; usedLlm: boolean }

export interface KnownRow {
  fingerprint: string
  status: InsightRecord['status']
}

export interface GateInput {
  candidate: InsightCandidate
  known: readonly KnownRow[]
  state: EngineState
  /** LLM spend this cycle so far; the per-cycle cap is the gate's to enforce. */
  cycleLlmCalls: number
}

export class RelevanceGate {
  private scorer: Scorer | null = null

  /** Wiring seam: the service installs the BYOK scorer; tests install a fake
   *  one or none. Null means rules-only scoring, which is the honest default
   *  when no provider is configured. */
  setScorer(scorer: Scorer | null): void {
    this.scorer = scorer
  }

  hasScorer(): boolean {
    return this.scorer !== null
  }

  /** Rule prefilter, then (optionally) the cheap LLM blend. */
  async evaluate(input: GateInput): Promise<GateVerdict> {
    const { candidate, state } = input
    const pre = this.prefilter(input)
    if (pre) return pre

    const weight = weightFor(state.weights, candidate.origin)
    const ruleScore = Math.min(1, baseSeverityScore(candidate.severity) * (0.5 + candidate.confidence) * weight)

    const threshold = LEVEL_THRESHOLDS[state.level].accept
    // No scorer wired (no provider, or tests): rules decide, nothing more.
    if (!this.scorer) {
      if (ruleScore >= threshold) return { verdict: 'accept', score: ruleScore, usedLlm: false }
      return { verdict: 'reject', reason: 'Scored below the bar and no model opinion is configured.' }
    }
    // Cheap rule score already clears the bar by a margin: no need to spend a call.
    if (ruleScore >= Math.min(1, threshold + 0.25)) {
      return { verdict: 'accept', score: ruleScore, usedLlm: false }
    }
    if (input.cycleLlmCalls >= LLM_CALLS_PER_CYCLE) {
      // Per-cycle token budget gone; the rule score stands on its own.
      if (ruleScore >= threshold) return { verdict: 'accept', score: ruleScore, usedLlm: false }
      return { verdict: 'reject', reason: 'Scored below the bar and the LLM budget for this look is spent.' }
    }

    let llmScore: number | null
    try {
      llmScore = await this.scorer(candidate)
    } catch {
      llmScore = null
    }
    if (llmScore === null) {
      if (ruleScore >= threshold) return { verdict: 'accept', score: ruleScore, usedLlm: false }
      return { verdict: 'reject', reason: 'Scored below the bar and no model opinion was available.' }
    }
    const blended = Math.min(1, 0.6 * ruleScore + 0.4 * llmScore)
    if (blended >= threshold) return { verdict: 'accept', score: blended, usedLlm: true }
    return { verdict: 'reject', reason: 'The relevance read put it below the bar.' }
  }

  /** The free part: everything the machine already knows without asking. */
  prefilter(input: GateInput): GateVerdict | null {
    const { candidate, known, state } = input
    if (state.level === 'off') return { verdict: 'reject', reason: 'The engine is off.' }

    const fingerprint = fingerprintOf(candidate.workspacePath, candidate.title, candidate.severity, candidate.sourceFile)
    const prior = known.find((row) => row.fingerprint === fingerprint)
    if (prior && prior.status !== 'open') return { verdict: 'reject', reason: 'You already decided this one.' }

    if (severityRank(candidate.severity) < severityRank(state.minSeverity)) {
      return { verdict: 'reject', reason: 'Quieter than the level allows.' }
    }
    if (candidate.confidence < LEVEL_THRESHOLDS[state.level].confidenceFloor) {
      return { verdict: 'reject', reason: 'Not enough evidence behind it.' }
    }
    if (!candidate.title.trim() || !candidate.description.trim()) {
      return { verdict: 'reject', reason: 'An observation with nothing to say.' }
    }
    return null
  }

  fingerprintFor(candidate: InsightCandidate): string {
    return fingerprintOf(candidate.workspacePath, candidate.title, candidate.severity, candidate.sourceFile)
  }
}
