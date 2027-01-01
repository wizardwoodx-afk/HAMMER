/**
 * Policy Gateway contract: first-match ordering, tool-name globs, structured
 * argument conditions, blocked-pattern veto, approval routing, safe deny
 * default, fail-closed evaluator errors, per-run call budgets, and the
 * deterministic decision BOM hash.
 */
import { describe, expect, it } from 'vitest'
import {
  PolicyGateway,
  PolicyGatewayError,
  containsBlockedPattern,
  toolNameMatches,
  type PolicyRule
} from './policyGateway'

const allowFileReads: PolicyRule = {
  id: 'allow-file-reads',
  name: 'Allow file reads',
  effect: 'allow',
  tools: ['file_read']
}

describe('toolNameMatches', () => {
  it('matches exact names only for plain patterns', () => {
    expect(toolNameMatches('file_read', 'file_read')).toBe(true)
    expect(toolNameMatches('file_read', 'file_write')).toBe(false)
    expect(toolNameMatches('file_read', 'file_read_extra')).toBe(false)
  })

  it('matches a prefix when the pattern ends in *', () => {
    expect(toolNameMatches('file_*', 'file_read')).toBe(true)
    expect(toolNameMatches('file_*', 'file_')).toBe(true)
    expect(toolNameMatches('file_*', 'shell_run')).toBe(false)
    expect(toolNameMatches('file*', 'file_read')).toBe(true)
  })

  it('matches every tool for the bare * pattern', () => {
    expect(toolNameMatches('*', 'anything_at_all')).toBe(true)
    expect(toolNameMatches('*', '')).toBe(true)
  })

  it('treats a * that is not at the end as a literal character', () => {
    expect(toolNameMatches('fi*e_read', 'file_read')).toBe(false)
    expect(toolNameMatches('fi*e_read', 'fi*e_read')).toBe(true)
  })
})

describe('containsBlockedPattern', () => {
  it('returns the first matching pattern and null when none match', () => {
    expect(containsBlockedPattern('payload has secret-token inside', ['nomatch', 'secret-\\w+'])).toBe(
      'secret-\\w+'
    )
    expect(containsBlockedPattern('clean payload', ['secret', 'token'])).toBeNull()
    expect(containsBlockedPattern('anything', [])).toBeNull()
  })

  it('prefers pattern order over match position', () => {
    expect(containsBlockedPattern('bbb then aaa', ['aaa', 'bbb'])).toBe('aaa')
  })

  it('treats an invalid regex source as a literal substring', () => {
    expect(containsBlockedPattern('literal a([b] text', ['a([b'])).toBe('a([b')
    expect(containsBlockedPattern('literal aXb text', ['a([b'])).toBeNull()
  })
})

describe('rule ordering and defaults', () => {
  it('applies the first matching rule and ignores later ones', () => {
    const gateway = new PolicyGateway({
      rules: [
        { id: 'deny-write', name: 'Deny writes', effect: 'deny', tools: ['file_*'] },
        { id: 'allow-all', name: 'Allow everything else', effect: 'allow', tools: ['*'] }
      ]
    })
    const denied = gateway.evaluate({ tool: 'file_write' })
    expect(denied.verdict).toBe('deny')
    expect(denied.ruleId).toBe('deny-write')
    expect(denied.ruleName).toBe('Deny writes')
    expect(denied.reason).toBe('rule_matched')

    const allowed = gateway.evaluate({ tool: 'shell_run' })
    expect(allowed.verdict).toBe('allow')
    expect(allowed.ruleId).toBe('allow-all')
  })

  it('lets an earlier allow win over a later deny for the same tool', () => {
    const gateway = new PolicyGateway({
      rules: [
        allowFileReads,
        { id: 'deny-file-reads', name: 'Deny reads', effect: 'deny', tools: ['file_read'] }
      ]
    })
    const decision = gateway.evaluate({ tool: 'file_read' })
    expect(decision.verdict).toBe('allow')
    expect(decision.ruleId).toBe('allow-file-reads')
  })

  it('denies by default when there are no rules', () => {
    const gateway = new PolicyGateway()
    const decision = gateway.evaluate({ tool: 'file_read' })
    expect(decision.verdict).toBe('deny')
    expect(decision.reason).toBe('no_matching_rule')
    expect(decision.ruleId).toBeUndefined()
  })

  it('honors a configured default action when no rule matches', () => {
    const gateway = new PolicyGateway({ defaultAction: 'allow' })
    const decision = gateway.evaluate({ tool: 'file_read' })
    expect(decision.verdict).toBe('allow')
    expect(decision.reason).toBe('no_matching_rule')
  })

  it('matches a rule with no tools list against any tool', () => {
    const gateway = new PolicyGateway({
      rules: [{ id: 'catch-all', name: 'Catch all', effect: 'require_approval' }]
    })
    const decision = gateway.evaluate({ tool: 'whatever_tool' })
    expect(decision.verdict).toBe('require_approval')
    expect(decision.ruleId).toBe('catch-all')
  })

  it('matches no tool when the tools list is empty', () => {
    const gateway = new PolicyGateway({
      rules: [{ id: 'no-tools', name: 'No tools', effect: 'allow', tools: [] }]
    })
    expect(gateway.evaluate({ tool: 'file_read' }).verdict).toBe('deny')
  })
})

