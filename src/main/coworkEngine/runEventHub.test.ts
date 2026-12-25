import { describe, expect, it } from 'vitest'
import { RunEventHub } from './service'
import type { CoworkRunLiveEvent } from '@shared/coworkEngine'

const view = (taskId: string, seq: number): CoworkRunLiveEvent => ({
  id: `e${seq}`,
  taskId,
  seq,
  type: 'step.completed',
  at: '2026-12-13T00:00:00.000Z',
  summary: `step ${seq}`
})

describe('RunEventHub', () => {
  it('fans out per task and stops at unsubscribe', () => {
    const hub = new RunEventHub()
    const seenA: number[] = []
    const seenB: number[] = []
    const offA = hub.subscribe('task-a', (v) => seenA.push(v.seq))
    hub.subscribe('task-b', (v) => seenB.push(v.seq))

    hub.publish(view('task-a', 1))
    hub.publish(view('task-a', 2))
    hub.publish(view('task-b', 1))
    expect(seenA).toEqual([1, 2])
    expect(seenB).toEqual([1])

    offA()
    hub.publish(view('task-a', 3))
    expect(seenA).toEqual([1, 2])
    expect(hub.hasListeners('task-a')).toBe(false)
  })

  it('isolates a throwing listener from the others', () => {
    const hub = new RunEventHub()
    const seen: number[] = []
    hub.subscribe('task-a', () => {
      throw new Error('broken view')
    })
    hub.subscribe('task-a', (v) => seen.push(v.seq))
    expect(() => hub.publish(view('task-a', 7))).not.toThrow()
    expect(seen).toEqual([7])
  })
})
