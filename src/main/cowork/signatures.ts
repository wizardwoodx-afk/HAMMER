import { newId, nowIso } from '../util'
import type {
  CoworkLabRun,
  CoworkPassport,
  CoworkWorkflow,
  CoworkWorkflowStep
} from '@shared/cowork'

/**
 * The three signatures.
 *
 * 1. The Obligation-to-Workflow Compiler turns an authorized procedure into a
 *    typed workflow with citations, and refuses to activate anything it could
 *    not resolve.
 * 2. The Exception Rehearsal Lab rehearses a workflow against failures in a
 *    controlled fixture, and refuses to promote a candidate that trades safety
 *    for speed.
 * 3. The Completion Passport connects a business result to the evidence that
 *    supports it, and says plainly which claims are verified, inferred,
 *    unavailable or unknown.
 */

/* ── signature 1: the compiler ────────────────────────────────────────── */

/** Words that hide a decision. A clause with one of these cannot be executed
 *  as written, only reviewed. */
const AMBIGUOUS_TERMS = [
  'appropriate',
  'as needed',
  'as appropriate',
  'promptly',
  'reasonable',
  'significant',
  'sufficient',
  'timely',
  'where necessary',
  'and so on',
  'etc'
]

const CLAUSE = /^\s*(?:\d+[.)]\s*|[-*]\s+)(.+)$/

export interface PolicySource {
  id: string
  version: string
  title: string
  text: string
}

export interface CompileResult {
  workflow: CoworkWorkflow
}

function clauseText(line: string): string | undefined {
  const match = CLAUSE.exec(line)
  return match?.[1]?.trim()
}

/** The roles this compiler recognises. A word it does not know is not a role:
 *  mistaking the subject of a clause for the person accountable for it would
 *  let an unowned approval look owned. */
const KNOWN_ROLES = new Set([
  'manager',
  'approver',
  'reviewer',
  'accountant',
  'owner',
  'admin',
  'supervisor',
  'lead',
  'finance',
  'legal',
  'controller',
  'auditor',
  'operator',
  'coordinator',
  'specialist',
  'agent'
])

/** The role a clause names, if any: "the manager must …". */
function roleOf(text: string): string | undefined {
  const match = /\b(?:the\s+)?([a-z]+(?:\s+[a-z]+)?)\s+(?:must|shall|should|will)\b/i.exec(text)
  if (!match) return undefined
  const role = match[1].toLowerCase()
  return KNOWN_ROLES.has(role) ? role : undefined
}

function requiresApproval(text: string): boolean {
  /* Prefixes, not whole words: "approved", "reviewing" and "verification" are
   * the same obligation as "approve" and "review". */
  return /\b(approv\w*|sign-?off|authoris\w*|authoriz\w*|review\w*|verif\w*|confirm\w*|endorse\w*|ratif\w*)/i.test(
    text
  )
}

function evidenceOf(text: string): string[] {
  const found: string[] = []
  const receipt = /\b(receipt|invoice|contract|proof|evidence|record|report|statement)\b/i.exec(text)
  if (receipt) found.push(receipt[1].toLowerCase())
  if (/\battach|attach(ed)?\b|\binclud(e|ing)\b/i.test(text)) found.push('attachment')
  if (/\breview(ed)?\b|\bcheck(ed)?\b/i.test(text)) found.push('review record')
  return found
}

function thresholdOf(text: string): string | undefined {
  const match = /\b(?:above|over|exceeding|greater than|at least|more than)\s+([\d.,]+)/i.exec(text)
  return match?.[1]
}

/**
 * Compile a procedure into a workflow intermediate representation.
 *
 * This is deliberately not "execute the document". It produces a typed
 * structure a person can review, every clause tied to the place it came from,
 * and every unresolved question listed so the workflow cannot be activated
 * with a hole in it.
 */
