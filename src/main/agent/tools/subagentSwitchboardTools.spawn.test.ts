/**
 * The spawn path end to end through the tool door: subagent_spawn ->
 * switchboard.spawn -> hire -> runner executes -> report -> settle.
 *
 * The switchboard, the runner bridge and the sub-agent runner are the real
 * classes; only their I/O edges are fakes (a temp-dir switchboard root, fake
 * hire/submit/retire ports, a stubbed task store, a stubbed engine belt and a
 * stubbed provider stream). The test is intentionally not a mock of the
 * middle.
 *
 * Determinism: the settled report reaching the parent is the event that
 * proves the whole chain finished (the switchboard records the outcome,
 * reaps, then delivers), so the test awaits a promise the fake submit port
 * resolves instead of polling the ledger with a wall-clock deadline. Provider
 * environment variables are cleared so the runner's failover list is exactly
 * the primary - otherwise a key on the machine could rescue a run the test
 * expects to fail.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ToolContext } from './types'

interface TaskStub {
  id: string
  mode: 'chat' | 'cowork'
  engineId?: 'personal' | 'work'
  permissionMode?: 'plan' | 'manual' | 'auto' | 'skip'
  folders?: string[]
  providerId?: string
  model?: string
}

/* Env keys the backend provider resolution reads; a real key on the machine
 * would add failover targets and change the outcome of these tests. */
const PROVIDER_ENV = [
  'GEMINI_API_KEY_1',
  'GEMINI_API_KEY_2',
  'GEMINI_API_KEY_3',
  'GEMINI_API_KEY',
  'MISTRAL_API_KEY',
  'MISTRAL_API_KEY_1',
  'MISTRAL_API_KEY_3',
  'COHERE_API_KEY',
  'COHERE_API_KEY_2',
  'CEREBRAS_API_KEY',
  'CEREBRAS_API_KEY_2',
  'CEREBRAS_API_KEY_5',
  'DEEPSEEK_API_KEY',
  'OPENAI_API_KEY'
]

const h = vi.hoisted(() => ({
  sendTaskEvent: vi.fn(),
  getPublicSettings: vi.fn(() => ({ defaultProviderId: 'p1', defaultModel: 'm1' })),
  getTask: vi.fn(
    (id: string): TaskStub => ({
      id,
      mode: 'chat'
    })
  ),
  listAllTasks: vi.fn(() => []),
  getProvider: vi.fn(() => ({
    id: 'p1',
    name: 'Test Provider',
    kind: 'openai' as const,
    baseUrl: 'https://api.example.test/v1',
    models: ['m1'],
    enabled: true
  })),
  getProviderSecret: vi.fn(() => 'sk-test'),
  streamCompletion: vi.fn(async () => ({
    text: 'Mapped the parser entry points\n1. parse() at parser.ts:10',
    toolCalls: [] as unknown[]
  })),
  executeGovernedTool: vi.fn(async () => ({
    content: 'governed result',
    isError: false,
    decision: 'allow' as const,
    rule: 'test-allow',
    actionId: 'act-test',
    executed: true
  })),
  /* The engine belt is an I/O edge here: a fixture keeps this test off the
   * whole app module graph (slow to import under a loaded suite) while the
   * door, the switchboard, the bridge and the runner all stay real. */
  fixtureTools: [
    {
      name: 'read_file',
      title: 'Read file',
      description: 'Read a file',
      inputSchema: { type: 'object', properties: {} },
      sideEffect: 'read' as const,
      risk: 'low' as const,
      approval: 'never' as const,
      execute: vi.fn(async () => ({ content: 'file' }))
    },
    {
      name: 'search_files',
      title: 'Search files',
      description: 'Search files',
      inputSchema: { type: 'object', properties: {} },
      sideEffect: 'read' as const,
      risk: 'low' as const,
      approval: 'never' as const,
      execute: vi.fn(async () => ({ content: 'matches' }))
    },
    {
      name: 'subagent_spawn',
      title: 'Spawn a sub-agent',
      description: 'Spawn',
      inputSchema: { type: 'object', properties: {} },
      sideEffect: 'write' as const,
      risk: 'medium' as const,
      approval: 'policy' as const,
      execute: vi.fn(async () => ({ content: 'spawned' }))
    },
    {
      name: 'subagent_settle',
      title: 'Settle a sub-agent run',
      description: 'Settle',
      inputSchema: { type: 'object', properties: {} },
      sideEffect: 'write' as const,
      risk: 'medium' as const,
      approval: 'policy' as const,
      execute: vi.fn(async () => ({ content: 'settled' }))
    }
  ],
  agents: {} as Record<string, unknown>
}))

