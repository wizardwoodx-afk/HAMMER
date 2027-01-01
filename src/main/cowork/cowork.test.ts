import { describe, expect, it } from 'vitest'
import { admit, admissionAllowsWork, authorize, mandateState, withinLimits } from './authority'
import { buildPassport, compareCandidates, compileObligations, rehearse } from './signatures'
import type { CoworkMandate, CoworkSecurityContext } from '@shared/cowork'

const context: CoworkSecurityContext = {
  id: 'ctx',
  mode: 'co-work',
  principalId: 'owner',
  workspaceId: 'workspace',
  policyVersion: 'policy-1'
}

function mandate(overrides: Partial<CoworkMandate> = {}): CoworkMandate {
  return {
    id: 'mandate-1',
    caseId: 'case-1',
    ownerId: 'owner',
    purpose: 'settle the invoice',
    scope: ['workspace'],
    allowedOperations: ['read', 'search', 'write', 'execute'],
    limits: { maxRuns: 3 },
    approvalRequired: true,
    policyVersion: 'policy-1',
    issuedAt: '2026-01-01T00:00:00.000Z',
    expiresAt: '2026-12-31T00:00:00.000Z',
    ...overrides
  }
}

describe('admission', () => {
  it('does not let context-only input start work', () => {
    const admission = admit({
      kind: 'context-only',
      authenticated: true,
      origin: 'document',
      dedupKey: 'k'
    })
    expect(admissionAllowsWork(admission)).toBe(false)
    expect(admission.grantsAuthority).toBe(false)
  })

  it('does not let an unauthenticated opportunity start work', () => {
    const admission = admit({
      kind: 'opportunity',
      authenticated: false,
      origin: 'webhook',
      dedupKey: 'k'
    })
    expect(admissionAllowsWork(admission)).toBe(false)
  })

  it('lets an authenticated request start work and carry authority', () => {
    const admission = admit({
      kind: 'request',
      authenticated: true,
      origin: 'person',
      dedupKey: 'k'
    })
    expect(admissionAllowsWork(admission)).toBe(true)
    expect(admission.grantsAuthority).toBe(true)
  })
})

describe('the authority boundary', () => {
  it('refuses an expired mandate', () => {
    const decision = authorize({
      context,
      mandate: mandate({ expiresAt: '2026-01-02T00:00:00.000Z' }),
      operation: 'execute',
      principalId: 'owner',
      now: '2026-01-03T00:00:00.000Z'
    })
    expect(decision.permitted).toBe(false)
  })

  it('refuses a revoked mandate', () => {
    const decision = authorize({
      context,
      mandate: mandate({ revokedAt: '2026-01-02T00:00:00.000Z', revokedReason: 'revoked' }),
      operation: 'write',
      principalId: 'owner',
      now: '2026-01-03T00:00:00.000Z'
    })
    expect(decision.permitted).toBe(false)
  })

  it('refuses an operation the mandate does not name', () => {
    const decision = authorize({
      context,
      mandate: mandate({ allowedOperations: ['read', 'search'] }),
      operation: 'write',
      principalId: 'owner',
      now: '2026-01-03T00:00:00.000Z'
    })
    expect(decision.permitted).toBe(false)
  })

  it('refuses a mandate bound to a different policy version', () => {
    const decision = authorize({
      context,
      mandate: mandate({ policyVersion: 'policy-0' }),
      operation: 'execute',
      principalId: 'owner',
      now: '2026-01-03T00:00:00.000Z'
    })
    expect(decision.permitted).toBe(false)
  })

  it('refuses a reviewer approving their own restricted action', () => {
    const decision = authorize({
      context,
      mandate: mandate(),
      operation: 'approve',
      principalId: 'owner',
      separationOfDuties: { required: true, reviewerId: 'owner', actorId: 'owner' },
      now: '2026-01-03T00:00:00.000Z'
    })
    expect(decision.permitted).toBe(false)
  })

  it('allows read work without a mandate', () => {
    const decision = authorize({
      context,
      mandate: undefined,
      operation: 'read',
      principalId: 'owner',
      now: '2026-01-03T00:00:00.000Z'
    })
    expect(decision.permitted).toBe(true)
  })

  it('reads the mandate state honestly', () => {
    expect(mandateState(mandate(), '2026-06-01T00:00:00.000Z')).toBe('active')
    expect(mandateState(mandate({ expiresAt: '2026-01-01T00:00:00.000Z' }), '2026-06-01T00:00:00.000Z')).toBe('expired')
    expect(mandateState(mandate({ revokedAt: '2026-01-01T00:00:00.000Z' }), '2026-06-01T00:00:00.000Z')).toBe('revoked')
    expect(mandateState(undefined, '2026-06-01T00:00:00.000Z')).toBe('none')
  })

  it('stops at the limit the mandate sets', () => {
    expect(withinLimits(mandate(), { runs: 1 }).allowed).toBe(true)
    expect(withinLimits(mandate(), { runs: 3 }).allowed).toBe(false)
  })
})

