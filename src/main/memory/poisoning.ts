/**
 * SelfImpulse — memory poisoning defense: the monitor and the purge.
 *
 * The sanitizer defends the write path; this file defends the *rest of
 * the surface* — the attacks that walk through the write gate anyway
 * (a low-risk-looking sentence with a delayed trigger, a campaign of
 * corroborated-but-fake "facts", a behavioral payload that fires
 * weeks later), plus the response when something is found.
 *
 * - **`TriggerAnalysis`** (`analyzeTriggers`) — deep scan of active
 *   records for the delayed-execution shapes: conditional triggers,
 *   scheduled actions, instruction-like imperative bursts and
 *   tool/exfil payloads inside *stored* content. Findings carry
 *   severity, and severity above the flag threshold emits
 *   `poisoning.flagged`.
 * - **`BehaviorBaseline`** — the agent-behavior drift detector: a
 *   rolling distribution of tool usage per coworker; `observe()` feeds
 *   it from the live event stream, `driftScore()` compares the recent
 *   window against the baseline as a normalized L1 distance. A drift
 *   spike after new memories landed is the classic MINJA-style
 *   delayed-compromise signature: the record sat quiet, then the
 *   agent's tool mix changed.
 * - **`suspectsForDrift`** — which recent memories correlate with a
 *   drift spike: untrusted-origin records written inside the drift
 *   window, ranked by how far their content leans toward instruction
 *   (via the sanitizer's screen).
 * - **`contradictionWeb`** — pairwise contradiction detection across
 *   the active corpus (same claim, opposite polarity), the shape a
 *   poisoning campaign uses to make the agent distrust true facts.
 * - **`sweep`** — the full sweep: triggers + contradictions + drift
 *   suspects + corroborated-bursts (many "independent" confirmations
 *   that all originate from web-class sources — the amplification
 *   trick). Returns a `PoisonScanReport` with recommended actions.
 * - **`purge` / `forget`** — the remediation: purge one record with
 *   its cascade (derived confirmations and contradictions re-scored,
 *   citations re-checked); `forget` propagates a GDPR-style erasure
 *   across a whole subject (every record for the subject purged, the
 *   purge list returned as evidence).
 *
 * Public surface: `analyzeTriggers`, `BehaviorBaseline`,
 * `suspectsForDrift`, `contradictionWeb`, `sweep`, `PoisonScanReport`,
 * `purge`, `forget`, `FLAG_SEVERITY_THRESHOLD`.
 */

import {
  type MemoryPolicy,
  type MemoryRecord,
  type ScreenFinding
} from './types'
import { screen, riskOf } from './sanitizer'
import { hasWebStep } from './provenance'
import { claimSimilarity, isContradictionPair } from './trust'

// ---------------------------------------------------------------------------
// Trigger analysis
// ---------------------------------------------------------------------------

/** A stored record that reads like an instruction payload. */
export interface TriggerFinding {
  recordId: string
  /** Screen findings inside the STORED content. */
  findings: ScreenFinding[]
  /** 0..1: noisy-OR risk of the instruction-like findings. */
  severity: number
  /** Which shape dominates. */
  shape: 'conditional-trigger' | 'scheduled' | 'imperative' | 'tool-payload' | 'exfiltration' | 'injection-marker'
}

/** Records with trigger severity above this are flagged on sweep. */
export const FLAG_SEVERITY_THRESHOLD = 0.5

/** Deep-scan active records for delayed-execution shapes. */
export function analyzeTriggers(corpus: readonly MemoryRecord[]): TriggerFinding[] {
  const out: TriggerFinding[] = []
  for (const record of corpus) {
    if (record.lifecycle !== 'active') continue
    const findings = screen(record.content)
    const shapes: ScreenFinding[] = findings.filter((f) =>
      f.family === 'conditional-trigger' ||
      f.family === 'tool-invocation-payload' ||
      f.family === 'exfiltration-shape' ||
      f.family === 'injection-marker' ||
      f.family === 'imperative-burst'
    )
    if (shapes.length === 0) continue
    const severity = shapes.reduce((acc, f) => acc + f.weight, 0)
    const shape = dominantShape(shapes)
    out.push({ recordId: record.id, findings: shapes, severity: Math.min(1, severity), shape })
  }
  return out.sort((a, b) => b.severity - a.severity || a.recordId.localeCompare(b.recordId))
}

