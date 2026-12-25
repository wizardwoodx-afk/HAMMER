import { createHash } from 'node:crypto'
import { afterEach, describe, expect, it } from 'vitest'
import type { AgentTaskQueue, QueueClaim, QueueItem, QueueLimits } from './index'
import { makeQueueHarness, type QueueHarness } from './testSupport'

const open: QueueHarness[] = []

async function harness(limits: Partial<QueueLimits> = {}): Promise<QueueHarness> {
  const made = await makeQueueHarness(limits)
  open.push(made)
  return made
}

afterEach(async () => {
  await Promise.all(open.splice(0).map((made) => made.cleanup()))
})

async function claimOrFail(
  queue: AgentTaskQueue,
  agentId: string,
  owner = 'worker'
): Promise<QueueClaim> {
  const claim = await queue.claim(agentId, owner)
  if (!claim) throw new Error(`expected a claim for ${agentId}`)
  return claim
}

async function itemById(queue: AgentTaskQueue, agentId: string, itemId: string): Promise<QueueItem> {
  const snapshot = await queue.snapshot(agentId)
  const item = snapshot.items.find((candidate) => candidate.id === itemId)
  if (!item) throw new Error(`item ${itemId} is missing from ${agentId}`)
  return item
}

describe('agent task queue', () => {
  it('claims in FIFO order and advances after each ack', async () => {
    const h = await harness()
    await h.enqueue('agent-a', 'one')
    await h.enqueue('agent-a', 'two')
    await h.enqueue('agent-a', 'three')

    const order: string[] = []
    for (;;) {
      const claim = await h.queue.claim('agent-a', 'worker')
      if (!claim) break
      order.push(claim.task.kind)
      await h.queue.ack('agent-a', claim.itemId, claim.lease.token)
    }
    expect(order).toEqual(['one', 'two', 'three'])
  })

  it('does not let a backed-off head block the items behind it', async () => {
    const h = await harness()
    await h.enqueue('agent-a', 'retrying')
    await h.enqueue('agent-a', 'next')
    const first = await claimOrFail(h.queue, 'agent-a')
    await h.queue.nack('agent-a', first.itemId, first.lease.token, { error: 'boom' })

    const second = await claimOrFail(h.queue, 'agent-a')
    expect(second.task.kind).toBe('next')
    expect(second.itemId).not.toBe(first.itemId)
  })

  it('leases one item exclusively per agent', async () => {
    const h = await harness()
    await h.enqueue('agent-a', 'one')
    await h.enqueue('agent-a', 'two')

    const first = await claimOrFail(h.queue, 'agent-a', 'worker-1')
    expect(await h.queue.claim('agent-a', 'worker-2')).toBeNull()

    await h.queue.ack('agent-a', first.itemId, first.lease.token)
    const second = await claimOrFail(h.queue, 'agent-a', 'worker-2')
    expect(second.itemId).not.toBe(first.itemId)
  })

  it('reclaims an expired lease with backoff and rejects the stale token', async () => {
    const h = await harness()
    await h.enqueue('agent-a', 'slow')
    const first = await claimOrFail(h.queue, 'agent-a')

    h.advance(60_001)
    const report = await h.queue.recover('agent-a')
    expect(report.retriedLeases).toEqual([{ itemId: first.itemId, attempts: 1 }])
    expect(await h.queue.claim('agent-a', 'worker-2')).toBeNull()

    h.advance(1_000)
    const second = await claimOrFail(h.queue, 'agent-a', 'worker-2')
    expect(second.itemId).toBe(first.itemId)
    expect(second.attempt).toBe(2)
    await expect(h.queue.ack('agent-a', first.itemId, first.lease.token)).rejects.toMatchObject({
      code: 'queue/lease-mismatch'
    })
  })

  it('records a SHA-256 integrity hash of the declared artifact on ack', async () => {
    const h = await harness()
    await h.enqueue('agent-a', 'report')
    const claim = await claimOrFail(h.queue, 'agent-a')
    const content = 'héllo' // 5 characters, 6 UTF-8 bytes
    const item = await h.queue.ack('agent-a', claim.itemId, claim.lease.token, {
      artifact: { content, name: 'greeting.txt', mimeType: 'text/plain' },
      summary: 'done'
    })

    expect(item.status).toBe('succeeded')
    expect(item.lease).toBeNull()
    expect(item.artifact).toEqual({
      sha256: createHash('sha256').update(Buffer.from(content, 'utf8')).digest('hex'),
      bytes: 6,
      name: 'greeting.txt',
      mimeType: 'text/plain',
      recordedAt: h.at()
    })
    expect(item.summary).toBe('done')
    expect(item.finishedAt).toBe(h.at())
  })

  it('hashes Uint8Array artifact content byte for byte', async () => {
    const h = await harness()
    await h.enqueue('agent-a', 'binary', {})
    const claim = await claimOrFail(h.queue, 'agent-a')
    const bytes = new Uint8Array([0, 1, 2, 250])
    const item = await h.queue.ack('agent-a', claim.itemId, claim.lease.token, {
      artifact: { content: bytes }
    })
    expect(item.artifact?.bytes).toBe(4)
    expect(item.artifact?.sha256).toBe(createHash('sha256').update(bytes).digest('hex'))
  })

  it('never double-acks: concurrent acks with the same token settle exactly once', async () => {
    const h = await harness()
    await h.enqueue('agent-a', 'once')
    const claim = await claimOrFail(h.queue, 'agent-a')
    const results = await Promise.allSettled([
      h.queue.ack('agent-a', claim.itemId, claim.lease.token),
      h.queue.ack('agent-a', claim.itemId, claim.lease.token)
    ])
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
    expect(results.filter((result) => result.status === 'rejected')).toHaveLength(1)
  })

  it('retries with bounded exponential backoff', async () => {
    const h = await harness({ maxAttempts: 10, backoffBaseMs: 1_000, backoffMaxMs: 2_500 })
    const enqueued = await h.enqueue('agent-a', 'flaky')

    let claim = await claimOrFail(h.queue, 'agent-a')
    await h.queue.nack('agent-a', claim.itemId, claim.lease.token, { error: 'boom' })
    expect((await itemById(h.queue, 'agent-a', enqueued.id)).nextEligibleAt).toBe(
      new Date(Date.parse(h.at()) + 1_000).toISOString()
    )

    h.advance(1_000)
    claim = await claimOrFail(h.queue, 'agent-a')
    await h.queue.nack('agent-a', claim.itemId, claim.lease.token)
    expect((await itemById(h.queue, 'agent-a', enqueued.id)).nextEligibleAt).toBe(
      new Date(Date.parse(h.at()) + 2_000).toISOString()
    )

    h.advance(2_000)
    claim = await claimOrFail(h.queue, 'agent-a')
    await h.queue.nack('agent-a', claim.itemId, claim.lease.token)
    // 4s would exceed the cap, so it is clamped to 2.5s.
    expect((await itemById(h.queue, 'agent-a', enqueued.id)).nextEligibleAt).toBe(
      new Date(Date.parse(h.at()) + 2_500).toISOString()
    )
  })

  it('fails terminally once maxAttempts is exhausted', async () => {
    const h = await harness({ maxAttempts: 2 })
    await h.enqueue('agent-a', 'doomed')
    const first = await claimOrFail(h.queue, 'agent-a')
    await h.queue.nack('agent-a', first.itemId, first.lease.token)
    h.advance(1_000)
    const second = await claimOrFail(h.queue, 'agent-a')
    const failed = await h.queue.nack('agent-a', second.itemId, second.lease.token, { error: 'still broken' })
    expect(failed.status).toBe('failed')
    expect(failed.lease).toBeNull()
    expect(failed.lastError).toBe('still broken')
    expect(await h.queue.claim('agent-a', 'worker')).toBeNull()
  })

  it('fails immediately when nack is marked non-retryable', async () => {
    const h = await harness()
    await h.enqueue('agent-a', 'fatal')
    const claim = await claimOrFail(h.queue, 'agent-a')
    const failed = await h.queue.nack('agent-a', claim.itemId, claim.lease.token, {
      retryable: false,
      error: 'schema rejected'
    })
    expect(failed.status).toBe('failed')
    expect(failed.nextEligibleAt).toBeNull()
  })

  it('pauses claims, keeps accepting work, and persists the flag', async () => {
    const h = await harness()
    await h.queue.pause('agent-a')
    await h.enqueue('agent-a', 'waiting')
    expect(await h.queue.claim('agent-a', 'worker')).toBeNull()

    const restarted = h.reopen()
    expect((await restarted.snapshot('agent-a')).paused).toBe(true)
    await restarted.resume('agent-a')
    expect(await restarted.claim('agent-a', 'worker')).not.toBeNull()
  })

  it('cancels a queued item and refuses to cancel it twice', async () => {
    const h = await harness()
    const item = await h.enqueue('agent-a', 'queued')
    const cancelled = await h.queue.cancel('agent-a', item.id, 'user cancelled')
    expect(cancelled.status).toBe('cancelled')
    expect(cancelled.lastError).toBe('user cancelled')
    expect(await h.queue.claim('agent-a', 'worker')).toBeNull()
    await expect(h.queue.cancel('agent-a', item.id)).rejects.toMatchObject({ code: 'queue/terminal' })
  })

  it('cancels a running item and revokes its lease', async () => {
    const h = await harness()
    await h.enqueue('agent-a', 'running')
    const claim = await claimOrFail(h.queue, 'agent-a')
    const cancelled = await h.queue.cancel('agent-a', claim.itemId)
    expect(cancelled.status).toBe('cancelled')
    expect(cancelled.lease).toBeNull()
    await expect(h.queue.ack('agent-a', claim.itemId, claim.lease.token)).rejects.toMatchObject({
      code: 'queue/not-claimable'
    })
  })

  it('reassigns a queued item to the tail of another agent queue', async () => {
    const h = await harness()
    await h.enqueue('agent-b', 'already-here')
    const item = await h.enqueue('agent-a', 'move-me')

    const moved = await h.queue.reassign('agent-a', item.id, 'agent-b')
    expect(moved.agentId).toBe('agent-b')
    expect(moved.transferIn).toMatchObject({ fromAgentId: 'agent-a' })
    expect(moved.transferOut).toBeNull()
    expect((await h.queue.snapshot('agent-a')).items).toHaveLength(0)

    const first = await claimOrFail(h.queue, 'agent-b')
    expect(first.task.kind).toBe('already-here')
    await h.queue.ack('agent-b', first.itemId, first.lease.token)
    const second = await claimOrFail(h.queue, 'agent-b')
    expect(second.task.kind).toBe('move-me')
  })

  it('reassigns a running item, revoking the old lease and preserving attempts', async () => {
    const h = await harness()
    await h.enqueue('agent-a', 'in-flight')
    const claim = await claimOrFail(h.queue, 'agent-a')
    await h.queue.reassign('agent-a', claim.itemId, 'agent-b')

    await expect(h.queue.ack('agent-a', claim.itemId, claim.lease.token)).rejects.toMatchObject({
      code: 'queue/not-found'
    })
    const next = await claimOrFail(h.queue, 'agent-b')
    expect(next.itemId).toBe(claim.itemId)
    expect(next.attempt).toBe(2)
  })

  it('enforces maxDepth against active items only', async () => {
    const h = await harness({ maxDepth: 2 })
    await h.enqueue('agent-a', 'one')
    await h.enqueue('agent-a', 'two')
    await expect(h.enqueue('agent-a', 'three')).rejects.toMatchObject({ code: 'queue/full' })

    const claim = await claimOrFail(h.queue, 'agent-a')
    await h.queue.ack('agent-a', claim.itemId, claim.lease.token)
    // The acked item is retained history; it no longer occupies a slot.
    await expect(h.enqueue('agent-a', 'three')).resolves.toMatchObject({ status: 'queued' })
  })

  it('isolates agents: no cross-agent claim, ack or cancel', async () => {
    const h = await harness()
    const item = await h.enqueue('agent-a', 'private')
    const claim = await claimOrFail(h.queue, 'agent-a')

    expect(await h.queue.claim('agent-b', 'worker')).toBeNull()
    expect((await h.queue.snapshot('agent-b')).depth).toBe(0)
    await expect(h.queue.ack('agent-b', claim.itemId, claim.lease.token)).rejects.toMatchObject({
      code: 'queue/not-found'
    })
    await expect(h.queue.cancel('agent-b', item.id)).rejects.toMatchObject({ code: 'queue/not-found' })
  })

  it('refuses a duplicate caller-supplied id', async () => {
    const h = await harness()
    await h.enqueue('agent-a', 'one', { id: 'fixed' })
    await expect(h.enqueue('agent-a', 'two', { id: 'fixed' })).rejects.toMatchObject({
      code: 'queue/duplicate'
    })
  })

  it('clamps a per-item attempt request to the configured ceiling', async () => {
    const h = await harness({ maxAttempts: 3 })
    const item = await h.enqueue('agent-a', 'bounded', { maxAttempts: 99 })
    expect(item.maxAttempts).toBe(3)
  })

  it('survives a restart: items, leases and artifacts round-trip through disk', async () => {
    const h = await harness()
    await h.enqueue('agent-a', 'persist')

    const first = h.reopen()
    expect((await first.snapshot('agent-a')).items.map((item) => item.task.kind)).toEqual(['persist'])
    const claim = await claimOrFail(first, 'agent-a')
    await first.ack('agent-a', claim.itemId, claim.lease.token, {
      artifact: { content: new Uint8Array([1, 2, 3]) }
    })

    const second = h.reopen()
    const [stored] = (await second.snapshot('agent-a')).items
    expect(stored.status).toBe('succeeded')
    expect(stored.artifact?.sha256).toBe(
      createHash('sha256').update(new Uint8Array([1, 2, 3])).digest('hex')
    )
    expect(stored.artifact?.bytes).toBe(3)
  })

  it('prunes old terminal history but never active items', async () => {
    const h = await harness()
    const done = await h.enqueue('agent-a', 'done')
    await h.enqueue('agent-a', 'active')
    const claim = await claimOrFail(h.queue, 'agent-a')
    await h.queue.ack('agent-a', claim.itemId, claim.lease.token)

    h.advance(8 * 24 * 60 * 60 * 1000)
    expect(await h.queue.prune('agent-a')).toBe(1)
    const remaining = (await h.queue.snapshot('agent-a')).items
    expect(remaining.map((item) => item.id)).not.toContain(done.id)
    expect(remaining.map((item) => item.task.kind)).toEqual(['active'])
  })
})
