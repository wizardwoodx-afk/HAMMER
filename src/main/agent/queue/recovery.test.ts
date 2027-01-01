import { writeFile } from 'node:fs/promises'
import { afterEach, describe, expect, it } from 'vitest'
import type { QueueItem } from './schemas'
import { makeQueueHarness, type QueueHarness } from './testSupport'

const open: QueueHarness[] = []

async function harness(): Promise<QueueHarness> {
  const made = await makeQueueHarness()
  open.push(made)
  return made
}

afterEach(async () => {
  await Promise.all(open.splice(0).map((made) => made.cleanup()))
})

/** Leave a source item mid-transfer exactly as a crash between phases would. */
async function markTransferOut(
  h: QueueHarness,
  agentId: string,
  itemId: string,
  transferId: string
): Promise<QueueItem> {
  const document = await h.store.load(agentId)
  const item = document.items.find((candidate) => candidate.id === itemId)
  if (!item) throw new Error(`item ${itemId} is missing`)
  item.transferOut = {
    id: transferId,
    toAgentId: 'agent-b',
    at: h.at(),
    fromStatus: 'queued',
    fromNextEligibleAt: null
  }
  await h.store.save(document)
  return item
}

describe('agent task queue recovery', () => {
  it('reclaims an expired lease on restart, retries it, and kills the old token', async () => {
    const h = await harness()
    await h.enqueue('agent-a', 'interrupted')
    const first = await h.queue.claim('agent-a', 'worker-1')
    if (!first) throw new Error('expected a claim')

    h.advance(60_001)
    const restarted = h.reopen()
    const report = await restarted.recover('agent-a')
    expect(report.retriedLeases).toEqual([{ itemId: first.itemId, attempts: 1 }])
    await expect(restarted.ack('agent-a', first.itemId, first.lease.token)).rejects.toMatchObject({
      code: 'queue/not-claimable'
    })

    h.advance(1_000)
    const second = await restarted.claim('agent-a', 'worker-2')
    expect(second?.itemId).toBe(first.itemId)
    expect(second?.attempt).toBe(2)
    expect(second?.lease.token).not.toBe(first.lease.token)
  })

  it('fails an expired lease when the item has no attempts left', async () => {
    const h = await makeQueueHarness({ maxAttempts: 1 })
    open.push(h)
    await h.enqueue('agent-a', 'last-chance')
    const claim = await h.queue.claim('agent-a', 'worker')
    if (!claim) throw new Error('expected a claim')

    h.advance(60_001)
    const report = await h.queue.recover('agent-a')
    expect(report.failedLeases).toEqual([{ itemId: claim.itemId, attempts: 1 }])
    const [item] = (await h.queue.snapshot('agent-a')).items
    expect(item.status).toBe('failed')
    expect(item.lease).toBeNull()
    expect(item.lastError).toContain('lease expired')
  })

  it('accepts an ack after expiry but before recovery, and rejects it after recovery', async () => {
    const h = await harness()
    await h.enqueue('agent-a', 'finished-late')
    const accepted = await h.queue.claim('agent-a', 'worker')
    if (!accepted) throw new Error('expected a claim')
    h.advance(60_001)
    // The run really did finish; nobody has reclaimed it, so the ack is safe.
    await expect(
      h.queue.ack('agent-a', accepted.itemId, accepted.lease.token)
    ).resolves.toMatchObject({ status: 'succeeded' })

    await h.enqueue('agent-a', 'finished-too-late')
    const rejected = await h.queue.claim('agent-a', 'worker')
    if (!rejected) throw new Error('expected a claim')
    h.advance(60_001)
    await h.queue.recover('agent-a')
    await expect(
      h.queue.ack('agent-a', rejected.itemId, rejected.lease.token)
    ).rejects.toMatchObject({ code: 'queue/not-claimable' })
  })

  it('rolls back a reassignment that never reached the target', async () => {
    const h = await harness()
    const item = await h.enqueue('agent-a', 'stranded')
    await markTransferOut(h, 'agent-a', item.id, 'xfer_manual')

    const report = await h.queue.recover('agent-a')
    expect(report.revertedTransfers).toEqual(['xfer_manual'])
    const [after] = (await h.queue.snapshot('agent-a')).items
    expect(after.transferOut).toBeNull()
    expect(after.status).toBe('queued')
    expect((await h.queue.snapshot('agent-b')).items).toHaveLength(0)
  })

  it('finishes a reassignment that reached the target, without duplicating it', async () => {
    const h = await harness()
    const item = await h.enqueue('agent-a', 'landed')
    const marked = await markTransferOut(h, 'agent-a', item.id, 'xfer_manual')

    const target = await h.store.load('agent-b')
    target.sequence = 1
    target.items.push({
      ...structuredClone(marked),
      agentId: 'agent-b',
      sequence: 1,
      transferOut: null,
      transferIn: { id: 'xfer_manual', fromAgentId: 'agent-a', at: h.at() }
    })
    target.transferReceipts['xfer_manual'] = { itemId: item.id, at: h.at() }
    await h.store.save(target)

    const report = await h.queue.recover('agent-a')
    expect(report.completedTransfers).toEqual(['xfer_manual'])
    expect((await h.queue.snapshot('agent-a')).items).toHaveLength(0)
    const targetItems = (await h.queue.snapshot('agent-b')).items
    expect(targetItems).toHaveLength(1)
    expect(targetItems[0]).toMatchObject({ id: item.id, agentId: 'agent-b' })
  })

  it('is idempotent: a second recovery reports nothing and changes nothing', async () => {
    const h = await harness()
    await h.enqueue('agent-a', 'once')
    const claim = await h.queue.claim('agent-a', 'worker')
    if (!claim) throw new Error('expected a claim')
    h.advance(60_001)

    const first = await h.queue.recover('agent-a')
    const second = await h.queue.recover('agent-a')
    expect(first.retriedLeases).toHaveLength(1)
    expect(second.retriedLeases).toEqual([])
    expect(second.failedLeases).toEqual([])
    expect(second.completedTransfers).toEqual([])
    expect(second.revertedTransfers).toEqual([])
  })

  it('reclaims an expired lease even while the queue is paused', async () => {
    const h = await harness()
    await h.enqueue('agent-a', 'paused-mid-run')
    const claim = await h.queue.claim('agent-a', 'worker')
    if (!claim) throw new Error('expected a claim')
    await h.queue.pause('agent-a')
    h.advance(60_001)

    const report = await h.queue.recover('agent-a')
    expect(report.retriedLeases).toHaveLength(1)
    expect(await h.queue.claim('agent-a', 'worker-2')).toBeNull()
  })

  it('reports a corrupt document instead of treating it as empty', async () => {
    const h = await harness()
    await h.enqueue('agent-a', 'will-corrupt')
    await writeFile(h.store.fileFor('agent-a'), '{"version":', 'utf8')
    await expect(h.queue.snapshot('agent-a')).rejects.toMatchObject({ code: 'queue/corrupt' })
  })
})
