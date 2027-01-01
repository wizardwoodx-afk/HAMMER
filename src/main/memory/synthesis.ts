/**
 * SelfImpulse — the Do→Learn→Improve loop: skill synthesis.
 *
 * When a sovereign run finishes, the synthesis engine decides whether
 * the run deserves to become a skill and drafts the candidate:
 *
 * - **`analyzeRun`** — the decision. Four criteria, all required:
 *   the run was multi-step (≥ `SYNTH_MIN_STEPS` = 5 steps), used ≥ 2
 *   distinct tools, completed, and produced at least one novelty
 *   signal. Every criterion reports pass/fail with its evidence —
 *   the decision is explainable, not a black box.
 * - **`draftSkill`** — the draft. A kebab-case name derived from the
 *   run's dominant topic (explicit topic, else the most-used tool
 *   family), and a real Markdown skill body whose frontmatter
 *   (name / version 0.1.0 / tools / rings) and sections
 *   (Purpose / When to use / Steps / Guardrails / Verification) are
 *   genuinely computed from the run digest: steps become task-list
 *   lines carrying tool, args digest and outcome; failed steps become
 *   guardrails; successful outcomes and novelty signals become the
 *   verification section. No template stubs — an empty run cannot
 *   produce a draft (analyzeRun gates it).
 * - **Proposal lifecycle** — `propose` persists a
 *   `SkillSynthesisProposal` (status `proposed`); `accept`, `reject`
 *   and `merge` move it to a terminal state with a `decidedAt`
 *   stamp. Terminal proposals are immutable — decisions are one-way.
 *
 * Persistence: one `AtomicJsonFile` document (`skill-proposals.json`
 * by convention), zod-validated on read.
 *
 * Public surface: `SkillSynthesizer`, `RunStepDigest`, `RunDigest`,
 * `SynthesisDecision`, `SynthesisCriterion`, `DraftedSkill`,
 * `ProposalRecord`, `SYNTH_MIN_STEPS`, `SYNTH_MIN_DISTINCT_TOOLS`,
 * `kebabCaseText`, `dominantTopicOf`, `draftNameFor`.
 */

import { z } from 'zod'
import { newId } from '@shared/sovereign'
import { SelfImpulseError, zId, zIsoDate } from '../sovereign-support/contracts'
import type { SkillProposalId, SkillSynthesisProposal, SovereignRunId } from '@shared/sovereign'
import { AtomicJsonFile } from '../sovereign-support'

/** A run must be at least this many steps to be a skill candidate. */
export const SYNTH_MIN_STEPS = 5

/** A run must use at least this many distinct tools. */
export const SYNTH_MIN_DISTINCT_TOOLS = 2

/** The version every freshly drafted skill starts at. */
export const DRAFT_VERSION = '0.1.0'

/** One step of a run digest. */
export interface RunStepDigest {
  /** The tool invoked. */
  tool: string
  /** A digest of the invocation arguments (already redacted upstream). */
  argsDigest: string
  /** Outcome label ('ok', 'failed', 'error', …). */
  outcome: string
  /** Wall-clock duration of the step in milliseconds. */
  durationMs: number
}

/** The digest of a finished run handed to the synthesizer. */
export interface RunDigest {
  steps: RunStepDigest[]
  /** Whether the run reached its goal. */
  completed: boolean
  /** Novelty signals the runtime observed ('first repo scan', …). */
  noveltySignals: string[]
  /** Optional explicit topic; derived from tools when absent. */
  topic?: string
}

/** One criterion of the synthesis decision. */
export interface SynthesisCriterion {
  /** Criterion id, stable across runs. */
  name: 'multi-step' | 'distinct-tools' | 'completed' | 'novel-signal'
  /** Whether it held for this run. */
  passed: boolean
  /** The evidence the decision was made from. */
  detail: string
}

/** The full decision for one run digest. */
export interface SynthesisDecision {
  shouldSynthesize: boolean
  criteria: SynthesisCriterion[]
}

/** A drafted skill: name + full Markdown body. */
export interface DraftedSkill {
  draftName: string
  draftBody: string
}

/** A persisted proposal row: the wire type plus lifecycle stamps. */
export interface ProposalRecord extends SkillSynthesisProposal {
  /** When the proposal left `proposed`; null while still open. */
  decidedAt: string | null
}

