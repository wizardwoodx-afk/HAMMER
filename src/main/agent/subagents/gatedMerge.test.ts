import { describe, expect, it } from 'vitest'
import {
  deriveChangeRequestGates,
  evaluateChangeRequestMerge,
  evaluateGatedMerge,
  type ChangeRequestGateInput,
  type GateCheckResult
} from './gatedMerge'
import type { ChangeRequest } from '../../rook/types'

/** An approved CR as the Rook kernel actually returns one. */
const approvedCr: ChangeRequestGateInput = {
  id: 'cr_1',
  status: 'approved',
  targetBranch: 'main',
  changedFiles: ['src/main/ipc.ts']
}

function gate(gates: GateCheckResult[], name: string): GateCheckResult | undefined {
  return gates.find((g) => g.gate === name)
}

describe('deriveChangeRequestGates', () => {
  it('passes every gate for an approved CR with changed files and no check failures', () => {
    const gates = deriveChangeRequestGates(approvedCr)
    expect(gates.map((g) => g.gate)).toEqual(['status', 'reviewer_decision', 'changed_files'])
    expect(gates.every((g) => g.passed === true)).toBe(true)
    expect(evaluateChangeRequestMerge(approvedCr).approved).toBe(true)
  })

  it('accepts the kernel ChangeRequest record without casting', () => {
    const kernelRecord: ChangeRequest = {
      id: 'cr_kernel',
      title: 'Upgrade Vite config build target',
      description: 'Switch esbuild target to es2022',
      targetBranch: 'main',
      changedFiles: ['vite.config.ts'],
      diffSummary: '+ target: es2022',
      riskAssessment: 'low',
      status: 'approved',
      createdAt: 1,
      updatedAt: 2
    }
    expect(evaluateChangeRequestMerge(kernelRecord).approved).toBe(true)
  })

  it('refuses a draft, a pending (open) and an unrecognised status', () => {
    for (const status of ['draft', 'pending_review', 'open']) {
      const decision = evaluateChangeRequestMerge({ ...approvedCr, status })
      expect(decision.approved).toBe(false)
      expect(decision.reason).toContain('status')
    }
    expect(gate(deriveChangeRequestGates({ ...approvedCr, status: 'draft' }), 'status')?.passed).toBe(false)
    expect(gate(deriveChangeRequestGates({ ...approvedCr, status: 'pending_review' }), 'status')?.passed).toBe(false)
    // 'open' is the renderer's label, not a kernel status: it is unknown, not a pass.
    expect(gate(deriveChangeRequestGates({ ...approvedCr, status: 'open' }), 'status')?.passed).toBe('unknown')
  })

  it('refuses a CR with no status at all', () => {
    const decision = evaluateChangeRequestMerge({ ...approvedCr, status: undefined })
    expect(decision.approved).toBe(false)
    expect(decision.unknownGates).toContain('status')
  })

  it('refuses a rejected CR', () => {
    const decision = evaluateChangeRequestMerge({ ...approvedCr, status: 'rejected' })
    expect(decision.approved).toBe(false)
    expect(decision.failedGates).toContain('status')
    expect(decision.failedGates).toContain('reviewer_decision')
  })

  it('refuses an already applied CR instead of applying it twice', () => {
    const decision = evaluateChangeRequestMerge({ ...approvedCr, status: 'applied' })
    expect(decision.approved).toBe(false)
    expect(decision.reason).toContain('duplicate')
  })

  it('refuses a CR with no reviewer decision', () => {
    for (const cr of [
      { ...approvedCr, status: 'pending_review' },
      { ...approvedCr, status: 'pending_review', reviewerId: '' },
      { ...approvedCr, status: 'pending_review', reviewDecision: 'pending' },
      { ...approvedCr, status: 'pending_review', reviewDecision: 42 }
    ]) {
      const decision = evaluateChangeRequestMerge(cr)
      expect(decision.approved).toBe(false)
      expect(decision.unknownGates).toContain('reviewer_decision')
    }
  })

  it('refuses an approved CR whose recorded review decision is rejected', () => {
    const decision = evaluateChangeRequestMerge({ ...approvedCr, reviewDecision: 'rejected' })
    expect(decision.approved).toBe(false)
    expect(decision.failedGates).toContain('reviewer_decision')
  })

  it('refuses a CR with an empty changed-files list', () => {
    const decision = evaluateChangeRequestMerge({ ...approvedCr, changedFiles: [] })
    expect(decision.approved).toBe(false)
    expect(decision.failedGates).toContain('changed_files')
    expect(decision.failedGates).toContain('changedFiles')
  })

  it('refuses a CR carrying a failed check', () => {
    const decision = evaluateChangeRequestMerge({
      ...approvedCr,
      checks: [
        { name: 'typecheck', status: 'pass' },
        { name: 'tests', status: 'fail', detail: '1 test failed' }
      ]
    })
    expect(decision.approved).toBe(false)
    expect(decision.failedGates).toContain('check:tests')
    expect(decision.reason).toContain('1 test failed')
  })

  it('approves a CR whose carried checks all pass', () => {
    const decision = evaluateChangeRequestMerge({
      ...approvedCr,
      checks: [
        { name: 'typecheck', status: 'pass' },
        { name: 'tests', ok: true },
        { name: 'lint', passed: true }
      ]
    })
    expect(decision.approved).toBe(true)
  })

  it('never silently passes unknown gate data', () => {
    const cases: Array<{ cr: ChangeRequestGateInput; blockedGate: string }> = [
      // a check still running is not a pass
      { cr: { ...approvedCr, checks: [{ name: 'tests', status: 'running' }] }, blockedGate: 'check:tests' },
      // a check with no result at all is not a pass
      { cr: { ...approvedCr, checks: [{ name: 'lint' }] }, blockedGate: 'check:lint' },
      // malformed check entries are not a pass
      { cr: { ...approvedCr, checks: ['green'] }, blockedGate: 'check:1' },
      // check results that are not a list are not a pass
      { cr: { ...approvedCr, checks: { tests: true } }, blockedGate: 'checks' },
      // no changed-files list is not an empty (or passing) merge
      { cr: { ...approvedCr, changedFiles: undefined }, blockedGate: 'changed_files' },
      // a list with junk entries is not trusted
      { cr: { ...approvedCr, changedFiles: ['a.ts', 7] }, blockedGate: 'changed_files' }
    ]
    for (const { cr, blockedGate } of cases) {
      const gates = deriveChangeRequestGates(cr)
      expect(gate(gates, blockedGate)?.passed).toBe('unknown')
      expect(gates.some((g) => g.passed === true && g.gate === blockedGate)).toBe(false)
      expect(evaluateChangeRequestMerge(cr).approved).toBe(false)
    }
  })
})

