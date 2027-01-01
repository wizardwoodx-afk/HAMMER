import { describe, expect, it } from 'vitest'
import {
  DEFAULT_DELEGATION_POLICY,
  DEFAULT_SPEND_CAP_TOKENS,
  HANDOFF_ROLES,
  HandoffGuardError,
  HandoffLedger,
  MAX_CYCLE_ITERATIONS,
  MAX_DELEGATION_DEPTH,
  boundaryToolRefusals,
  delegationDepthForEngine,
  delegationFanoutForEngine,
  delegationPolicyForEngine,
  handoffFingerprint,
  parseHandoff,
  parseReport
} from './guards'

const base = {
  taskId: 'task-1',
  role: 'research' as const,
  instruction: 'Read the changelog and list what changed.',
  depth: 0,
  parentRunId: null
}

describe('typed handoff contract', () => {
  it('accepts a well-formed handoff and fills the optional fields', () => {
    const handoff = parseHandoff({ taskId: 'task-1', role: 'research', instruction: '  go  ' })
    expect(handoff).toEqual({
      taskId: 'task-1',
      role: 'research',
      instruction: 'go',
      depth: 0,
      parentRunId: null
    })
  })

  it('accepts every staff role and no unknown role', () => {
    for (const role of HANDOFF_ROLES) {
      expect(parseHandoff({ ...base, role }).role).toBe(role)
    }
    expect(HANDOFF_ROLES).toContain('lead')
    expect(HANDOFF_ROLES).toContain('security')
  })

  it('refuses free text that does not satisfy the contract', () => {
    expect(() => parseHandoff('just do the thing')).toThrow(HandoffGuardError)
    expect(() => parseHandoff({ taskId: 'task-1', role: 'research', instruction: '   ' })).toThrow(
      /typed contract/
    )
    expect(() => parseHandoff({ ...base, role: 'architect' })).toThrow(HandoffGuardError)
    expect(() => parseHandoff({ ...base, extra: 'not in the contract' })).toThrow(HandoffGuardError)
    try {
      parseHandoff({ taskId: 'task-1', role: 'research', instruction: '' })
    } catch (error) {
      expect((error as HandoffGuardError).code).toBe('handoff/invalid')
    }
  })

  it('converts a report into the typed contract, and refuses one that does not fit', () => {
    expect(parseReport({ summary: 'Done.', findings: ['one', 'two'] })).toEqual({
      summary: 'Done.',
      findings: ['one', 'two'],
      artifacts: []
    })
    expect(() => parseReport({ summary: '', findings: [] })).toThrow(HandoffGuardError)
    expect(() => parseReport({ summary: 'ok', findings: new Array(9).fill('x') })).toThrow(
      HandoffGuardError
    )
  })
})

describe('recursion refusal', () => {
  it('admits only the main agent at depth 0 and refuses any nested handoff', () => {
    const ledger = new HandoffLedger()
    expect(MAX_DELEGATION_DEPTH).toBe(0)
    expect(() => ledger.admit(parseHandoff({ ...base, depth: MAX_DELEGATION_DEPTH }))).not.toThrow()
    try {
      ledger.admit(parseHandoff({ ...base, depth: MAX_DELEGATION_DEPTH + 1, instruction: 'deeper' }))
      throw new Error('expected a refusal')
    } catch (error) {
      expect(error).toBeInstanceOf(HandoffGuardError)
      expect((error as HandoffGuardError).code).toBe('handoff/depth-cap')
    }
  })

  it('refuses a handoff issued by another run, whatever its depth says', () => {
    const ledger = new HandoffLedger()
    try {
      ledger.admit(parseHandoff({ ...base, parentRunId: 'subagent-parent' }))
      throw new Error('expected a refusal')
    } catch (error) {
      expect(error).toBeInstanceOf(HandoffGuardError)
      expect((error as HandoffGuardError).code).toBe('handoff/nesting')
      expect((error as HandoffGuardError).message).toContain('leaf')
    }
  })

  it('expresses the depth limit as data: a bounded policy admits nesting up to its cap', () => {
    expect(DEFAULT_DELEGATION_POLICY.maxDepth).toBe(0)
    const bounded = new HandoffLedger(DEFAULT_SPEND_CAP_TOKENS, { maxDepth: 1 })
    expect(bounded.policy.maxDepth).toBe(1)
    expect(() =>
      bounded.admit(parseHandoff({ ...base, depth: 1, parentRunId: 'subagent-parent' }))
    ).not.toThrow()
    try {
      bounded.admit(
        parseHandoff({
          ...base,
          depth: 2,
          parentRunId: 'subagent-parent',
          instruction: 'Go one generation deeper than the policy allows.'
        })
      )
      throw new Error('expected a refusal')
    } catch (error) {
      expect((error as HandoffGuardError).code).toBe('handoff/depth-cap')
    }
  })
})