interface ProposalDoc {
  proposals: ProposalRecord[]
}

const zProposalRecord = z.object({
  id: zId('ssp'),
  runId: zId('srun'),
  draftName: z.string().min(1).max(120),
  draftBody: z.string().min(1),
  triggers: z.array(z.string().min(1).max(200)),
  proposedAt: zIsoDate,
  status: z.enum(['proposed', 'accepted', 'rejected', 'merged']),
  decidedAt: zIsoDate.nullable()
})

const zProposalDoc = z.object({ proposals: z.array(zProposalRecord) })

function validateProposalDoc(raw: unknown): ProposalDoc {
  const parsed = zProposalDoc.safeParse(raw)
  if (!parsed.success) {
    throw new SelfImpulseError('STORAGE_CORRUPT', 'proposal document failed validation', {
      details: { issues: parsed.error.issues.map((i: { path: PropertyKey[]; message: string }) => ({ path: i.path.join('.'), message: i.message })) }
    })
  }
  return parsed.data
}

/**
 * Kebab-case a topic: lowercase, non-alphanumeric runs to single
 * hyphens, trimmed. Empty input yields `unnamed-workflow` — a draft
 * always needs a name.
 */
export function kebabCaseText(text: string): string {
  const kebab = text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 80)
    .replace(/-$/g, '')
  return kebab.length === 0 ? 'unnamed-workflow' : kebab
}

/**
 * The dominant topic of a run: the explicit `topic` when given;
 * otherwise the most frequently used tool family (the longest common
 * prefix segment — `mail.search`/`mail.send` → `mail`), ties broken
 * alphabetically. Runs without steps fall back to `general`.
 */
export function dominantTopicOf(digest: RunDigest): string {
  if (digest.topic !== undefined && digest.topic.trim().length > 0) {
    return digest.topic.trim()
  }
  if (digest.steps.length === 0) return 'general'
  const families = new Map<string, number>()
  for (const step of digest.steps) {
    const family = step.tool.split(/[./]/)[0] ?? step.tool
    families.set(family, (families.get(family) ?? 0) + 1)
  }
  let best = ''
  let bestCount = -1
  for (const [family, count] of families) {
    if (count > bestCount || (count === bestCount && family < best)) {
      best = family
      bestCount = count
    }
  }
  return best.length === 0 ? 'general' : best
}

/** The draft name for a digest: kebab-case of the dominant topic. */
export function draftNameFor(digest: RunDigest): string {
  return kebabCaseText(dominantTopicOf(digest))
}

/** True when an outcome marks a failed step (fence: case-insensitive substring). */
function isFailedOutcome(outcome: string): boolean {
  const lowered = outcome.toLowerCase()
  return lowered.includes('fail') || lowered.includes('error') || lowered.includes('abort')
}

/**
 * Draft the Markdown skill body from a run digest. The body is fully
 * derived from the digest: frontmatter lists the distinct tools and
 * the conservative default rings (ring1 for reads, ring2 when any
 * step wrote); Steps carry tool + args digest + outcome + duration;
 * Guardrails are generated from the failed steps (and a standing
 * guardrail set); Verification restates what "done" looked like in
 * this run (completion, step outcomes, novelty signals).
 */
