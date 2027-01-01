import { describe, expect, it } from 'vitest'
import type { SubagentRun } from '@shared/types'
import { MAX_RUNS_PER_TASK, MAX_RUNS_TOTAL, SubagentRegistry } from './registry'
import { MemorySubagentRunStore } from './runStore'

function makeRun(id: string, taskId = 'task-a', status: SubagentRun['status'] = 'running'): SubagentRun {
  return {
    id,
    taskId,
    role: 'research',
    instruction: `instruction ${id}`,
    status,
    startedAt: new Date().toISOString()
  }
}

describe('SubagentRegistry', () => {
  it('stores, gets and lists runs per task without leaking internal objects', () => {
    const registry = new SubagentRegistry()
    registry.add(makeRun('r1', 'a'))
    registry.add(makeRun('r2', 'b'))

    expect(registry.get('r1')?.instruction).toBe('instruction r1')
    expect(registry.get('missing')).toBeUndefined()
    expect(registry.list('a').map((run) => run.id)).toEqual(['r1'])
    expect(registry.list('b').map((run) => run.id)).toEqual(['r2'])
    expect(registry.list('other')).toEqual([])

    const copy = registry.list('a')[0]
    copy.status = 'failed'
    expect(registry.get('r1')?.status).toBe('running')
  })

  it('caps runs per task without evicting other tasks', () => {
    const registry = new SubagentRegistry()
    for (let i = 1; i <= MAX_RUNS_PER_TASK + 2; i += 1) {
      registry.add(makeRun(`a${i}`, 'a'))
    }
    registry.add(makeRun('b1', 'b'))

    const aRuns = registry.list('a')
    expect(aRuns).toHaveLength(MAX_RUNS_PER_TASK)
    expect(aRuns[0].id).toBe('a3')
    expect(aRuns[aRuns.length - 1].id).toBe(`a${MAX_RUNS_PER_TASK + 2}`)
    expect(registry.list('b').map((run) => run.id)).toEqual(['b1'])
  })

  it('caps total history across tasks', () => {
    const registry = new SubagentRegistry()
    for (let i = 0; i < MAX_RUNS_TOTAL + 5; i += 1) {
      registry.add(makeRun(`r${i}`, `task-${i}`))
    }
    expect(registry.size).toBe(MAX_RUNS_TOTAL)
    expect(registry.get('r0')).toBeUndefined()
    expect(registry.get(`r${MAX_RUNS_TOTAL + 4}`)).toBeDefined()
  })

  it('updates a run and ignores unknown ids', () => {
    const registry = new SubagentRegistry()
    registry.add(makeRun('r1'))
    expect(registry.update('r1', { status: 'completed', endedAt: 'now' })?.status).toBe('completed')
    expect(registry.get('r1')?.endedAt).toBe('now')
    expect(registry.update('missing', { status: 'failed' })).toBeUndefined()
  })

  it('cancels only running runs and aborts their controller', () => {
    const registry = new SubagentRegistry()
    registry.add(makeRun('running'))
    registry.add(makeRun('done', 'task-a', 'completed'))
    const controller = new AbortController()
    registry.registerController('running', controller)

    expect(registry.cancel('running')).toBe(true)
    expect(registry.get('running')?.status).toBe('cancelled')
    expect(registry.get('running')?.endedAt).toBeDefined()
    expect(controller.signal.aborted).toBe(true)
    expect(registry.isCancelled('running')).toBe(true)

    expect(registry.cancel('done')).toBe(false)
    expect(registry.cancel('missing')).toBe(false)
  })

  it('removes a whole task and disposes active runs', () => {
    const registry = new SubagentRegistry()
    registry.add(makeRun('a1', 'a'))
    registry.add(makeRun('a2', 'a'))
    registry.add(makeRun('b1', 'b'))
    registry.removeForTask('a')
    expect(registry.list('a')).toEqual([])
    expect(registry.list('b')).toHaveLength(1)

    const controller = new AbortController()
    registry.registerController('b1', controller)
    registry.dispose()
    expect(controller.signal.aborted).toBe(true)
    expect(registry.get('b1')?.status).toBe('cancelled')
  })
})

describe('SubagentRegistry durability', () => {
  it('writes every add and update through the store', async () => {
    const store = new MemorySubagentRunStore()
    const registry = new SubagentRegistry(store)
    registry.add(makeRun('r1'))
    registry.update('r1', { status: 'completed', result: { summary: 'done', findings: [] } })
    await registry.flush()

    const stored = await store.load('r1')
    expect(stored?.status).toBe('completed')
    expect(stored?.result?.summary).toBe('done')
  })

  it('loads an evicted run back from the durable record under its own id', async () => {
    const store = new MemorySubagentRunStore()
    const registry = new SubagentRegistry(store)
    for (let i = 1; i <= MAX_RUNS_PER_TASK + 1; i += 1) registry.add(makeRun(`a${i}`, 'a'))
    await registry.flush()
    // a1 fell off the bounded rail, but its durable record survives eviction.
    expect(registry.get('a1')).toBeUndefined()
    const loaded = await registry.load('a1')
    expect(loaded?.id).toBe('a1')
    expect(registry.get('a1')?.id).toBe('a1')
    // Hydrating it did not push a live run out.
    expect(registry.list('a')).toHaveLength(MAX_RUNS_PER_TASK + 1)
  })

  it('returns undefined for an id neither the rail nor the store knows', async () => {
    const registry = new SubagentRegistry(new MemorySubagentRunStore())
    await expect(registry.load('missing')).resolves.toBeUndefined()
  })

  it('forgets durable records only when the whole task is removed', async () => {
    const store = new MemorySubagentRunStore()
    const registry = new SubagentRegistry(store)
    registry.add(makeRun('a1', 'a'))
    registry.add(makeRun('b1', 'b'))
    await registry.flush()

    registry.removeForTask('a')
    await registry.flush()
    expect(await store.load('a1')).toBeUndefined()
    expect(await store.load('b1')).toBeDefined()
  })

  it('keeps working when a durable write fails', async () => {
    const failing = {
      save: async (): Promise<void> => {
        throw new Error('disk full')
      },
      load: async (): Promise<SubagentRun | undefined> => undefined,
      list: async (): Promise<SubagentRun[]> => [],
      remove: async (): Promise<void> => undefined,
      removeForTask: async (): Promise<void> => undefined
    }
    const registry = new SubagentRegistry(failing)
    expect(() => registry.add(makeRun('r1'))).not.toThrow()
    await expect(registry.flush()).resolves.toBeUndefined()
    expect(registry.get('r1')?.status).toBe('running')
  })
})