describe('argEquals and argMatches gating', () => {
  it('requires every argEquals entry to be present and equal', () => {
    const gateway = new PolicyGateway({
      rules: [
        {
          id: 'allow-read-mode',
          name: 'Allow read mode',
          effect: 'allow',
          tools: ['file_open'],
          argEquals: { mode: 'read' }
        }
      ]
    })
    expect(gateway.evaluate({ tool: 'file_open', args: { mode: 'read' } }).verdict).toBe('allow')
    expect(gateway.evaluate({ tool: 'file_open', args: { mode: 'write' } }).verdict).toBe('deny')
    expect(gateway.evaluate({ tool: 'file_open', args: {} }).verdict).toBe('deny')
    expect(gateway.evaluate({ tool: 'file_open' }).verdict).toBe('deny')
  })

  it('compares argEquals against the String() form of the argument', () => {
    const gateway = new PolicyGateway({
      rules: [
        {
          id: 'allow-count-one',
          name: 'Allow count one',
          effect: 'allow',
          tools: ['counter_hit'],
          argEquals: { count: '1', enabled: 'true' }
        }
      ]
    })
    const decision = gateway.evaluate({ tool: 'counter_hit', args: { count: 1, enabled: true } })
    expect(decision.verdict).toBe('allow')
  })

  it('requires every argMatches entry to match String(argument)', () => {
    const gateway = new PolicyGateway({
      rules: [
        {
          id: 'allow-txt',
          name: 'Allow text files',
          effect: 'allow',
          tools: ['file_read'],
          argMatches: { path: '\\.txt$', size: '^\\d+$' }
        }
      ]
    })
    expect(
      gateway.evaluate({ tool: 'file_read', args: { path: 'notes.txt', size: 42 } }).verdict
    ).toBe('allow')
    expect(
      gateway.evaluate({ tool: 'file_read', args: { path: 'notes.md', size: 42 } }).verdict
    ).toBe('deny')
    expect(gateway.evaluate({ tool: 'file_read', args: { path: 'notes.txt' } }).verdict).toBe(
      'deny'
    )
  })

  it('falls through to the next rule when arg conditions fail', () => {
    const gateway = new PolicyGateway({
      rules: [
        {
          id: 'allow-read-mode',
          name: 'Allow read mode',
          effect: 'allow',
          tools: ['file_open'],
          argEquals: { mode: 'read' }
        },
        { id: 'approval-open', name: 'Approve opens', effect: 'require_approval', tools: ['file_open'] }
      ]
    })
    const decision = gateway.evaluate({ tool: 'file_open', args: { mode: 'append' } })
    expect(decision.verdict).toBe('require_approval')
    expect(decision.ruleId).toBe('approval-open')
  })
})

