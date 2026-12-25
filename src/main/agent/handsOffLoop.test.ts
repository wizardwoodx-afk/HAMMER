/**
 * The hands-off loop, run for real.
 *
 * `handsOff.test.ts` covers the controller's decisions in isolation and
 * `handsOffRuntime.test.ts` covers one turn's settlement. This file drives
 * `agentRuntime` across a long horizon — the whole point of the mode — with the
 * engine turn stubbed at its seam, and proves the things nobody could see from
 * the skeleton: it keeps going well past one reply without a human, the
 * protocol reaches the model before its first answer, checkpoints only close on
 * turn evidence, an approval the run cannot get ends it instead of spinning it,
 * and the controller's private ledger is never handed to the model.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Task, TaskSummary } from '@shared/types'
import type { TurnResult } from '../backend/core/types'
import { DEFAULT_HANDS_OFF_BUDGET } from '@shared/handsOff'
import {
  HANDS_OFF_CONTINUE,
  HandsOffRun,
  createHandsOffRecord,
  loadHandsOffRecord,
  upsertHandsOffState
} from './handsOff'
import type { HandsOffRecord } from './handsOff'
import type { EngineInput } from './engine'

const h = vi.hoisted(() => ({
  store: {
    getTask: vi.fn(),
    saveTask: vi.fn(async () => undefined),
    listTasks: vi.fn(() => []),
    listAllTasks: vi.fn((): TaskSummary[] => []),
    getProvider: vi.fn(() => undefined),
    getProviderSecret: vi.fn(() => ''),
    getMemoryBehavior: vi.fn(() => ({ autoGenerate: true, global: true, project: true })),
    getPublicSettings: vi.fn(() => ({
      governance: {
        defaultRole: 'executor',
        custom: { capabilities: [], maxRisk: 'low', toolAllowlist: [], toolDenylist: [] },
        dlp: { mode: 'off', categories: [] }
      }
    }))
  },
  approvals: {
    request: vi.fn(async () => false),
    isAlwaysAllowed: vi.fn(() => false),
    cancelTask: vi.fn()
  },
  engine: { runEngineTurn: vi.fn() }
}))

vi.mock('../store', () => ({ store: h.store }))
vi.mock('../nomos', () => ({
  LOCAL_PRINCIPAL_ID: 'local-user',
  nomosGate: () => ({ recordOutcome: vi.fn(), recordApproval: vi.fn(), identities: { revokeAgent: vi.fn(), forgetAgent: vi.fn() } })
}))
vi.mock('../approvals', () => ({ approvals: h.approvals }))
vi.mock('../sphragis', () => ({ receiptService: () => ({}), requiresReceipt: () => false, digestOfValue: () => 'd' }))
vi.mock('../emitter', () => ({ sendTaskEvent: vi.fn(), toast: vi.fn() }))
/* `root` is part of the contract, not an optional extra. This mock omitted it,
   so `attendantFile()` received `undefined`, fell through to its
   `process.cwd()` branch, and wrote a real attendant.json into the repo root on
   every run. A paths mock must be a complete AppPaths, because partial ones do
   not fail loudly — they silently redirect file writes into the working tree. */
vi.mock('../paths', () => ({
  ensureTaskWorkspace: () => 'C:/ws',
  getPaths: () => ({
    root: 'C:/profile',
    logs: 'C:/logs',
    durable: 'C:/durable',
    tasks: 'C:/tasks'
  })
}))
vi.mock('../audit/runtime', () => ({ runtimeAudit: { record: vi.fn(async () => true) } }))
vi.mock('../coworkControl/runtime', () => ({ authorizeNativeTaskTool: vi.fn(async () => ({ allowed: true })) }))
vi.mock('./governed', () => ({ captainActionIds: () => ({}), governToolCall: vi.fn() }))
vi.mock('./providers', () => ({ providerError: (error: unknown) => String(error) }))
vi.mock('./prompt', () => ({ buildSystemPrompt: () => '' }))
vi.mock('./tools', () => ({ getBuiltinTools: () => [], getBuiltinToolsForEngine: () => [] }))
vi.mock('./engine', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./engine')>()
  return { ...actual, runEngineTurn: h.engine.runEngineTurn }
})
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
vi.mock('../backend', () => ({ getBackend: () => ({ store: { memories: { all: () => [], insert: () => null, remove: () => false } }, publicSettings: () => ({ computerUse: false }) }) }))
vi.mock('../backend/paths', () => ({ backendSkillsDir: () => '' }))
vi.mock('../backend/provider', () => ({
  Provider: class {
    settings = { providerId: 'stub', model: 'stub-model' }
  },
  resolveConfig: () => ({ providerId: 'stub', model: 'stub-model', apiKey: '' })
}))

