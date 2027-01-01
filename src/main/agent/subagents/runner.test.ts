import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { getPaths } from '../../paths'

/* Completed-step journal replay must not leak across cases (the seam now
   replays an identical completed step instead of re-executing it): every
   test starts from an empty step journal under the resolved test root. */
beforeEach(() => {
  rmSync(join(getPaths().root, 'step-journal'), { recursive: true, force: true })
})

interface TaskStub {
  id: string
  mode: 'chat' | 'cowork'
  providerId?: string
  model?: string
  permissionMode?: 'plan' | 'manual' | 'auto' | 'skip'
  folders?: string[]
  messages?: Array<{ role: string; content: string }>
}

const h = vi.hoisted(() => ({
  sendTaskEvent: vi.fn(),
  getPublicSettings: vi.fn(() => ({ defaultProviderId: 'p1', defaultModel: 'm1' })),
  getTask: vi.fn(
    (id: string): TaskStub => ({
      id,
      mode: 'cowork',
      providerId: undefined,
      model: undefined
    })
  ),
  listAllTasks: vi.fn(() => []),
  getProvider: vi.fn(
    (): {
      id: string
      name: string
      kind: 'anthropic' | 'openai' | 'compatible'
      baseUrl?: string
      models: string[]
      enabled: boolean
      secret?: string
    } => ({
      id: 'p1',
      name: 'Test Provider',
      kind: 'openai',
      baseUrl: 'https://api.example.test/v1',
      models: ['m1'],
      enabled: true,
      secret: 'sealed'
    })
  ),
  getProviderSecret: vi.fn(() => 'sk-test'),
  streamCompletion: vi.fn(
    async (_request: Record<string, unknown>): Promise<{ text: string; toolCalls: unknown[] }> => ({
      text: 'Summary line',
      toolCalls: []
    })
  ),
  executeGovernedTool: vi.fn(async () => ({
    content: 'governed result',
    isError: false,
    decision: 'allow' as const,
    rule: 'test-allow',
    actionId: 'act-test',
    executed: true
  })),
  /* Fixture registry: mixed side effects/approvals so the grant filter
   * (read-only, no-always, family exclusions) is exercised. Schemas are
   * hand stubs — the hoisted factory runs before imports, so no zod here. */
  fixtureTools: [
    {
      name: 'read_file',
      title: 'Read file',
      description: 'Read a file',
      inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
      schema: {
        safeParse: (value: unknown) =>
          typeof (value as { path?: unknown } | null)?.path === 'string' && (value as { path: string }).path.length > 0
            ? { success: true as const, data: value }
            : {
                success: false as const,
                error: { issues: [{ path: ['path'], message: 'path is required' }] }
              }
      },
      sideEffect: 'read',
      risk: 'low',
      approval: 'never',
      execute: vi.fn(async () => ({ content: 'raw execute should not run directly' }))
    },
    {
      name: 'list_files',
      title: 'List files',
      description: 'List files',
      inputSchema: { type: 'object', properties: {} },
      schema: { safeParse: (value: unknown) => ({ success: true as const, data: value }) },
      sideEffect: 'read',
      risk: 'low',
      approval: 'never',
      execute: vi.fn(async () => ({ content: 'listing' }))
    },
    {
      name: 'web_search',
      title: 'Web search',
      description: 'Search the web',
      inputSchema: { type: 'object', properties: { query: { type: 'string' } } },
      schema: { safeParse: (value: unknown) => ({ success: true as const, data: value }) },
      sideEffect: 'read',
      risk: 'low',
      approval: 'never',
      execute: vi.fn(async () => ({ content: 'hits' }))
    },
    {
      name: 'write_file',
      title: 'Write file',
      description: 'Write a file',
      inputSchema: { type: 'object', properties: {} },
      schema: { safeParse: (value: unknown) => ({ success: true as const, data: value }) },
      sideEffect: 'write',
      risk: 'medium',
      approval: 'policy',
      execute: vi.fn(async () => ({ content: 'must never be granted' }))
    },
    {
      name: 'vault_list_logins',
      title: 'List vault logins',
      description: 'Enumerate saved logins',
      inputSchema: { type: 'object', properties: {} },
      schema: { safeParse: (value: unknown) => ({ success: true as const, data: value }) },
      sideEffect: 'none',
      risk: 'low',
      approval: 'always',
      execute: vi.fn(async () => ({ content: 'must never be granted' }))
    },
    {
      name: 'delegate_to_subagent',
      title: 'Delegate',
      description: 'Delegate further',
      inputSchema: { type: 'object', properties: {} },
      schema: { safeParse: (value: unknown) => ({ success: true as const, data: value }) },
      sideEffect: 'read',
      risk: 'low',
      approval: 'never',
      execute: vi.fn(async () => ({ content: 'must never be granted' }))
    },
    {
      name: 'subagent_spawn',
      title: 'Spawn a sub-agent',
      description: 'Hire one ephemeral worker under a bounded mandate',
      inputSchema: { type: 'object', properties: {} },
      schema: { safeParse: (value: unknown) => ({ success: true as const, data: value }) },
      sideEffect: 'write',
      risk: 'medium',
      approval: 'policy',
      execute: vi.fn(async () => ({ content: 'spawned' }))
    },
    {
      name: 'subagent_settle',
      title: 'Settle a sub-agent run',
      description: 'Deliver a spawned worker result and reap it',
      inputSchema: { type: 'object', properties: {} },
      schema: { safeParse: (value: unknown) => ({ success: true as const, data: value }) },
      sideEffect: 'write',
      risk: 'medium',
      approval: 'policy',
      execute: vi.fn(async () => ({ content: 'settled' }))
    },
    {
      name: 'run_command',
      title: 'Run command',
      description: 'Run a shell command',
      inputSchema: { type: 'object', properties: {} },
      schema: { safeParse: (value: unknown) => ({ success: true as const, data: value }) },
      sideEffect: 'execute',
      risk: 'high',
      approval: 'always',
      execute: vi.fn(async () => ({ content: 'must never be granted' }))
    },
    /* Declared read/none but state-changing in shared kernels — the leaf
     * grant must exclude them by name/family, not by sideEffect. */
    {
      name: 'rook_permission_mode',
      title: 'Permission regime',
      description: 'Switches the shared permission regime',
      inputSchema: { type: 'object', properties: {} },
      schema: { safeParse: (value: unknown) => ({ success: true as const, data: value }) },
      sideEffect: 'none',
      risk: 'low',
      approval: 'never',
      execute: vi.fn(async () => ({ content: 'must never be granted' }))
    },
    {
      name: 'request_capability',
      title: 'Request capability',
      description: 'Activates a capability group on the parent task',
      inputSchema: { type: 'object', properties: {} },
      schema: { safeParse: (value: unknown) => ({ success: true as const, data: value }) },
      sideEffect: 'none',
      risk: 'low',
      approval: 'never',
      execute: vi.fn(async () => ({ content: 'must never be granted' }))
    },
    {
      name: 'cowork_verify_passport',
      title: 'Verify passport',
      description: 'Issues a passport in the parent kernel',
      inputSchema: { type: 'object', properties: {} },
      schema: { safeParse: (value: unknown) => ({ success: true as const, data: value }) },
      sideEffect: 'none',
      risk: 'low',
      approval: 'never',
      execute: vi.fn(async () => ({ content: 'must never be granted' }))
    },
    {
      name: 'stage_observe',
      title: 'Stage observe',
      description: 'Observes the browser stage',
      inputSchema: { type: 'object', properties: {} },
      schema: { safeParse: (value: unknown) => ({ success: true as const, data: value }) },
      sideEffect: 'read',
      risk: 'low',
      approval: 'never',
      execute: vi.fn(async () => ({ content: 'must never be granted' }))
    }
  ]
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
vi.mock('../tools/index', () => ({
  getBuiltinTools: () => h.fixtureTools,
  getBuiltinToolsForEngine: () => h.fixtureTools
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

import type { TaskEvent } from '@shared/types'
import { HandoffLedger } from './guards'
import { SubagentRegistry } from './registry'
import { MemorySubagentRunStore } from './runStore'
import {
  SubagentRunner,
  boundRunContext,
  formatCompactResult,
  resolveSubagentModelTarget
} from './runner'

function events(): Array<Extract<TaskEvent, { type: 'subagent' }>> {
  return h.sendTaskEvent.mock.calls.map((call) => call[0] as Extract<TaskEvent, { type: 'subagent' }>)
}

function request(index = 0): Record<string, unknown> {
  return h.streamCompletion.mock.calls[index][0] as Record<string, unknown>
}

function messages(index = 0): Array<Record<string, unknown>> {
  return request(index).messages as Array<Record<string, unknown>>
}

describe('SubagentRunner', () => {
  let store: MemorySubagentRunStore
  let registry: SubagentRegistry
  let runner: SubagentRunner

  beforeEach(() => {
    vi.clearAllMocks()
    h.getTask.mockImplementation((id: string) => ({ id, mode: 'cowork' }))
    h.streamCompletion.mockResolvedValue({ text: 'Summary line', toolCalls: [] })
    store = new MemorySubagentRunStore()
    registry = new SubagentRegistry(store)
    runner = new SubagentRunner(registry)
  })

  it('runs one isolated completion, emits start/end events and returns a compact report', async () => {
    h.streamCompletion.mockResolvedValueOnce({
      text: 'Summary line\n1. first finding\n2. second finding',
      toolCalls: []
    })

    const result = await runner.run({
      taskId: 't1',
      role: 'research',
      instruction: 'Find the facts about X',
      mode: 'chat'
    })

    expect(result).toEqual({
      summary: 'Summary line',
      findings: ['first finding', 'second finding'],
      artifacts: []
    })

    const sent = messages()
    expect(sent).toHaveLength(1)
    expect(sent[0]).toMatchObject({ role: 'user', content: 'Find the facts about X' })
    expect(sent[0].attachments).toBeUndefined()
    expect(sent[0].toolCalls).toBeUndefined()
    expect((request().tools as Array<{ name: string }>).map((t) => t.name)).toEqual([
      'read_file',
      'list_files',
      'web_search'
    ])
    expect(request().system).toContain('Never address the user directly')
    expect(request().system).toContain('Never delegate')
    expect(request().system).toContain('tools granted (read-only, governed): read_file, list_files, web_search')
    expect(request()).toMatchObject({ kind: 'openai', apiKey: 'sk-test', model: 'm1' })

    const emitted = events()
    expect(emitted).toHaveLength(2)
    expect(emitted[0].run.status).toBe('running')
    expect(emitted[1].run.status).toBe('completed')
    expect(emitted[1].run.result).toEqual(result)
    expect(emitted[1].run.endedAt).toBeDefined()

    const stored = registry.list('t1')
    expect(stored).toHaveLength(1)
    expect(stored[0].status).toBe('completed')
    expect(stored[0].role).toBe('research')
  })

  it('runs a markdown enterprise role with its own prompt and records the spec id', async () => {
    h.streamCompletion.mockResolvedValueOnce({
      text: 'Executive summary\n1. delegated through the markdown roster',
      toolCalls: []
    })

    const result = await runner.run({
      taskId: 't-markdown',
      role: 'research',
      instruction: 'Run the executive objective',
      markdownRole: 'ceo',
      mode: 'cowork'
    })

    expect(result.summary).toBe('Executive summary')
    expect(result.findings).toEqual(['delegated through the markdown roster'])
    expect(request().system).toContain('Chief Executive Agent')
    expect(request().system).toContain('Own the company objective')
    expect(request().system).toContain('markdown role: ceo')

    const stored = registry.list('t-markdown')[0]!
    expect(stored.role).toBe('research')
    expect(stored.markdownRole).toBe('ceo')
    expect(stored.status).toBe('completed')
  })

  it('executes a granted tool call through the governed path and feeds the result back', async () => {
    h.streamCompletion
      .mockResolvedValueOnce({
        text: '',
        toolCalls: [{ id: 'call-1', name: 'read_file', arguments: { path: 'a.txt' } }]
      })
      .mockResolvedValueOnce({ text: 'Summary line\n1. governed-result finding', toolCalls: [] })

    const result = await runner.run({
      taskId: 't-tools',
      role: 'research',
      instruction: 'Read a.txt and summarize',
      mode: 'cowork'
    })

    expect(h.executeGovernedTool).toHaveBeenCalledTimes(1)
    const governedArg = h.executeGovernedTool.mock.calls[0][0] as Record<string, unknown>
    expect((governedArg.tool as { name: string }).name).toBe('read_file')
    expect(governedArg.args).toEqual({ path: 'a.txt' })
    expect(governedArg.rawArgs).toEqual({ path: 'a.txt' })
    expect((governedArg.ctx as { allowShell: boolean }).allowShell).toBe(false)
    expect((governedArg.ctx as { actor: string }).actor).toBe('subagent')

    /* Second completion saw the tool result as a tool message. */
    const secondMessages = messages(1)
    const toolMessage = secondMessages.find((m) => m.role === 'tool')
    expect(toolMessage).toMatchObject({ toolCallId: 'call-1', name: 'read_file', content: 'governed result' })
    expect(result.summary).toBe('Summary line')
    expect(result.findings).toEqual(['governed-result finding'])

    /* The run snapshot records exactly what was granted. */
    const stored = registry.list('t-tools')[0]
    expect(stored.permissions?.grantedTools).toEqual(['read_file', 'list_files', 'web_search'])
  })

  it('never grants control-plane tools that declare none/read but mutate shared state', async () => {
    await runner.run({
      taskId: 't-control-plane',
      role: 'engineering',
      instruction: 'Check the regime',
      mode: 'cowork'
    })

    const toolNames = (request().tools as Array<{ name: string }>).map((t) => t.name)
    expect(toolNames).not.toContain('rook_permission_mode')
    expect(toolNames).not.toContain('request_capability')
    expect(toolNames).not.toContain('cowork_verify_passport')
    expect(toolNames).not.toContain('stage_observe')
    /* …while the ordinary read tools remain. */
    expect(toolNames).toContain('read_file')
  })

  it('grants the switchboard tools to a delegating coworker run, inside its mandate', async () => {
    await runner.run({
      taskId: 't-delegate',
      role: 'research',
      instruction: 'Build a helper for the parser map',
      mode: 'cowork',
      canDelegate: true,
      allowedTools: ['read_file', 'subagent_spawn']
    })

    const toolNames = (request().tools as Array<{ name: string }>).map((t) => t.name)
    expect(toolNames).toEqual(['read_file', 'subagent_spawn'])
    /* The snapshot records the real grant, not the mandate as asked. */
    expect(registry.list('t-delegate')[0].permissions?.grantedTools).toEqual([
      'read_file',
      'subagent_spawn'
    ])
  })

  it('never grants the switchboard tools to a leaf run', async () => {
    await runner.run({
      taskId: 't-leaf',
      role: 'research',
      instruction: 'Read a.txt',
      mode: 'cowork',
      allowedTools: ['read_file', 'subagent_spawn']
    })

    const toolNames = (request().tools as Array<{ name: string }>).map((t) => t.name)
    expect(toolNames).toEqual(['read_file'])
  })

  it('attenuates the switchboard grant by the mandate: a tool outside it is blocked', async () => {
    await runner.run({
      taskId: 't-mandate',
      role: 'research',
      instruction: 'Read a.txt',
      mode: 'cowork',
      canDelegate: true,
      allowedTools: ['read_file']
    })

    const toolNames = (request().tools as Array<{ name: string }>).map((t) => t.name)
    expect(toolNames).toEqual(['read_file'])
    expect(toolNames).not.toContain('subagent_spawn')
  })

  it('hands a nested worker its switchboard lineage and exact grant', async () => {
    h.streamCompletion
      .mockResolvedValueOnce({
        text: '',
        toolCalls: [{ id: 'call-ctx', name: 'read_file', arguments: { path: 'a.txt' } }]
      })
      .mockResolvedValueOnce({ text: 'Summary line', toolCalls: [] })

    await runner.run({
      taskId: 't-nested-ctx',
      role: 'research',
      instruction: 'Read a.txt',
      mode: 'cowork',
      canDelegate: true,
      delegationParentRunId: 'sub_4',
      allowedTools: ['read_file', 'subagent_spawn']
    })

    const governedArg = h.executeGovernedTool.mock.calls[0][0] as Record<string, unknown>
    const ctx = governedArg.ctx as { grantedTools?: string[]; delegationParentRunId?: string }
    expect(ctx.grantedTools).toEqual(['read_file', 'subagent_spawn'])
    expect(ctx.delegationParentRunId).toBe('sub_4')
  })

  it('does not dispatch the rest of a tool batch after the run is cancelled mid-batch', async () => {
    h.streamCompletion
      .mockResolvedValueOnce({
        text: '',
        toolCalls: [
          { id: 'call-1', name: 'read_file', arguments: { path: 'a.txt' } },
          { id: 'call-2', name: 'read_file', arguments: { path: 'b.txt' } }
        ]
      })
      .mockResolvedValue({ text: 'Summary line', toolCalls: [] })

    const startedRef: { current?: { id: string } } = {}
    h.executeGovernedTool.mockImplementationOnce(async () => {
      registry.cancel(startedRef.current!.id)
      return {
        content: 'governed result',
        isError: false,
        decision: 'allow' as const,
        rule: 'test-allow',
        actionId: 'act-test',
        executed: true
      }
    })

    const started = runner.start({ taskId: 't-cancel-batch', role: 'research', instruction: 'Read both' })
    startedRef.current = started
    const result = await runner.wait(started.id)

    expect(h.executeGovernedTool).toHaveBeenCalledTimes(1)
    expect(result.summary).toBe('Sub-agent stopped before it reported.')
    expect(registry.get(started.id)?.status).toBe('cancelled')
  })

  it('refuses an ungranted tool call without touching the governed path', async () => {
    h.streamCompletion
      .mockResolvedValueOnce({
        text: '',
        toolCalls: [{ id: 'call-x', name: 'run_command', arguments: { command: 'rm -rf /' } }]
      })
      .mockResolvedValueOnce({ text: 'Summary line', toolCalls: [] })

    await runner.run({ taskId: 't-unguarded', role: 'research', instruction: 'Try it', mode: 'cowork' })

    expect(h.executeGovernedTool).not.toHaveBeenCalled()
    const toolMessage = messages(1).find((m) => m.role === 'tool')
    expect(String(toolMessage?.content)).toContain('not granted')
  })

  it('short-circuits schema-invalid tool arguments before the governed path', async () => {
    h.streamCompletion
      .mockResolvedValueOnce({
        text: '',
        toolCalls: [{ id: 'call-bad', name: 'read_file', arguments: { path: 42 } }]
      })
      .mockResolvedValueOnce({ text: 'Summary line', toolCalls: [] })

    await runner.run({ taskId: 't-badargs', role: 'research', instruction: 'Read it', mode: 'cowork' })

    expect(h.executeGovernedTool).not.toHaveBeenCalled()
    const toolMessage = messages(1).find((m) => m.role === 'tool')
    expect(String(toolMessage?.content)).toContain('invalid arguments')
  })

  it('ends with a text-only completion when the tool budget is exhausted', async () => {
    /* Distinct path per round: re-reading the SAME file would (correctly)
       replay the completed journal step instead of executing again. */
    let round = 0
    h.streamCompletion.mockImplementation(async (req: Record<string, unknown>) => {
      const tools = req.tools as unknown[] | undefined
      if (!tools?.length) return { text: 'Final summary', toolCalls: [] }
      return {
        text: '',
        toolCalls: [{ id: 'call-loop', name: 'read_file', arguments: { path: `f${round++}.txt` } }]
      }
    })

    const result = await runner.run({
      taskId: 't-budget',
      role: 'research',
      instruction: 'Keep reading',
      mode: 'cowork'
    })

    /* research maxTurns = 3 tool rounds, then one text-only completion. */
    expect(h.executeGovernedTool).toHaveBeenCalledTimes(3)
    expect(h.streamCompletion).toHaveBeenCalledTimes(5)
    const lastRequest = h.streamCompletion.mock.calls[4][0] as Record<string, unknown>
    expect(lastRequest.tools).toEqual([])
    expect(result.summary).toBe('Final summary')
  })

  it('gates tool categories by the parent task mode in the system prompt', async () => {
    await runner.run({ taskId: 't2', role: 'verify', instruction: 'Check it', mode: 'chat' })
    let system = String(request().system)
    expect(system).toContain('parent mode: chat')
    expect(system).not.toContain('workspace')
    expect(system).not.toContain('shell')

    h.streamCompletion.mockClear()
    await runner.run({ taskId: 't3', role: 'verify', instruction: 'Check it', mode: 'cowork' })
    system = String(request().system)
    expect(system).toContain('parent mode: cowork')
    expect(system).toContain('workspace')
    expect(system).toContain('shell')
  })

  it('runs the lead as a bounded planner with read-only tools and no second orchestrator', async () => {
    await runner.run({ taskId: 't-lead', role: 'lead', instruction: 'Plan the launch', mode: 'cowork' })

    const toolNames = (request().tools as Array<{ name: string }>).map((t) => t.name)
    expect(toolNames).toContain('read_file')
    expect(toolNames).not.toContain('delegate_to_subagent')
    expect(toolNames).not.toContain('write_file')
    expect(toolNames).not.toContain('run_command')
    expect(toolNames).not.toContain('vault_list_logins')
    const system = String(request().system)
    expect(system).toContain('role tier: lead')
    expect(system).toContain('You are not a second orchestrator')
    expect(system).toContain('The user is the principal; you are staff.')
    expect(system).toContain('delegation: leaf')
    expect(registry.list('t-lead')[0].role).toBe('lead')
  })

  it('resolves a domain role to its own prompt', async () => {
    await runner.run({ taskId: 't-sec', role: 'security', instruction: 'Review the auth flow', mode: 'cowork' })
    const system = String(request().system)
    expect(system).toContain('security engineer')
    expect(system).not.toContain('chief-of-staff voice')
  })

  it('refuses an unknown role before creating a run or calling the provider', async () => {
    await expect(
      runner.run({ taskId: 't-unknown', role: 'planner' as never, instruction: 'Do it' })
    ).rejects.toThrow(/typed contract/)
    expect(registry.size).toBe(0)
    expect(h.sendTaskEvent).not.toHaveBeenCalled()
    expect(h.streamCompletion).not.toHaveBeenCalled()
  })

  it('refuses a nested handoff before creating a run or calling the provider', async () => {
    await expect(
      runner.run({ taskId: 't-nested', role: 'lead', instruction: 'Plan deeper', depth: 1 })
    ).rejects.toThrow(/depth/)
    expect(registry.size).toBe(0)
    expect(h.streamCompletion).not.toHaveBeenCalled()

    await expect(
      runner.run({ taskId: 't-nested', role: 'lead', instruction: 'Plan deeper', parentRunId: 'subagent_x' })
    ).rejects.toMatchObject({ code: 'handoff/nesting' })
    expect(registry.size).toBe(0)
    expect(h.streamCompletion).not.toHaveBeenCalled()
  })

  it('infers the mode from the task when the caller does not pass one', async () => {
    h.getTask.mockReturnValueOnce({ id: 't4', mode: 'chat' })
    await runner.run({ taskId: 't4', role: 'analyze', instruction: 'Analyze this' })
    expect(String(request().system)).toContain('parent mode: chat')
  })

  it('marks a provider failure as failed with an error and a terminal event', async () => {
    h.streamCompletion.mockRejectedValueOnce(new Error('provider down'))
    const result = await runner.run({ taskId: 't5', role: 'research', instruction: 'Go' })

    expect(result.summary).toBe('Sub-agent could not complete.')
    const stored = registry.list('t5')[0]
    expect(stored.status).toBe('failed')
    expect(stored.error).toBe('provider down')
    expect(events()[1].run.status).toBe('failed')
  })

  it('supports cancellation through the registry and keeps the run cancelled', async () => {
    let resolveCompletion: ((value: { text: string; toolCalls: unknown[] }) => void) | undefined
    h.streamCompletion.mockImplementationOnce(
      () => new Promise((resolve) => { resolveCompletion = resolve })
    )

    const pending = runner.run({ taskId: 't6', role: 'research', instruction: 'Long job' })
    // start() emits synchronously; the provider call itself is now preceded
    // by async tool resolution, so wait until it has been entered.
    const runId = events()[0].run.id
    await vi.waitFor(() => expect(resolveCompletion).toBeDefined())
    expect(registry.cancel(runId)).toBe(true)
    resolveCompletion?.({ text: 'too late', toolCalls: [] })

    const result = await pending
    expect(result.summary).toBe('Sub-agent stopped before it reported.')
    expect(registry.get(runId)?.status).toBe('cancelled')
    expect(events()[1].run.status).toBe('cancelled')
  })

  it('rejects an empty instruction before creating any run', async () => {
    await expect(
      runner.run({ taskId: 't7', role: 'research', instruction: '   ' })
    ).rejects.toThrow(/instruction/)
    expect(registry.size).toBe(0)
    expect(h.sendTaskEvent).not.toHaveBeenCalled()
    expect(h.streamCompletion).not.toHaveBeenCalled()
  })

  it('resolves the model from the task first, then the defaults', async () => {
    h.getTask.mockReturnValueOnce({
      id: 't8',
      mode: 'cowork',
      providerId: 'task-provider',
      model: 'task-model'
    })
    h.getProvider.mockReturnValueOnce({
      id: 'task-provider',
      name: 'Task Provider',
      kind: 'anthropic',
      baseUrl: undefined,
      models: ['task-model'],
      enabled: true,
      secret: 'sealed'
    })
    expect(resolveSubagentModelTarget('t8')).toEqual({
      kind: 'anthropic',
      apiKey: 'sk-test',
      baseUrl: undefined,
      model: 'task-model'
    })

    h.getProvider.mockReturnValueOnce({
      id: 'p1', name: 'None', kind: 'openai', models: [], enabled: false, secret: 'sealed'
    })
    expect(() => resolveSubagentModelTarget('t9')).toThrow(/disabled/)
  })

  it('falls back to the backend provider resolution when the stored provider has no key', () => {
    /* Stored endpoint without its own secret: the environment key for the
     * SAME endpoint is the one the main turn would use. */
    h.getProvider.mockReturnValueOnce({
      id: 'p1',
      name: 'Endpoint',
      kind: 'openai',
      baseUrl: 'https://env.example.test/v1',
      models: ['m1'],
      enabled: true
    })
    h.getProviderSecret.mockReturnValueOnce('')
    const saved = { ...process.env }
    process.env.OPENAI_BASE_URL = 'https://env.example.test/v1'
    process.env.OPENAI_API_KEY = 'env-key'
    try {
      expect(resolveSubagentModelTarget('t-env')).toEqual({
        kind: 'openai',
        apiKey: 'env-key',
        baseUrl: 'https://env.example.test/v1',
        model: 'm1'
      })
    } finally {
      process.env = saved
    }
  })

  it('never pairs an environment key with a different stored endpoint', () => {
    h.getProvider.mockReturnValueOnce({
      id: 'p1',
      name: 'Endpoint',
      kind: 'openai',
      baseUrl: 'https://stored.example.test/v1',
      models: ['m1'],
      enabled: true
    })
    h.getProviderSecret.mockReturnValueOnce('')
    const saved = { ...process.env }
    process.env.OPENAI_BASE_URL = 'https://somewhere-else.example.test/v1'
    process.env.OPENAI_API_KEY = 'env-key'
    try {
      expect(() => resolveSubagentModelTarget('t-env-mismatch')).toThrow(/API key/)
    } finally {
      process.env = saved
    }
  })

  it('records a grant-resolution failure on the run instead of leaving it running', async () => {
    h.listAllTasks.mockImplementationOnce(() => {
      throw new Error('store offline')
    })

    const result = await runner.run({
      taskId: 't-grant-fail',
      role: 'research',
      instruction: 'Read something'
    })

    expect(result.summary).toBe('Sub-agent could not complete.')
    const stored = registry.list('t-grant-fail')[0]
    expect(stored?.status).toBe('failed')
    expect(stored?.error).toContain('store offline')
    expect(events()[1].run.status).toBe('failed')
  })

  describe('provider failover', () => {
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
    function withoutProviderEnv(): () => void {
      const saved = { ...process.env }
      for (const key of PROVIDER_ENV) delete process.env[key]
      return () => {
        process.env = saved
      }
    }

    it('fails over to the next credentialed provider when the primary refuses', async () => {
      const restore = withoutProviderEnv()
      process.env.GEMINI_API_KEY_1 = 'g-key'
      h.streamCompletion
        .mockRejectedValueOnce(new Error('402 Insufficient credit balance'))
        .mockResolvedValueOnce({ text: 'Recovered summary', toolCalls: [] })
      try {
        const result = await runner.run({
          taskId: 't-failover',
          role: 'research',
          instruction: 'Do it'
        })

        expect(result.summary).toBe('Recovered summary')
        expect(h.streamCompletion).toHaveBeenCalledTimes(2)
        expect(request(1)).toMatchObject({
          kind: 'openai',
          apiKey: 'g-key',
          baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
          model: 'models/gemini-2.5-flash'
        })
        expect(registry.list('t-failover')[0].status).toBe('completed')
      } finally {
        restore()
      }
    })

    it('keeps the provider refusal as the run error when nothing can fail over', async () => {
      const restore = withoutProviderEnv()
      h.streamCompletion.mockRejectedValueOnce(new Error('402 Insufficient credit balance'))
      try {
        const result = await runner.run({
          taskId: 't-no-failover',
          role: 'research',
          instruction: 'Do it'
        })

        expect(result.summary).toBe('Sub-agent could not complete.')
        const stored = registry.list('t-no-failover')[0]
        expect(stored.status).toBe('failed')
        expect(stored.error).toContain('402')
        expect(h.streamCompletion).toHaveBeenCalledTimes(1)
      } finally {
        restore()
      }
    })

    it('does not fail over on a non-retriable provider error', async () => {
      const restore = withoutProviderEnv()
      process.env.GEMINI_API_KEY_1 = 'g-key'
      h.streamCompletion.mockRejectedValueOnce(new Error('invalid request: unknown model'))
      try {
        await runner.run({ taskId: 't-no-retry', role: 'research', instruction: 'Do it' })
        expect(h.streamCompletion).toHaveBeenCalledTimes(1)
      } finally {
        restore()
      }
    })

    it('never fails over once text was streamed (a retry would duplicate it)', async () => {
      const restore = withoutProviderEnv()
      process.env.GEMINI_API_KEY_1 = 'g-key'
      h.streamCompletion.mockImplementationOnce(async (req: Record<string, unknown>) => {
        ;(req as { onText?: (delta: string) => void }).onText?.('partial answer')
        throw new Error('402 Insufficient credit balance')
      })
      try {
        const result = await runner.run({
          taskId: 't-streamed',
          role: 'research',
          instruction: 'Do it'
        })
        expect(result.summary).toBe('Sub-agent could not complete.')
        expect(h.streamCompletion).toHaveBeenCalledTimes(1)
      } finally {
        restore()
      }
    })
  })
})

describe('durable and resumable runs', () => {
  let store: MemorySubagentRunStore
  let registry: SubagentRegistry
  let runner: SubagentRunner

  beforeEach(() => {
    vi.clearAllMocks()
    h.getTask.mockImplementation((id: string) => ({ id, mode: 'cowork' }))
    h.streamCompletion.mockResolvedValue({ text: 'Summary line', toolCalls: [] })
    store = new MemorySubagentRunStore()
    registry = new SubagentRegistry(store)
    runner = new SubagentRunner(registry)
  })

  it('resumes an existing run by id using only the run’s own turns', async () => {
    h.streamCompletion.mockResolvedValueOnce({ text: 'First summary\n1. first finding', toolCalls: [] })
    await runner.run({ taskId: 't-resume', role: 'research', instruction: 'Original instruction' })
    const runId = registry.list('t-resume')[0].id

    // The parent task has its own conversation; none of it may reach the run.
    h.getTask.mockReturnValue({
      id: 't-resume',
      mode: 'cowork',
      messages: [{ role: 'user', content: 'PARENT SECRET' }]
    })
    h.streamCompletion.mockResolvedValueOnce({ text: 'Second summary\n1. continued', toolCalls: [] })

    const result = await runner.resume({ runId, instruction: 'Now expand finding one' })

    expect(result).toEqual({ summary: 'Second summary', findings: ['continued'], artifacts: [] })
    const sent = messages(1)
    expect(sent.map((message) => message.role)).toEqual(['user', 'assistant', 'user'])
    expect(sent.map((message) => message.content)).toEqual([
      'Original instruction',
      'First summary\n1. first finding',
      'Now expand finding one'
    ])
    for (const message of sent) expect(String(message.content)).not.toContain('PARENT SECRET')

    const run = registry.get(runId)
    expect(run?.id).toBe(runId)
    expect(run?.status).toBe('completed')
    expect(run?.instruction).toBe('Now expand finding one')
    expect(run?.turns?.map((turn) => turn.role)).toEqual(['user', 'assistant', 'user', 'assistant'])
  })

  it('resumes a run after a simulated restart from the durable store', async () => {
    h.streamCompletion.mockResolvedValueOnce({ text: 'Before restart', toolCalls: [] })
    await runner.run({ taskId: 't-restart', role: 'verify', instruction: 'Check the thing' })
    const runId = registry.list('t-restart')[0].id

    // A new process: fresh registry and runner over the same durable records.
    const restartedRegistry = new SubagentRegistry(store)
    const restartedRunner = new SubagentRunner(restartedRegistry)
    h.streamCompletion.mockResolvedValueOnce({ text: 'After restart', toolCalls: [] })

    const result = await restartedRunner.resume({ runId, instruction: 'Continue checking' })
    expect(result.summary).toBe('After restart')
    expect(restartedRegistry.get(runId)?.id).toBe(runId)
    expect(messages(1)[0]).toMatchObject({ content: 'Check the thing' })
  })

  it('resumes a run left running by a crash instead of refusing it forever', async () => {
    await store.save({
      id: 'subagent_crashed',
      taskId: 't-crash',
      role: 'research',
      instruction: 'Interrupted',
      status: 'running',
      startedAt: '2026-12-01T10:00:00.000Z',
      turns: [{ role: 'user', content: 'Interrupted', at: '2026-12-01T10:00:00.000Z' }]
    })
    const restartedRegistry = new SubagentRegistry(store)
    const restartedRunner = new SubagentRunner(restartedRegistry)
    h.streamCompletion.mockResolvedValueOnce({ text: 'Recovered', toolCalls: [] })

    const result = await restartedRunner.resume({
      runId: 'subagent_crashed',
      instruction: 'Continue after crash'
    })
    expect(result.summary).toBe('Recovered')
    expect(messages().map((message) => message.content)).toEqual([
      'Interrupted',
      'Continue after crash'
    ])
    expect(restartedRegistry.get('subagent_crashed')?.status).toBe('completed')
  })

  it('refuses an unknown run id before calling the provider', async () => {
    await expect(
      runner.resume({ runId: 'subagent_missing', instruction: 'Continue' })
    ).rejects.toMatchObject({ code: 'run/unknown' })
    expect(h.streamCompletion).not.toHaveBeenCalled()
    expect(registry.size).toBe(0)
  })

  it('resumes a legacy record that never stored its turns', async () => {
    await store.save({
      id: 'subagent_legacy',
      taskId: 't-legacy',
      role: 'research',
      instruction: 'Old instruction',
      status: 'completed',
      startedAt: '2026-12-01T10:00:00.000Z',
      endedAt: '2026-12-01T10:01:00.000Z',
      result: { summary: 'Old summary', findings: ['old finding'] }
    })
    h.streamCompletion.mockResolvedValueOnce({ text: 'New summary', toolCalls: [] })

    const result = await runner.resume({ runId: 'subagent_legacy', instruction: 'Continue' })
    expect(result.summary).toBe('New summary')
    expect(messages().map((message) => message.content)).toEqual([
      'Old instruction',
      'Old summary\n1. old finding',
      'Continue'
    ])
  })

  it('refuses to resume a run that is still running', async () => {
    let resolveCompletion: ((value: { text: string; toolCalls: unknown[] }) => void) | undefined
    h.streamCompletion.mockImplementationOnce(
      () => new Promise((resolve) => { resolveCompletion = resolve })
    )
    const started = runner.start({ taskId: 't-busy', role: 'research', instruction: 'Slow' })
    await expect(
      runner.resume({ runId: started.id, instruction: 'Again' })
    ).rejects.toMatchObject({ code: 'run/busy' })
    await vi.waitFor(() => expect(resolveCompletion).toBeDefined())
    expect(registry.cancel(started.id)).toBe(true)
    resolveCompletion?.({ text: 'late', toolCalls: [] })
    await runner.wait(started.id)
  })

  it('bounds resumed context by turns and characters, keeping the newest turn', () => {
    const turns = [
      { role: 'user' as const, content: 'founding', at: 't0' },
      ...Array.from({ length: 20 }, (_, i) => ({
        role: 'user' as const,
        content: `turn ${i} ${'x'.repeat(10)}`,
        at: `t${i + 1}`
      }))
    ]
    const bounded = boundRunContext(turns, 5, 10_000)
    expect(bounded).toHaveLength(5)
    expect(bounded[0].content).toBe('founding')
    expect(bounded[bounded.length - 1].content).toBe(turns[turns.length - 1].content)

    const tight = boundRunContext(turns, 12, 80)
    expect(tight[0].content).toBe('founding')
    expect(tight[tight.length - 1].content).toBe(turns[turns.length - 1].content)
    const total = tight.reduce((sum, turn) => sum + turn.content.length, 0)
    expect(total).toBeLessThanOrEqual(80)
  })
})

describe('background runs', () => {
  let store: MemorySubagentRunStore
  let registry: SubagentRegistry
  let runner: SubagentRunner

  beforeEach(() => {
    vi.clearAllMocks()
    h.getTask.mockImplementation((id: string) => ({ id, mode: 'cowork' }))
    store = new MemorySubagentRunStore()
    registry = new SubagentRegistry(store)
    runner = new SubagentRunner(registry)
  })

  it('starts a run, returns its id immediately, and exposes status and result', async () => {
    let resolveCompletion: ((value: { text: string; toolCalls: unknown[] }) => void) | undefined
    h.streamCompletion.mockImplementationOnce(
      () => new Promise((resolve) => { resolveCompletion = resolve })
    )

    const started = runner.start({ taskId: 't-bg', role: 'research', instruction: 'Background job' })
    expect(started.id).toMatch(/^subagent_/)
    expect(started.status).toBe('running')
    expect(registry.get(started.id)?.status).toBe('running')
    expect((await store.load(started.id))?.status).toBe('running')

    await vi.waitFor(() => expect(resolveCompletion).toBeDefined())
    resolveCompletion?.({ text: 'Background summary', toolCalls: [] })
    const result = await runner.wait(started.id)
    expect(result.summary).toBe('Background summary')
    expect(registry.get(started.id)?.status).toBe('completed')
    await registry.flush()
    expect((await store.load(started.id))?.status).toBe('completed')
    // wait still works after the run settled.
    await expect(runner.wait(started.id)).resolves.toMatchObject({ summary: 'Background summary' })
  })

  it('cancel aborts the underlying provider call of a background run', async () => {
    let signal: AbortSignal | undefined
    h.streamCompletion.mockImplementationOnce(
      (req: { signal: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          signal = req.signal
          req.signal.addEventListener('abort', () => reject(new Error('aborted')))
        })
    )

    const started = runner.start({ taskId: 't-bgcancel', role: 'analyze', instruction: 'Long job' })
    await vi.waitFor(() => expect(signal).toBeDefined())
    expect(signal?.aborted).toBe(false)
    expect(registry.cancel(started.id)).toBe(true)
    expect(signal?.aborted).toBe(true)

    const result = await runner.wait(started.id)
    expect(result.summary).toBe('Sub-agent stopped before it reported.')
    expect(registry.get(started.id)?.status).toBe('cancelled')
  })

  it('enforces the per-call timeout as a cap, not as a user cancel', async () => {
    vi.useFakeTimers()
    try {
      h.streamCompletion.mockImplementationOnce(
        (req: { signal: AbortSignal }) =>
          new Promise((_resolve, reject) => {
            req.signal.addEventListener('abort', () => reject(new Error('aborted')))
          })
      )
      const started = runner.start({
        taskId: 't-timeout',
        role: 'research',
        instruction: 'Slow job',
        timeoutMs: 1000
      })
      await vi.advanceTimersByTimeAsync(1000)
      await runner.wait(started.id)
      const run = registry.get(started.id)
      expect(run?.status).toBe('failed')
      expect(run?.error).toMatch(/timed out after 1000ms/)
    } finally {
      vi.useRealTimers()
    }
  })

  it('enforces the spend cap across runs and refuses the next handoff', async () => {
    const capped = new SubagentRunner(registry, new HandoffLedger(100))
    h.streamCompletion.mockResolvedValueOnce({
      text: 'Expensive',
      toolCalls: [],
      usage: { input: 80, output: 40, total: 120 }
    })

    const result = await capped.run({ taskId: 't-spend', role: 'research', instruction: 'First' })
    expect(result.summary).toBe('Delegation stopped by a handoff guard.')
    expect(registry.list('t-spend')[0].status).toBe('failed')
    expect(registry.list('t-spend')[0].error).toMatch(/cap/)

    await expect(
      capped.run({ taskId: 't-spend', role: 'research', instruction: 'Second' })
    ).rejects.toMatchObject({ code: 'handoff/spend-cap' })
  })
})

describe('permission inheritance in the runner', () => {
  let registry: SubagentRegistry
  let runner: SubagentRunner

  beforeEach(() => {
    vi.clearAllMocks()
    h.getTask.mockImplementation((id: string) => ({
      id,
      mode: 'cowork',
      permissionMode: 'auto',
      folders: ['C:/work']
    }))
    h.streamCompletion.mockResolvedValue({ text: 'Summary line', toolCalls: [] })
    registry = new SubagentRegistry()
    runner = new SubagentRunner(registry)
  })

  it('records a ceiling no wider than the parent and grants only claimed read tools', async () => {
    await runner.run({
      taskId: 't-perm',
      role: 'verify',
      instruction: 'Check it',
      permissions: {
        permissionMode: 'skip',
        categories: ['read', 'tests', 'workspace'],
        grantedTools: ['read_file', 'shell_exec'],
        approvedGrants: [{ tool: 'read_file', folder: 'C:/work' }],
        folders: ['C:/work', 'C:/outside']
      }
    })

    const run = registry.list('t-perm')[0]
    // The task's own mode ('auto') wins over a wider claim ('skip').
    expect(run.permissions?.permissionMode).toBe('auto')
    // Claimed grants are the ceiling: read_file was claimed, shell_exec was
    // claimed but is not a read tool, so only read_file is granted.
    expect(run.permissions?.grantedTools).toEqual(['read_file'])
    expect(run.permissions?.inheritedGrants).toEqual([])
    // A claimed folder outside the task's grant is dropped.
    expect(run.permissions?.folders).toEqual(['C:/work'])
    expect(registry.list('t-perm')[0].status).toBe('completed')
    expect((request().tools as Array<{ name: string }>).map((t) => t.name)).toEqual(['read_file'])
  })

  it('keeps the mode gate: Home withholds workspace even when the parent claims it', async () => {
    await runner.run({
      taskId: 't-perm-chat',
      role: 'engineering',
      instruction: 'Look at the code',
      mode: 'chat',
      permissions: {
        permissionMode: 'manual',
        categories: ['read', 'tests', 'workspace', 'shell'],
        grantedTools: [],
        folders: ['C:/work']
      }
    })
    const run = registry.list('t-perm-chat')[0]
    expect(run.permissions?.permissionMode).toBe('manual')
    expect(run.permissions?.categories).not.toContain('workspace')
    expect(run.permissions?.categories).not.toContain('shell')
    expect(run.permissions?.folders).toEqual([])
    const system = String(request().system)
    expect(system).not.toContain('workspace')
    expect(system).not.toContain('shell')
  })

  it('enforces a mandate tool list as an attenuation of the grant', async () => {
    await runner.run({
      taskId: 't-perm-mandate',
      role: 'research',
      instruction: 'Map the parser',
      allowedTools: ['read_file']
    })
    const run = registry.list('t-perm-mandate')[0]
    expect(run.permissions?.grantedTools).toEqual(['read_file'])
    expect((request().tools as Array<{ name: string }>).map((tool) => tool.name)).toEqual([
      'read_file'
    ])
  })

  it('treats an empty mandate tool list as no tools, not as no restriction', async () => {
    await runner.run({
      taskId: 't-perm-mandate-empty',
      role: 'research',
      instruction: 'Map the parser',
      allowedTools: []
    })
    const run = registry.list('t-perm-mandate-empty')[0]
    expect(run.permissions?.grantedTools ?? []).toEqual([])
    expect(request().tools).toEqual([])
  })
})

describe('formatCompactResult', () => {
  it('keeps the summary and a bounded number of short findings', () => {
    const text = [
      '# ' + 'x'.repeat(900),
      ...Array.from({ length: 12 }, (_, i) => `${i + 1}. ${'y'.repeat(400)}`)
    ].join('\n')
    const result = formatCompactResult(text, 1200)
    expect(result.summary.length).toBeLessThanOrEqual(600)
    expect(result.summary.endsWith('…')).toBe(true)
    expect(result.findings).toHaveLength(8)
    for (const finding of result.findings) {
      expect(finding.length).toBeLessThanOrEqual(260)
      expect(finding.startsWith('y')).toBe(true)
    }
  })

  it('handles empty output without inventing content', () => {
    expect(formatCompactResult('   \n  ', 800)).toEqual({
      summary: 'Sub-agent returned no content.',
      findings: []
    })
  })
})