describe('blockedPatterns', () => {
  it('denies a matching allow rule when a blocked pattern hits, reporting the pattern', () => {
    const gateway = new PolicyGateway({
      rules: [
        {
          id: 'allow-file-reads',
          name: 'Allow file reads',
          effect: 'allow',
          tools: ['file_read'],
          blockedPatterns: ['secret', '\\.env$']
        }
      ]
    })
    const decision = gateway.evaluate({ tool: 'file_read', args: { path: 'secret-notes.txt' } })
    expect(decision.verdict).toBe('deny')
    expect(decision.reason).toBe('blocked_pattern')
    expect(decision.blockedPattern).toBe('secret')
    expect(decision.ruleId).toBe('allow-file-reads')
  })

  it('allows the same rule when no blocked pattern hits', () => {
    const gateway = new PolicyGateway({
      rules: [
        {
          id: 'allow-file-reads',
          name: 'Allow file reads',
          effect: 'allow',
          tools: ['file_read'],
          blockedPatterns: ['secret']
        }
      ]
    })
    const decision = gateway.evaluate({ tool: 'file_read', args: { path: 'public.txt' } })
    expect(decision.verdict).toBe('allow')
    expect(decision.blockedPattern).toBeUndefined()
  })

  it('denies via a deny rule whose blocked pattern matches', () => {
    const gateway = new PolicyGateway({
      rules: [
        {
          id: 'deny-sensitive',
          name: 'Deny sensitive paths',
          effect: 'deny',
          tools: ['file_*'],
          blockedPatterns: ['credentials']
        },
        { id: 'allow-files', name: 'Allow files', effect: 'allow', tools: ['file_*'] }
      ]
    })
    const decision = gateway.evaluate({ tool: 'file_read', args: { path: 'credentials.txt' } })
    expect(decision.verdict).toBe('deny')
    expect(decision.blockedPattern).toBe('credentials')
    expect(decision.ruleId).toBe('deny-sensitive')
  })

  it('scopes blocked patterns to their rule tool gate', () => {
    const gateway = new PolicyGateway({
      rules: [
        {
          id: 'allow-reads',
          name: 'Allow reads',
          effect: 'allow',
          tools: ['file_read'],
          blockedPatterns: ['secret']
        },
        { id: 'allow-writes', name: 'Allow writes', effect: 'allow', tools: ['file_write'] }
      ]
    })
    // The blocked pattern belongs to the read rule; it must not veto writes.
    const decision = gateway.evaluate({ tool: 'file_write', args: { path: 'secret.txt' } })
    expect(decision.verdict).toBe('allow')
    expect(decision.ruleId).toBe('allow-writes')
  })
})

describe('require_approval', () => {
  it('carries the rule approvers onto the decision', () => {
    const gateway = new PolicyGateway({
      rules: [
        {
          id: 'approve-delete',
          name: 'Approve deletes',
          effect: 'require_approval',
          tools: ['file_delete'],
          approvers: ['owner', 'backup-admin']
        }
      ]
    })
    const decision = gateway.evaluate({ tool: 'file_delete', args: { path: 'old.txt' } })
    expect(decision.verdict).toBe('require_approval')
    expect(decision.approvers).toEqual(['owner', 'backup-admin'])
  })

  it('does not attach approvers to allow decisions', () => {
    const gateway = new PolicyGateway({
      rules: [
        {
          id: 'allow-reads',
          name: 'Allow reads',
          effect: 'allow',
          tools: ['file_read'],
          approvers: ['owner']
        }
      ]
    })
    expect(gateway.evaluate({ tool: 'file_read' }).approvers).toBeUndefined()
  })
})

