import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ToolContext } from './types'

const h = vi.hoisted(() => ({
  spawn: vi.fn(),
  place: vi.fn(),
  answer: vi.fn(),
  settle: vi.fn(),
  getRun: vi.fn(),
  approvalRequest: vi.fn()
}))

vi.mock('../../services/agentSystems', () => ({
  subagentSwitchboard: {
    spawn: h.spawn,
    place: h.place,
    answer: h.answer,
    settle: h.settle,
    getRun: h.getRun
  }
}))

vi.mock('../../approvals', () => ({
  approvals: { request: h.approvalRequest }
}))

import {
  spawnPrivilegeFor,
  subagentAnswerTool,
  subagentCallTool,
  subagentSettleTool,
  subagentSpawnTool,
  subagentSwitchboardTools,
  writablePrefixRefusal
} from './subagentSwitchboardTools'

function context(overrides: Partial<ToolContext> = {}): ToolContext {
  return {
    task: { id: 'task_1' } as ToolContext['task'],
    workspace: 'C:\\work',
    roots: ['C:\\work'],
    allowShell: false,
    /* The run's computed grant: what a spawn may hand out. */
    grantedTools: ['subagent_spawn', 'subagent_call', 'subagent_answer', 'subagent_settle', 'read_file', 'search_files'],
    addArtifact: async () => null,
    setBrowser: () => undefined,
    setPlan: () => undefined,
    toast: () => undefined,
    ...overrides
  }
}

const mandate = {
  objective: 'Map the parser entry points',
  context: 'The tree is under src/parser.',
  budgetMicros: 500_000,
  timeoutMs: 60_000,
  allowedTools: ['read_file', 'search_files'],
  writablePrefixes: [],
  successCriteria: 'A list of entry points with file and line.',
  resultRequiresApproval: false
}

beforeEach(() => {
  vi.clearAllMocks()
  h.approvalRequest.mockResolvedValue(true)
  h.spawn.mockResolvedValue({
    id: 'sub_1',
    childAgentId: 'teammate_9',
    depth: 0,
    mandate
  })
  h.place.mockResolvedValue({
    id: 'cld_1',
    callerId: 'task_1',
    calleeId: 'teammate_2',
    brief: 'What is the release date?',
    status: 'completed',
    timeoutMs: 30_000,
    placedAt: '2026-01-01T00:00:00.000Z',
    answeredAt: '2026-01-01T00:00:05.000Z',
    completedAt: '2026-01-01T00:00:05.000Z',
    answer: 'Friday.',
    failureNote: null
  })
  h.answer.mockResolvedValue({ id: 'cld_1' })
  h.settle.mockResolvedValue({
    id: 'sub_1',
    childAgentId: 'teammate_9',
    status: 'succeeded'
  })
})