describe('evaluateGatedMerge', () => {
  it('blocks merge when any required gate fails', () => {
    const res = evaluateGatedMerge({
      agentId: 'coder-1',
      branchOrSlice: 'feat/auth',
      filesChanged: ['a.ts'],
      gates: [
        { gate: 'typecheck', passed: true },
        { gate: 'tests', passed: false, detail: '1 failed' }
      ]
    })
    expect(res.approved).toBe(false)
    expect(res.failedGates).toEqual(['tests'])
    expect(res.unknownGates).toEqual([])
  })

  it('blocks an unknown required gate but not an unknown optional one', () => {
    const required = evaluateGatedMerge({
      agentId: 'coder-1',
      branchOrSlice: 'feat/auth',
      filesChanged: ['a.ts'],
      gates: [{ gate: 'coverage', passed: 'unknown', detail: 'no coverage report' }]
    })
    expect(required.approved).toBe(false)
    expect(required.unknownGates).toEqual(['coverage'])

    const optional = evaluateGatedMerge({
      agentId: 'coder-1',
      branchOrSlice: 'feat/auth',
      filesChanged: ['a.ts'],
      gates: [{ gate: 'coverage', passed: 'unknown', required: false }]
    })
    expect(optional.approved).toBe(true)
  })

  it('blocks a merge with no changed files even when every gate passes', () => {
    const res = evaluateGatedMerge({
      agentId: 'coder-1',
      branchOrSlice: 'feat/auth',
      filesChanged: [],
      gates: [{ gate: 'typecheck', passed: true }]
    })
    expect(res.approved).toBe(false)
    expect(res.failedGates).toContain('changedFiles')
  })
})
