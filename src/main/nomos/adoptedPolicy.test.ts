import { afterEach, describe, expect, it } from 'vitest'
import { GovernanceGate } from './gate'
import { IdentityRegistry } from './identity'
import { KillSwitch } from './kill'
import { TrustEngine } from './trust'
import { ALL_CAPABILITIES, type GovernanceDecision, type GovernanceRequest } from './types'
import { setAdoptedPolicySource, type AdoptedPolicy } from './policy'

afterEach(() => {
  setAdoptedPolicySource(null)
})

function setup(): GovernanceGate {
  const identities = new IdentityRegistry()
  identities.registerPrincipal({
    id: 'local-user',
    kind: 'user',
    displayName: 'The local owner',
    createdAt: '2026-10-24T00:00:00.000Z'
  })
  identities.registerAgent({
    agentId: 'Captain',
    principalId: 'local-user',
    displayName: 'Captain',
    scopes: [...ALL_CAPABILITIES]
  })
  return new GovernanceGate({
    identities,
    trust: new TrustEngine(),
    kill: new KillSwitch(),
    allowUnprovenKillRelease: true
  })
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

function policy(overrides: Partial<AdoptedPolicy> = {}): AdoptedPolicy {
  return {
    id: 'pol-test',
    scope: 'global',
    rule: 'prohibited',
    statement: 'Never do the forbidden thing.',
    precedence: 50,
    principleIds: ['bp-test'],
    ...overrides
  }
}

function summarize(decision: GovernanceDecision): { decision: string; rule: string } {
  return { decision: decision.decision, rule: decision.rule }
}

describe('adopted policies in Nomos', () => {
  it('denies for a prohibited policy and names it', () => {
    setAdoptedPolicySource({ policies: () => [policy({ rule: 'prohibited' })] })
    const decision = setup().govern(request())
    expect(decision.decision).toBe('deny')
    expect(decision.rule).toBe('nomos-adopted-policy')
    expect(decision.reason).toContain('pol-test')
    expect(decision.reason).toContain('Never do the forbidden thing.')
  })

  it('denies for a safety policy', () => {
    setAdoptedPolicySource({ policies: () => [policy({ rule: 'safety' })] })
    expect(setup().govern(request()).decision).toBe('deny')
  })

  it('abstains for a behavioural policy: context, not a block', () => {
    setAdoptedPolicySource({ policies: () => [policy({ rule: 'behavioural' })] })
    const decision = setup().govern(request())
    expect(decision.decision).toBe('allow')
    expect(decision.rule).toBe('nomos-default-allow')
  })

  it('lets a behavioural policy deny only where its explicit clause matches', () => {
    setAdoptedPolicySource({
      policies: () => [policy({ rule: 'behavioural', deny: { tools: ['run_command'] } })]
    })
    const gate = setup()
    expect(gate.govern(request()).decision).toBe('allow')
    const denied = gate.govern(
      request({ tool: 'run_command', args: { command: 'npm test' }, sideEffect: 'execute', risk: 'high' })
    )
    expect(denied.decision).toBe('deny')
    expect(denied.rule).toBe('nomos-adopted-policy')
  })

  it('matches a deny clause by capability too', () => {
    setAdoptedPolicySource({
      policies: () => [policy({ rule: 'product', deny: { capabilities: ['fs.write'] } })]
    })
    const gate = setup()
    expect(gate.govern(request()).decision).toBe('allow')
    const denied = gate.govern(
      request({ tool: 'write_file', args: { path: 'notes.md' }, sideEffect: 'write', risk: 'medium' })
    )
    expect(denied.decision).toBe('deny')
  })

  it('keeps personal and work policies in their own vault', () => {
    const personal = policy({ id: 'pol-personal', scope: 'personal' })
    const work = policy({ id: 'pol-work', scope: 'work' })

    setAdoptedPolicySource({ policies: () => [personal, work], scope: 'work' })
    const inWork = setup().govern(request())
    expect(inWork.decision).toBe('deny')
    expect(inWork.reason).toContain('pol-work')
    expect(inWork.reason).not.toContain('pol-personal')

    setAdoptedPolicySource({ policies: () => [personal, work], scope: 'personal' })
    const inPersonal = setup().govern(request())
    expect(inPersonal.decision).toBe('deny')
    expect(inPersonal.reason).toContain('pol-personal')
    expect(inPersonal.reason).not.toContain('pol-work')
  })

  it('keeps a personal policy out of work mode even when it is the only one', () => {
    setAdoptedPolicySource({ policies: () => [policy({ scope: 'personal' })], scope: 'work' })
    expect(setup().govern(request()).decision).toBe('allow')
    setAdoptedPolicySource({ policies: () => [policy({ scope: 'work' })], scope: 'personal' })
    expect(setup().govern(request()).decision).toBe('allow')
  })

  it('applies a global policy in every vault', () => {
    for (const scope of ['personal', 'work'] as const) {
      setAdoptedPolicySource({ policies: () => [policy({ scope: 'global' })], scope })
      expect(setup().govern(request()).decision).toBe('deny')
    }
  })

  it('lets the higher precedence speak when several policies match', () => {
    setAdoptedPolicySource({
      policies: () => [
        policy({ id: 'pol-low', precedence: 20 }),
        policy({ id: 'pol-high', precedence: 80 })
      ]
    })
    const decision = setup().govern(request())
    expect(decision.decision).toBe('deny')
    expect(decision.reason).toContain('pol-high')
  })

  it('preserves exact prior verdicts when the registry is empty', () => {
    const cases: GovernanceRequest[] = [
      request(),
      request({ tool: 'run_command', args: { command: 'npm test' }, sideEffect: 'execute', risk: 'high', approval: 'always' }),
      request({ tool: 'web_fetch', args: { url: 'https://example.com' }, sideEffect: 'network', risk: 'medium', approval: 'policy' }),
      request({ tool: 'write_file', args: { path: 'notes.md' }, sideEffect: 'write', risk: 'medium', approval: 'policy', permissionMode: 'plan' })
    ]
    const before = cases.map((one) => summarize(setup().govern(one)))
    setAdoptedPolicySource({ policies: () => [] })
    const after = cases.map((one) => summarize(setup().govern(one)))
    expect(after).toEqual(before)
  })

  it('fails closed when the policy source is unavailable', () => {
    setAdoptedPolicySource({
      policies: () => {
        throw new Error('registry offline')
      }
    })
    const decision = setup().govern(request())
    expect(decision.decision).toBe('deny')
    expect(decision.rule).toBe('nomos-adopted-policy-unavailable')
    expect(decision.reason).toContain('registry offline')
  })

  it('fails closed when the policy source returns no list', () => {
    setAdoptedPolicySource({ policies: () => null as unknown as AdoptedPolicy[] })
    expect(setup().govern(request()).rule).toBe('nomos-adopted-policy-unavailable')
  })

  it('never weakens a standing hard rule', () => {
    setAdoptedPolicySource({ policies: () => [policy()] })
    const gate = setup()
    gate.engageKill('incident 42', 'local-user')
    expect(gate.govern(request()).rule).toBe('nomos-kill-switch')
    gate.releaseKill('local-user')

    const ghost = gate.govern(request({ ids: { ...request().ids, agentId: 'ghost' } }))
    expect(ghost.decision).toBe('deny')
    expect(ghost.rule).toBe('nomos-identity-unknown')
  })

  it('never turns an existing steer into an allow', () => {
    setAdoptedPolicySource({ policies: () => [policy({ rule: 'behavioural' })] })
    const decision = setup().govern(
      request({ tool: 'run_command', args: { command: 'npm test' }, sideEffect: 'execute', risk: 'medium', approval: 'always' })
    )
    expect(decision.decision).toBe('steer')
    expect(decision.rule).toBe('nomos-shell-requires-human')
  })
})