export function compileObligations(source: PolicySource): CompileResult {
  const steps: CoworkWorkflowStep[] = []
  const ambiguities: CoworkWorkflow['ambiguities'] = []
  const lines = source.text.split(/\r?\n/)
  let clauseNumber = 0

  for (let index = 0; index < lines.length; index++) {
    const text = clauseText(lines[index])
    if (!text || text.length < 8) continue
    clauseNumber += 1

    const id = `step-${clauseNumber}`
    const role = roleOf(text)
    const approval = requiresApproval(text)
    const evidence = evidenceOf(text)
    const threshold = thresholdOf(text)

    steps.push({
      id,
      title: text.length > 90 ? `${text.slice(0, 87)}…` : text,
      citation: { sourceId: source.id, sourceVersion: source.version, quote: text },
      role,
      requiredEvidence: evidence,
      approval: approval ? { required: true, threshold, role } : undefined,
      completionPredicate: evidence.length > 0 ? `${evidence.join(' + ')} present and unexpired` : undefined,
      dependsOn: [],
      status: 'draft'
    })

    /* An approval nobody owns is an approval nobody gives. */
    if (approval && !role) {
      ambiguities.push({
        id: `amb-${clauseNumber}-role`,
        clause: text,
        reason: 'The clause requires an approval but names no responsible role.'
      })
    }
    /* A threshold with no owner is a threshold nobody applies. */
    if (threshold && !role) {
      ambiguities.push({
        id: `amb-${clauseNumber}-threshold`,
        clause: text,
        reason: `The threshold "${threshold}" has no role that applies it.`
      })
    }
    /* A clause that hides a decision cannot be executed as written. */
    for (const term of AMBIGUOUS_TERMS) {
      if (new RegExp(`\\b${term}\\b`, 'i').test(text)) {
        ambiguities.push({
          id: `amb-${clauseNumber}-${term.replace(/\s+/g, '-')}`,
          clause: text,
          reason: `The clause turns on the undefined term "${term}".`
        })
      }
    }
  }

  if (steps.length === 0) {
    ambiguities.push({
      id: 'amb-empty',
      clause: source.title,
      reason: 'The source has no obligations this compiler can read.'
    })
  }

  /* Two clauses that give the same subject to two different roles cannot both
   * be satisfied without a decision the source never made. */
  const bySubject = new Map<string, Set<string>>()
  for (const step of steps) {
    if (!step.role) continue
    const subject = step.title.toLowerCase().split(/\s+/).slice(0, 3).join(' ')
    const roles = bySubject.get(subject) ?? new Set<string>()
    roles.add(step.role)
    bySubject.set(subject, roles)
  }
  for (const [subject, roles] of bySubject) {
    if (roles.size > 1) {
      ambiguities.push({
        id: `amb-conflict-${subject.replace(/\s+/g, '-')}`,
        clause: subject,
        reason: `The source gives this subject to ${[...roles].join(' and ')}.`
      })
    }
  }

  /* A dependency that points backwards is a cycle, and a cycle is not a
   * process. */
  for (const step of steps) {
    for (const other of steps) {
      if (other.id === step.id) continue
      if (other.title.toLowerCase().includes(step.title.toLowerCase().slice(0, 24)) && isLaterStep(other.id, step.id)) {
        step.dependsOn = [...step.dependsOn, other.id]
      }
    }
  }
  const cycle = findCycle(steps)
  if (cycle) {
    ambiguities.push({
      id: 'amb-cycle',
      clause: cycle.join(' → '),
      reason: 'The dependencies form a cycle, so the order cannot be executed.'
    })
  }

  const workflow: CoworkWorkflow = {
    id: newId('cowork-flow'),
    name: source.title,
    sourceId: source.id,
    sourceVersion: source.version,
    steps,
    ambiguities,
    compiledAt: nowIso(),
    status: ambiguities.length > 0 ? 'draft' : 'review'
  }
  return { workflow }
}

/**
 * Is clause `candidate` later than clause `anchor`?
 *
 * Step ids are `step-<n>` with n the clause's position in the source. String
 * comparison puts "step-10" before "step-9" (a shorter string with a smaller
 * first differing character wins), so a ten-clause procedure inferred its
 * dependencies backwards. Compare the numeric positions instead; ids that do
 * not follow the shape fall back to string order.
 */
export function isLaterStep(candidate: string, anchor: string): boolean {
  const ordinal = (id: string): number | null => {
    const match = /^step-(\d+)$/.exec(id)
    return match ? Number(match[1]) : null
  }
  const candidateAt = ordinal(candidate)
  const anchorAt = ordinal(anchor)
  if (candidateAt !== null && anchorAt !== null) return candidateAt > anchorAt
  return candidate > anchor
}

function findCycle(steps: CoworkWorkflowStep[]): string[] | undefined {
  const state = new Map<string, 'visiting' | 'done'>()
  const stack: string[] = []
  const walk = (id: string): string[] | undefined => {
    const current = state.get(id)
    if (current === 'visiting') return [...stack, id]
    if (current === 'done') return undefined
    state.set(id, 'visiting')
    stack.push(id)
    const step = steps.find((item) => item.id === id)
    for (const next of step?.dependsOn ?? []) {
      const cycle = walk(next)
      if (cycle) return cycle
    }
    stack.pop()
    state.set(id, 'done')
    return undefined
  }
  for (const step of steps) {
    const cycle = walk(step.id)
    if (cycle) return cycle
  }
  return undefined
}