export function draftSkillBody(digest: RunDigest, draftName: string): string {
  const tools = [...new Set(digest.steps.map((s) => s.tool))].sort()
  const anyWrite = digest.steps.some((s) => /write|send|create|update|delete|deploy/.test(s.tool))
  const rings = anyWrite ? 'ring1, ring2' : 'ring1'
  const failed = digest.steps.filter((s) => isFailedOutcome(s.outcome))
  const succeeded = digest.steps.filter((s) => !isFailedOutcome(s.outcome))
  const totalMs = digest.steps.reduce((sum, s) => sum + s.durationMs, 0)
  const topic = dominantTopicOf(digest)

  const lines: string[] = []
  lines.push('---')
  lines.push(`name: ${draftName}`)
  lines.push(`version: ${DRAFT_VERSION}`)
  lines.push(`title: ${titleCase(draftName)}`)
  lines.push(
    `purpose: Reusable playbook for ${topic} workflows, synthesized from a completed run ` +
      `that used ${tools.length} tools across ${digest.steps.length} steps.`
  )
  lines.push(`tools: ${tools.join(', ')}`)
  lines.push(`rings: ${rings}`)
  lines.push('---')
  lines.push('')
  lines.push('# Purpose')
  lines.push('')
  lines.push(
    `This skill encodes a proven ${topic} workflow. It was synthesized from a run ` +
      `that completed ${digest.steps.length} steps in ${totalMs} ms using ` +
      `${tools.length} distinct tools${digest.completed ? ' and reached its goal' : ''}.`
  )
  if (digest.noveltySignals.length > 0) {
    lines.push(
      `The run surfaced novel signal (${digest.noveltySignals.join('; ')}), which is why ` +
        `it was promoted into a reusable playbook rather than left as history.`
    )
  }
  lines.push('')
  lines.push('# When to use')
  lines.push('')
  lines.push(`Reach for this skill when a task is a ${topic} request that needs the`)
  lines.push('following tools to be available and authorized:')
  for (const tool of tools) {
    lines.push(`- \`${tool}\``)
  }
  lines.push('')
  lines.push('Do not use this skill when the request is a read-only question that any')
  lines.push('single tool above can answer on its own.')
  lines.push('')
  lines.push('# Steps')
  lines.push('')
  digest.steps.forEach((step, index) => {
    lines.push(`- [ ] Step ${index + 1}: invoke \`${step.tool}\` with ${step.argsDigest}`)
    lines.push(`      expected outcome: ${step.outcome} (observed in ${step.durationMs} ms)`)
  })
  lines.push('')
  lines.push('# Guardrails')
  lines.push('')
  if (failed.length > 0) {
    for (const step of failed) {
      lines.push(`- Do not repeat \`${step.tool}\` with ${step.argsDigest}: it failed with`)
      lines.push(`  outcome "${step.outcome}" in the observed run. Change the arguments or`)
      lines.push('  escalate before retrying.')
    }
  } else {
    lines.push('- This run completed without failed steps; treat any step failure as a')
    lines.push('  signal to stop and re-check inputs rather than retrying blindly.')
  }
  lines.push('- Never widen tool permissions beyond the list in the frontmatter; ask')
  lines.push('  for a new change request instead.')
  lines.push('- Prefer the cheapest tool that satisfies a step; do not fan out when one')
  lines.push('  call is enough.')
  lines.push('')
  lines.push('# Verification')
  lines.push('')
  if (digest.completed) {
    lines.push(`- The source run completed all ${digest.steps.length} steps and reached its goal;`)
    lines.push('  a rerun of this skill is verified when every step outcome is ok and the')
    lines.push('  final goal check passes.')
  } else {
    lines.push(`- The source run did not complete; a rerun is verified only when the failure`)
    lines.push('  that ended it no longer reproduces.')
  }
  for (const step of succeeded.slice(0, 3)) {
    lines.push(`- Confirm \`${step.tool}\` still returns outcome "${step.outcome}" before`)
    lines.push('  moving past its step.')
  }
  for (const signal of digest.noveltySignals.slice(0, 3)) {
    lines.push(`- Re-check the novelty signal "${signal}" — it is part of what made this`)
    lines.push('  workflow worth automating, and it must still hold.')
  }
  lines.push('')
  return lines.join('\n')
}

/** 'inbox-zero-triage' → 'Inbox Zero Triage' (for the title field). */
function titleCase(kebab: string): string {
  return kebab
    .split('-')
    .filter((w) => w.length > 0)
    .map((w) => w[0].toUpperCase() + w.slice(1))
    .join(' ')
}

/**
 * The Do→Learn→Improve engine.
 *
 * Stateless decision functions (`analyzeRun`, `draftSkill`) plus a
 * persisted proposal lifecycle (`propose`, `accept`, `reject`,
 * `merge`, `list`).
 */
export class SkillSynthesizer {
  private readonly file: AtomicJsonFile<ProposalDoc>
  private readonly now: () => number
  private proposals: ProposalRecord[] = []
  private readonly rowsById: Map<string, ProposalRecord> = new Map()
  private ready: Promise<void> | null = null

  constructor(opts: { file: string; now?: () => number }) {
    this.file = new AtomicJsonFile<ProposalDoc>(
      opts.file,
      validateProposalDoc,
      () => ({ proposals: [] })
    )
    this.now = opts.now ?? (() => Date.now())
  }