vi.mock('../../emitter', () => ({ sendTaskEvent: h.sendTaskEvent }))
vi.mock('../../store', () => ({
  store: {
    getPublicSettings: h.getPublicSettings,
    getTask: h.getTask,
    listAllTasks: h.listAllTasks,
    getProvider: h.getProvider,
    getProviderSecret: h.getProviderSecret
  }
}))
vi.mock('../providers', () => ({ streamCompletion: h.streamCompletion }))
vi.mock('./index', () => ({
  getBuiltinTools: () => h.fixtureTools,
  getBuiltinToolsForEngine: () => h.fixtureTools,
  engineToolRegistry: () => h.fixtureTools
}))
vi.mock('../governed', () => ({
  executeGovernedTool: h.executeGovernedTool,
  captainActionIds: (taskId: string, runId: string) => ({
    runId,
    taskId,
    actionId: 'act-test',
    agentId: 'captain',
    principalId: 'local'
  })
}))
vi.mock('../../services/agentSystems', () => ({
  get subagentSwitchboard() {
    return h.agents.subagentSwitchboard
  }
}))

import { SubagentRegistry } from '../subagents/registry'
import { SubagentRunner } from '../subagents/runner'
import { MemorySubagentRunStore } from '../subagents/runStore'
import { SubagentRunnerBridge } from '../../services/subagentRunnerBridge'
import {
  SubagentSwitchboard,
  type SubagentMandate,
  type SwitchboardPorts
} from '../../services/subagentSwitchboard'
import { subagentSpawnTool, subagentSettleTool } from './subagentSwitchboardTools'

interface Deferred<T> {
  promise: Promise<T>
  resolve: (value: T) => void
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((settle) => {
    resolve = settle
  })
  return { promise, resolve }
}

function mandate(overrides: Partial<SubagentMandate> = {}): SubagentMandate {
  return {
    objective: 'Map the parser and report its entry points',
    context: 'the parser lives under src/parser',
    budgetMicros: 1_000_000,
    timeoutMs: 60_000,
    allowedTools: ['read_file', 'search_files'],
    writablePrefixes: [],
    successCriteria: 'A list of entry points with file and line for each',
    resultRequiresApproval: false,
    ...overrides
  }
}

function context(overrides: Partial<ToolContext> = {}): ToolContext {
  return {
    task: { id: 'task_1' } as ToolContext['task'],
    workspace: 'C:\\work',
    roots: ['C:\\work'],
    allowShell: false,
    grantedTools: ['subagent_spawn', 'subagent_settle', 'read_file', 'search_files'],
    addArtifact: async () => null,
    setBrowser: () => undefined,
    setPlan: () => undefined,
    toast: () => undefined,
    ...overrides
  }
}

interface SpawnHarness {
  board: SubagentSwitchboard
  registry: SubagentRegistry
  submits: { agentId: string; prompt: string; refId: string | null; lane: string }[]
  retires: string[]
  hires: string[]
  /** Resolves with the settled report the moment it reaches the parent. */
  parentReport: Promise<string>
}

let dir: string
let savedEnv: NodeJS.ProcessEnv

beforeEach(() => {
  vi.clearAllMocks()
  savedEnv = { ...process.env }
  for (const key of PROVIDER_ENV) delete process.env[key]
  dir = mkdtempSync(join(tmpdir(), 'si-subagent-spawn-'))
  h.getTask.mockImplementation((id: string) => ({ id, mode: 'chat' }))
  h.streamCompletion.mockResolvedValue({
    text: 'Mapped the parser entry points\n1. parse() at parser.ts:10',
    toolCalls: []
  })
})

afterEach(() => {
  process.env = savedEnv
  rmSync(dir, { recursive: true, force: true })
})

