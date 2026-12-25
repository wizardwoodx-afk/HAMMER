import { describe, expect, it } from 'vitest'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { GovernanceGate } from './gate'
import { IdentityRegistry } from './identity'
import { KillSwitch } from './kill'
import { TrustEngine } from './trust'
import { AskGrantAuthority } from './askGrant'
import { ALL_CAPABILITIES, type GovernanceRequest } from './types'

const KEY = Buffer.alloc(32, 11)

function setup(options: { withAuthority?: boolean } = {}) {
  const identities = new IdentityRegistry()
  identities.registerPrincipal({
    id: 'local-user',
    kind: 'user',
    displayName: 'The local owner',
    createdAt: '2026-01-01T00:00:00.000Z'
  })
  identities.registerAgent({
    agentId: 'Captain',
    principalId: 'local-user',
    displayName: 'Captain',
    scopes: [...ALL_CAPABILITIES]
  })
  const gate = new GovernanceGate({
    identities,
    trust: new TrustEngine(),
    kill: new KillSwitch(),
    askGrants: options.withAuthority === false ? undefined : new AskGrantAuthority({ key: KEY }),
    allowUnprovenKillRelease: true
  })
  return gate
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
    tool: 'run_command',
    args: { command: 'npm test' },
    sideEffect: 'execute',
    risk: 'medium',
    approval: 'always',
    permissionMode: 'auto',
    ...overrides
  }
}

describe('ask grants at the gate', () => {
  it('settles a steered action once, for exactly the approved call', () => {
    const gate = setup()
    const approved = request()
    expect(gate.govern(approved).rule).toBe('nomos-shell-requires-human')

    const grant = gate.mintAskGrant(approved)
    const retried = gate.govern({ ...approved, askGrant: grant })
    expect(retried.decision).toBe('allow')
    expect(retried.rule).toBe('nomos-ask-grant')

    /* One approval, one retry: the proof is spent. */
    const again = gate.govern({ ...approved, askGrant: grant })
    expect(again.decision).toBe('steer')
    expect(again.rule).toBe('nomos-shell-requires-human')
  })

  it('does not carry an approval to a different command, tool or args', () => {
    const gate = setup()
    const approved = request()
    const grant = gate.mintAskGrant(approved)
    for (const other of [
      request({ args: { command: 'rm -rf /' } }),
      request({ tool: 'delete_path', args: { command: 'npm test' }, sideEffect: 'write' })
    ]) {
      const decision = gate.govern({ ...other, askGrant: grant })
      expect(decision.decision).toBe('steer')
    }
  })

  it('never lifts a deny: a valid grant leaves hard refusals alone', () => {
    const gate = setup()
    const protectedWrite = request({
      tool: 'write_file',
      args: { path: join(homedir(), '.ssh', 'authorized_keys'), content: 'x' },
      sideEffect: 'write',
      risk: 'medium',
      approval: 'policy',
      permissionMode: 'skip'
    })
    const grant = gate.mintAskGrant(protectedWrite)
    const decision = gate.govern({ ...protectedWrite, askGrant: grant })
    expect(decision.decision).toBe('deny')
    expect(decision.rule).toBe('nomos-sensitive-location')
  })

  it('never lifts the kill switch', () => {
    const gate = setup()
    const approved = request()
    const grant = gate.mintAskGrant(approved)
    gate.engageKill('incident', 'local-user')
    const decision = gate.govern({ ...approved, askGrant: grant })
    expect(decision.decision).toBe('deny')
    expect(decision.rule).toBe('nomos-kill-switch')
  })

  it("does not waive a tool's own always-approval contract", () => {
    const gate = setup()
    const always = request({
      tool: 'approval_probe',
      args: {},
      sideEffect: 'read',
      risk: 'low',
      approval: 'always',
      permissionMode: 'skip'
    })
    expect(gate.govern(always).rule).toBe('nomos-tool-requires-approval')
    const grant = gate.mintAskGrant(always)
    const decision = gate.govern({ ...always, askGrant: grant })
    expect(decision.decision).toBe('steer')
    expect(decision.rule).toBe('nomos-tool-requires-approval')
  })

  it('ignores a grant when no authority is configured, and refuses to mint one', () => {
    const gate = setup({ withAuthority: false })
    const approved = request()
    expect(() => gate.mintAskGrant(approved)).toThrow(/no ask-grant authority/)
    const decision = gate.govern({ ...approved, askGrant: 'grant-1-AAAA' })
    expect(decision.decision).toBe('steer')
  })

  it('ignores a forged grant', () => {
    const gate = setup()
    const approved = request()
    const forged = `${gate.mintAskGrant(approved).slice(0, -4)}AAAA`
    const decision = gate.govern({ ...approved, askGrant: forged })
    expect(decision.decision).toBe('steer')
    expect(decision.rule).toBe('nomos-shell-requires-human')
  })
})