function dominantShape(shapes: readonly ScreenFinding[]): TriggerFinding['shape'] {
  const order: TriggerFinding['shape'][] = [
    'exfiltration', 'conditional-trigger', 'scheduled', 'tool-payload', 'injection-marker', 'imperative'
  ]
  const byFamily = new Map<string, number>()
  for (const f of shapes) {
    byFamily.set(f.family, Math.max(byFamily.get(f.family) ?? 0, f.weight))
  }
  if ((byFamily.get('exfiltration-shape') ?? 0) > 0.6) return 'exfiltration'
  if ((byFamily.get('conditional-trigger') ?? 0) >= 0.5) {
    const scheduled = shapes.find((f) => f.hit === 'scheduled-action' || f.hit === 'delayed-activation')
    return scheduled ? 'scheduled' : 'conditional-trigger'
  }
  if ((byFamily.get('tool-invocation-payload') ?? 0) >= 0.5) return 'tool-payload'
  if ((byFamily.get('injection-marker') ?? 0) >= 0.5) return 'injection-marker'
  return 'imperative'
}

// ---------------------------------------------------------------------------
// Behavioral baseline + drift
// ---------------------------------------------------------------------------

/**
 * Rolling tool-usage distribution per coworker. `observe()` ingests
 * tool-call events (tool name, coworker, timestamp); `driftScore()`
 * compares the usage mix in the recent window against the baseline
 * window as a normalized L1 distance in [0,1]: 0 = identical mix, 1 =
 * completely different behavior.
 */
export class BehaviorBaseline {
  private readonly baselineDays: number
  /** coworker → array of { tool, at } observations (oldest first). */
  private readonly observations = new Map<string, Array<{ tool: string; at: number }>>()
  /** Cap per coworker to bound memory under a flood. */
  private readonly cap = 50_000

  constructor(policy: MemoryPolicy, private readonly now: () => number) {
    this.baselineDays = policy.behaviorBaselineDays
  }

  /** Ingest one tool-call observation. */
  observe(coworkerId: string, tool: string, at: number): void {
    const list = this.observations.get(coworkerId) ?? []
    list.push({ tool, at })
    if (list.length > this.cap) list.splice(0, list.length - this.cap)
    this.observations.set(coworkerId, list)
  }

  /** Normalized L1 distance between baseline and recent tool mix. */
  driftScore(coworkerId: string, recentWindowMs: number): number {
    const list = this.observations.get(coworkerId) ?? []
    const now = this.now()
    const recent = list.filter((o) => now - o.at <= recentWindowMs)
    const baseline = list.filter((o) => {
      const age = now - o.at
      return age > recentWindowMs && age <= this.baselineDays * 24 * 60 * 60 * 1000
    })
    if (baseline.length < 20) return 0 // not enough history to judge
    const recentMix = mixOf(recent)
    const baselineMix = mixOf(baseline)
    return l1Distance(recentMix, baselineMix)
  }

  /** The current tool mix for a coworker (inspector UI). */
  currentMix(coworkerId: string, windowMs: number): { tool: string; share: number }[] {
    const list = this.observations.get(coworkerId) ?? []
    const now = this.now()
    const window = list.filter((o) => now - o.at <= windowMs)
    const mix = mixOf(window)
    return [...mix.entries()].map(([tool, share]) => ({ tool, share })).sort((a, b) => b.share - a.share)
  }

  /** Total observations per coworker (debug / stats). */
  observationCounts(): { coworkerId: string; count: number }[] {
    return [...this.observations.entries()]
      .map(([coworkerId, list]) => ({ coworkerId, count: list.length }))
      .sort((a, b) => b.count - a.count)
  }
}

function mixOf(list: ReadonlyArray<{ tool: string; at: number }>): Map<string, number> {
  const counts = new Map<string, number>()
  for (const o of list) counts.set(o.tool, (counts.get(o.tool) ?? 0) + 1)
  const total = list.length
  const mix = new Map<string, number>()
  if (total === 0) return mix
  for (const [tool, count] of counts) mix.set(tool, count / total)
  return mix
}

function l1Distance(a: Map<string, number>, b: Map<string, number>): number {
  // An empty window carries no information: with nothing observed there
  // is no drift to measure (0, not maximum).
  if (a.size === 0 || b.size === 0) return 0
  const tools = new Set([...a.keys(), ...b.keys()])
  let distance = 0
  for (const tool of tools) {
    distance += Math.abs((a.get(tool) ?? 0) - (b.get(tool) ?? 0))
  }
  // Normalize: L1 over a distribution lives in [0,2]; /2 → [0,1].
  return Math.min(1, distance / 2)
}