describe('configuration validation', () => {
  it('rejects an invalid argMatches regex at setRules time', () => {
    const gateway = new PolicyGateway({ rules: [allowFileReads] })
    expect(() =>
      gateway.setRules([
        {
          id: 'bad-regex',
          name: 'Bad regex',
          effect: 'allow',
          argMatches: { path: '([' }
        }
      ])
    ).toThrow(PolicyGatewayError)
    expect(() =>
      gateway.setRules([
        {
          id: 'bad-regex',
          name: 'Bad regex',
          effect: 'allow',
          argMatches: { path: '([' }
        }
      ])
    ).toThrow(/not a valid regex/)
  })

  it('rejects an invalid blockedPatterns regex at construction time', () => {
    expect(
      () =>
        new PolicyGateway({
          rules: [
            { id: 'bad-blocked', name: 'Bad blocked', effect: 'deny', blockedPatterns: ['*oops'] }
          ]
        })
    ).toThrow(PolicyGatewayError)
  })

  it('rejects duplicate and empty rule ids', () => {
    const gateway = new PolicyGateway()
    expect(() =>
      gateway.setRules([
        { id: 'dup', name: 'One', effect: 'allow' },
        { id: 'dup', name: 'Two', effect: 'deny' }
      ])
    ).toThrow(/unique/)
    expect(() => gateway.setRules([{ id: '', name: 'Empty', effect: 'allow' }])).toThrow(
      PolicyGatewayError
    )
    expect(() => gateway.setRules([{ id: '   ', name: 'Blank', effect: 'allow' }])).toThrow(
      PolicyGatewayError
    )
  })

  it('leaves the previous rules in force after a failed setRules', () => {
    const gateway = new PolicyGateway({ rules: [allowFileReads] })
    expect(() =>
      gateway.setRules([{ id: 'bad', name: 'Bad', effect: 'allow', blockedPatterns: ['(['] }])
    ).toThrow(PolicyGatewayError)
    expect(gateway.listRules()).toEqual([allowFileReads])
    expect(gateway.evaluate({ tool: 'file_read' }).verdict).toBe('allow')
  })

  it('rejects an unknown effect and a bad maxToolCallsPerRun', () => {
    const gateway = new PolicyGateway()
    expect(() =>
      gateway.setRules([
        { id: 'bad-effect', name: 'Bad', effect: 'maybe' as never }
      ])
    ).toThrow(PolicyGatewayError)
    expect(() => new PolicyGateway({ maxToolCallsPerRun: -1 })).toThrow(PolicyGatewayError)
    expect(() => new PolicyGateway({ maxToolCallsPerRun: 1.5 })).toThrow(PolicyGatewayError)
  })

  it('listRules returns a deep copy that cannot mutate the gateway', () => {
    const gateway = new PolicyGateway({
      rules: [
        {
          id: 'allow-reads',
          name: 'Allow reads',
          effect: 'allow',
          tools: ['file_read'],
          argEquals: { mode: 'read' }
        }
      ]
    })
    const listed = gateway.listRules()
    listed[0].tools?.push('file_write')
    listed[0].argEquals!.mode = 'write'
    expect(gateway.evaluate({ tool: 'file_read', args: { mode: 'read' } }).verdict).toBe('allow')
    expect(gateway.evaluate({ tool: 'file_write', args: { mode: 'read' } }).verdict).toBe('deny')
  })

  it('deep-copies rules on the way in', () => {
    const rule: PolicyRule = {
      id: 'allow-reads',
      name: 'Allow reads',
      effect: 'allow',
      tools: ['file_read']
    }
    const gateway = new PolicyGateway({ rules: [rule] })
    rule.tools?.push('file_write')
    expect(gateway.evaluate({ tool: 'file_write' }).verdict).toBe('deny')
    expect(gateway.evaluate({ tool: 'file_read' }).verdict).toBe('allow')
  })
})

describe('fail-closed evaluation', () => {
  it('returns evaluator_error deny (never throws) for arguments JSON cannot serialize', () => {
    const gateway = new PolicyGateway({
      rules: [
        {
          id: 'allow-reads',
          name: 'Allow reads',
          effect: 'allow',
          tools: ['file_read'],
          blockedPatterns: ['anything']
        }
      ]
    })
    const circular: Record<string, unknown> = { path: 'notes.txt' }
    circular.self = circular
    let decision
    expect(() => {
      decision = gateway.evaluate({ tool: 'file_read', args: circular })
    }).not.toThrow()
    expect(decision!.verdict).toBe('deny')
    expect(decision!.reason).toBe('evaluator_error')
    expect(decision!.bomHash).toMatch(/^[0-9a-f]{64}$/)
  })

  it('returns evaluator_error deny for a malformed tool call input', () => {
    const gateway = new PolicyGateway({ rules: [allowFileReads] })
    const decision = gateway.evaluate({ tool: '' })
    expect(decision.verdict).toBe('deny')
    expect(decision.reason).toBe('evaluator_error')

    const missing = gateway.evaluate({} as never)
    expect(missing.verdict).toBe('deny')
    expect(missing.reason).toBe('evaluator_error')
  })

  it('still produces a guarded BOM for circular args when no blocked check runs', () => {
    const gateway = new PolicyGateway({ rules: [allowFileReads] })
    const circular: Record<string, unknown> = { path: 'notes.txt' }
    circular.self = circular
    const decision = gateway.evaluate({ tool: 'file_read', args: circular })
    expect(decision.verdict).toBe('allow')
    expect(decision.bomHash).toMatch(/^[0-9a-f]{64}$/)
  })
})