  /** Load (or lazily create) the persisted proposals. */
  async initialize(): Promise<void> {
    if (this.ready === null) {
      const loading = this.load()
      loading.catch(() => undefined)
      this.ready = loading
    }
    await this.ready
  }

  private async load(): Promise<void> {
    const doc = await this.file.read()
    this.proposals = doc.proposals
    this.rowsById.clear()
    for (const proposal of doc.proposals) {
      this.rowsById.set(proposal.id, proposal)
    }
  }

  /**
   * Decide whether a run should be synthesized into a skill. Pure
   * decision over the digest — no persistence, no side effects.
   */
  analyzeRun(digest: RunDigest): SynthesisDecision {
    this.assertDigest(digest)
    const distinctTools = new Set(digest.steps.map((s) => s.tool)).size
    const criteria: SynthesisCriterion[] = [
      {
        name: 'multi-step',
        passed: digest.steps.length >= SYNTH_MIN_STEPS,
        detail: `${digest.steps.length} steps (minimum ${SYNTH_MIN_STEPS})`
      },
      {
        name: 'distinct-tools',
        passed: distinctTools >= SYNTH_MIN_DISTINCT_TOOLS,
        detail: `${distinctTools} distinct tools (minimum ${SYNTH_MIN_DISTINCT_TOOLS})`
      },
      {
        name: 'completed',
        passed: digest.completed,
        detail: digest.completed ? 'run reached its goal' : 'run did not complete'
      },
      {
        name: 'novel-signal',
        passed: digest.noveltySignals.length > 0,
        detail:
          digest.noveltySignals.length > 0
            ? `${digest.noveltySignals.length} novelty signal(s): ${digest.noveltySignals.join('; ')}`
            : 'no novelty signals observed'
      }
    ]
    return { shouldSynthesize: criteria.every((c) => c.passed), criteria }
  }

  /**
   * Draft the skill (name + body) from a digest. The draft is derived
   * entirely from the digest — the caller decides what to do with it;
   * `propose` is the persisting path.
   */
  draftSkill(digest: RunDigest): DraftedSkill {
    this.assertDigest(digest)
    const draftName = draftNameFor(digest)
    return { draftName, draftBody: draftSkillBody(digest, draftName) }
  }

  /**
   * Propose a skill for a run: analyze first — a run that fails the
   * synthesis criteria throws `INVALID_INPUT` with the failed criteria
   * listed (the loop only proposes runs it can defend). On success a
   * `proposed` proposal is persisted and returned.
   */
  async propose(runId: string, digest: RunDigest): Promise<ProposalRecord> {
    await this.initialize()
    if (typeof runId !== 'string' || runId.trim().length === 0) {
      throw new SelfImpulseError('INVALID_INPUT', 'runId must be a non-empty string')
    }
    const decision = this.analyzeRun(digest)
    if (!decision.shouldSynthesize) {
      const failed = decision.criteria
        .filter((c) => !c.passed)
        .map((c) => `${c.name} (${c.detail})`)
        .join('; ')
      throw new SelfImpulseError(
        'INVALID_INPUT',
        `run ${runId} does not merit skill synthesis: ${failed}`
      )
    }
    const draft = this.draftSkill(digest)
    const triggers = decision.criteria
      .filter((c) => c.passed)
      .map((c) => `${c.name}: ${c.detail}`)
    const proposal: ProposalRecord = {
      id: newId<SkillProposalId>('ssp'),
      runId: runId as SovereignRunId,
      draftName: draft.draftName,
      draftBody: draft.draftBody,
      triggers,
      proposedAt: this.isoNow(),
      status: 'proposed',
      decidedAt: null
    }
    this.proposals.push(proposal)
    this.rowsById.set(proposal.id, proposal)
    await this.persist()
    return this.clone(proposal)
  }

  /** A proposal by id. */
  async byId(proposalId: string): Promise<ProposalRecord | null> {
    await this.initialize()
    const proposal = this.rowsById.get(proposalId)
    return proposal === undefined ? null : this.clone(proposal)
  }

