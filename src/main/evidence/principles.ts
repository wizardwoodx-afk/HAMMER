/**
 * The review gate between research and behaviour.
 *
 * A principle is born as a `candidate`. It can only reach `approved` through
 * an explicit, attributed review, and a policy can only be promoted from an
 * approved principle. Nothing in this module promotes automatically.
 */
import type { ArtifactRegistry } from './store'
import type { PolicyRecord, PrincipleRecord, ReviewEntry } from './types'

export interface ReviewDecision {
  reviewer: string
  rationale: string
  at: string
}

export class ReviewGateError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ReviewGateError'
  }
}

export async function approvePrinciple(
  registry: ArtifactRegistry<PrincipleRecord>,
  id: string,
  decision: ReviewDecision,
): Promise<PrincipleRecord> {
  return review(registry, id, decision, 'approved')
}

export async function retirePrinciple(
  registry: ArtifactRegistry<PrincipleRecord>,
  id: string,
  decision: ReviewDecision,
): Promise<PrincipleRecord> {
  return review(registry, id, decision, 'retired')
}

async function review(
  registry: ArtifactRegistry<PrincipleRecord>,
  id: string,
  decision: ReviewDecision,
  status: 'approved' | 'retired',
): Promise<PrincipleRecord> {
  requireDecision(decision)
  const current = await registry.get(id)
  if (!current) throw new ReviewGateError(`Unknown principle ${id}`)
  if (current.reviewStatus === status) throw new ReviewGateError(`${id} is already ${status}`)
  if (status === 'approved' && current.reviewStatus !== 'candidate') {
    throw new ReviewGateError(`${id} is ${current.reviewStatus}; only a candidate can be approved`)
  }
  const entry: ReviewEntry = {
    version: current.version + 1,
    status,
    reviewer: decision.reviewer,
    rationale: decision.rationale,
    at: decision.at,
  }
  return registry.upsert({
    ...current,
    version: entry.version,
    reviewStatus: status,
    history: [...current.history, entry],
  })
}

/** Promote an approved principle into a binding policy. Never from a candidate. */
export async function promoteToPolicy(
  principles: ArtifactRegistry<PrincipleRecord>,
  policies: ArtifactRegistry<PolicyRecord>,
  input: {
    principleId: string
    policyId: string
    scope: PolicyRecord['scope']
    rule: PolicyRecord['rule']
    precedence?: number
    decision: ReviewDecision
  },
): Promise<PolicyRecord> {
  requireDecision(input.decision)
  const principle = await principles.get(input.principleId)
  if (!principle) throw new ReviewGateError(`Unknown principle ${input.principleId}`)
  if (principle.reviewStatus !== 'approved') {
    throw new ReviewGateError(`Cannot promote ${principle.id}: it is ${principle.reviewStatus}, not approved`)
  }
  const policy: PolicyRecord = {
    kind: 'policy',
    id: input.policyId as PolicyRecord['id'],
    version: 1,
    scope: input.scope,
    rule: input.rule,
    statement: principle.statement,
    precedence: input.precedence ?? 50,
    principleIds: [principle.id],
    reviewStatus: 'approved',
    history: [
      { version: 1, status: 'approved', reviewer: input.decision.reviewer, rationale: input.decision.rationale, at: input.decision.at },
    ],
    createdAt: input.decision.at,
  }
  return policies.upsert(policy)
}

/** Resolve a conflict between two policies: highest precedence wins, ties are refused. */
export function resolvePolicyConflict(a: PolicyRecord, b: PolicyRecord): PolicyRecord {
  if (a.precedence === b.precedence) {
    throw new ReviewGateError(`Conflicting policies ${a.id} and ${b.id} share precedence ${a.precedence}; resolve explicitly`)
  }
  return a.precedence > b.precedence ? a : b
}

function requireDecision(decision: ReviewDecision): void {
  if (!decision.reviewer.trim()) throw new ReviewGateError('A review needs a named reviewer')
  if (!decision.rationale.trim()) throw new ReviewGateError('A review needs a rationale')
  if (!decision.at.trim()) throw new ReviewGateError('A review needs a timestamp')
}
