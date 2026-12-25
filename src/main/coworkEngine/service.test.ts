import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Task } from '@shared/types'
import type { EventEnvelope } from './engine/events/schema'
import type { RunRecord } from './engine/storage/ports'
import type { CoWorkApi, RunHandle } from './engine/runtime'
import type { CoWorkModel } from './modelTransport'
import { coWorkAgentService } from './service'

/* The service is a singleton over the real store and emitter; both are
 * replaced here so a task's state can be driven directly. */
const mocks = vi.hoisted(() => ({
  tasks: new Map<string, unknown>(),
  saved: [] as unknown[],
  taskEvents: [] as unknown[]
}))

vi.mock('../store', () => ({
  store: {
    getTask: (id: string) => mocks.tasks.get(id) ?? null,
    saveTask: async (task: { id: string }) => {
      mocks.tasks.set(task.id, task)
      mocks.saved.push(task)
    },
    getPublicSettings: () => ({
      providers: [],
      defaultProviderId: null,
      defaultModel: null,
      agentName: 'Test'
    }),
    getProvider: () => undefined,
    getProviderSecret: () => undefined
  }
}))

vi.mock('../emitter', () => ({
  sendTaskEvent: (event: unknown) => {
    mocks.taskEvents.push(event)
  }
}))

vi.mock('../paths', () => ({
  getPaths: () => ({ cowork: 'C:/test-profile/cowork' }),
  ensureTaskWorkspace: (taskId: string) => `C:/test-profile/workspace/${taskId}`,
  taskWorkspace: (taskId: string) => `C:/test-profile/workspace/${taskId}`
}))

/** The private surface these regression tests drive directly. */
interface ServiceInternals {
  activeRuns: Map<string, RunHandle>
  subscriptions: Map<string, () => void>
  seenEvents: Map<string, Set<number>>
  currentRunIds: Map<string, string>
  runEngines: Map<string, string>
  queues: Map<string, Promise<void>>
  taskOps: Map<string, Promise<void>>
  runStartedAt: Map<string, string>
  storage: { runs: { list(options?: unknown): Promise<RunRecord[]> } }
  mirror(taskId: string, event: EventEnvelope): Promise<void>
  resume(taskId: string): Promise<void>
  answerAutomatically(
    taskId: string,
    questionId: string,
    choice: 'allow_once' | 'allow_session' | 'allow_always_rule' | 'deny'
  ): void
  resolveModel(task: Task): CoWorkModel
  engineFor(model: CoWorkModel): CoWorkApi
}

const service = coWorkAgentService as unknown as ServiceInternals

function makeTask(id: string, status: Task['status'] = 'paused'): Task {
  return {
    id,
    title: 'Task',
    objective: '',
    mode: 'cowork',
    status,
    permissionMode: 'ask',
    folders: [],
    messages: [],
    steps: [],
    plan: [],
    artifacts: [],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z'
  }
}

function record(runId: string, status: RunRecord['status']): RunRecord {
  return {
    runId,
    goal: 'Write a note',
    workspaceRoot: '/co-work/task_1',
    principal: 'local:user',
    status,
    mode: 'auto',
    configJson: '{}',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    endedAt: null,
    answer: null,
    failure: null,
    costUsd: 0,
    parentRunId: null
  }
}

function runEvent(runId: string, type: string, seq = 2): EventEnvelope {
  return {
    id: `evt_${seq}`,
    seq,
    runId,
    type,
    at: '2026-01-01T00:01:00.000Z',
    prevHash: null,
    hash: `hash_${seq}`,
    payload: { reason: 'Stopped by you.' }
  }
}

beforeEach(() => {
  mocks.tasks.clear()
  mocks.saved.length = 0
  mocks.taskEvents.length = 0
  for (const map of [
    service.activeRuns,
    service.subscriptions,
    service.seenEvents,
    service.currentRunIds,
    service.runEngines,
    service.queues,
    service.taskOps,
    service.runStartedAt
  ]) {
    map.clear()
  }
  delete (service as unknown as Record<string, unknown>).resolveModel
  delete (service as unknown as Record<string, unknown>).engineFor
  delete (service as unknown as Record<string, unknown>).managementEngine
})

