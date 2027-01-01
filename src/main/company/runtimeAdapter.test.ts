/**
 * The company runtime adapter: a heartbeat becomes a real Work task, a
 * refusal says so, and a task left behind by a crashed dispatch is adopted
 * instead of duplicated.
 */
import { describe, expect, it, vi } from 'vitest'
import {
  createCompanyRuntimeAdapter,
  heartbeatTaskMarker,
  heartbeatTaskObjective,
  type CompanyRuntimeAdapterDeps
} from './runtimeAdapter'
import type { HeartbeatDispatchRequest } from './ports'
import type { CreateTaskInput } from '@shared/types'

function request(overrides: Partial<HeartbeatDispatchRequest> = {}): HeartbeatDispatchRequest {
  return {
    organizationId: 'org_1',
    heartbeatId: 'hb_1',
    agent: {
      id: 'agt_1',
      name: 'Ada',
      role: 'chief-of-staff',
      title: 'Chief of Staff',
      capabilities: ['memory.read', 'mission.dispatch']
    },
    trigger: 'assignment',
    triggerRef: 'task_9',
    detail: 'Review the plan and assign the next step.',
    ...overrides
  }
}

function deps(overrides: Partial<CompanyRuntimeAdapterDeps> = {}): CompanyRuntimeAdapterDeps & {
  createTask: ReturnType<typeof vi.fn>
  runTask: ReturnType<typeof vi.fn>
} {
  const createTask = vi.fn(async (_input: CreateTaskInput) => ({ id: 'task_1' }))
  const runTask = vi.fn(async (_taskId: string, _text: string) => undefined)
  return {
    createTask,
    runTask,
    permissionMode: () => 'manual',
    ...overrides
  } as CompanyRuntimeAdapterDeps & { createTask: typeof createTask; runTask: typeof runTask }
}

describe('company runtime adapter', () => {
  it('creates a cowork task from the heartbeat and starts it', async () => {
    const d = deps()
    const adapter = createCompanyRuntimeAdapter(d)

    const result = await adapter.dispatchHeartbeat(request())

    expect(result).toEqual({ accepted: true, runId: 'task_1' })
    expect(d.createTask).toHaveBeenCalledTimes(1)
    const input = d.createTask.mock.calls[0][0]
    expect(input.mode).toBe('cowork')
    expect(input.permissionMode).toBe('manual')
    expect(input.title).toContain('Ada')
    expect(input.title).toContain('Chief of Staff')
    expect(input.objective).toContain(heartbeatTaskMarker('hb_1'))
    expect(input.objective).toContain('work was assigned')
    expect(input.objective).toContain('task_9')
    expect(input.objective).toContain('Review the plan')
    expect(input.objective).toContain('memory.read')
    expect(d.runTask).toHaveBeenCalledWith('task_1', input.objective)
  })

  it('adopts a task an interrupted dispatch already created', async () => {
    const d = deps({
      findTaskByMarker: (marker) =>
        marker === heartbeatTaskMarker('hb_1') ? { id: 'task_old', status: 'running' } : undefined
    })
    const adapter = createCompanyRuntimeAdapter(d)

    expect(await adapter.dispatchHeartbeat(request())).toEqual({ accepted: true, runId: 'task_old' })
    expect(d.createTask).not.toHaveBeenCalled()
    expect(d.runTask).not.toHaveBeenCalled()
  })

  it('gives an adopted draft task its first turn', async () => {
    const d = deps({ findTaskByMarker: () => ({ id: 'task_old', status: 'draft' }) })
    const adapter = createCompanyRuntimeAdapter(d)

    await adapter.dispatchHeartbeat(request())

    expect(d.createTask).not.toHaveBeenCalled()
    expect(d.runTask).toHaveBeenCalledWith('task_old', heartbeatTaskObjective(request()))
  })

  it('reports a task-creation failure without pretending to have run anything', async () => {
    const abandonTask = vi.fn(async () => undefined)
    const d = deps({
      createTask: vi.fn(async () => {
        throw new Error('store is read-only')
      }),
      abandonTask
    })
    const adapter = createCompanyRuntimeAdapter(d)

    const result = await adapter.dispatchHeartbeat(request())

    expect(result.accepted).toBe(false)
    expect(result.reason).toContain('store is read-only')
    expect(d.runTask).not.toHaveBeenCalled()
    expect(abandonTask).not.toHaveBeenCalled()
  })

  it('abandons the created task when the run cannot be started', async () => {
    const abandonTask = vi.fn(async () => undefined)
    const d = deps({
      runTask: vi.fn(async () => {
        throw new Error('no model configured')
      }),
      abandonTask
    })
    const adapter = createCompanyRuntimeAdapter(d)

    const result = await adapter.dispatchHeartbeat(request())

    expect(result.accepted).toBe(false)
    expect(result.reason).toContain('no model configured')
    expect(abandonTask).toHaveBeenCalledWith('task_1')
  })

  it('never abandons a task it adopted', async () => {
    const abandonTask = vi.fn(async () => undefined)
    const d = deps({
      findTaskByMarker: () => ({ id: 'task_old', status: 'draft' }),
      runTask: vi.fn(async () => {
        throw new Error('engine offline')
      }),
      abandonTask
    })
    const adapter = createCompanyRuntimeAdapter(d)

    expect((await adapter.dispatchHeartbeat(request())).accepted).toBe(false)
    expect(abandonTask).not.toHaveBeenCalled()
  })
})
