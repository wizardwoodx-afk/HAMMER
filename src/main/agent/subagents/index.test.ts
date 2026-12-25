import { rmSync } from 'node:fs'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SubagentRun } from '@shared/types'

const h = vi.hoisted(() => ({
  durable: `${process.env.TEMP || '/tmp'}/selfimpulse-subagent-index-${process.pid}`
}))

vi.mock('../../emitter', () => ({ sendTaskEvent: vi.fn() }))
vi.mock('../../store', () => ({ store: {} }))
vi.mock('../../paths', () => ({ getPaths: () => ({ durable: h.durable }) }))
vi.mock('../providers', () => ({ streamCompletion: vi.fn() }))

import { subagentService } from './index'

function makeRun(id: string, taskId: string): SubagentRun {
  return {
    id,
    taskId,
    role: 'analyze',
    instruction: 'Analyze',
    status: 'running',
    startedAt: new Date().toISOString()
  }
}

describe('subagentService', () => {
  beforeEach(() => {
    subagentService.dispose()
    for (const taskId of ['svc-a', 'svc-b']) subagentService.registry.removeForTask(taskId)
  })

  afterAll(async () => {
    await subagentService.registry.flush()
    rmSync(h.durable, { recursive: true, force: true })
  })

  it('exposes list and cancel backed by one registry', () => {
    subagentService.registry.add(makeRun('svc-1', 'svc-a'))
    subagentService.registry.add(makeRun('svc-2', 'svc-b'))

    expect(subagentService.list('svc-a').map((run) => run.id)).toEqual(['svc-1'])
    expect(subagentService.list('svc-b').map((run) => run.id)).toEqual(['svc-2'])
    expect(subagentService.cancel('svc-1')).toBe(true)
    expect(subagentService.list('svc-a')[0].status).toBe('cancelled')
    expect(subagentService.cancel('svc-1')).toBe(false)
    expect(subagentService.cancel('unknown')).toBe(false)
  })

  it('disposes every active run', () => {
    subagentService.registry.add(makeRun('svc-3', 'svc-a'))
    subagentService.dispose()
    expect(subagentService.list('svc-a')[0].status).toBe('cancelled')
  })

  it('reads a run back by id from its durable record', async () => {
    subagentService.registry.add(makeRun('svc-4', 'svc-b'))
    // Push the first run off the bounded rail; its durable record survives.
    for (let i = 5; i <= 12; i += 1) subagentService.registry.add(makeRun(`svc-${i}`, 'svc-b'))
    await subagentService.registry.flush()
    expect(subagentService.registry.get('svc-4')).toBeUndefined()

    await expect(subagentService.get('svc-4')).resolves.toMatchObject({
      id: 'svc-4',
      taskId: 'svc-b'
    })
    await expect(subagentService.get('svc-missing')).resolves.toBeUndefined()
  })
})
