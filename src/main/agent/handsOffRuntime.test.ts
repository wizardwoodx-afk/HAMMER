/**
 * The runtime's hands-off glue: the pieces of `runtime.ts` that decide, after
 * a turn, whether the run keeps going or ends with an honest reason. The
 * engine turn itself is mocked — what is proved here is continuation, honest
 * completion, stall and budget endings, transient retry with backoff, and the
 * state the task record carries for the UI.
 */
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import type { Task } from '@shared/types'
import type { TurnResult } from '../backend/core/types'
import { DEFAULT_HANDS_OFF_BUDGET } from '@shared/handsOff'
import {
  HandsOffRun,
  createHandsOffRecord,
  loadHandsOffRecord,
  upsertHandsOffState,
  HANDS_OFF_STATE,
  HANDS_OFF_CONTINUE
} from './handsOff'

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
  /* The Work engine's live run is not in the runtime's own run map; these
     are the only doors the runtime may use to see or settle it. */
  coworkEngine: {
    interrupt: vi.fn(async () => undefined),
    state: vi.fn(async () => ({ status: 'executing' as string | null }))
  }
}))

vi.mock('../store', () => ({ store: h.store }))
vi.mock('../nomos', () => ({
  LOCAL_PRINCIPAL_ID: 'local-user',
  nomosGate: () => ({ recordOutcome: vi.fn(), recordApproval: vi.fn(), identities: { revokeAgent: vi.fn(), forgetAgent: vi.fn() } })
}))
vi.mock('../approvals', () => ({ approvals: h.approvals }))
vi.mock('../sphragis', () => ({ receiptService: () => ({}), requiresReceipt: () => false, digestOfValue: () => 'd' }))
vi.mock('../emitter', () => ({ sendTaskEvent: vi.fn(), toast: vi.fn() }))
/* `root` is required: without it every `join(getPaths().root, ...)` in the code
   under test falls into a `process.cwd()` fallback and writes into the repo. */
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
vi.mock('../services/mcp', () => ({ mcpManager: { getAgentTools: () => [] } }))
vi.mock('../services/connectors', () => ({ connectorsManager: { getAgentTools: async () => [] } }))
/* `list` is part of the real service contract: auto-memory reads the ledger to
 * dedupe before it writes. A mock that only carries `promptIndex` makes
 * `processTask` throw a TypeError that the caller logs and swallows, so the
 * finished-task path silently stops covering anything. */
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
  settleHandsOffTurn(
    task: Task,
    run: unknown,
    assistantMessage: Task['messages'][number],
    result: TurnResult,
    stepsAtStart: number
  ): Promise<boolean>
  handleHandsOffTurnFailure(
    task: Task,
    run: unknown,
    assistant: Task['messages'][number] | undefined,
    error: unknown
  ): Promise<boolean>
}

const internals = agentRuntime as unknown as RuntimeInternals

