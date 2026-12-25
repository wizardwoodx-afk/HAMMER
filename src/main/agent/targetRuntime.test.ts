/**
 * The runtime's target glue: a `/target` send opens the target record and the
 * hands-off goal that continues it, controls settle both ledgers without a
 * model turn, and a settled turn feeds the target real run records.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SubagentRun, Task } from '@shared/types'
import type { TurnResult } from '../backend/core/types'
import {
  HANDS_OFF_CONTINUE,
  HandsOffRun,
  createHandsOffRecord,
  loadHandsOffRecord,
  upsertHandsOffState
} from './handsOff'
import {
  TARGET_CONTINUE,
  TARGET_STATE,
  createTargetRecord,
  loadTargetRecord,
  upsertTargetState
} from '../services/targetMode'

const h = vi.hoisted(() => ({
  store: {
    getTask: vi.fn(),
    saveTask: vi.fn(async () => undefined),
    listTasks: vi.fn(() => []),
    getMemoryBehavior: vi.fn(() => ({ autoGenerate: true, global: true, project: true })),
    getPublicSettings: vi.fn(() => ({
      governance: {
        defaultRole: 'executor',
        custom: { capabilities: [], maxRisk: 'low', toolAllowlist: [], toolDenylist: [] },
        dlp: { mode: 'off', categories: [] }
      }
    }))
  },
  approvals: { request: vi.fn(), isAlwaysAllowed: vi.fn(() => false), cancelTask: vi.fn() },
  coworkEngine: {
    interrupt: vi.fn(async () => undefined),
    state: vi.fn(async () => ({ status: 'executing' as string | null }))
  },
  subagents: { list: vi.fn((): SubagentRun[] => []) }
}))

vi.mock('../store', () => ({ store: h.store }))
vi.mock('../nomos', () => ({
  LOCAL_PRINCIPAL_ID: 'local-user',
  nomosGate: () => ({ recordOutcome: vi.fn(), recordApproval: vi.fn(), identities: { revokeAgent: vi.fn(), forgetAgent: vi.fn() } })
}))
vi.mock('../approvals', () => ({ approvals: h.approvals }))
vi.mock('../sphragis', () => ({ receiptService: () => ({}), requiresReceipt: () => false, digestOfValue: () => 'd' }))
vi.mock('../emitter', () => ({ sendTaskEvent: vi.fn(), toast: vi.fn() }))
vi.mock('../paths', () => ({
  ensureTaskWorkspace: () => 'C:/ws',
  getPaths: () => ({ root: 'C:/profile', logs: 'C:/logs' })
}))
vi.mock('../audit/runtime', () => ({ runtimeAudit: { record: vi.fn(async () => true) } }))
vi.mock('../coworkControl/runtime', () => ({ authorizeNativeTaskTool: vi.fn(async () => ({ allowed: true })) }))
vi.mock('./governed', () => ({ captainActionIds: () => ({}), governToolCall: vi.fn() }))
vi.mock('./providers', () => ({ providerError: (error: unknown) => String(error) }))
vi.mock('./prompt', () => ({ buildSystemPrompt: () => '' }))
vi.mock('./tools', () => ({ getBuiltinTools: () => [], getBuiltinToolsForEngine: () => [] }))
vi.mock('./engine', () => ({ runEngineTurn: vi.fn(), toEngineHistory: () => [], turnFailureMessage: () => null }))
vi.mock('./subagents', () => ({ subagentService: h.subagents }))
vi.mock('../services/mcp', () => ({ mcpManager: { getAgentTools: () => [] } }))
vi.mock('../services/connectors', () => ({ connectorsManager: { getAgentTools: async () => [] } }))
vi.mock('../services/memory', () => ({
  memoryService: { promptIndex: async () => '', list: async () => [], add: async () => [] }
}))
vi.mock('../services/skills', () => ({ skillService: { promptIndex: async () => '', readForTool: async () => '', autoPromptIndex: async () => '' } }))
vi.mock('../services/usage', () => ({ usageService: { record: vi.fn(async () => undefined), todayTotal: async () => 0 } }))
vi.mock('../services/documents', () => ({ artifactKindForPath: () => 'text', mimeForPath: () => 'text/plain' }))
vi.mock('../backend', () => ({ getBackend: () => ({ store: { memories: {} }, publicSettings: () => ({ computerUse: false }) }) }))
vi.mock('../backend/paths', () => ({ backendSkillsDir: () => '' }))
vi.mock('../backend/provider', () => ({ Provider: class {}, resolveConfig: () => ({}) }))
vi.mock('../coworkEngine/service', () => ({ coWorkAgentService: h.coworkEngine }))

import { agentRuntime } from './runtime'

interface RuntimeInternals {
  continuationUserIndex(messages: Task['messages']): number
  settleHandsOffTurn(
    task: Task,
    run: unknown,
    assistantMessage: Task['messages'][number],
    result: TurnResult,
    stepsAtStart: number
  ): Promise<boolean>
}

const internals = agentRuntime as unknown as RuntimeInternals

function makeTask(): Task {
  return {
    id: 't1',
    title: 'Task',
    objective: 'Ship the report',
    status: 'running',
    mode: 'cowork',
    permissionMode: 'skip',
    messages: [],
    steps: [],
    plan: [],
    artifacts: [],
    folders: [],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  } as unknown as Task
}

function visible(content: string): Task['messages'][number] {
  return { id: `msg-${Math.random().toString(36).slice(2)}`, role: 'user', content, createdAt: new Date().toISOString() }
}

function turnResult(overrides: Partial<TurnResult> = {}): TurnResult {
  return {
    finalResponse: 'ok',
    messages: [],
    apiCallCount: 1,
    usage: { prompt: 0, completion: 0, total: 0 },
    toolCalls: 0,
    stopReason: 'final',
    ...overrides
  } as TurnResult
}

function makeRun(task: Task) {
  const record = createHandsOffRecord('Ship the report', [], undefined, new Date().toISOString())
  upsertHandsOffState(task.messages, record)
  const controller = new HandsOffRun(record)
  const run = {
    taskId: task.id,
    controller: new AbortController(),
    stopped: false,
    superseded: false,
    branch: 0,
    steering: { drain: () => [], commit: () => undefined, restore: () => undefined, hasItems: () => false },
    providerRetries: 0,
    handsOff: controller
  }
  const runs = (agentRuntime as unknown as { runs: Map<string, unknown> }).runs
  runs.set(task.id, run)
  return { run, controller, record }
}

beforeEach(() => {
  vi.clearAllMocks()
  h.store.saveTask.mockResolvedValue(undefined)
})

afterEach(() => {
  const runs = (agentRuntime as unknown as { runs: Map<string, unknown> }).runs
  runs.clear()
})

describe('the /target send', () => {
  it('opens the target record and the hands-off goal that continues it', async () => {
    const task = makeTask()
    h.store.getTask.mockReturnValue(task)
    const launch = vi
      .spyOn(agentRuntime as unknown as { launch(id: string): void }, 'launch')
      .mockImplementation(() => undefined)

    await agentRuntime.sendMessage({
      taskId: task.id,
      text: '/target Ship the report\n1. pdf exists'
    })

    const target = loadTargetRecord(task.messages)
    expect(target?.target).toBe('Ship the report')
    expect(target?.criteria).toEqual(['pdf exists'])
    expect(task.messages.some((message) => message.name === TARGET_STATE && message.hidden)).toBe(true)
    /* The target brief is the opening protocol, not a second hands-off brief. */
    const opening = task.messages[task.messages.length - 1]
    expect(opening.name).toBe(TARGET_CONTINUE)
    expect(opening.content).toContain('Target: Ship the report')
    const loop = loadHandsOffRecord(task.messages)
    expect(loop?.goal.objective).toBe('Ship the report')
    expect(loop?.goal.criteria).toEqual(['pdf exists'])
    expect(task.messages.some((message) => message.name === HANDS_OFF_CONTINUE)).toBe(false)
    expect(launch).toHaveBeenCalledWith(task.id)
    launch.mockRestore()
  })

  it('a control settles both ledgers, replies in-thread, and starts no turn', async () => {
    const task = makeTask()
    upsertTargetState(task.messages, createTargetRecord('Ship the report', [], new Date().toISOString()))
    upsertHandsOffState(task.messages, createHandsOffRecord('Ship the report', []))
    h.store.getTask.mockReturnValue(task)
    const launch = vi
      .spyOn(agentRuntime as unknown as { launch(id: string): void }, 'launch')
      .mockImplementation(() => undefined)

    await agentRuntime.sendMessage({ taskId: task.id, text: '/target pause' })

    expect(loadTargetRecord(task.messages)?.paused).toBe(true)
    expect(loadHandsOffRecord(task.messages)?.outcome?.stop).toBe('paused')
    const reply = [...task.messages].reverse().find((message) => message.role === 'assistant')
    expect(reply?.content).toMatch(/Target paused/)
    expect(launch).not.toHaveBeenCalled()
    launch.mockRestore()
  })

  it('refuses a control with no open target without touching the loop', async () => {
    const task = makeTask()
    const loop = createHandsOffRecord('Some other goal', [])
    upsertHandsOffState(task.messages, loop)
    h.store.getTask.mockReturnValue(task)
    const launch = vi
      .spyOn(agentRuntime as unknown as { launch(id: string): void }, 'launch')
      .mockImplementation(() => undefined)

    await agentRuntime.sendMessage({ taskId: task.id, text: '/target pause' })

    expect(loadHandsOffRecord(task.messages)?.outcome).toBeUndefined()
    const reply = [...task.messages].reverse().find((message) => message.role === 'assistant')
    expect(reply?.content).toMatch(/No target run is open/)
    launch.mockRestore()
  })
})