describe('CoWorkAgentService run lifecycle', () => {
  it('releases the run handle, engine key and ledger subscription when a run is interrupted', async () => {
    const task = makeTask('task_1', 'running')
    mocks.tasks.set(task.id, task)
    const unsubscribe = vi.fn()
    service.activeRuns.set(task.id, { runId: 'run_1' } as RunHandle)
    service.runEngines.set(task.id, 'provider::model')
    service.currentRunIds.set(task.id, 'run_1')
    service.seenEvents.set(task.id, new Set())
    service.subscriptions.set(task.id, unsubscribe)

    await service.mirror(task.id, runEvent('run_1', 'run.interrupted'))

    expect(unsubscribe).toHaveBeenCalledTimes(1)
    expect(service.activeRuns.has(task.id)).toBe(false)
    expect(service.runEngines.has(task.id)).toBe(false)
    expect(service.currentRunIds.has(task.id)).toBe(false)
    expect(task.status).toBe('paused')
    expect(task.stop?.reason).toBe('Stopped by you.')
  })

  it('keeps the handle for a paused run (it stays live-resumable)', async () => {
    const task = makeTask('task_1', 'running')
    mocks.tasks.set(task.id, task)
    const handle = { runId: 'run_1' } as RunHandle
    service.activeRuns.set(task.id, handle)
    service.currentRunIds.set(task.id, 'run_1')
    service.seenEvents.set(task.id, new Set())

    await service.mirror(task.id, runEvent('run_1', 'run.paused'))

    expect(service.activeRuns.get(task.id)).toBe(handle)
    expect(task.status).toBe('paused')
  })

  it('rebinds handle, cursor, seen set and subscription after a durable resume', async () => {
    const task = makeTask('task_1', 'paused')
    mocks.tasks.set(task.id, task)
    service.storage = {
      runs: { list: async () => [record('run_1', 'interrupted')] }
    }

    const staleUnsubscribe = vi.fn()
    const staleHandle = { runId: 'run_1', resume: vi.fn() } as unknown as RunHandle
    service.activeRuns.set(task.id, staleHandle)
    service.subscriptions.set(task.id, staleUnsubscribe)
    service.currentRunIds.set(task.id, 'run_1')
    service.seenEvents.set(task.id, new Set([1]))
    /* A stop's own events may still be queued: resume must let them settle
     * before it rebinds, or they would land on the new handle (same run id). */
    let drained = false
    service.queues.set(
      task.id,
      Promise.resolve().then(() => {
        drained = true
      })
    )

    const freshUnsubscribe = vi.fn()
    const freshHandle = {
      runId: 'run_2',
      subscribe: () => freshUnsubscribe
    } as unknown as RunHandle
    const resume = vi.fn(async () => {
      expect(drained).toBe(true)
      return freshHandle
    })
    service.resolveModel = () => ({
      providerId: 'provider',
      model: 'model',
      kind: 'compatible',
      apiKey: ''
    })
    service.engineFor = () => ({ resume }) as unknown as CoWorkApi

    await service.resume(task.id)

    expect(resume).toHaveBeenCalledWith('run_1')
    expect(staleHandle.resume).not.toHaveBeenCalled()
    expect(staleUnsubscribe).toHaveBeenCalledTimes(1)
    expect(service.activeRuns.get(task.id)).toBe(freshHandle)
    expect(service.subscriptions.get(task.id)).toBe(freshUnsubscribe)
    expect(service.currentRunIds.get(task.id)).toBe('run_2')
    expect(service.runEngines.get(task.id)).toBe('provider::model')
    expect(service.seenEvents.get(task.id)?.size).toBe(0)
    expect(task.status).toBe('running')
  })

  it.each(['completed', 'failed'] as const)(
    'leaves a finished task untouched when resume is asked for (%s)',
    async (status) => {
      const task = makeTask('task_1', 'paused')
      mocks.tasks.set(task.id, task)
      service.storage = {
        runs: { list: async () => [record('run_1', status)] }
      }

      await service.resume(task.id)

      expect(task.status).toBe('paused')
      expect(task.error).toBeUndefined()
      expect(task.messages).toHaveLength(0)
      expect(mocks.saved).toHaveLength(0)
    }
  )

  it('logs the auto-answer give-up instead of failing silently', async () => {
    vi.useFakeTimers()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      const respondPermission = vi.fn(async () => {
        throw new Error('unknown question')
      })
      service.activeRuns.set('task_1', { runId: 'run_1', respondPermission } as unknown as RunHandle)

      service.answerAutomatically('task_1', 'perm_1', 'allow_once')
      await vi.advanceTimersByTimeAsync(2_500)

      expect(respondPermission).toHaveBeenCalledTimes(20)
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('auto-answer gave up on permission perm_1'),
        expect.anything()
      )
    } finally {
      warn.mockRestore()
      vi.useRealTimers()
    }
  })

  /* REGRESSION: submit() read the active handle, awaited (admission, workspace,
   * save, createRun), then wrote it back. Two submits both passed the read and
   * the second overwrote the first's handle and subscription - the first engine
   * run was orphaned and its ledger listener leaked. */
  it('serializes concurrent submits so the second run replaces the first cleanly', async () => {
    const task = makeTask('task_1', 'draft')
    task.messages = [
      { id: 'msg_1', role: 'user', content: 'Do the thing', createdAt: '2026-01-01T00:00:00.000Z' } as Task['messages'][number]
    ]
    mocks.tasks.set(task.id, task)
    service.resolveModel = () => ({
      providerId: 'provider',
      model: 'model',
      kind: 'compatible',
      apiKey: ''
    })
    const firstUnsubscribe = vi.fn()
    const secondUnsubscribe = vi.fn()
    const firstHandle = {
      runId: 'run_1',
      interrupt: vi.fn(async () => undefined),
      subscribe: () => firstUnsubscribe,
      events: async () => ({ events: [], lastSeq: 0 })
    } as unknown as RunHandle
    const secondHandle = {
      runId: 'run_2',
      interrupt: vi.fn(async () => undefined),
      subscribe: () => secondUnsubscribe,
      events: async () => ({ events: [], lastSeq: 0 })
    } as unknown as RunHandle
    const createRun = vi.fn().mockResolvedValueOnce(firstHandle).mockResolvedValueOnce(secondHandle)
    service.engineFor = () => ({ createRun }) as unknown as CoWorkApi
    ;(service as unknown as { managementEngine(): unknown }).managementEngine = () => ({
      enterpriseSnapshot: async () => ({
        quotas: { maxConcurrentRuns: 0, dailyCostUsd: 0, dailyTokens: 0 },
        usage: { activeRuns: 0, costTodayUsd: 0, tokensToday: 0 },
        org: { name: 'Test' }
      })
    })

    await Promise.all([coWorkAgentService.submit(task), coWorkAgentService.submit(task)])

    expect(createRun).toHaveBeenCalledTimes(2)
    expect(firstHandle.interrupt).toHaveBeenCalledTimes(1)
    expect(firstUnsubscribe).toHaveBeenCalledTimes(1)
    expect(service.activeRuns.get(task.id)).toBe(secondHandle)
    expect(service.subscriptions.get(task.id)).toBe(secondUnsubscribe)
  })

  /* REGRESSION: resume() unsubscribed the kept handle without interrupting it,
   * and two concurrent resumes double-bound the task (two engine resumes, two
   * subscriptions, the last write winning). */
  it('interrupts the existing handle before a resume rebinds it', async () => {
    const task = makeTask('task_1', 'paused')
    mocks.tasks.set(task.id, task)
    service.storage = { runs: { list: async () => [record('run_1', 'interrupted')] } }
    const interrupt = vi.fn(async () => undefined)
    const oldUnsubscribe = vi.fn()
    service.activeRuns.set(task.id, { runId: 'run_1', interrupt } as unknown as RunHandle)
    service.subscriptions.set(task.id, oldUnsubscribe)
    service.currentRunIds.set(task.id, 'run_1')
    service.seenEvents.set(task.id, new Set())
    service.resolveModel = () => ({
      providerId: 'provider',
      model: 'model',
      kind: 'compatible',
      apiKey: ''
    })
    const freshHandle = {
      runId: 'run_2',
      subscribe: () => vi.fn()
    } as unknown as RunHandle
    service.engineFor = () => ({ resume: async () => freshHandle }) as unknown as CoWorkApi

    await coWorkAgentService.resume(task.id)

    expect(interrupt).toHaveBeenCalledTimes(1)
    expect(oldUnsubscribe).toHaveBeenCalledTimes(1)
    expect(service.activeRuns.get(task.id)).toBe(freshHandle)
  })

  it('serializes concurrent resumes so each rebind completes before the next starts', async () => {
    const task = makeTask('task_1', 'paused')
    mocks.tasks.set(task.id, task)
    service.storage = { runs: { list: async () => [record('run_1', 'interrupted')] } }
    service.resolveModel = () => ({
      providerId: 'provider',
      model: 'model',
      kind: 'compatible',
      apiKey: ''
    })
    const order: string[] = []
    let runs = 0
    const resume = vi.fn(async () => {
      order.push('start')
      await Promise.resolve()
      order.push('end')
      runs += 1
      return {
        runId: `run_${runs}`,
        subscribe: () => vi.fn()
      } as unknown as RunHandle
    })
    service.engineFor = () => ({ resume }) as unknown as CoWorkApi

    await Promise.all([coWorkAgentService.resume(task.id), coWorkAgentService.resume(task.id)])

    /* Without serialization both resumes interleave: start, start, end, end. */
    expect(order).toEqual(['start', 'end', 'start', 'end'])
  })
})