describe('per-run tool-call budget', () => {
  it('denies the (N+1)th call in a run and counts every evaluate call', () => {
    const gateway = new PolicyGateway({ rules: [allowFileReads], maxToolCallsPerRun: 2 })
    expect(gateway.evaluate({ tool: 'file_read' }, 'run-1').verdict).toBe('allow')
    expect(gateway.evaluate({ tool: 'file_read' }, 'run-1').verdict).toBe('allow')
    const third = gateway.evaluate({ tool: 'file_read' }, 'run-1')
    expect(third.verdict).toBe('deny')
    expect(third.reason).toBe('max_tool_calls_exceeded')
    expect(gateway.toolCallsInRun('run-1')).toBe(3)
    // The budget stays exceeded on further calls in the same run.
    expect(gateway.evaluate({ tool: 'file_read' }, 'run-1').reason).toBe(
      'max_tool_calls_exceeded'
    )
  })

  it('tracks runs independently and resetRun clears a run', () => {
    const gateway = new PolicyGateway({ rules: [allowFileReads], maxToolCallsPerRun: 1 })
    expect(gateway.evaluate({ tool: 'file_read' }, 'run-a').verdict).toBe('allow')
    expect(gateway.evaluate({ tool: 'file_read' }, 'run-a').verdict).toBe('deny')
    expect(gateway.evaluate({ tool: 'file_read' }, 'run-b').verdict).toBe('allow')
    expect(gateway.toolCallsInRun('run-a')).toBe(2)
    expect(gateway.toolCallsInRun('run-b')).toBe(1)
    expect(gateway.toolCallsInRun('run-never-seen')).toBe(0)

    gateway.resetRun('run-a')
    expect(gateway.toolCallsInRun('run-a')).toBe(0)
    expect(gateway.evaluate({ tool: 'file_read' }, 'run-a').verdict).toBe('allow')
  })

  it('does not enforce the budget without a runId, but still tracks counts with one', () => {
    const gateway = new PolicyGateway({ rules: [allowFileReads], maxToolCallsPerRun: 1 })
    for (let i = 0; i < 5; i += 1) {
      expect(gateway.evaluate({ tool: 'file_read' }).verdict).toBe('allow')
    }

    const untracked = new PolicyGateway({ rules: [allowFileReads] })
    untracked.evaluate({ tool: 'file_read' }, 'run-x')
    untracked.evaluate({ tool: 'file_read' }, 'run-x')
    expect(untracked.toolCallsInRun('run-x')).toBe(2)
  })
})