import { agentRuntime } from './runtime'

const runs = (agentRuntime as unknown as { runs: Map<string, unknown> }).runs

interface RuntimeInternals {
  launch(taskId: string): void
  settleHandsOffTurn(
    task: Task,
    run: unknown,
    assistantMessage: Task['messages'][number],
    result: TurnResult,
    stepsAtStart: number
  ): Promise<boolean>
}

const internals = agentRuntime as unknown as RuntimeInternals

function turnResult(overrides: Partial<TurnResult> = {}): TurnResult {
  return {
    finalResponse: '',
    messages: [],
    apiCallCount: 1,
    usage: { prompt: 0, completion: 0, total: 0 },
    toolCalls: 0,
    stopReason: 'final',
    ...overrides
  } as TurnResult
}

interface ScriptedTurn {
  text: string
  toolCalls: number
}

/** The stubbed engine turn: it answers what the script says and reports the tool
 *  calls it claims, so the controller sees the evidence a real turn would carry. */
class Script {
  readonly prompts: string[] = []
  readonly budgets: (number | undefined)[] = []
  private index = 0

  constructor(readonly turns: ScriptedTurn[]) {}

  install(): void {
    h.engine.runEngineTurn.mockImplementation(async (input: EngineInput): Promise<TurnResult> => {
      this.prompts.push(
        input.history.map((message) => `${message.role}:${message.content ?? ''}`).join('\n')
      )
      this.prompts.push(`anchor:${input.userMessage}`)
      this.budgets.push(input.contextTokenBudget)
      const turn = this.turns[Math.min(this.index, this.turns.length - 1)]
      this.index += 1
      input.onText(turn.text)
      return {
        finalResponse: turn.text,
        messages: [],
        apiCallCount: 1,
        usage: { prompt: 400, completion: 20, total: 420 },
        toolCalls: turn.toolCalls,
        stopReason: 'final'
      }
    })
  }
}