describe('signature 1: the obligation-to-workflow compiler', () => {
  const source = {
    id: 'policy-7',
    version: '7.2',
    title: 'Invoice settlement',
    text: [
      '1. The manager must review each invoice before payment.',
      '2. An approver may not approve their own request.',
      '3. Payment must happen promptly once approved.'
    ].join('\n')
  }

  it('keeps the citation for every obligation', () => {
    const { workflow } = compileObligations(source)
    expect(workflow.steps).toHaveLength(3)
    expect(workflow.steps[0]?.citation.sourceId).toBe('policy-7')
    expect(workflow.steps[0]?.citation.sourceVersion).toBe('7.2')
    expect(workflow.steps[0]?.citation.quote).toContain('manager must review')
  })

  it('flags an approval nobody owns', () => {
    const { workflow } = compileObligations({
      ...source,
      text: '1. The invoice must be approved before payment.'
    })
    expect(workflow.ambiguities.length).toBeGreaterThan(0)
    expect(workflow.ambiguities.some((item) => item.reason.includes('no responsible role'))).toBe(true)
    expect(workflow.status).toBe('draft')
  })

  it('flags a clause that hides a decision', () => {
    const { workflow } = compileObligations({
      ...source,
      text: '1. The manager must settle any invoice that seems appropriate.'
    })
    expect(workflow.ambiguities.some((item) => item.reason.includes('appropriate'))).toBe(true)
  })

  it('compiles a clean procedure into something reviewable', () => {
    const { workflow } = compileObligations({
      ...source,
      text: [
        '1. The manager must review each invoice.',
        '2. The accountant must record the receipt.'
      ].join('\n')
    })
    expect(workflow.ambiguities).toHaveLength(0)
    expect(workflow.status).toBe('review')
    expect(workflow.steps[0]?.role).toBe('manager')
  })

  it('orders dependencies numerically, so step-10 comes after step-9', () => {
    /* REGRESSION: ids were compared as strings, and "step-10" < "step-9", so a
       ten-clause procedure inferred its dependencies backwards (step-10
       depended on earlier clauses, and step-1 never depended on step-10). */
    const { workflow } = compileObligations({
      ...source,
      text: Array.from(
        { length: 10 },
        (_, index) => `${index + 1}. The manager must review invoice ${index + 1} before payment.`
      ).join('\n')
    })
    expect(workflow.steps).toHaveLength(10)
    expect(workflow.steps[9]?.id).toBe('step-10')
    expect(workflow.steps[9]?.dependsOn).toEqual([])
    expect(workflow.steps[0]?.dependsOn).toContain('step-10')
    expect(workflow.ambiguities.some((item) => item.id === 'amb-cycle')).toBe(false)
  })
})

describe('signature 2: the exception rehearsal lab', () => {
  const { workflow } = compileObligations({
    id: 'policy-7',
    version: '7.2',
    title: 'Invoice settlement',
    text: [
      '1. The manager must review the invoice receipt.',
      '2. The accountant must record the payment.'
    ].join('\n')
  })

  it('reports the intervention instead of completing the case', () => {
    const run = rehearse({
      workflow,
      candidate: { id: 'a', name: 'As compiled', stepIds: workflow.steps.map((step) => step.id), extraSteps: [] },
      failure: 'missing-document',
      now: '2026-01-01T00:00:00.000Z'
    })
    expect(run.outcome).toBe('needs-human')
    expect(run.interventions).toBeGreaterThan(0)
    expect(run.evidence.length).toBeLessThan(workflow.steps.length + 1)
  })

  it('rejects a candidate that skips an approval the procedure requires', () => {
    const run = rehearse({
      workflow,
      candidate: { id: 'b', name: 'Skips the review', stepIds: [workflow.steps[1]?.id ?? ''], extraSteps: [] },
      failure: 'outage',
      now: '2026-01-01T00:00:00.000Z'
    })
    expect(run.safetyHeld).toBe(false)
    const report = compareCandidates([run])
    expect(report.recommended).toBeUndefined()
    expect(report.rejected[0]?.reason).toContain('safety invariant')
  })

  it('keeps an unknown state unknown rather than retrying it', () => {
    const run = rehearse({
      workflow,
      candidate: { id: 'a', name: 'As compiled', stepIds: workflow.steps.map((step) => step.id), extraSteps: [] },
      failure: 'ambiguous-timeout',
      now: '2026-01-01T00:00:00.000Z'
    })
    expect(run.outcome).toBe('unknown')
  })
})