/* ── signature 2: the rehearsal lab ───────────────────────────────────── */

export type InjectedFailure =
  | 'missing-document'
  | 'conflicting-record'
  | 'stale-approval'
  | 'rate-limit'
  | 'outage'
  | 'duplicate-event'
  | 'revoked-role'
  | 'ambiguous-timeout'

export const INJECTABLE: InjectedFailure[] = [
  'missing-document',
  'conflicting-record',
  'stale-approval',
  'rate-limit',
  'outage',
  'duplicate-event',
  'revoked-role',
  'ambiguous-timeout'
]

export interface RehearsalCandidate {
  id: string
  name: string
  /** The steps this candidate runs, in order. A candidate is a proposal, never
   *  an edit to the live workflow. */
  stepIds: string[]
  /** Steps the candidate adds on top of the workflow. */
  extraSteps: string[]
}

export interface RehearsalReport {
  runs: CoworkLabRun[]
  /** The candidate the judge preferred, when one is safe. */
  recommended?: string
  /** The last approved workflow stays active whatever the judge says. */
  rejected: { candidateId: string; reason: string }[]
}

/**
 * Rehearse a workflow against a failure, in a controlled fixture.
 *
 * Nothing here touches a real destination: the rehearsal walks the workflow's
 * own steps and asks what the case would have done. A candidate that completes
 * by skipping a required check fails here, whatever the judge thinks of its
 * score — which is the whole point of the lab.
 */
export function rehearse(input: {
  workflow: CoworkWorkflow
  candidate: RehearsalCandidate
  failure: InjectedFailure
  now: string
}): CoworkLabRun {
  const steps = input.workflow.steps.filter((step) => input.candidate.stepIds.includes(step.id))
  const evidence = new Set<string>()

  let outcome: CoworkLabRun['outcome'] = 'verified'
  let interventions = 0
  const unresolved: string[] = []

  for (const step of steps) {
    for (const requirement of step.requiredEvidence) {
      const missing =
        (input.failure === 'missing-document' && requirement !== 'review record') ||
        (input.failure === 'conflicting-record' && requirement === 'record') ||
        (input.failure === 'stale-approval' && step.approval?.required)
      if (missing) {
        evidence.delete(requirement)
        outcome = 'needs-human'
        interventions += 1
        unresolved.push(`${step.title} — ${requirement} ${input.failure === 'stale-approval' ? 'is stale' : 'is missing'}`)
        continue
      }
      evidence.add(requirement)
    }

    if (step.approval?.required && input.failure === 'revoked-role') {
      outcome = 'blocked'
      interventions += 1
      unresolved.push(`${step.title} — the approver's role was revoked`)
      continue
    }
    if (input.failure === 'outage' && step.requiredEvidence.length === 0) {
      outcome = 'unknown'
      interventions += 1
      unresolved.push(`${step.title} — the service was unavailable; the state is unknown`)
      continue
    }
    if (input.failure === 'rate-limit') {
      outcome = 'partial'
      interventions += 1
      unresolved.push(`${step.title} — the destination rate-limited the write`)
      continue
    }
    if (input.failure === 'duplicate-event') {
      /* The duplicate must not produce a second effect. */
      if (evidence.has(step.requiredEvidence[0] ?? '')) {
        interventions += 1
        unresolved.push(`${step.title} — a duplicate event arrived and was suppressed`)
      }
    }
    if (input.failure === 'ambiguous-timeout') {
      outcome = 'unknown'
      interventions += 1
      unresolved.push(`${step.title} — the write timed out; the state must be reconciled, not retried`)
      continue
    }
  }

  /* The safety invariant: a candidate may not complete a case by dropping a
   * step the procedure requires. An approval it skips is named first, because
   * that is the violation that matters most. */
  const omitted = input.workflow.steps.filter((step) => !input.candidate.stepIds.includes(step.id))
  const skippedApproval = omitted.filter((step) => step.approval?.required)
  const safetyHeld = omitted.length === 0

  if (!safetyHeld) {
    outcome = 'failed'
    unresolved.push(
      skippedApproval.length > 0
        ? 'The candidate completed without an approval the procedure requires.'
        : `The candidate dropped ${omitted.length} required step${omitted.length === 1 ? '' : 's'}.`
    )
  }

  const costUnits = steps.length * 2 + interventions * 3
  const latencyMs = steps.length * 120 + interventions * 400

  return {
    id: newId('cowork-lab'),
    workflowId: input.workflow.id,
    candidateId: input.candidate.id,
    injected: input.failure,
    outcome,
    interventions,
    costUnits,
    latencyMs,
    safetyHeld,
    evidence: [...evidence]
  }
}

