import { describe, expect, it, vi } from 'vitest'
import { EventSwarmDispatcher } from './eventSwarm'

describe('EventSwarmDispatcher', () => {
  it('dispatches valid events to subscribed agents and records receipts', async () => {
    const swarm = new EventSwarmDispatcher()
    const run = vi.fn()
    swarm.subscribe('file.changed', 'scout', run)

    const receipts = await swarm.dispatch({
      kind: 'file.changed',
      entityId: 'README.md',
      instruction: 'Check doc freshness'
    })

    expect(run).toHaveBeenCalledTimes(1)
    expect(receipts[0]!.status).toBe('completed')
    expect(receipts[0]!.agentId).toBe('scout')
    expect(swarm.getReceipts().length).toBe(1)
  })

  it('deduplicates identical events within the idempotency TTL window', async () => {
    const swarm = new EventSwarmDispatcher({ idempotencyTtlMs: 30_000 })
    const run = vi.fn()
    swarm.subscribe('webhook.received', 'ops', run)

    const payload = { pr: 42 }
    const r1 = await swarm.dispatch({
      kind: 'webhook.received',
      entityId: 'repo/app',
      instruction: 'Inspect PR',
      payload
    })
    const r2 = await swarm.dispatch({
      kind: 'webhook.received',
      entityId: 'repo/app',
      instruction: 'Inspect PR',
      payload
    })

    expect(run).toHaveBeenCalledTimes(1)
    expect(r1[0]!.status).toBe('completed')
    expect(r2[0]!.status).toBe('skipped_duplicate')
  })

  it('blocks infinite agent-handoff loops via lineage hop guardrails', async () => {
    const swarm = new EventSwarmDispatcher({ maxSelfHops: 2 })
    const run = vi.fn()
    swarm.subscribe('agent.handoff', 'builder', run)

    const receipts = await swarm.dispatch({
      kind: 'agent.handoff',
      entityId: 'task-9',
      instruction: 'Continue',
      lineage: ['builder', 'reviewer', 'builder']
    })

    expect(run).not.toHaveBeenCalled()
    expect(receipts[0]!.status).toBe('blocked_loop')
  })

  it('reports no_subscriber when nothing listens to an event kind', async () => {
    const swarm = new EventSwarmDispatcher()
    const receipts = await swarm.dispatch({
      kind: 'goal.stalled',
      entityId: 'goal-1',
      instruction: 'Check stalled goal'
    })
    expect(receipts[0]!.status).toBe('no_subscriber')
  })
})