function makeTask(): Task {
  return {
    id: 't1',
    title: 'Task',
    objective: 'Clean the inbox',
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

function makeRun(task: Task, budget = DEFAULT_HANDS_OFF_BUDGET) {
  const record = createHandsOffRecord(
    'Clean the inbox',
    ['Archive all newsletters', 'Flag invoices'],
    budget,
    new Date().toISOString()
  )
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

function assistantTurn(task: Task, content: string): Task['messages'][number] {
  const message = {
    id: 'msg-assistant',
    role: 'assistant' as const,
    content,
    createdAt: new Date().toISOString()
  }
  task.messages.push(message)
  return message
}

const lastUser = (task: Task) => [...task.messages].reverse().find((m) => m.role === 'user')

beforeEach(() => {
  vi.clearAllMocks()
  h.store.saveTask.mockResolvedValue(undefined)
})

afterEach(() => {
  vi.useRealTimers()
  const runs = (agentRuntime as unknown as { runs: Map<string, unknown> }).runs
  runs.clear()
})

describe('continuation', () => {
  it('runs another turn while a checkpoint stays open, without the user', async () => {
    const task = makeTask()
    const { run, record } = makeRun(task)
    const assistant = assistantTurn(task, 'Archived 40 newsletters.')

    const again = await internals.settleHandsOffTurn(task, run, assistant, turnResult({ toolCalls: 3 }), 0)
    expect(again).toBe(true)
    expect(lastUser(task)?.name).toBe(HANDS_OFF_CONTINUE)
    expect(record.turns).toBe(1)
    expect(task.stop).toBeUndefined()
  })

  it('hands the wheel back when a real user message arrived during the turn', async () => {
    const task = makeTask()
    const { run } = makeRun(task)
    ;(run.steering as { hasItems: () => boolean }).hasItems = () => true
    const assistant = assistantTurn(task, 'one more step done.')

    const again = await internals.settleHandsOffTurn(task, run, assistant, turnResult({ toolCalls: 2 }), 0)
    expect(again).toBe(false)
  })
})

describe('honest completion', () => {
  it('ends with done only when every checkpoint carries a met mark', async () => {
    const task = makeTask()
    const { run, record } = makeRun(task)
    const assistant = assistantTurn(task, 'Inbox clean. HANDS_OFF_MET: 1 and 2')

    const again = await internals.settleHandsOffTurn(task, run, assistant, turnResult({ toolCalls: 2 }), 0)
    expect(again).toBe(false)
    expect(task.status).toBe('done')
    expect(task.stop).toBeUndefined()
    expect(record.outcome?.stop).toBe('complete')
    expect(loadHandsOffRecord(task.messages)?.outcome?.stop).toBe('complete')
  })

  it('never completes on a bare declaration of victory', async () => {
    const task = makeTask()
    const { run, record } = makeRun(task, { ...DEFAULT_HANDS_OFF_BUDGET, maxStalls: 1 })
    const assistant = assistantTurn(task, 'Everything is finished, I promise.')

    const again = await internals.settleHandsOffTurn(task, run, assistant, turnResult(), 0)
    expect(again).toBe(false)
    expect(task.status).toBe('paused')
    expect(record.outcome?.stop).toBe('stalled')
    expect(task.stop?.reason).toContain('stalled')
    const note = [...task.messages].reverse().find((m) => m.role === 'assistant' && m.id !== 'msg-assistant')
    expect(note?.content).toMatch(/0 of 2/)
  })
})

describe('budget endings', () => {
  it('stops with the turn ceiling and says how far it got', async () => {
    const task = makeTask()
    const { run, record } = makeRun(task, { maxTurns: 1, maxSeconds: 1800, maxStalls: 5 })
    const assistant = assistantTurn(task, 'deep in the work.')

    const again = await internals.settleHandsOffTurn(task, run, assistant, turnResult({ toolCalls: 4 }), 0)
    expect(again).toBe(false)
    expect(record.outcome?.stop).toBe('budget')
    expect(task.status).toBe('paused')
    expect(task.stop?.reason).toMatch(/hands-off budget.*0\/2 checkpoints, 1 turns/)
  })
})

describe('transient provider failures', () => {
  it('backs off and retries the turn when nothing reached the world', async () => {
    const task = makeTask()
    const { run } = makeRun(task)
    const assistant = assistantTurn(task, '')

    vi.useFakeTimers()
    const pending = internals.handleHandsOffTurnFailure(task, run, assistant, new Error('429 Too Many Requests: rate limit'))
    await vi.runAllTimersAsync()
    const again = await pending

    expect(again).toBe(true)
    expect(run.providerRetries).toBe(1)
    expect(task.steps.some((step) => step.tool === 'hands-off:retry')).toBe(true)
    // The blank assistant row was dropped so the retry does not stack blanks.
    expect(task.messages.some((m) => m.role === 'assistant' && !m.content)).toBe(false)
  })

  it('ends blocked, not spinning, when the provider refuses on grounds', async () => {
    const task = makeTask()
    const { run, record } = makeRun(task)
    const assistant = assistantTurn(task, '')

    const again = await internals.handleHandsOffTurnFailure(task, run, assistant, new Error('401 invalid api key'))
    expect(again).toBe(false)
    expect(record.outcome?.stop).toBe('blocked')
    expect(task.stop?.reason).toContain('blocked')
    expect(task.status).toBe('paused')
  })

  it('does not re-run a turn that already streamed content', async () => {
    const task = makeTask()
    const { run, controller } = makeRun(task)
    const assistant = assistantTurn(task, 'half an answer came through')

    const again = await internals.handleHandsOffTurnFailure(task, run, assistant, new Error('connection reset by peer'))
    expect(again).toBe(true) // counted as a failed turn, then continued with fresh instructions
    expect(run.providerRetries).toBe(0) // never retried in place
    expect(controller.record.stalls).toBe(1)
    expect(task.messages.filter((m) => m.role === 'assistant')).toHaveLength(1)
  })
})

describe('opening and surfacing the goal', () => {
  it('startHandsOff seeds the record and a launch for a cowork task', async () => {
    const task = makeTask()
    task.messages = []
    h.store.getTask.mockReturnValue(task)
    const launchSpy = vi.spyOn(agentRuntime as unknown as { launch(id: string): void }, 'launch').mockImplementation(() => undefined)

    const updated = await agentRuntime.startHandsOff({ taskId: task.id, objective: 'Ship the report', criteria: ['pdf exists'] })
    const record = loadHandsOffRecord(updated.messages)
    expect(record?.goal.objective).toBe('Ship the report')
    expect(record?.goal.criteria).toEqual(['pdf exists'])
    expect(updated.messages.some((m) => m.role === 'user' && !m.hidden)).toBe(true)
    expect(updated.status).toBe('running')
    expect(launchSpy).toHaveBeenCalledWith(task.id)
    launchSpy.mockRestore()
  })

  it('startHandsOff puts the protocol in front of the model before its first answer', async () => {
    const task = makeTask()
    task.messages = []
    h.store.getTask.mockReturnValue(task)
    const launchSpy = vi.spyOn(agentRuntime as unknown as { launch(id: string): void }, 'launch').mockImplementation(() => undefined)

    const updated = await agentRuntime.startHandsOff({
      taskId: task.id,
      objective: 'Ship the report',
      criteria: ['pdf exists']
    })
    const opening = updated.messages[updated.messages.length - 1]
    expect(opening.hidden).toBe(true)
    expect(opening.name).toBe(HANDS_OFF_CONTINUE)
    expect(opening.content).toContain('Objective: Ship the report')
    expect(opening.content).toContain('[ ] 1. pdf exists')
    expect(opening.content).toContain('HANDS_OFF_MET:')

    launchSpy.mockRestore()
  })

  it('refuses a personal-engine task: hands-off is an engine capability', async () => {
    const task = makeTask()
    task.mode = 'chat' as Task['mode']
    task.engineId = 'personal'
    h.store.getTask.mockReturnValue(task)
    await expect(agentRuntime.startHandsOff({ taskId: task.id, objective: 'x' })).rejects.toThrow(/engine/)
  })

  it('the /hands-off command in sendMessage opens the goal and parses checkpoints', async () => {
    const task = makeTask()
    h.store.getTask.mockReturnValue(task)
    const launchSpy = vi.spyOn(agentRuntime as unknown as { launch(id: string): void }, 'launch').mockImplementation(() => undefined)

    const updated = await agentRuntime.sendMessage({
      taskId: task.id,
      text: '/hands-off Clean my inbox\n1. archive newsletters\n2. flag invoices'
    })
    const state = updated.messages.find((m) => m.name === HANDS_OFF_STATE)
    expect(state?.hidden).toBe(true)
    const record = loadHandsOffRecord(updated.messages)
    expect(record?.goal.objective).toBe('Clean my inbox')
    expect(record?.goal.criteria).toEqual(['archive newsletters', 'flag invoices'])
    /* Same reason as the API call: the marks only work if the model was told. */
    const opening = updated.messages[updated.messages.length - 1]
    expect(opening.name).toBe(HANDS_OFF_CONTINUE)
    expect(opening.content).toContain('[ ] 1. archive newsletters')
    expect(opening.content).toContain('HANDS_OFF_MET:')
    launchSpy.mockRestore()
  })

  it('a later message re-opens a goal that stopped honestly', async () => {
    const task = makeTask()
    const stopped = createHandsOffRecord('Clean the inbox', ['a'], DEFAULT_HANDS_OFF_BUDGET, new Date().toISOString())
    stopped.outcome = { stop: 'stalled', reason: 'spinning', at: new Date().toISOString(), turns: 9, criteriaMet: 0, criteriaTotal: 1 }
    stopped.stalls = 3
    upsertHandsOffState(task.messages, stopped)
    h.store.getTask.mockReturnValue(task)
    const launchSpy = vi.spyOn(agentRuntime as unknown as { launch(id: string): void }, 'launch').mockImplementation(() => undefined)

    await agentRuntime.sendMessage({ taskId: task.id, text: 'keep going please' })
    const record = loadHandsOffRecord(task.messages)
    expect(record?.outcome).toBeUndefined()
    expect(record?.stalls).toBe(0)
    launchSpy.mockRestore()
  })

  it('stopping a hands-off run records the cancellation as the stop reason', async () => {
    const task = makeTask()
    makeRun(task)
    h.store.getTask.mockReturnValue(task)

    await agentRuntime.stop(task.id)
    expect(task.status).toBe('paused')
    expect(task.stop?.reason).toMatch(/hands-off cancelled.*stopped by you/i)
    expect(loadHandsOffRecord(task.messages)?.outcome?.stop).toBe('cancelled')
  })

  it('getHandsOff reads the live ledger back off the task', async () => {
    const task = makeTask()
    makeRun(task)
    h.store.getTask.mockReturnValue(task)
    expect(agentRuntime.getHandsOff(task.id)?.goal.criteria).toEqual([
      'Archive all newsletters',
      'Flag invoices'
    ])
  })
})

describe('one loop per task', () => {
  const launchSpy = () =>
    vi
      .spyOn(agentRuntime as unknown as { launch(id: string): void }, 'launch')
      .mockImplementation(() => undefined)

  it('settles a live Work engine run before /hands-off starts the hands-off loop', async () => {
    const task = makeTask()
    h.store.getTask.mockReturnValue(task)
    const launch = launchSpy()

    await agentRuntime.sendMessage({ taskId: task.id, text: '/hands-off Clean my inbox' })

    expect(h.coworkEngine.interrupt).toHaveBeenCalledWith(task.id)
    expect(launch).toHaveBeenCalledWith(task.id)
    launch.mockRestore()
  })

  it('startHandsOff settles the engine run too', async () => {
    const task = makeTask()
    task.messages = []
    h.store.getTask.mockReturnValue(task)
    const launch = launchSpy()

    await agentRuntime.startHandsOff({ taskId: task.id, objective: 'Ship the report' })

    expect(h.coworkEngine.interrupt).toHaveBeenCalledWith(task.id)
    expect(launch).toHaveBeenCalledWith(task.id)
    launch.mockRestore()
  })

  it('refuses a steer on a live Work engine run instead of restarting it', async () => {
    const task = makeTask()
    h.store.getTask.mockReturnValue(task)
    h.coworkEngine.state.mockResolvedValueOnce({ status: 'executing' })
    const launch = launchSpy()

    await expect(agentRuntime.steer({ taskId: task.id, text: 'go left' })).rejects.toThrow(
      /still working/i
    )

    /* Never the silent restart: no interrupt, no launch, no transcript entry. */
    expect(h.coworkEngine.interrupt).not.toHaveBeenCalled()
    expect(launch).not.toHaveBeenCalled()
    expect(task.messages).toHaveLength(0)
    launch.mockRestore()
  })
})
