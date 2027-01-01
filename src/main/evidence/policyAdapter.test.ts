import { describe, expect, it } from 'vitest'
import type { GovernanceRequest } from '../nomos/types'
import type { PolicyEvaluation } from '../nomos/policy'
import type { PolicyRecord } from './types'
import {
  PolicyAdoptionError,
  loadPolicyRules,
  policyToNomosRule,
  type AdoptedPolicy
} from './policyAdapter'

const AT = '2026-12-23T10:00:00Z'

function record(overrides: Partial<PolicyRecord> = {}): PolicyRecord {
  const base: PolicyRecord = {
    kind: 'policy',
    id: 'pol-base',
    version: 1,
    scope: 'global',
    rule: 'behavioural',
    statement: 'State uncertainty plainly.',
    precedence: 50,
    principleIds: [],
    reviewStatus: 'approved',
    history: [],
    createdAt: AT
  }
  return { ...base, ...overrides }
}

function errorCode(run: () => unknown): string {
  try {
    run()
  } catch (error) {
    return error instanceof PolicyAdoptionError ? error.code : 'not-typed'
  }
  return 'no-error'
}

function request(overrides: Partial<GovernanceRequest> = {}): GovernanceRequest {
  return {
    ids: {
      runId: 'run_1',
      taskId: 'task_1',
      actionId: 'act_1',
      agentId: 'Captain',
      principalId: 'local-user'
    },
    tool: 'read_file',
    args: { path: 'notes.md' },
    sideEffect: 'read',
    risk: 'low',
    approval: 'never',
    permissionMode: 'auto',
    ...overrides
  }
}

function evaluation(overrides: Partial<GovernanceRequest> = {}): PolicyEvaluation {
  return {
    request: request(overrides),
    context: {
      identity: null,
      trust: { agentId: 'Captain', score: 0.5, band: 'guarded' },
      killEngaged: false
    }
  }
}

describe('loadPolicyRules', () => {
  it('adopts approved records and maps scope, rule and numeric precedence', () => {
    const adopted = loadPolicyRules([
      record({ id: 'pol-global', scope: 'global', rule: 'behavioural', precedence: 40 }),
      record({ id: 'pol-work', scope: 'work', rule: 'safety', precedence: 70, principleIds: ['bp-one'] })
    ])
    expect(adopted.map((policy) => policy.id)).toEqual(['pol-work', 'pol-global'])
    expect(adopted[0]).toMatchObject({ scope: 'work', rule: 'safety', precedence: 70, principleIds: ['bp-one'] })
    expect(adopted[1]).toMatchObject({ scope: 'global', rule: 'behavioural', precedence: 40 })
  })

  it('ignores unapproved records, including a bare prohibited candidate', () => {
    const adopted = loadPolicyRules([
      record({ id: 'pol-approved', precedence: 60 }),
      record({ id: 'pol-candidate', reviewStatus: 'candidate', rule: 'prohibited', precedence: 60 }),
      record({ id: 'pol-retired', reviewStatus: 'retired', precedence: 60 })
    ])
    expect(adopted.map((policy) => policy.id)).toEqual(['pol-approved'])
  })

  it('refuses a prohibited policy with no principle link', () => {
    expect(errorCode(() => loadPolicyRules([record({ id: 'pol-bare', rule: 'prohibited' })]))).toBe(
      'prohibited-without-principle'
    )
    const linked = loadPolicyRules([
      record({ id: 'pol-linked', rule: 'prohibited', principleIds: ['bp-one'] })
    ])
    expect(linked).toHaveLength(1)
  })

  it('refuses equal precedence when both policies can apply', () => {
    expect(
      errorCode(() =>
        loadPolicyRules([
          record({ id: 'pol-a', precedence: 50 }),
          record({ id: 'pol-b', precedence: 50, scope: 'personal' })
        ])
      )
    ).toBe('equal-precedence')
    /* A global policy applies in every vault, so it ties with both. */
    expect(
      errorCode(() =>
        loadPolicyRules([
          record({ id: 'pol-p', precedence: 50, scope: 'personal' }),
          record({ id: 'pol-w', precedence: 50, scope: 'work' })
        ])
      )
    ).toBe('no-error')
    const separated = loadPolicyRules([
      record({ id: 'pol-p', precedence: 50, scope: 'personal' }),
      record({ id: 'pol-w', precedence: 50, scope: 'work' })
    ])
    expect(separated).toHaveLength(2)
  })

  it('parses explicit deny clauses out of the statement', () => {
    const [adopted] = loadPolicyRules([
      record({
        id: 'pol-deny',
        statement:
          'Never run shell commands [deny-tool=run_command, run_shell] or touch that capability [deny-capability=shell.exec]'
      })
    ])
    expect(adopted.deny).toEqual({
      tools: ['run_command', 'run_shell'],
      capabilities: ['shell.exec']
    })
  })

  it('leaves a policy without a deny clause context-only', () => {
    const [adopted] = loadPolicyRules([record({ statement: 'Prefer plain words.' })])
    expect(adopted.deny).toBeUndefined()
  })

  it('refuses a malformed or unknown deny clause', () => {
    expect(errorCode(() => loadPolicyRules([record({ statement: 'x [deny-tool=]' })]))).toBe(
      'deny-clause-malformed'
    )
    expect(errorCode(() => loadPolicyRules([record({ statement: 'x [deny-capability=fs.everything]' })]))).toBe(
      'deny-capability-unknown'
    )
  })
})

describe('policyToNomosRule', () => {
  const adopted = (overrides: Partial<AdoptedPolicy> = {}): AdoptedPolicy => ({
    id: 'pol-x',
    scope: 'global',
    rule: 'prohibited',
    statement: 'Never do the forbidden thing.',
    precedence: 50,
    principleIds: ['bp-one'],
    ...overrides
  })

  it('denies for a prohibited policy', () => {
    const verdict = policyToNomosRule(adopted())(evaluation())
    expect(verdict?.decision).toBe('deny')
    expect(verdict?.rule).toBe('nomos-adopted-policy')
    expect(verdict?.reason).toContain('pol-x')
  })

  it('denies for a safety policy', () => {
    expect(policyToNomosRule(adopted({ rule: 'safety' }))(evaluation())?.decision).toBe('deny')
  })

  it('abstains for a behavioural policy with no deny clause', () => {
    expect(policyToNomosRule(adopted({ rule: 'behavioural' }))(evaluation())).toBeNull()
  })

  it('lets a behavioural policy deny only where its explicit clause matches', () => {
    const rule = policyToNomosRule(
      adopted({ rule: 'behavioural', deny: { tools: ['run_command'] } })
    )
    expect(rule(evaluation({ tool: 'read_file' }))).toBeNull()
    expect(rule(evaluation({ tool: 'run_command', sideEffect: 'execute', risk: 'high' }))?.decision).toBe(
      'deny'
    )
  })
})