describe('the continuation anchor', () => {
  it('accepts the target brief and the hands-off continuation once a target is open', () => {
    const task = makeTask()
    upsertTargetState(task.messages, createTargetRecord('Ship it', []))
    task.messages.push(visible('/target Ship it'))
    task.messages.push({
      id: 'tc',
      role: 'user',
      content: 'target brief',
      createdAt: new Date().toISOString(),
      hidden: true,
      name: TARGET_CONTINUE
    })
    expect(internals.continuationUserIndex(task.messages)).toBe(task.messages.length - 1)

    task.messages.push({
      id: 'hc',
      role: 'user',
      content: 'hands-off brief',
      createdAt: new Date().toISOString(),
      hidden: true,
      name: HANDS_OFF_CONTINUE
    })
    expect(internals.continuationUserIndex(task.messages)).toBe(task.messages.length - 1)
  })

  it('keeps the hands-off rule when no target is open', () => {
    const task = makeTask()
    task.messages.push(visible('/hands-off Clean the inbox'))
    expect(internals.continuationUserIndex(task.messages)).toBe(0)
  })
})

describe('settling a target turn', () => {
  it('records a failed target and ends the loop honestly', async () => {
    const task = makeTask()
    const { run } = makeRun(task)
    upsertTargetState(task.messages, createTargetRecord('Ship the report', [], new Date().toISOString()))

    const again = await internals.settleHandsOffTurn(
      task,
      run,
      { id: 'a1', role: 'assistant', content: 'TARGET_FAILED: the API is gone', createdAt: new Date().toISOString() },
      turnResult({ toolCalls: 2 }),
      0
    )

    expect(again).toBe(false)
    expect(task.status).toBe('paused')
    expect(loadTargetRecord(task.messages)?.outcome?.stage).toBe('failed')
  })

  it('accepts a done mark only with a completed verify run from the registry', async () => {
    const task = makeTask()
    const { run } = makeRun(task)
    const startedAt = new Date().toISOString()
    upsertTargetState(task.messages, createTargetRecord('Ship the report', [], new Date().toISOString()))
    h.subagents.list.mockReturnValue([
      {
        id: 'r1',
        taskId: task.id,
        role: 'verify',
        instruction: 'check the pdf',
        status: 'completed',
        startedAt
      } as SubagentRun
    ])

    const again = await internals.settleHandsOffTurn(
      task,
      run,
      { id: 'a1', role: 'assistant', content: 'TARGET_DONE: the pdf exists and the verify run passed', createdAt: new Date().toISOString() },
      turnResult({ toolCalls: 3 }),
      0
    )

    expect(again).toBe(false)
    expect(task.status).toBe('done')
    const target = loadTargetRecord(task.messages)
    expect(target?.outcome?.stage).toBe('done')
    expect(target?.runs.map((item) => item.id)).toEqual(['r1'])
  })

  it('leaves a plain hands-off run untouched', async () => {
    const task = makeTask()
    const { run } = makeRun(task)

    const again = await internals.settleHandsOffTurn(
      task,
      run,
      { id: 'a1', role: 'assistant', content: 'still working.', createdAt: new Date().toISOString() },
      turnResult({ toolCalls: 1 }),
      0
    )

    expect(again).toBe(true)
    expect(task.messages.some((message) => message.name === TARGET_STATE)).toBe(false)
  })
})
