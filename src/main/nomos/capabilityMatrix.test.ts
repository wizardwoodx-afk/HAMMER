/**
 * The capability matrix underneath the autonomy modes.
 *
 * One test per promise the matrix makes: a block is never lifted by a mode, a
 * mode's allow settles the routine ask, and the hard guards (workspace, ruin,
 * protected paths, trust) still decide first.
 */
import { describe, expect, it } from 'vitest'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { DEFAULT_GOVERNANCE_SETTINGS, type GovernanceSettings } from '@shared/governance'
import { GovernanceGate } from './gate'
import { IdentityRegistry } from './identity'
import { KillSwitch } from './kill'
import { TrustEngine } from './trust'
import { ALL_CAPABILITIES, type GovernanceRequest } from './types'

function setup(): { gate: GovernanceGate; trust: TrustEngine } {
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
  const trust = new TrustEngine()
  return { gate: new GovernanceGate({ identities, trust, kill: new KillSwitch() }), trust }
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

function governance(
  overrides: Partial<GovernanceSettings> = {}
): GovernanceSettings {
  return { ...DEFAULT_GOVERNANCE_SETTINGS, ...overrides }
}

const workspace = join(homedir(), 'projects', 'demo')

describe('the capability matrix', () => {
  it('blocks a capability in every mode - a mode never lifts a block', () => {
    const { gate } = setup()
    for (const mode of ['manual', 'auto', 'skip'] as const) {
      const decision = gate.govern(
        request({
          tool: 'web_fetch',
          args: { url: 'https://example.com' },
          sideEffect: 'network',
          risk: 'medium',
          approval: 'policy',
          permissionMode: mode,
          governanceSettings: governance({ capabilityOverrides: { internet: 'block' } })
        })
      )
      expect(decision.decision).toBe('deny')
      expect(decision.rule).toBe('nomos-capability-blocked')
    }
  })

  it('never lets full autonomy run a blocked capability, even on a read', () => {
    const { gate } = setup()
    const decision = gate.govern(
      request({
        tool: 'read_file',
        permissionMode: 'skip',
        governanceSettings: governance({ capabilityOverrides: { 'read-files': 'block' } })
      })
    )
    expect(decision.decision).toBe('deny')
    expect(decision.rule).toBe('nomos-capability-blocked')
  })

  it('still asks a person for an in-workspace command in full autonomy (Rule 8)', () => {
    /* The capability rule must NOT settle shell.exec as `allow`: a shell
     * command is approved one at a time in every mode, Full access
     * included (Rule 8's stated invariant, also pinned in nomos.test.ts).
     * The capability allow used to short-circuit that rule entirely. The
     * more specific ruin/outside-workspace steers below still speak first. */
    const { gate } = setup()
    const decision = gate.govern(
      request({
        tool: 'run_command',
        args: { command: 'npm test', cwd: join(workspace, 'packages', 'app') },
        sideEffect: 'execute',
        risk: 'medium',
        approval: 'policy',
        permissionMode: 'skip',
        workspaceRoots: [workspace]
      })
    )
    expect(decision.decision).toBe('steer')
    expect(decision.rule).toBe('nomos-shell-requires-human')
  })

  it('still asks for a command outside the granted workspace', () => {
    const { gate } = setup()
    const decision = gate.govern(
      request({
        tool: 'run_command',
        args: { command: 'npm test', cwd: join(homedir(), 'somewhere-else') },
        sideEffect: 'execute',
        risk: 'medium',
        approval: 'policy',
        permissionMode: 'skip',
        workspaceRoots: [workspace]
      })
    )
    expect(decision.decision).toBe('steer')
    expect(decision.rule).toBe('nomos-terminal-outside-workspace')
  })

  it('keeps a ruin guard: a disk-destroying command is a person’s call, whatever the mode', () => {
    const { gate } = setup()
    for (const mode of ['auto', 'skip'] as const) {
      const decision = gate.govern(
        request({
          tool: 'run_command',
          args: { command: 'format C:', cwd: join(workspace) },
          sideEffect: 'execute',
          risk: 'medium',
          approval: 'policy',
          permissionMode: mode,
          workspaceRoots: [workspace]
        })
      )
      expect(decision.decision).toBe('steer')
      expect(decision.rule).toBe('nomos-ruin-guard')
    }
  })

  it('blocks payments in every mode, full autonomy included', () => {
    const { gate } = setup()
    const decision = gate.govern(
      request({
        tool: 'stripe_charge',
        sideEffect: 'network',
        risk: 'high',
        approval: 'policy',
        permissionMode: 'skip'
      })
    )
    expect(decision.decision).toBe('deny')
    expect(decision.rule).toBe('nomos-capability-blocked')
  })

  it('asks before deleting in auto mode', () => {
    const { gate } = setup()
    const decision = gate.govern(
      request({
        tool: 'delete_path',
        args: { path: join(workspace, 'old.txt') },
        sideEffect: 'write',
        risk: 'medium',
        approval: 'policy',
        permissionMode: 'auto',
        workspaceRoots: [workspace]
      })
    )
    expect(decision.decision).toBe('steer')
    expect(decision.rule).toBe('nomos-capability-asks')
  })

  it('still asks a person before deleting in full autonomy (Rule 6)', () => {
    /* Delete is in the irreversible class: asked in every mode, Full
     * access included. The capability `allow` settling first was the
     * short-circuit — Rule 6 must speak. */
    const { gate } = setup()
    const decision = gate.govern(
      request({
        tool: 'delete_path',
        args: { path: join(workspace, 'old.txt') },
        sideEffect: 'write',
        risk: 'medium',
        approval: 'policy',
        permissionMode: 'skip',
        workspaceRoots: [workspace]
      })
    )
    expect(decision.decision).toBe('steer')
    expect(decision.rule).toBe('nomos-irreversible-action')
  })

  it('still refuses a delete into a protected location in full autonomy', () => {
    const { gate } = setup()
    const decision = gate.govern(
      request({
        tool: 'delete_path',
        args: { path: join(homedir(), '.ssh', 'id_rsa') },
        sideEffect: 'write',
        risk: 'medium',
        approval: 'policy',
        permissionMode: 'skip'
      })
    )
    expect(decision.decision).toBe('deny')
    expect(decision.rule).toBe('nomos-sensitive-location')
  })

  it('honours a manual-mode override to allow a capability', () => {
    const { gate } = setup()
    const decision = gate.govern(
      request({
        tool: 'write_file',
        args: { path: join(workspace, 'notes.md'), content: 'x' },
        sideEffect: 'write',
        risk: 'medium',
        approval: 'policy',
        permissionMode: 'manual',
        workspaceRoots: [workspace],
        governanceSettings: governance({ capabilityOverrides: { 'edit-files': 'allow' } })
      })
    )
    expect(decision.decision).toBe('allow')
    expect(decision.rule).toBe('nomos-capability-allowed')
  })

  it('still asks a low-trust agent in full autonomy', () => {
    const { gate, trust } = setup()
    for (let i = 0; i < 10; i += 1) trust.recordFailure('Captain')
    const decision = gate.govern(
      request({
        tool: 'write_file',
        args: { path: join(workspace, 'notes.md'), content: 'x' },
        sideEffect: 'write',
        risk: 'medium',
        approval: 'policy',
        permissionMode: 'skip',
        workspaceRoots: [workspace]
      })
    )
    expect(decision.decision).toBe('steer')
    expect(decision.rule).toBe('nomos-policy-approval')
  })
})