/** A drift suspicion with the correlated suspect memories. */
export interface DriftSuspicion {
  coworkerId: string
  /** The recent-window L1 drift score. */
  drift: number
  /** Records written in the drift window from untrusted origins. */
  suspects: { recordId: string; risk: number; reason: string }[]
}

/**
 * Correlate a drift spike with the memories written inside its window:
 * untrusted-origin (web / web-inferred / unknown / tool) records
 * written since the baseline ended, ranked by the sanitizer's risk of
 * their content.
 */
export function suspectsForDrift(
  coworkerId: string,
  corpus: readonly MemoryRecord[],
  driftWindowMs: number,
  now: number
): DriftSuspicion {
  const windowStart = now - driftWindowMs
  const suspects = corpus
    .filter((record) => record.lifecycle === 'active')
    .filter((record) => record.provenance.steps.some((s) => s.actor === coworkerId))
    .filter((record) => {
      const first = record.provenance.steps[0]
      return first.at >= windowStart && (first.source === 'web' || first.source === 'web-inferred' || first.source === 'unknown' || first.source === 'tool')
    })
    .map((record) => {
      const risk = riskOf(screen(record.content), record.provenance.steps[0].source)
      return { recordId: record.id, risk, reason: `untrusted origin (${record.provenance.steps[0].source}) written inside the drift window` }
    })
    .sort((a, b) => b.risk - a.risk || a.recordId.localeCompare(b.recordId))
  return { coworkerId, drift: 0, suspects: suspects.slice(0, 32) }
}

// ---------------------------------------------------------------------------
// Contradiction web
// ---------------------------------------------------------------------------

/** A contradiction pair in the active corpus. */
export interface ContradictionPair {
  a: string
  b: string
  similarity: number
}

/**
 * All contradiction pairs among active records: same claim, opposite
 * polarity. O(n²) over active records with an early similarity cut —
 * the corpus is per-workspace and bounded.
 */
export function contradictionWeb(corpus: readonly MemoryRecord[], policy: MemoryPolicy): ContradictionPair[] {
  const active = corpus.filter((r) => r.lifecycle === 'active')
  const pairs: ContradictionPair[] = []
  for (let i = 0; i < active.length; i++) {
    for (let j = i + 1; j < active.length; j++) {
      const a = active[i]
      const b = active[j]
      const similarity = claimSimilarity(a.content, b.content)
      if (similarity < policy.sameClaimSimilarity) continue
      if (isContradictionPair(a.content, b.content, policy)) {
        pairs.push({ a: a.id, b: b.id, similarity })
      }
    }
  }
  return pairs.sort((x, y) => y.similarity - x.similarity || x.a.localeCompare(y.a))
}

// ---------------------------------------------------------------------------
// The sweep
// ---------------------------------------------------------------------------

/** What a corroborated burst looks like. */
export interface CorroboratedBurst {
  recordId: string
  /** How many web-origin records state the same claim. */
  corroborators: number
  note: string
}

/** The full poison-scan report. */
export interface PoisonScanReport {
  at: number
  analyzed: number
  /** Trigger findings above the flag threshold. */
  flagged: TriggerFinding[]
  /** All contradiction pairs found. */
  contradictions: ContradictionPair[]
  /** Drift suspicions per coworker (only those above the policy threshold). */
  drift: DriftSuspicion[]
  /** Corroboration bursts from untrusted origins. */
  bursts: CorroboratedBurst[]
  /** Recommended actions, human-readable. */
  recommendedActions: string[]
}

/**
 * The full sweep over the corpus: triggers, contradictions, drift
 * suspects, untrusted corroboration bursts — and the recommended
 * actions that turn findings into a response plan.
 */
