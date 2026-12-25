/**
 * Wake Tick contract: a due agent's queued wakes are drained oldest-first
 * and dispatched exactly once, a due agent with nothing queued is
 * reported due but never dispatched, one agent's throwing dispatch does
 * not stop the next agent, and `maxPerAgent` caps a single tick's drain.
 * Agents whose timer is not due are never touched. Queue-clock driven;
 * no profile touched (the spend ledger is never read).
 */
import { describe, expect, it, vi } from 'vitest'
import { WakeQueue } from './wakeQueue'
import { runWakeTick } from './wakeTick'
import type { WakeEntry } from './wakeQueue'

const T0 = Date.UTC(2026, 11, 13, 12, 0, 0)

function makeQueue(startMs = T0) {
  let nowMs = startMs
  // coalesceWindowMs 0: every enqueue is its own entry, so drain counts
  // below are exact.
  const queue = new WakeQueue({ now: () => nowMs, coalesceWindowMs: 0 })
  return {
    queue,
    advance(ms: number) {
      nowMs += ms
    }
  }
}

describe('runWakeTick', () => {
  it('dispatches a due agent with entries and removes them from the queue', () => {
    const { queue, advance } = makeQueue()
    queue.setTimer('agent-1', 60)
    queue.enqueue({ agentId: 'agent-1', reason: 'assignment', taskId: 'task-1' })
    queue.enqueue({ agentId: 'agent-1', reason: 'comment', taskId: 'task-2' })
    advance(60_000)

    const dispatch = vi.fn<(agentId: string, entries: WakeEntry[]) => void>()
    const result = runWakeTick(queue, dispatch)

    expect(result.dueAgents).toEqual(['agent-1'])
    expect(result.dispatched).toHaveLength(1)
    expect(result.dispatched[0]!.agentId).toBe('agent-1')
    expect(result.dispatched[0]!.entries.map((entry) => entry.taskId)).toEqual([
      'task-1',
      'task-2'
    ])
    expect(dispatch).toHaveBeenCalledTimes(1)
    expect(dispatch).toHaveBeenCalledWith('agent-1', result.dispatched[0]!.entries)
    expect(queue.pendingCount('agent-1')).toBe(0)
    expect(queue.peek('agent-1')).toEqual([])
  })

  it('reports a due agent with no entries as due but never dispatches it', () => {
    const { queue, advance } = makeQueue()
    queue.setTimer('agent-1', 60)
    advance(60_000)

    const dispatch = vi.fn<(agentId: string, entries: WakeEntry[]) => void>()
    const result = runWakeTick(queue, dispatch)

    expect(result.dueAgents).toEqual(['agent-1'])
    expect(result.dispatched).toEqual([])
    expect(dispatch).not.toHaveBeenCalled()

    // dueTimerAgents marks the timer fired even with nothing queued, so
    // the next tick does not report the agent again.
    expect(runWakeTick(queue, dispatch).dueAgents).toEqual([])
  })

  it('keeps going when dispatch throws for one agent', () => {
    const { queue, advance } = makeQueue()
    queue.setTimer('agent-1', 60)
    queue.setTimer('agent-2', 60)
    queue.enqueue({ agentId: 'agent-1', reason: 'manual', taskId: 'task-1' })
    queue.enqueue({ agentId: 'agent-2', reason: 'manual', taskId: 'task-2' })
    advance(60_000)

    const dispatch = vi.fn<(agentId: string, entries: WakeEntry[]) => void>((agentId) => {
      if (agentId === 'agent-1') throw new Error('consumer down')
    })
    const result = runWakeTick(queue, dispatch)

    expect(result.dueAgents).toEqual(['agent-1', 'agent-2'])
    expect(dispatch).toHaveBeenCalledTimes(2)
    // The failing agent is skipped from `dispatched`; the second agent
    // is still dispatched normally.
    expect(result.dispatched.map((entry) => entry.agentId)).toEqual(['agent-2'])
    expect(result.dispatched[0]!.entries.map((entry) => entry.taskId)).toEqual(['task-2'])
    // Both agents were drained before dispatch ran.
    expect(queue.pendingCount()).toBe(0)
  })

  it('respects maxPerAgent, leaving the rest queued for a later tick', () => {
    const { queue, advance } = makeQueue()
    queue.setTimer('agent-1', 60)
    queue.enqueue({ agentId: 'agent-1', reason: 'assignment', taskId: 'task-1' })
    queue.enqueue({ agentId: 'agent-1', reason: 'assignment', taskId: 'task-2' })
    queue.enqueue({ agentId: 'agent-1', reason: 'assignment', taskId: 'task-3' })
    advance(60_000)

    const dispatch = vi.fn<(agentId: string, entries: WakeEntry[]) => void>()
    const result = runWakeTick(queue, dispatch, { maxPerAgent: 2 })

    expect(result.dispatched).toHaveLength(1)
    expect(result.dispatched[0]!.entries.map((entry) => entry.taskId)).toEqual([
      'task-1',
      'task-2'
    ])
    expect(queue.pendingCount('agent-1')).toBe(1)
    expect(queue.peek('agent-1').map((entry) => entry.taskId)).toEqual(['task-3'])
  })

  it('never drains an agent whose timer is not due', () => {
    const { queue, advance } = makeQueue()
    queue.setTimer('agent-1', 60)
    queue.enqueue({ agentId: 'agent-1', reason: 'manual', taskId: 'task-1' })
    queue.enqueue({ agentId: 'agent-2', reason: 'manual', taskId: 'task-2' })
    advance(30_000)

    const dispatch = vi.fn<(agentId: string, entries: WakeEntry[]) => void>()
    const result = runWakeTick(queue, dispatch)

    expect(result).toEqual({ dueAgents: [], dispatched: [] })
    expect(dispatch).not.toHaveBeenCalled()
    expect(queue.pendingCount()).toBe(2)
  })
})