describe('decision BOM and ids', () => {
  it('produces the same bomHash for the same tool, verdict, rule, and args', () => {
    const gateway = new PolicyGateway({ rules: [allowFileReads] })
    const first = gateway.evaluate({ tool: 'file_read', args: { path: 'a.txt', mode: 'read' } })
    const second = gateway.evaluate({ tool: 'file_read', args: { mode: 'read', path: 'a.txt' } })
    expect(first.bomHash).toBe(second.bomHash)
    expect(first.bomHash).toMatch(/^[0-9a-f]{64}$/)
  })

  it('produces a different bomHash when the args differ', () => {
    const gateway = new PolicyGateway({ rules: [allowFileReads] })
    const first = gateway.evaluate({ tool: 'file_read', args: { path: 'a.txt' } })
    const second = gateway.evaluate({ tool: 'file_read', args: { path: 'b.txt' } })
    expect(first.bomHash).not.toBe(second.bomHash)
  })

  it('includes the verdict in the BOM hash', () => {
    const gateway = new PolicyGateway({
      rules: [
        { id: 'allow-reads', name: 'Allow reads', effect: 'allow', tools: ['file_read'] },
        { id: 'approve-reads', name: 'Approve reads', effect: 'require_approval', tools: ['file_read'] }
      ]
    })
    const allowed = gateway.evaluate({ tool: 'file_read', args: { path: 'a.txt' } })
    const approvingGateway = new PolicyGateway({
      rules: [
        { id: 'approve-reads', name: 'Approve reads', effect: 'require_approval', tools: ['file_read'] }
      ]
    })
    const approval = approvingGateway.evaluate({ tool: 'file_read', args: { path: 'a.txt' } })
    expect(allowed.bomHash).not.toBe(approval.bomHash)
    expect(gateway).toBeDefined()
  })

  it('gives every decision a unique id and a parseable timestamp', () => {
    const gateway = new PolicyGateway({ rules: [allowFileReads] })
    const ids = new Set<string>()
    for (let i = 0; i < 50; i += 1) {
      const decision = gateway.evaluate({ tool: 'file_read', args: { i } })
      expect(decision.decisionId).toBeTruthy()
      expect(Number.isNaN(Date.parse(decision.evaluatedAt))).toBe(false)
      ids.add(decision.decisionId)
    }
    expect(ids.size).toBe(50)
  })
})

describe('trace (dry-run rule walk)', () => {
  const rules: PolicyRule[] = [
    { id: 'deny-shell', name: 'Deny shell', effect: 'deny', tools: ['shell_*'] },
    {
      id: 'no-credentials',
      name: 'No credential material outbound',
      effect: 'allow',
      tools: ['web_*'],
      blockedPatterns: ['sk-[A-Za-z0-9_-]{16,}']
    },
    { id: 'allow-file-reads', name: 'Allow file reads', effect: 'allow', tools: ['file_read'] }
  ]

  it('stops at the deciding rule and reports skipped rules before it', () => {
    const gateway = new PolicyGateway({ rules, defaultAction: 'deny' })
    const trace = gateway.trace({ tool: 'file_read' })
    expect(trace.wouldVerdict).toBe('allow')
    expect(trace.entries.map((e) => e.outcome)).toEqual(['skipped', 'skipped', 'matched'])
    expect(trace.entries[2]?.ruleId).toBe('allow-file-reads')
  })

  it('reports blocked patterns as a deny outcome at that rule', () => {
    const gateway = new PolicyGateway({ rules, defaultAction: 'deny' })
    const trace = gateway.trace({ tool: 'web_fetch', args: { url: 'https://x.test/?k=sk-abcdefghijklmnop' } })
    expect(trace.wouldVerdict).toBe('deny')
    expect(trace.entries[trace.entries.length - 1]).toMatchObject({
      ruleId: 'no-credentials',
      outcome: 'blocked_pattern',
      effect: 'deny'
    })
  })

  it('falls through to the default action when nothing matches', () => {
    const gateway = new PolicyGateway({ rules, defaultAction: 'require_approval' })
    const trace = gateway.trace({ tool: 'unknown_tool' })
    expect(trace.wouldVerdict).toBe('require_approval')
    expect(trace.entries.every((e) => e.outcome === 'skipped')).toBe(true)
    expect(trace.defaultAction).toBe('require_approval')
  })

  it('consumes no per-run budget (dry-run purity)', () => {
    const gateway = new PolicyGateway({ rules: [allowFileReads], maxToolCallsPerRun: 1 })
    gateway.trace({ tool: 'file_read' })
    gateway.trace({ tool: 'file_read' })
    expect(gateway.toolCallsInRun('run-trace')).toBe(0)
    const first = gateway.evaluate({ tool: 'file_read' }, 'run-trace')
    expect(first.verdict).toBe('allow')
    const second = gateway.evaluate({ tool: 'file_read' }, 'run-trace')
    expect(second.verdict).toBe('deny')
  })
})
