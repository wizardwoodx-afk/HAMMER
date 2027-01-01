import { copyFile, readdir, writeFile } from 'node:fs/promises'
import { afterEach, describe, expect, it } from 'vitest'
import { QUEUE_DOCUMENT_VERSION, type QueueDocument } from './schemas'
import { AgentQueueStore, agentQueueFileName } from './store'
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

describe('agent queue store', () => {
  it('round-trips a document through the atomic JSON file', async () => {
    const h = await harness()
    const store = new AgentQueueStore({ rootDir: h.dir })
    const document: QueueDocument = {
      version: QUEUE_DOCUMENT_VERSION,
      agentId: 'agent-a',
      paused: true,
      sequence: 0,
      items: [],
      transferReceipts: {}
    }
    await store.save(document)
    expect(await store.load('agent-a')).toEqual(document)
    // A different agent's file was never created.
    expect(await store.load('agent-b')).toMatchObject({ agentId: 'agent-b', items: [] })
  })

  it('gives case-variant agent ids different files on a case-insensitive volume', () => {
    expect(agentQueueFileName('Agent')).not.toBe(agentQueueFileName('agent'))
  })

  it('refuses path traversal and empty ids before touching a path', async () => {
    const h = await harness()
    const store = new AgentQueueStore({ rootDir: h.dir })
    for (const bad of ['', '.', '..', '../evil', 'a/b', 'a\\b', ' leading', 'x'.repeat(121)]) {
      let thrown: unknown
      try {
        store.fileFor(bad)
      } catch (error) {
        thrown = error
      }
      expect(thrown).toMatchObject({ code: 'queue/invalid-agent' })
      await expect(store.load(bad)).rejects.toMatchObject({ code: 'queue/invalid-agent' })
    }
    await expect(
      h.queue.enqueue('../evil', { task: { kind: 'escape', input: {} } })
    ).rejects.toMatchObject({ code: 'queue/invalid-agent' })
  })

  it('refuses a document copied into another agent file', async () => {
    const h = await harness()
    await h.enqueue('agent-a', 'one')
    await copyFile(h.store.fileFor('agent-a'), h.store.fileFor('agent-b'))
    await expect(h.store.load('agent-b')).rejects.toMatchObject({ code: 'queue/agent-mismatch' })
  })

  it('reports corrupt JSON rather than replacing it with an empty queue', async () => {
    const h = await harness()
    await h.enqueue('agent-a', 'one')
    await writeFile(h.store.fileFor('agent-a'), 'not json', 'utf8')
    await expect(h.store.load('agent-a')).rejects.toMatchObject({ code: 'queue/corrupt' })
  })

  it('serializes concurrent mutations without losing an update', async () => {
    const h = await harness()
    const store = new AgentQueueStore({ rootDir: h.dir })
    await Promise.all(
      Array.from({ length: 8 }, () =>
        store.mutate('agent-a', (draft) => {
          draft.sequence += 1
          return { result: draft.sequence, changed: true }
        })
      )
    )
    expect((await store.load('agent-a')).sequence).toBe(8)
  })

  it('isolates separate profile roots, the tenant/vault boundary', async () => {
    const left = await harness()
    const right = await harness()
    await left.enqueue('agent-a', 'private')
    expect((await right.queue.snapshot('agent-a')).items).toEqual([])
    expect(left.store.fileFor('agent-a')).not.toBe(right.store.fileFor('agent-a'))
  })

  it('leaves no temporary files behind', async () => {
    const h = await harness()
    await h.enqueue('agent-a', 'one')
    const claim = await h.queue.claim('agent-a', 'worker')
    if (!claim) throw new Error('expected a claim')
    await h.queue.ack('agent-a', claim.itemId, claim.lease.token, {
      artifact: { content: 'artifact' }
    })
    const entries = await readdir(h.dir)
    expect(entries.length).toBeGreaterThan(0)
    expect(entries.every((entry) => entry.endsWith('.json'))).toBe(true)
  })
})
