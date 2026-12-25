import { afterEach, describe, expect, it } from 'vitest'
import { promises as fs } from 'node:fs'
import { TriggerStore } from './store'
import { TriggerEngine } from './triggerEngine'
import type { TriggerDelivery } from './events'
import { makeEngineHarness, removeDir, type EngineHarness } from './testSupport'

const dirs: string[] = []

afterEach(async () => {
  await Promise.all(dirs.splice(0).map(removeDir))
})

async function harness(): Promise<EngineHarness> {
  const made = await makeEngineHarness()
  dirs.push(made.dir)
  return made
}

function connectorDelivery(sourceEventId: string): TriggerDelivery {
  return {
    kind: 'connector',
    triggerId: 'mail',
    connector: 'gmail',
    event: 'message.received',
    sourceEventId,
    payload: { from: 'customer@example.com', subject: `Subject ${sourceEventId}` }
  }
}

describe('Trigger event queue', () => {
  it('leases once under the concurrency cap and never returns an acked event', async () => {
    const h = await harness()
    await h.engine.admit(connectorDelivery('evt-1'))

    const leased = await h.engine.lease({ owner: 'worker-1', leaseMs: 60_000 })
    expect(leased.leased).toBe(true)
    if (!leased.leased) return
    expect(leased.event.attempts).toBe(1)
    expect(leased.event.status).toBe('leased')

    expect((await h.engine.lease({ owner: 'worker-1' })).leased).toBe(false)

    await expect(
      h.engine.ack({ leaseId: leased.leaseId, owner: 'worker-1', outcome: 'done' })
    ).resolves.toEqual({ acked: true, eventId: leased.event.id })
    expect((await h.engine.lease({ owner: 'worker-1' })).leased).toBe(false)

    const state = await h.engine.snapshot()
    expect(state.queue[0]?.status).toBe('done')
    expect(state.queue[0]?.ackedAt).not.toBeNull()
  })

  it('does not double-run across a restart, and recovers only after the lease expires', async () => {
    const h = await harness()
    await h.engine.admit(connectorDelivery('evt-1'))
    const first = await h.engine.lease({ owner: 'worker-1', leaseMs: 60_000 })
    expect(first.leased).toBe(true)
    if (!first.leased) return

    // Same state directory, new process/engine: the live lease is still owned.
    const restarted = await h.openEngine()
    expect((await restarted.lease({ owner: 'worker-2' })).leased).toBe(false)

    h.clock.now += 61_000
    const recovered = await h.openEngine()
    const second = await recovered.lease({ owner: 'worker-2', leaseMs: 60_000 })
    expect(second.leased).toBe(true)
    if (!second.leased) return
    expect(second.event.id).toBe(first.event.id)
    expect(second.event.attempts).toBe(2)
    expect(second.leaseId).not.toBe(first.leaseId)

    // The stale lease can no longer ack the retried event.
    expect(await recovered.ack({ leaseId: first.leaseId, owner: 'worker-1' })).toMatchObject({
      acked: false,
      reason: 'unknown-lease'
    })
    expect(await recovered.ack({ leaseId: second.leaseId, owner: 'someone-else' })).toMatchObject({
      acked: false,
      reason: 'lease-owner-mismatch'
    })
    expect(await recovered.ack({ leaseId: second.leaseId, owner: 'worker-2' })).toMatchObject({
      acked: true
    })
  })

  it('releases a lease back to pending so it can be retried', async () => {
    const h = await harness()
    await h.engine.admit(connectorDelivery('evt-1'))
    const leased = await h.engine.lease({ owner: 'worker-1', leaseMs: 60_000 })
    if (!leased.leased) throw new Error('expected a lease')

    expect(await h.engine.release({ leaseId: leased.leaseId, owner: 'other' })).toMatchObject({
      released: false,
      reason: 'lease-owner-mismatch'
    })
    expect(await h.engine.release({ leaseId: leased.leaseId, owner: 'worker-1', reason: 'runtime refused' })).toMatchObject(
      { released: true }
    )

    const again = await h.engine.lease({ owner: 'worker-1', leaseMs: 60_000 })
    expect(again.leased).toBe(true)
    if (again.leased) expect(again.event.attempts).toBe(2)
  })

  it('keeps two workspaces under one root fully isolated', async () => {
    const h = await harness()
    await h.engine.admit(connectorDelivery('evt-1'))

    const other = new TriggerStore({
      rootDir: h.rootDir,
      tenantId: 'tenant-a',
      workspaceId: 'workspace-b'
    })
    expect((await other.load()).queue).toEqual([])
    expect(other.stateFile()).not.toBe(h.store().stateFile())

    const otherEngine = await TriggerEngine.open({
      store: other,
      manifest: () => {
        const revision = h.loader.revision()
        if (!revision) throw new Error('manifest was not loaded')
        return revision
      },
      clock: () => h.clock.now
    })
    expect((await otherEngine.lease({ owner: 'worker' })).leased).toBe(false)
  })

  it('refuses a state file copied into another workspace directory', async () => {
    const h = await harness()
    await h.engine.admit(connectorDelivery('evt-1'))

    const other = new TriggerStore({
      rootDir: h.rootDir,
      tenantId: 'tenant-a',
      workspaceId: 'workspace-b'
    })
    await fs.mkdir(other.dir, { recursive: true })
    await fs.copyFile(h.store().stateFile(), other.stateFile())
    await expect(other.load()).rejects.toMatchObject({ code: 'store/workspace-mismatch' })
  })

  it('serializes concurrent admissions without losing an event', async () => {
    const h = await harness()
    await Promise.all(
      Array.from({ length: 8 }, (_, index) => h.engine.admit(connectorDelivery(`evt-${index}`)))
    )
    const state = await h.engine.snapshot()
    expect(state.queue).toHaveLength(8)
    expect(state.sequence).toBe(8)
    expect(new Set(state.queue.map((event) => event.fingerprint)).size).toBe(8)
    // The document on disk is a complete, valid JSON state, not a torn write.
    const onDisk = JSON.parse(await fs.readFile(h.store().stateFile(), 'utf8')) as { queue: unknown[] }
    expect(onDisk.queue).toHaveLength(8)
  })

  it('appends to the trigger log and never rewrites it', async () => {
    const h = await harness()
    await h.engine.admit(connectorDelivery('evt-1'))
    const first = await fs.readFile(h.store().logFile(), 'utf8')
    const leased = await h.engine.lease({ owner: 'worker-1', leaseMs: 60_000 })
    if (!leased.leased) throw new Error('expected a lease')
    await h.engine.ack({ leaseId: leased.leaseId, owner: 'worker-1', outcome: 'ok' })
    const second = await fs.readFile(h.store().logFile(), 'utf8')
    expect(second.startsWith(first)).toBe(true)
    const entries = await h.engine.log()
    expect(entries.map((entry) => entry.kind)).toEqual(['admitted', 'leased', 'acked'])
  })
})