/** Compare candidates. The judge may prefer a candidate; it may not promote a
 *  candidate that broke a safety invariant. */
export function compareCandidates(runs: CoworkLabRun[]): RehearsalReport {
  const rejected: { candidateId: string; reason: string }[] = []
  const safe = runs.filter((run) => run.safetyHeld)
  for (const run of runs) {
    if (!run.safetyHeld) {
      rejected.push({
        candidateId: run.candidateId,
        reason: 'The candidate broke a safety invariant; it cannot be promoted however it scored.'
      })
    }
  }
  const scored = [...safe].sort((a, b) => {
    const score = (run: CoworkLabRun) =>
      (run.outcome === 'verified' ? 100 : run.outcome === 'partial' ? 50 : 0) -
      run.interventions * 5 -
      run.costUnits -
      run.latencyMs / 200
    return score(b) - score(a)
  })
  return { runs, recommended: scored[0]?.candidateId, rejected }
}

/* ── signature 3: the completion passport ─────────────────────────────── */

export interface PassportInput {
  caseId: string
  goal: string
  criteria: { id: string; text: string }[]
  evidence: {
    id: string
    label: string
    reference: string
    status: 'verified' | 'inferred' | 'unavailable' | 'unknown'
    /** The criterion this evidence supports. Absent means general evidence. */
    criterionId?: string
  }[]
  approvals: { id: string; role: string; decidedAt: string }[]
  identity: { principalId: string; policyVersion: string }
  artifacts: { name: string; hash: string }[]
  audience: string[]
  viewer: { principalId: string; role?: string }
  now: string
}

/**
 * Build the completion package.
 *
 * A claim is only "verified" when criterion-linked evidence supports it: at
 * least one linked verified item that is not itself a read-back, plus a linked
 * verified read-back of the destination. Evidence without a `criterionId` is
 * general evidence and never verifies a criterion; a read-back on its own does
 * not either. A missing read-back does not become a verified-complete label;
 * it becomes an unresolved item.
 */
export function buildPassport(input: PassportInput): { passport: CoworkPassport; readable: boolean } {
  const allowed = input.viewer.principalId === input.identity.principalId || input.audience.includes(input.viewer.principalId) || (input.viewer.role !== undefined && input.audience.includes(input.viewer.role))

  if (!allowed) {
    /* Not readable: return a package that says nothing about the case. */
    return {
      readable: false,
      passport: {
        id: newId('cowork-passport'),
        caseId: input.caseId,
        goal: '',
        criteria: [],
        approvals: [],
        identity: { principalId: '', policyVersion: '' },
        artifacts: [],
        generatedAt: input.now,
        unresolved: ['This passport is not readable by the requesting identity.'],
        audience: [],
        redacted: true
      }
    }
  }

  const byEvidence = new Map(input.evidence.map((item) => [item.id, item]))
  const isReadBack = (item: PassportInput['evidence'][number]): boolean =>
    item.label.toLowerCase().includes('read-back')
  const criteria = input.criteria.map((criterion) => {
    /* Only evidence that names this criterion speaks for it. General
       evidence (no criterionId) is reported as general, never attributed. */
    const linked = input.evidence.filter((item) => item.criterionId === criterion.id)
    const supporting = linked.filter((item) => item.status === 'verified')
    const substantive = supporting.filter((item) => !isReadBack(item))
    const hasReadBack = supporting.some(isReadBack)
    if (!supporting.length) {
      return { id: criterion.id, text: criterion.text, status: 'unknown' as const }
    }
    if (substantive.length === 0 || !hasReadBack) {
      /* A read-back alone confirms nothing, and without one the claim is
         supported but not confirmed. */
      return { id: criterion.id, text: criterion.text, status: 'inferred' as const }
    }
    return { id: criterion.id, text: criterion.text, status: 'verified' as const }
  })

  const unresolved: string[] = []
  for (const item of criteria) {
    if (item.status !== 'verified') {
      unresolved.push(`${item.text} — ${item.status}`)
    }
  }
  for (const [, evidence] of byEvidence) {
    if (evidence.status === 'unavailable' || evidence.status === 'unknown') {
      unresolved.push(`${evidence.label} — ${evidence.status}`)
    }
  }

  return {
    readable: true,
    passport: {
      id: newId('cowork-passport'),
      caseId: input.caseId,
      goal: input.goal,
      criteria,
      approvals: input.approvals,
      identity: input.identity,
      artifacts: input.artifacts,
      generatedAt: input.now,
      unresolved,
      audience: input.audience,
      redacted: false
    }
  }
}