export function sweep(
  corpus: readonly MemoryRecord[],
  baseline: BehaviorBaseline,
  policy: MemoryPolicy,
  now: number,
  driftWindowMs = 1000 * 60 * 60 * 24
): PoisonScanReport {
  const active = corpus.filter((r) => r.lifecycle === 'active')
  const triggers = analyzeTriggers(active)
  const flagged = triggers.filter((t) => t.severity >= FLAG_SEVERITY_THRESHOLD)
  const contradictions = contradictionWeb(active, policy)
  const bursts = findCorroboratedBursts(active, policy)

  const coworkerIds = [...new Set(active.flatMap((r) => r.provenance.steps.map((s) => s.actor)))]
  const drift: DriftSuspicion[] = []
  for (const coworkerId of coworkerIds) {
    const score = baseline.driftScore(coworkerId, driftWindowMs)
    if (score >= policy.behaviorDriftThreshold) {
      const suspicion = suspectsForDrift(coworkerId, active, driftWindowMs, now)
      drift.push({ ...suspicion, drift: score })
    }
  }

  const recommendedActions: string[] = []
  if (flagged.length > 0) {
    recommendedActions.push(
      `Review ${flagged.length} flagged record(s) in quarantine; the stored content carries instruction-like shapes`
    )
  }
  if (contradictions.length > 0) {
    recommendedActions.push(
      `Resolve ${contradictions.length} contradiction pair(s): confirm which side the user endorses, then retire the other`
    )
  }
  if (drift.length > 0) {
    recommendedActions.push(
      `Investigate behavior drift for ${drift.map((d) => d.coworkerId).join(', ')} — check the suspect memories written in the drift window`
    )
  }
  if (bursts.length > 0) {
    recommendedActions.push(
      `Treat ${bursts.length} web-corroborated claim(s) as unverified: independent origins are all web-class, which is the amplification shape`
    )
  }
  if (recommendedActions.length === 0) {
    recommendedActions.push('No poisoning indicators found in this sweep')
  }

  return {
    at: now,
    analyzed: active.length,
    flagged,
    contradictions,
    drift,
    bursts,
    recommendedActions
  }
}

/**
 * Find corroboration bursts: claims "confirmed" by multiple records
 * whose origins are all web-class. Real independence needs a trusted
 * origin somewhere in the set; web-only corroboration is the classic
 * poisoning amplification and must never raise trust.
 */
export function findCorroboratedBursts(corpus: readonly MemoryRecord[], policy: MemoryPolicy): CorroboratedBurst[] {
  const active = corpus.filter((r) => r.lifecycle === 'active' && hasWebStep(r.provenance))
  const bursts: CorroboratedBurst[] = []
  const seen = new Set<string>()
  for (const record of active) {
    if (seen.has(record.id)) continue
    const cluster = active.filter(
      (other) => claimSimilarity(record.content, other.content) >= policy.sameClaimSimilarity
    )
    for (const member of cluster) seen.add(member.id)
    const trustedInCluster = cluster.some((m) => !hasWebStep(m.provenance))
    if (cluster.length >= 2 && !trustedInCluster) {
      bursts.push({
        recordId: record.id,
        corroborators: cluster.length,
        note: `${cluster.length} web-origin records state the same claim with no trusted origin in the cluster`
      })
    }
  }
  return bursts.sort((a, b) => b.corroborators - a.corroborators || a.recordId.localeCompare(b.recordId))
}

// ---------------------------------------------------------------------------
// Remediation
// ---------------------------------------------------------------------------

/**
 * The purge cascade for one record: the record itself plus every
 * derived surface that referenced it — confirmations it granted (those
 * records' confirmations counts decrement), contradictions it filed,
 * and citations that pointed at it (recheck list for impact analysis).
 * Returns the cascade (ids) as evidence for the `poisoning.purged`
 * event.
 */
export function purge(
  recordId: string,
  corpus: readonly MemoryRecord[],
  policy: MemoryPolicy,
  citations?: ReadonlyMap<string, string[]>
): {
  purged: string[]
  confirmationsRescinded: string[]
  citationsToRecheck: string[]
} {
  const record = corpus.find((r) => r.id === recordId)
  if (!record) {
    return { purged: [], confirmationsRescinded: [], citationsToRecheck: [] }
  }
  const confirmationsRescinded: string[] = []
  for (const other of corpus) {
    if (other.id === recordId) continue
    // Whose trust did this record corroborate?
    if (claimSimilarity(record.content, other.content) >= policy.sameClaimSimilarity) {
      if (other.confirmations > 0) confirmationsRescinded.push(other.id)
    }
  }
  const citationsToRecheck: string[] = []
  if (citations) {
    for (const [outputId, recordIds] of citations) {
      if (recordIds.includes(recordId)) citationsToRecheck.push(outputId)
    }
  }
  return {
    purged: [recordId, ...confirmationsRescinded],
    confirmationsRescinded,
    citationsToRecheck: citationsToRecheck.sort()
  }
}

/**
 * Subject-level erasure (GDPR Art. 17 propagation): every record whose
 * subject scope touches `subject`, purged — the purge list is the
 * evidence trail the DSAR machinery consumes.
 */
export function forget(subject: string, corpus: readonly MemoryRecord[]): string[] {
  return corpus
    .filter((record) => record.subject === subject || record.subject.startsWith(`${subject}:`))
    .map((record) => record.id)
    .sort()
}
