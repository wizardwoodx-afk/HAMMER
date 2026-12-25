/**
 * The read-only switchboard view: lifecycle metadata only. These tests pin the
 * exclusion - a mandate, brief, answer or settled result must never appear in
 * the projection, whatever the stored record carries.
 */
import { describe, expect, it } from 'vitest'
import type { CallRecord, SubagentMandate, SubagentRunRecord } from './subagentSwitchboard'
import { projectSwitchboardView, SWITCHBOARD_VIEW_LIMIT } from './subagentSwitchboardView'

const SECRET_CONTEXT = 'internal pricing memo: do not quote'
const SECRET_RESULT = 'the answer is 42'
const SECRET_BRIEF = 'what is the deployment key'
const SECRET_ANSWER = 'hunter2'

function mandate(): SubagentMandate {
  return {
    objective: 'Map the parser and report its entry points',
    context: SECRET_CONTEXT,
    budgetMicros: 1_000_000,
    timeoutMs: 60_000,
    allowedTools: ['read_file'],
    writablePrefixes: [],
    successCriteria: 'A list of entry points with file and line for each',
    resultRequiresApproval: false
  }
}

function run(overrides: Partial<SubagentRunRecord> = {}): SubagentRunRecord {
  return {
    id: 'sub_1',
    parentId: 'task_1',
    childAgentId: 'child_1',
    parentRunId: null,
    depth: 0,
    slotName: 'scout',
    mandate: mandate(),
    status: 'succeeded',
    spawnedAt: '2026-01-01T00:00:00.000Z',
    startedAt: '2026-01-01T00:00:01.000Z',
    settledAt: '2026-01-01T00:00:02.000Z',
    reapedAt: '2026-01-01T00:00:03.000Z',
    result: SECRET_RESULT,
    resultJson: { note: SECRET_RESULT },
    spentMicros: 7,
    ...overrides
  }
}

function call(overrides: Partial<CallRecord> = {}): CallRecord {
  return {
    id: 'cld_1',
    callerId: 'task_1',
    calleeId: 'child_1',
    brief: SECRET_BRIEF,
    status: 'completed',
    timeoutMs: 30_000,
    placedAt: '2026-01-01T00:00:00.000Z',
    answeredAt: '2026-01-01T00:00:01.000Z',
    completedAt: '2026-01-01T00:00:02.000Z',
    answer: SECRET_ANSWER,
    failureNote: null,
    ...overrides
  }
}

describe('projectSwitchboardView', () => {
  it('keeps only id, slot, role, status and timestamps for a run', () => {
    const view = projectSwitchboardView({
      runs: [run()],
      calls: [],
      roleOf: (agentId) => (agentId === 'child_1' ? 'reviewer' : null)
    })
    expect(view.runs).toEqual([
      {
        id: 'sub_1',
        slot: 'scout',
        role: 'reviewer',
        status: 'succeeded',
        started: '2026-01-01T00:00:01.000Z',
        ended: '2026-01-01T00:00:02.000Z'
      }
    ])
    expect(Object.keys(view.runs[0]).sort()).toEqual([
      'ended',
      'id',
      'role',
      'slot',
      'started',
      'status'
    ])
  })

  it('never returns mandate, brief, answer or result content', () => {
    const view = projectSwitchboardView({ runs: [run()], calls: [call()] })
    const serialized = JSON.stringify(view)
    for (const secret of [SECRET_CONTEXT, SECRET_RESULT, SECRET_BRIEF, SECRET_ANSWER]) {
      expect(serialized).not.toContain(secret)
    }
    expect(view.calls).toEqual([{ id: 'cld_1', state: 'completed' }])
  })

  it('reads an unknown role as null instead of guessing from the slot name', () => {
    const view = projectSwitchboardView({ runs: [run({ slotName: 'reviewer' })], calls: [] })
    expect(view.runs[0].role).toBeNull()
  })

  it('falls back to the reap time when a run was never settled', () => {
    const view = projectSwitchboardView({
      runs: [run({ status: 'cancelled', settledAt: null })],
      calls: []
    })
    expect(view.runs[0].ended).toBe('2026-01-01T00:00:03.000Z')
  })

  it('orders newest first and bounds both lists', () => {
    const runs = Array.from({ length: 5 }, (_, index) =>
      run({
        id: `sub_${index}`,
        spawnedAt: `2026-01-01T00:00:0${index}.000Z`
      })
    )
    const calls = Array.from({ length: 5 }, (_, index) =>
      call({ id: `cld_${index}`, placedAt: `2026-01-01T00:00:0${index}.000Z` })
    )
    const view = projectSwitchboardView({ runs, calls, limit: 3 })
    expect(view.runs.map((entry) => entry.id)).toEqual(['sub_4', 'sub_3', 'sub_2'])
    expect(view.calls.map((entry) => entry.id)).toEqual(['cld_4', 'cld_3', 'cld_2'])
  })

  it('defaults to the published view limit', () => {
    const runs = Array.from({ length: SWITCHBOARD_VIEW_LIMIT + 1 }, (_, index) =>
      run({ id: `sub_${index}`, spawnedAt: `2026-01-01T00:00:00.${String(index).padStart(3, '0')}Z` })
    )
    expect(projectSwitchboardView({ runs, calls: [] }).runs).toHaveLength(SWITCHBOARD_VIEW_LIMIT)
  })
})