describe('sub-agent switchboard tools', () => {
  it('registers the four doors with governed profiles', () => {
    expect(subagentSwitchboardTools).toEqual([
      subagentSpawnTool,
      subagentCallTool,
      subagentAnswerTool,
      subagentSettleTool
    ])
    expect(subagentSpawnTool.sideEffect).toBe('write')
    expect(subagentSpawnTool.approval).toBe('policy')
    expect(subagentCallTool.sideEffect).toBe('write')
    expect(subagentAnswerTool.sideEffect).toBe('write')
    expect(subagentSettleTool.sideEffect).toBe('write')
  })

  it('validates a mandate before it reaches the switchboard', () => {
    expect(subagentSpawnTool.schema!.safeParse({ slotName: 'scout', mandate }).success).toBe(true)
    expect(
      subagentSpawnTool.schema!.safeParse({
        slotName: 'scout',
        mandate: { ...mandate, objective: 'short' }
      }).success
    ).toBe(false)
    expect(
      subagentSpawnTool.schema!.safeParse({
        slotName: 'scout',
        mandate: { ...mandate, allowedTools: [] }
      }).success
    ).toBe(false)
  })

  it('spawns under this task as the parent and reports the child', async () => {
    const result = await subagentSpawnTool.execute({ slotName: 'scout', mandate }, context())

    expect(h.spawn).toHaveBeenCalledWith({
      parentId: 'task_1',
      parentRunId: null,
      parentEngineId: 'personal',
      parentTools: [
        'subagent_spawn',
        'subagent_call',
        'subagent_answer',
        'subagent_settle',
        'read_file',
        'search_files'
      ],
      slotName: 'scout',
      mandate
    })
    expect(result.content).toContain('teammate_9')
    expect(result.content).toContain('sub_1')
    expect(result.isError).toBeFalsy()
  })

  it('carries the run lineage and engine of a coworker that is itself a sub-agent run', async () => {
    await subagentSpawnTool.execute(
      { slotName: 'scout', mandate },
      context({
        task: { id: 'task_9', engineId: 'work' } as ToolContext['task'],
        delegationParentRunId: 'sub_7'
      })
    )
    expect(h.spawn).toHaveBeenCalledWith(
      expect.objectContaining({
        parentId: 'task_9',
        parentRunId: 'sub_7',
        parentEngineId: 'work'
      })
    )
  })

  it('surfaces a typed switchboard refusal with its code', async () => {
    h.spawn.mockRejectedValueOnce(
      Object.assign(new Error('spawn refused: this coworker does not hold subagent_spawn'), {
        code: 'spawn_forbidden'
      })
    )
    const result = await subagentSpawnTool.execute({ slotName: 'scout', mandate }, context())
    expect(result.isError).toBe(true)
    expect(result.content).toContain('spawn_forbidden')
    expect(result.content).toContain('does not hold subagent_spawn')
  })

  it('places a call and returns the answer', async () => {
    const result = await subagentCallTool.execute(
      { calleeId: 'teammate_2', brief: 'What is the release date?' },
      context()
    )

    expect(h.place).toHaveBeenCalledWith({
      callerId: 'task_1',
      calleeId: 'teammate_2',
      brief: 'What is the release date?'
    })
    expect(result.content).toContain('completed')
    expect(result.content).toContain('Friday.')
    expect(result.isError).toBeFalsy()
  })

  it('forwards an explicit call deadline to the switchboard', async () => {
    await subagentCallTool.execute(
      { calleeId: 'teammate_2', brief: 'Quick check', timeoutMs: 12_000 },
      context()
    )
    expect(h.place).toHaveBeenCalledWith({
      callerId: 'task_1',
      calleeId: 'teammate_2',
      brief: 'Quick check',
      timeoutMs: 12_000
    })
  })

  it('marks a timed-out call as an error and keeps the honest note', async () => {
    h.place.mockResolvedValueOnce({
      id: 'cld_2',
      callerId: 'task_1',
      calleeId: 'teammate_2',
      brief: 'Ping',
      status: 'timeout',
      timeoutMs: 1_000,
      placedAt: '2026-01-01T00:00:00.000Z',
      answeredAt: null,
      completedAt: '2026-01-01T00:00:01.000Z',
      answer: null,
      failureNote: 'no answer within 1.0s'
    })
    const result = await subagentCallTool.execute({ calleeId: 'teammate_2', brief: 'Ping' }, context())
    expect(result.isError).toBe(true)
    expect(result.content).toContain('no answer within 1.0s')
  })

  it('routes an answer and reports an unknown call honestly', async () => {
    const routed = await subagentAnswerTool.execute({ callId: 'cld_1', answer: 'Friday.' }, context())
    expect(h.answer).toHaveBeenCalledWith('cld_1', 'Friday.')
    expect(routed.content).toContain('cld_1')
    expect(routed.isError).toBeFalsy()

    h.answer.mockResolvedValueOnce(null)
    const lost = await subagentAnswerTool.execute({ callId: 'cld_404', answer: 'Hello?' }, context())
    expect(lost.isError).toBe(true)
    expect(lost.content).toContain('not waiting')
  })

  it('settles a run once through the ledger', async () => {
    const result = await subagentSettleTool.execute(
      { runId: 'sub_1', status: 'succeeded', result: 'Entry points mapped.' },
      context()
    )
    expect(h.settle).toHaveBeenCalledWith({
      runId: 'sub_1',
      status: 'succeeded',
      result: 'Entry points mapped.',
      spentMicros: 0,
      parentId: 'task_1'
    })
    expect(result.content).toContain('sub_1')
    expect(result.isError).toBeFalsy()
  })

  it('reports a settle refusal instead of throwing', async () => {
    h.settle.mockRejectedValueOnce(new Error('run sub_1 already settled (succeeded)'))
    const result = await subagentSettleTool.execute(
      { runId: 'sub_1', status: 'succeeded', result: 'again' },
      context()
    )
    expect(result.isError).toBe(true)
    expect(result.content).toContain('already settled')
  })

  it('surfaces the recorded outcome when the run already settled elsewhere', async () => {
    h.settle.mockRejectedValueOnce(
      Object.assign(new Error('run sub_1 already settled (failed)'), { code: 'run_settled' })
    )
    h.getRun.mockResolvedValueOnce({
      id: 'sub_1',
      childAgentId: 'teammate_9',
      status: 'failed',
      result: 'Sub-agent could not complete.\nRunner error: provider down'
    })

    const result = await subagentSettleTool.execute(
      { runId: 'sub_1', status: 'succeeded', result: 'again' },
      context()
    )

    /* Not an error the model has to react to: the run is settled, the real
     * reason is in the ledger, and nothing is delivered a second time. */
    expect(result.isError).toBeFalsy()
    expect(result.content).toContain('already settled failed')
    expect(result.content).toContain('nothing was delivered again')
    expect(result.content).toContain('provider down')
  })

  it('keeps a still-running reap refusal as a typed error', async () => {
    h.settle.mockRejectedValueOnce(
      Object.assign(new Error('run sub_1 is still running; settle it before reaping'), {
        code: 'run_settled'
      })
    )
    h.getRun.mockResolvedValueOnce({
      id: 'sub_1',
      childAgentId: 'teammate_9',
      status: 'running',
      result: null
    })

    const result = await subagentSettleTool.execute(
      { runId: 'sub_1', status: 'succeeded', result: 'again' },
      context()
    )
    expect(result.isError).toBe(true)
    expect(result.content).toContain('still running')
  })

  it('reports a spawn fence refusal instead of throwing', async () => {
    h.spawn.mockRejectedValueOnce(
      new Error('spawn refused: depth 1 exceeds the delegation cap of 0')
    )
    const result = await subagentSpawnTool.execute({ slotName: 'scout', mandate }, context())
    expect(result.isError).toBe(true)
    expect(result.content).toContain('delegation cap')
  })

  it('asks a person before spawning a mandate that can write', async () => {
    const result = await subagentSpawnTool.execute(
      { slotName: 'scout', mandate: { ...mandate, writablePrefixes: ['reports'] } },
      context()
    )
    expect(h.approvalRequest).toHaveBeenCalledTimes(1)
    const [taskId, card] = h.approvalRequest.mock.calls[0] as [string, Record<string, unknown>]
    expect(taskId).toBe('task_1')
    expect(card).toMatchObject({ tool: 'subagent_spawn', risk: 'high', allowAlways: false })
    expect(String(card.details)).toContain('writable prefixes')
    expect(card.review).toMatchObject({ kind: 'library-page', destination: 'slot scout' })
    expect(String((card.review as { content?: string }).content)).toContain('Definition of done')
    expect(h.spawn).toHaveBeenCalled()
    expect(result.isError).toBeFalsy()
  })

  it('spawns nothing when the person declines the privileged spawn', async () => {
    h.approvalRequest.mockResolvedValueOnce(false)
    const result = await subagentSpawnTool.execute(
      { slotName: 'scout', mandate: { ...mandate, writablePrefixes: ['reports'] } },
      context()
    )
    expect(h.spawn).not.toHaveBeenCalled()
    expect(result.isError).toBe(true)
    expect(result.content).toContain('did not approve')
  })

  it('refuses a privileged nested spawn with no human surface instead of asking', async () => {
    const result = await subagentSpawnTool.execute(
      { slotName: 'scout', mandate: { ...mandate, writablePrefixes: ['reports'] } },
      context({ actor: 'subagent' })
    )
    expect(h.approvalRequest).not.toHaveBeenCalled()
    expect(h.spawn).not.toHaveBeenCalled()
    expect(result.isError).toBe(true)
    expect(result.content).toContain('no human surface')
  })

  it('does not ask a person for a read-only mandate', async () => {
    await subagentSpawnTool.execute({ slotName: 'scout', mandate }, context())
    expect(h.approvalRequest).not.toHaveBeenCalled()
  })

  it('declares an execution card for a mandate that can run commands', async () => {
    await subagentSpawnTool.execute(
      { slotName: 'scout', mandate: { ...mandate, allowedTools: ['read_file', 'run_command'] } },
      context({
        grantedTools: [
          'subagent_spawn',
          'subagent_call',
          'subagent_answer',
          'subagent_settle',
          'read_file',
          'search_files',
          'run_command'
        ]
      })
    )
    expect(h.approvalRequest).toHaveBeenCalledWith(
      'task_1',
      expect.objectContaining({ effect: { sideEffect: 'execute', capability: 'shell.exec' } })
    )
  })

  it('classifies a mandate’s reach from tool metadata, failing closed on a stranger', () => {
    expect(
      spawnPrivilegeFor({ allowedTools: ['read_file', 'search_files'], writablePrefixes: [] })
    ).toBeNull()
    expect(
      spawnPrivilegeFor({ allowedTools: ['read_file', 'write_file'], writablePrefixes: [] })
    ).toMatchObject({ sideEffect: 'write' })
    expect(
      spawnPrivilegeFor({ allowedTools: ['read_file', 'run_command'], writablePrefixes: [] })
    ).toMatchObject({ sideEffect: 'execute' })
    expect(
      spawnPrivilegeFor({ allowedTools: ['read_file'], writablePrefixes: ['reports'] })
    ).toMatchObject({ sideEffect: 'write', carriers: ['writable prefixes'] })
    // A tool the registry does not know is never assumed to be a read.
    expect(
      spawnPrivilegeFor({ allowedTools: ['mystery_tool'], writablePrefixes: [] })
    ).toMatchObject({ sideEffect: 'execute' })
  })

  it('checks writable prefixes against the caller’s engine-boundary roots', () => {
    expect(writablePrefixRefusal('C:\\work', ['reports/monthly'], ['C:\\work'])).toBeNull()
    expect(writablePrefixRefusal('C:\\work', [], [])).toBeNull()
    expect(writablePrefixRefusal('C:\\work', ['reports'], ['C:\\other'])).toContain(
      'outside the folders'
    )
  })

  it('refuses a spawn whose writable prefix leaves the caller’s roots', async () => {
    const result = await subagentSpawnTool.execute(
      { slotName: 'scout', mandate: { ...mandate, writablePrefixes: ['reports'] } },
      context({ workspace: 'C:\\work', roots: ['C:\\elsewhere'] })
    )
    expect(result.isError).toBe(true)
    expect(result.content).toContain('outside the folders')
    expect(h.spawn).not.toHaveBeenCalled()
    expect(h.approvalRequest).not.toHaveBeenCalled()
  })
})