  /** All proposals (optionally filtered by status), newest first. */
  async list(filter: { status?: ProposalRecord['status'] } = {}): Promise<ProposalRecord[]> {
    await this.initialize()
    const filtered =
      filter.status === undefined
        ? this.proposals
        : this.proposals.filter((p) => p.status === filter.status)
    const sorted = [...filtered].sort((a, b) =>
      a.proposedAt < b.proposedAt ? 1 : a.proposedAt > b.proposedAt ? -1 : 0
    )
    return sorted.map((p) => this.clone(p))
  }

  /** Accept a proposed skill (terminal). */
  async accept(proposalId: string): Promise<ProposalRecord> {
    return this.decide(proposalId, 'accepted')
  }

  /** Reject a proposed skill (terminal). */
  async reject(proposalId: string): Promise<ProposalRecord> {
    return this.decide(proposalId, 'rejected')
  }

  /** Mark a proposed skill as merged into an existing one (terminal). */
  async merge(proposalId: string): Promise<ProposalRecord> {
    return this.decide(proposalId, 'merged')
  }

  /** Row count and per-status counts. */
  async stats(): Promise<{ proposals: number; byStatus: Record<ProposalRecord['status'], number> }> {
    await this.initialize()
    const byStatus: Record<ProposalRecord['status'], number> = {
      proposed: 0,
      accepted: 0,
      rejected: 0,
      merged: 0
    }
    for (const proposal of this.proposals) byStatus[proposal.status] += 1
    return { proposals: this.proposals.length, byStatus }
  }

  // -----------------------------------------------------------------------
  // internals
  // -----------------------------------------------------------------------

  private async decide(
    proposalId: string,
    status: 'accepted' | 'rejected' | 'merged'
  ): Promise<ProposalRecord> {
    await this.initialize()
    const proposal = this.rowsById.get(proposalId)
    if (proposal === undefined) {
      throw new SelfImpulseError('NOT_FOUND', `proposal ${proposalId} not found`)
    }
    if (proposal.status !== 'proposed') {
      throw new SelfImpulseError(
        'CONFLICT',
        `proposal ${proposalId} is already ${proposal.status} (decided ${proposal.decidedAt})`
      )
    }
    proposal.status = status
    proposal.decidedAt = this.isoNow()
    await this.persist()
    return this.clone(proposal)
  }

  private assertDigest(digest: RunDigest): void {
    if (typeof digest !== 'object' || digest === null) {
      throw new SelfImpulseError('INVALID_INPUT', 'run digest must be an object')
    }
    if (!Array.isArray(digest.steps)) {
      throw new SelfImpulseError('INVALID_INPUT', 'run digest steps must be an array')
    }
    for (const step of digest.steps) {
      if (typeof step.tool !== 'string' || step.tool.length === 0) {
        throw new SelfImpulseError('INVALID_INPUT', 'every digest step needs a tool')
      }
      if (typeof step.outcome !== 'string' || step.outcome.length === 0) {
        throw new SelfImpulseError('INVALID_INPUT', 'every digest step needs an outcome')
      }
      if (typeof step.durationMs !== 'number' || !Number.isFinite(step.durationMs) || step.durationMs < 0) {
        throw new SelfImpulseError('INVALID_INPUT', 'step durationMs must be a non-negative number')
      }
    }
    if (typeof digest.completed !== 'boolean') {
      throw new SelfImpulseError('INVALID_INPUT', 'run digest completed must be a boolean')
    }
    if (!Array.isArray(digest.noveltySignals)) {
      throw new SelfImpulseError('INVALID_INPUT', 'run digest noveltySignals must be an array')
    }
  }

  private clone(proposal: ProposalRecord): ProposalRecord {
    return {
      id: proposal.id,
      runId: proposal.runId,
      draftName: proposal.draftName,
      draftBody: proposal.draftBody,
      triggers: [...proposal.triggers],
      proposedAt: proposal.proposedAt,
      status: proposal.status,
      decidedAt: proposal.decidedAt
    }
  }

  private isoNow(): string {
    return new Date(this.now()).toISOString()
  }

  private async persist(): Promise<void> {
    const doc: ProposalDoc = {
      proposals: this.proposals.map((p) => ({
        id: p.id,
        runId: p.runId,
        draftName: p.draftName,
        draftBody: p.draftBody,
        triggers: [...p.triggers],
        proposedAt: p.proposedAt,
        status: p.status,
        decidedAt: p.decidedAt
      }))
    }
    await this.file.write(doc)
  }
}