function makeTask(): Task {
  return {
    id: 'loop-task',
    title: 'Digest',
    objective: 'Build the digest',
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

/** The opening `startHandsOff` makes: the ledger in the transcript, the brief as
 *  the anchor for the first model call. */
function seedLedger(task: Task, criteria: string[]): HandsOffRecord {
  const record = createHandsOffRecord(task.objective, criteria, DEFAULT_HANDS_OFF_BUDGET)
  task.messages.push({
    id: 'msg-objective',
    role: 'user',
    content: task.objective,
    createdAt: new Date().toISOString()
  })
  upsertHandsOffState(task.messages, record)
  task.messages.push({
    id: 'msg-brief',
    role: 'user',
    content: 'Begin now.',
    createdAt: new Date().toISOString(),
    hidden: true,
    name: HANDS_OFF_CONTINUE
  })
  return record
}

const ledger = (task: Task): HandsOffRecord | null => loadHandsOffRecord(task.messages)

/** Runs the real loop to its end: `launch` is the same entry the composer uses. */
async function runLoop(taskId: string): Promise<void> {
  internals.launch(taskId)
  const deadline = Date.now() + 30_000
  while (runs.has(taskId)) {
    if (Date.now() > deadline) throw new Error('the hands-off loop never settled')
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  await new Promise((resolve) => setTimeout(resolve, 10))
}

beforeEach(() => {
  vi.clearAllMocks()
  h.store.saveTask.mockResolvedValue(undefined)
  h.store.getProvider.mockReturnValue(undefined)
})

afterEach(() => {
  runs.clear()
})

describe('a hands-off run over a long horizon', () => {
  it('keeps going turn after turn and closes only on the last mark', async () => {
    const task = makeTask()
    h.store.getTask.mockReturnValue(task)
    seedLedger(task, ['notes/digest.md exists', 'it lists every source', 'the run reported the count'])
    const script = new Script([
      { text: 'Found 4 notes in the folder.', toolCalls: 2 },
      { text: 'Reading them now.', toolCalls: 3 },
      { text: 'Drafting.', toolCalls: 1 },
      { text: 'Checked the list against the folder.', toolCalls: 2 },
      { text: 'Counted 4 lines.', toolCalls: 1 },
      { text: 'Wrote the file. HANDS_OFF_MET: 1', toolCalls: 3 },
      { text: 'Sources are named. HANDS_OFF_MET: 2', toolCalls: 2 },
      { text: 'Four is the count. HANDS_OFF_MET: 3', toolCalls: 1 }
    ])
    script.install()

    await runLoop(task.id)

    /* The horizon is real: 8 engine turns, and no human ever replied. */
    const book = ledger(task)
    expect(book?.turns).toBe(8)
    expect(book?.outcome).toMatchObject({ stop: 'complete', criteriaMet: 3, criteriaTotal: 3 })
    expect(task.status).toBe('done')
    expect(task.stop).toBeUndefined()

    /* Every turn after the first was anchored on the controller's own brief, so
     * the model was called again in place of a user reply. */
    /* The first entry is the seeded opening; the seven after it are the briefs
     * the controller wrote in place of a user reply. */
    const briefs = task.messages
      .filter((message) => message.name === HANDS_OFF_CONTINUE)
      .slice(1)
      .map((message) => message.content)
    expect(briefs).toHaveLength(7)
    expect(briefs[0]).toContain('Objective: Build the digest')
    expect(briefs[0]).toContain('[ ] 1. notes/digest.md exists')
    expect(briefs[0]).toContain('HANDS_OFF_MET:')
    /* A met checkpoint is ticked in the next brief, so the run does not redo it. */
    expect(briefs[6]).toContain('[x] 1. notes/digest.md exists')

    /* The ledger stays on the controller's side of the bridge. */
    expect(script.prompts.join('\n')).not.toContain('hands_off_state')
    expect(script.prompts.join('\n')).not.toContain('"criteria"')
  })

  it('refuses to complete on marks with no tool run behind them', async () => {
    const task = makeTask()
    h.store.getTask.mockReturnValue(task)
    seedLedger(task, ['the report is filed'])
    const script = new Script([
      { text: 'Reading the folder.', toolCalls: 1 },
      /* Declares the checkpoint met having run nothing: prose, not evidence. */
      { text: 'Filed. HANDS_OFF_MET: 1', toolCalls: 0 },
      { text: 'Filed. HANDS_OFF_MET: 1', toolCalls: 0 }
    ])
    script.install()

    await runLoop(task.id)

    const book = ledger(task)
    expect(book?.goal.met).toEqual([])
    expect(book?.outcome?.stop).toBe('stalled')
    expect(book?.outcome?.reason).toMatch(/ran no tool, so nothing proved them/i)
    expect(task.status).toBe('paused')
    expect(task.stop?.reason).toMatch(/^hands-off stalled/)
  })

  it('ends on the approval it could not get instead of spinning the budget away', async () => {
    const task = makeTask()
    h.store.getTask.mockReturnValue(task)
    const record = seedLedger(task, ['the folder is cleaned'])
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
    /* What the tool executor does when a person says no, or lets the ask expire. */
    controller.noteDenial('delete_path')

    const first = task.messages[task.messages.length - 1]
    /* The run gets the turn it was in: the refusal is one wall, not the whole
     * building, and the model may still have other checkpoints to close. */
    expect(await internals.settleHandsOffTurn(task, run, first, turnResult({ toolCalls: 2 }), 0)).toBe(true)

    const second = {
      id: 'msg-waiting',
      role: 'assistant' as const,
      content: 'I could not delete it without permission.',
      createdAt: new Date().toISOString()
    }
    task.messages.push(second)
    const again = await internals.settleHandsOffTurn(task, run, second, turnResult({ toolCalls: 0 }), 0)

    expect(again).toBe(false)
    expect(controller.record.outcome?.stop).toBe('blocked')
    expect(controller.record.outcome?.reason).toMatch(/delete_path/)
    expect(task.status).toBe('paused')
    expect(task.stop?.reason).toMatch(/^hands-off blocked/)
    /* The turn is cut short rather than run on, and nothing was answered on the
     * user's behalf: this run never asked, so it cannot have been granted. */
    expect(run.controller.signal.aborted).toBe(true)
    expect(h.approvals.request).not.toHaveBeenCalled()
  })

  it('carries a thirty-turn run to the end and folds its own context early', async () => {
    const task = makeTask()
    h.store.getTask.mockReturnValue(task)
    seedLedger(task, ['the index is rebuilt', 'the stale rows are gone', 'the count is reported'])
    const bulky = 'A long turn of real work, logged in full. '.repeat(160)
    const turns = Array.from({ length: 30 }, (_, index) => ({ text: `Turn ${index + 1}: ${bulky}`, toolCalls: 2 }))
    turns[27] = { text: `Index rebuilt. HANDS_OFF_MET: 1 ${bulky}`, toolCalls: 2 }
    turns[28] = { text: `Stale rows gone. HANDS_OFF_MET: 2 ${bulky}`, toolCalls: 2 }
    turns[29] = { text: `There are 41 rows. HANDS_OFF_MET: 3 ${bulky}`, toolCalls: 2 }
    const script = new Script(turns)
    script.install()

    await runLoop(task.id)

    const book = ledger(task)
    expect(book?.turns).toBe(30)
    expect(book?.outcome?.stop).toBe('complete')
    expect(book?.goal.met).toEqual([0, 1, 2])
    /* A long run gets the tighter context budget; a hand asked one question does not. */
    expect(script.budgets.every((budget) => budget === 24_000)).toBe(true)
    expect(script.prompts.filter((line) => line.startsWith('anchor:'))).toHaveLength(30)
    expect(script.prompts.join('\n')).not.toContain('hands_off_state')
  })

  it('stops the goal ledger when the app closed with the run working', async () => {
    const task = makeTask()
    task.status = 'running'
    seedLedger(task, ['the index is rebuilt'])
    h.store.getTask.mockReturnValue(task)
    h.store.listAllTasks.mockReturnValue([
      {
        id: task.id,
        title: task.title,
        objective: task.objective,
        status: 'running',
        mode: 'cowork',
        createdAt: task.createdAt,
        updatedAt: task.updatedAt,
        artifactsCount: 0
      }
    ])

    await agentRuntime.reconcileInterrupted()

    const book = ledger(task)
    expect(book?.outcome?.stop).toBe('cancelled')
    expect(book?.outcome?.reason).toMatch(/app closed/i)
    expect(task.status).toBe('error')
    expect(task.stop?.reason).toMatch(/^hands-off cancelled/)
  })

  /* Stranded-paused sweep: a cowork task left `paused` with no stop reason,
   * no error and nothing running it is settled to `error` at startup;
   * deliberately paused tasks (recorded stop), chat-mode pauses and
   * recently-touched tasks are left exactly as they are. */
  const seedPaused = (task: Task, updatedAt: string): void => {
    task.status = 'paused'
    task.updatedAt = updatedAt
    h.store.getTask.mockReturnValue(task)
    h.store.listAllTasks.mockReturnValue([
      {
        id: task.id,
        title: task.title,
        objective: task.objective,
        status: 'paused',
        mode: task.mode,
        createdAt: task.createdAt,
        updatedAt,
        artifactsCount: 0
      }
    ])
  }

  it('settles a stranded paused cowork task to error at startup', async () => {
    const task = makeTask()
    seedPaused(task, new Date(Date.now() - 7_200_000).toISOString())

    const cleared = await agentRuntime.reconcileInterrupted()

    expect(cleared).toBe(1)
    expect(task.status).toBe('error')
    expect(task.error).toMatch(/send a message to continue/i)
  })

  it('resumes an interrupted normal chat on its own instead of marking it stopped', async () => {
    const task = makeTask()
    task.mode = 'chat'
    task.engineId = undefined
    task.status = 'running'
    task.messages = [
      {
        id: 'msg-user',
        role: 'user',
        content: 'build the digest',
        createdAt: new Date().toISOString()
      }
    ]
    task.steps = []
    task.plan = []
    task.artifacts = []
    h.store.getTask.mockReturnValue(task)
    h.store.listAllTasks.mockReturnValue([
      {
        id: task.id,
        title: task.title,
        objective: task.objective,
        status: 'running',
        mode: 'chat',
        createdAt: task.createdAt,
        updatedAt: task.updatedAt,
        artifactsCount: 0
      }
    ])
    const launch = vi
      .spyOn(agentRuntime as unknown as { launch: (id: string) => void }, 'launch')
      .mockImplementation(() => undefined)

    const cleared = await agentRuntime.reconcileInterrupted()

    expect(cleared).toBe(1)
    expect(task.status).toBe('running')
    expect(task.error).toBeUndefined()
    expect(launch).toHaveBeenCalledWith(task.id)
    launch.mockRestore()
  })

  it('leaves a deliberately paused task (recorded stop) alone', async () => {
    const task = makeTask()
    task.stop = { reason: 'Stopped by you', at: new Date().toISOString() }
    seedPaused(task, new Date(Date.now() - 7_200_000).toISOString())

    const cleared = await agentRuntime.reconcileInterrupted()

    expect(cleared).toBe(0)
    expect(task.status).toBe('paused')
  })

  it('leaves a recently touched paused task alone', async () => {
    const task = makeTask()
    seedPaused(task, new Date().toISOString())

    const cleared = await agentRuntime.reconcileInterrupted()

    expect(cleared).toBe(0)
    expect(task.status).toBe('paused')
  })
})