function buildHarness(): SpawnHarness {
  const submits: SpawnHarness['submits'] = []
  const retires: string[] = []
  const hires: string[] = []
  const parentReport = deferred<string>()
  const registry = new SubagentRegistry(new MemorySubagentRunStore())
  const runner = new SubagentRunner(registry)
  const boardRef: { current?: SubagentSwitchboard } = {}
  const bridge = new SubagentRunnerBridge({
    runner: async () => ({
      start: (input) => runner.start(input),
      wait: (id) => runner.wait(id),
      get: async (id) => registry.load(id),
      cancel: (id) => registry.cancel(id)
    }),
    board: () => boardRef.current!,
    teammates: () => ({ get: async () => ({ name: 'Scout', engineId: 'personal' }) })
  })
  const ports: SwitchboardPorts = {
    hire: async (input) => {
      hires.push(input.name)
      return { agentId: `child_${hires.length}` }
    },
    submit: async (input) => {
      submits.push({ ...input })
      /* The settled report is delivered to the parent after the outcome is
       * recorded and the child reaped; resolving this promise is the test's
       * completion signal for the whole chain. */
      if (input.agentId === 'task_1') parentReport.resolve(input.prompt)
      return { deliveryId: `delivery_${submits.length}` }
    },
    retire: async (agentId) => {
      retires.push(agentId)
    },
    isBusy: async () => false,
    awaitOutcome: (input) => bridge.awaitOutcome(input)
  }
  const board = new SubagentSwitchboard({ rootDir: dir, ports })
  boardRef.current = board
  h.agents.subagentSwitchboard = board
  return { board, registry, submits, retires, hires, parentReport: parentReport.promise }
}

describe('subagent_spawn through the tool door', () => {
  it('runs the hired child to a report and settles it once', async () => {
    const harness = buildHarness()

    const result = await subagentSpawnTool.execute(
      { slotName: 'scout', mandate: mandate() },
      context()
    )

    expect(result.isError).toBeFalsy()
    expect(result.content).toContain('Spawned sub-agent')

    const [run] = await harness.board.list()
    const report = await harness.parentReport
    const settled = await harness.board.getRun(run.id)

    /* The child ran for real: the provider stream was called and its report
     * reached the parent exactly once, with the run settled and reaped. */
    expect(h.streamCompletion).toHaveBeenCalled()
    expect(report).toContain('Mapped the parser entry points')
    expect(settled.status).toBe('succeeded')
    expect(settled.reapedAt).not.toBeNull()
    expect(harness.submits.filter((entry) => entry.agentId === 'task_1')).toHaveLength(1)
    expect(harness.retires).toEqual(['child_1'])
  })

  it('refuses a mandate naming a tool the caller does not hold, with a typed reason', async () => {
    buildHarness()
    const result = await subagentSpawnTool.execute(
      { slotName: 'scout', mandate: mandate({ allowedTools: ['read_file', 'run_command'] }) },
      context()
    )
    expect(result.isError).toBe(true)
    expect(result.content).toContain('mandate_exceeds_parent')
    expect(result.content).toContain('run_command')
  })

  it('refuses a spawn when the caller does not hold the spawn capability', async () => {
    buildHarness()
    const result = await subagentSpawnTool.execute(
      { slotName: 'scout', mandate: mandate() },
      context({ grantedTools: ['read_file'] })
    )
    expect(result.isError).toBe(true)
    expect(result.content).toContain('spawn_forbidden')
  })

  it('reports a child that fails mid-run once, with its real reason', async () => {
    const harness = buildHarness()
    h.streamCompletion.mockRejectedValueOnce(new Error('provider down'))

    await subagentSpawnTool.execute({ slotName: 'scout', mandate: mandate() }, context())
    const [run] = await harness.board.list()
    const report = await harness.parentReport

    expect(report).toContain('provider down')
    const settled = await harness.board.getRun(run.id)
    expect(settled.status).toBe('failed')
    expect(settled.result).toContain('provider down')
    expect(harness.submits.filter((entry) => entry.agentId === 'task_1')).toHaveLength(1)

    /* The parent's settle arrives after the watcher already settled the run:
     * it reports the recorded outcome (or the idempotent no-op) instead of a
     * bare "(failed)", and never delivers the report a second time. */
    const late = await subagentSettleTool.execute(
      { runId: run.id, status: 'failed', result: 'late settle' },
      context()
    )
    expect(late.isError).toBeFalsy()
    expect(late.content).toContain(run.id)
    expect(harness.submits.filter((entry) => entry.agentId === 'task_1')).toHaveLength(1)
  })
})
