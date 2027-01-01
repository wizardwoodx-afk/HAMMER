import { describe, expect, it } from 'vitest'
import { GovernanceGate } from './gate'
import { IdentityRegistry } from './identity'
import { KillSwitch } from './kill'
import { TrustEngine } from './trust'
import { ALL_CAPABILITIES, type GovernanceRequest } from './types'
import {
  DEFAULT_RULES,
  evaluatePolicy,
  modePermissionRule,
  type ModeGovernedRequest
} from './policy'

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

/** A request that may also carry the mode-permission fields (origin and an
 *  explicit action class). Returned as a variable so the extra fields are
 *  structurally attached instead of tripping excess-property checks. */
function modeRequest(overrides: Partial<ModeGovernedRequest> = {}): ModeGovernedRequest {
  return { ...request(), ...overrides }
}

describe('mode-permission invariants in Nomos', () => {
  it('refuses permission-configuration edits in plan mode', () => {
    const gate = setup()

    /* The class named explicitly by a caller that knows it edits the
     * permission configuration. */
    const explicit = gate.govern(
      modeRequest({
        tool: 'permissions.update',
        args: {},
        sideEffect: 'write',
        risk: 'medium',
        approval: 'policy',
        permissionMode: 'plan',
        actionKind: 'config_permission'
      })
    )
    expect(explicit.decision).toBe('deny')
    expect(explicit.rule).toBe('nomos-mode-permission-invariant')

    /* The real tool that switches the permission regime: setting it is the
     * edit, and its declared `none` side effect is exactly why Plan mode's own
     * rule used to let it through. */
    const regime = gate.govern(
      modeRequest({
        tool: 'rook_permission_mode',
        args: { mode: 'build' },
        sideEffect: 'none',
        risk: 'low',
        approval: 'never',
        permissionMode: 'plan'
      })
    )
    expect(regime.decision).toBe('deny')
    expect(regime.rule).toBe('nomos-mode-permission-invariant')
  })

  it('keeps the regime QUERY a read', () => {
    const gate = setup()
    const query = gate.govern(
      modeRequest({
        tool: 'rook_permission_mode',
        args: {},
        sideEffect: 'none',
        risk: 'low',
        approval: 'never',
        permissionMode: 'plan'
      })
    )
    expect(query.decision).toBe('allow')
  })

  it('is part of the default rule set, so Full access cannot edit permission config', () => {
    expect(DEFAULT_RULES).toContain(modePermissionRule)
    /* After the standing hard rules (the simulator splits DEFAULT_RULES at 4). */
    expect(DEFAULT_RULES.indexOf(modePermissionRule)).toBeGreaterThanOrEqual(4)

    const gate = setup()
    const decision = gate.govern(
      modeRequest({
        tool: 'rook_permission_mode',
        args: { mode: 'build' },
        sideEffect: 'none',
        risk: 'low',
        approval: 'never',
        permissionMode: 'skip'
      })
    )
    expect(decision.decision).toBe('deny')
    expect(decision.rule).toBe('nomos-mode-permission-invariant')
  })

  it('denies a mutation carrying untrusted provenance', () => {
    const gate = setup()
    for (const mutation of [
      {
        tool: 'write_file',
        args: { path: 'notes.md' },
        sideEffect: 'write' as const,
        risk: 'medium' as const,
        approval: 'policy' as const
      },
      {
        tool: 'run_command',
        args: { command: 'npm test' },
        sideEffect: 'execute' as const,
        risk: 'high' as const,
        approval: 'policy' as const
      },
      {
        tool: 'web_fetch',
        args: { url: 'https://example.com' },
        sideEffect: 'network' as const,
        risk: 'low' as const,
        approval: 'policy' as const
      }
    ]) {
      const decision = gate.govern(modeRequest({ ...mutation, provenance: 'untrusted' }))
      expect(decision.decision).toBe('deny')
      expect(decision.rule).toBe('nomos-mode-permission-invariant')
    }

    /* The app's taint vocabulary is understood too. */
    const tainted = gate.govern(
      modeRequest({
        tool: 'write_file',
        args: { path: 'notes.md' },
        sideEffect: 'write',
        risk: 'medium',
        approval: 'policy',
        provenance: 'UNTRUSTED_WEB'
      })
    )
    expect(tainted.decision).toBe('deny')
    expect(tainted.rule).toBe('nomos-mode-permission-invariant')

    /* An origin label nobody recognizes is untrusted, not trusted. */
    const unknown = gate.govern(
      modeRequest({
        tool: 'write_file',
        args: { path: 'notes.md' },
        sideEffect: 'write',
        risk: 'medium',
        approval: 'policy',
        provenance: 'somewhere-else'
      })
    )
    expect(unknown.decision).toBe('deny')
  })

  it('leaves reads from untrusted content alone', () => {
    const gate = setup()
    const read = gate.govern(
      modeRequest({
        tool: 'read_file',
        args: { path: 'notes.md' },
        sideEffect: 'read',
        provenance: 'untrusted'
      })
    )
    expect(read.decision).toBe('allow')
  })

  it('does not change the decision for untagged actions', () => {
    const gate = setup()
    const cases: Array<{
      overrides: Partial<GovernanceRequest>
      decision: 'allow' | 'steer' | 'deny'
      rule: string
    }> = [
      { overrides: {}, decision: 'allow', rule: 'nomos-default-allow' },
      {
        overrides: {
          tool: 'write_file',
          args: { path: 'notes.md' },
          sideEffect: 'write',
          risk: 'medium',
          approval: 'policy',
          permissionMode: 'auto'
        },
        decision: 'allow',
        rule: 'nomos-capability-allowed'
      },
      {
        overrides: {
          tool: 'write_file',
          args: { path: 'notes.md' },
          sideEffect: 'write',
          risk: 'medium',
          approval: 'policy',
          permissionMode: 'plan'
        },
        decision: 'deny',
        rule: 'nomos-plan-mode-is-read-only'
      },
      {
        overrides: {
          tool: 'write_file',
          args: { path: 'notes.md' },
          sideEffect: 'write',
          risk: 'medium',
          approval: 'policy',
          permissionMode: 'manual'
        },
        decision: 'steer',
        rule: 'nomos-manual-mode-asks'
      },
      {
        overrides: {
          tool: 'run_command',
          args: { command: 'npm test' },
          sideEffect: 'execute',
          risk: 'high',
          approval: 'policy',
          permissionMode: 'skip'
        },
        decision: 'steer',
        rule: 'nomos-shell-requires-human'
      }
    ]

    for (const probe of cases) {
      const decision = gate.govern(request(probe.overrides))
      expect(decision.decision).toBe(probe.decision)
      expect(decision.rule).toBe(probe.rule)
    }
  })

  it('fails closed when the mode-permission rule cannot be evaluated', () => {
    const broken = request()
    Object.defineProperty(broken, 'tool', {
      get() {
        throw new Error('policy engine down')
      }
    })
    const verdict = evaluatePolicy(
      {
        request: broken,
        context: { identity: null, trust: new TrustEngine().view('Captain'), killEngaged: false }
      },
      [modePermissionRule]
    )
    expect(verdict.decision).toBe('deny')
    expect(verdict.rule).toBe('nomos-policy-engine-unavailable')
  })
})