describe('engine-aware delegation policy', () => {
  it('keeps the Personal engine leaf-only and admits bounded nesting on Work', () => {
    expect(delegationDepthForEngine('personal')).toBe(0)
    expect(delegationDepthForEngine('work')).toBe(2)
    // No engine named: the leaf-only default, never a widening.
    expect(delegationDepthForEngine(undefined)).toBe(DEFAULT_DELEGATION_POLICY.maxDepth)
  })

  it('turns each engine bound into the guards’ own policy type', () => {
    expect(delegationPolicyForEngine('work')).toEqual({ maxDepth: 2 })
    expect(delegationPolicyForEngine('personal')).toEqual({ maxDepth: 0 })
    expect(delegationPolicyForEngine(undefined)).toEqual(DEFAULT_DELEGATION_POLICY)
  })

  it('clamps fan-out by the engine while the outer company cap still applies', () => {
    expect(delegationFanoutForEngine('work', 4)).toBe(4)
    expect(delegationFanoutForEngine('personal', 4)).toBe(2)
    // The outer cap is never widened by an engine.
    expect(delegationFanoutForEngine('work', 1)).toBe(1)
    expect(delegationFanoutForEngine(undefined, 4)).toBe(4)
  })

  it('admits a Work chain up to its bound and refuses the next generation', () => {
    const ledger = new HandoffLedger(
      DEFAULT_SPEND_CAP_TOKENS,
      delegationPolicyForEngine('work')
    )
    expect(() => ledger.admit(parseHandoff(base))).not.toThrow()
    expect(() =>
      ledger.admit(parseHandoff({ ...base, depth: 1, parentRunId: 'sub-1', instruction: 'child' }))
    ).not.toThrow()
    expect(() =>
      ledger.admit(
        parseHandoff({ ...base, depth: 2, parentRunId: 'sub-2', instruction: 'grandchild' })
      )
    ).not.toThrow()
    try {
      ledger.admit(parseHandoff({ ...base, depth: 3, parentRunId: 'sub-3', instruction: 'too deep' }))
      throw new Error('expected a refusal')
    } catch (error) {
      expect((error as HandoffGuardError).code).toBe('handoff/depth-cap')
    }
  })

  it('refuses the first nested handoff on the Personal engine', () => {
    const ledger = new HandoffLedger(
      DEFAULT_SPEND_CAP_TOKENS,
      delegationPolicyForEngine('personal')
    )
    expect(() => ledger.admit(parseHandoff(base))).not.toThrow()
    try {
      ledger.admit(
        parseHandoff({ ...base, depth: 1, parentRunId: 'sub-1', instruction: 'personal child' })
      )
      throw new Error('expected a refusal')
    } catch (error) {
      expect((error as HandoffGuardError).code).toBe('handoff/nesting')
    }
  })

  it('refuses boundary tools: the vault, credentials and secured memory are not delegable', () => {
    expect(boundaryToolRefusals(['read_file', 'search_files', 'write_file'])).toEqual([])
    expect(
      boundaryToolRefusals([
        'read_file',
        'credential_proxy',
        'secure_memory',
        'vault_file',
        'vault_list_logins',
        'portable_memory'
      ])
    ).toEqual(['credential_proxy', 'secure_memory', 'vault_file', 'vault_list_logins', 'portable_memory'])
  })
})

describe('cycle guard', () => {
  it('rejects the third identical handoff', () => {
    const ledger = new HandoffLedger()
    const handoff = parseHandoff(base)
    for (let i = 0; i < MAX_CYCLE_ITERATIONS - 1; i += 1) {
      expect(() => ledger.admit(handoff)).not.toThrow()
    }
    expect(ledger.repeats('task-1', handoff)).toBe(MAX_CYCLE_ITERATIONS - 1)
    try {
      ledger.admit(handoff)
      throw new Error('expected a refusal')
    } catch (error) {
      expect((error as HandoffGuardError).code).toBe('handoff/cycle')
    }
  })

  it('treats whitespace and case changes as the same handoff', () => {
    const ledger = new HandoffLedger()
    ledger.admit(parseHandoff(base))
    ledger.admit(parseHandoff({ ...base, instruction: '  read   the CHANGELOG and list what changed. ' }))
    expect(ledger.repeats('task-1', base)).toBe(2)
    expect(handoffFingerprint(base)).toBe(
      handoffFingerprint({ role: 'research', instruction: 'Read the changelog and list what changed.' })
    )
  })

  it('does not treat a different role or a different task as a cycle', () => {
    const ledger = new HandoffLedger()
    ledger.admit(parseHandoff(base))
    ledger.admit(parseHandoff({ ...base, role: 'verify' }))
    ledger.admit(parseHandoff({ ...base, taskId: 'task-2' }))
    expect(ledger.repeats('task-1', base)).toBe(1)
    expect(ledger.repeats('task-2', base)).toBe(1)
  })
})

describe('spend circuit breaker', () => {
  it('aborts when a charge takes the task over its cap, and keeps refusing', () => {
    const ledger = new HandoffLedger(1_000)
    ledger.admit(parseHandoff(base))
    expect(() => ledger.charge('task-1', { input: 400, output: 200, total: 600 })).not.toThrow()
    expect(ledger.spent('task-1')).toBe(600)

    try {
      ledger.charge('task-1', { input: 300, output: 200, total: 500 })
      throw new Error('expected a breach')
    } catch (error) {
      expect((error as HandoffGuardError).code).toBe('handoff/spend-cap')
    }
    expect(ledger.spent('task-1')).toBe(1_100)

    // The ledger stays breached: no further handoff is admitted for this task.
    try {
      ledger.admit(parseHandoff({ ...base, instruction: 'something else entirely' }))
      throw new Error('expected a refusal')
    } catch (error) {
      expect((error as HandoffGuardError).code).toBe('handoff/spend-cap')
    }
  })

  it('ignores a call that reported no usage', () => {
    const ledger = new HandoffLedger(1_000)
    expect(() => ledger.charge('task-1', undefined)).not.toThrow()
    expect(ledger.spent('task-1')).toBe(0)
  })

  it('keeps each task’s spend separate', () => {
    const ledger = new HandoffLedger(DEFAULT_SPEND_CAP_TOKENS)
    ledger.charge('task-1', { input: 10, output: 10, total: 20 })
    expect(ledger.spent('task-1')).toBe(20)
    expect(ledger.spent('task-2')).toBe(0)
  })
})