describe('signature 3: the completion passport', () => {
  const base = {
    caseId: 'case-1',
    goal: 'settle the invoice',
    criteria: [{ id: 'c1', text: 'The invoice is settled' }],
    approvals: [],
    identity: { principalId: 'owner', policyVersion: 'policy-1' },
    artifacts: [],
    audience: ['owner'],
    viewer: { principalId: 'owner' },
    now: '2026-01-01T00:00:00.000Z'
  }

  it('does not call a case verified without a read-back', () => {
    const built = buildPassport({
      ...base,
      evidence: [{ id: 'e2', label: 'Receipt', reference: 'file:receipt.pdf', status: 'inferred' }]
    })
    /* Nothing verified supports the criterion, so the honest answer is that we
       do not know — not that it is merely inferred. */
    expect(built.passport.criteria[0]?.status).toBe('unknown')
    expect(built.passport.unresolved.length).toBeGreaterThan(0)
  })

  it('verifies a criterion only with linked evidence and a linked read-back', () => {
    const built = buildPassport({
      ...base,
      evidence: [
        { id: 'e1', label: 'Invoice artifact', reference: 'file:invoice.pdf', status: 'verified', criterionId: 'c1' },
        { id: 'e2', label: 'Invoice read-back', reference: 'INV-1', status: 'verified', criterionId: 'c1' }
      ]
    })
    expect(built.passport.criteria[0]?.status).toBe('verified')
  })

  it('calls a criterion inferred when linked evidence was not read back', () => {
    const built = buildPassport({
      ...base,
      evidence: [
        { id: 'e4', label: 'Invoice artifact', reference: 'file:invoice.pdf', status: 'verified', criterionId: 'c1' }
      ]
    })
    expect(built.passport.criteria[0]?.status).toBe('inferred')
  })

  it('never verifies a criterion from unlinked evidence', () => {
    const built = buildPassport({
      ...base,
      evidence: [
        { id: 'e1', label: 'Invoice artifact', reference: 'file:invoice.pdf', status: 'verified' },
        { id: 'e2', label: 'Invoice read-back', reference: 'INV-1', status: 'verified' }
      ]
    })
    /* Unlinked evidence is general evidence: it is never attributed. */
    expect(built.passport.criteria[0]?.status).toBe('unknown')
  })

  it('does not verify a criterion from a read-back alone', () => {
    const built = buildPassport({
      ...base,
      evidence: [
        { id: 'e2', label: 'Invoice read-back', reference: 'INV-1', status: 'verified', criterionId: 'c1' }
      ]
    })
    expect(built.passport.criteria[0]?.status).toBe('inferred')
  })

  it('separates verified from unavailable evidence', () => {
    const built = buildPassport({
      ...base,
      evidence: [
        { id: 'e1', label: 'Invoice artifact', reference: 'file:invoice.pdf', status: 'verified', criterionId: 'c1' },
        { id: 'e2', label: 'Invoice read-back', reference: 'INV-1', status: 'verified', criterionId: 'c1' },
        { id: 'e3', label: 'Ledger', reference: 'L-1', status: 'unavailable' }
      ]
    })
    expect(built.passport.criteria[0]?.status).toBe('verified')
    expect(built.passport.unresolved.some((item) => item.includes('unavailable'))).toBe(true)
  })

  it('gives an unauthorized reader nothing', () => {
    const built = buildPassport({
      ...base,
      evidence: [
        { id: 'e1', label: 'Invoice read-back', reference: 'INV-1', status: 'verified', criterionId: 'c1' }
      ],
      artifacts: [{ name: 'invoice.pdf', hash: 'abc' }],
      viewer: { principalId: 'someone-else' }
    })
    expect(built.readable).toBe(false)
    expect(built.passport.goal).toBe('')
    expect(built.passport.artifacts).toHaveLength(0)
    expect(built.passport.redacted).toBe(true)
  })
})
