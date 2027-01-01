/**
 * SelfImpulse — behavioral tests for `@main/durable/store`.
 *
 * The store is the crash-safe KV substrate of the durable layer, so the
 * tests are adversarial against the disk: real temp directories, real WAL
 * files, reopen after every durability claim, and deliberate damage (torn
 * tails, bit rot, uncommitted transactions, tampered checkpoints) that must
 * be quarantined, discarded or rejected exactly as documented.
 */

import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { encodeRawFrame } from './journal'
import {
  CHECKPOINT_POINTER_FILENAME,
  CHECKPOINTS_DIRNAME,
  RecoverableStore,
  WAL_FILENAME,
  stateDigestOf
} from './store'

let dir: string
let store: RecoverableStore | null

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'si-store-'))
  store = null
})

afterEach(async () => {
  if (store !== null) await store.close().catch(() => undefined)
  store = null
  await rm(dir, { recursive: true, force: true })
})

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text)
const text = (value: Uint8Array | undefined): string | undefined => (value === undefined ? undefined : new TextDecoder().decode(value))

function walPath(): string {
  return join(dir, WAL_FILENAME)
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path)
    return true
  } catch {
    return false
  }
}

describe('RecoverableStore basics', () => {
  it('puts, gets, deletes and persists across reopen', async () => {
    store = await RecoverableStore.open({ dir })
    const seq = await store.put('alpha', bytes('one'))
    expect(seq).toBeGreaterThan(0)
    await store.put('beta', bytes('two'))
    expect(text(store.get('alpha'))).toBe('one')
    expect(store.size).toBe(2)
    expect(store.keys()).toEqual(['alpha', 'beta'])
    expect(await store.delete('alpha')).toBe(true)
    expect(await store.delete('alpha')).toBe(false)
    expect(store.has('alpha')).toBe(false)
    await store.close()
    store = await RecoverableStore.open({ dir })
    expect(store.keys()).toEqual(['beta'])
    expect(text(store.get('beta'))).toBe('two')
    expect(store.lastRecovery().tornTail).toBe(false)
  })

  it('keeps values byte-exact (binary payloads survive the round trip)', async () => {
    store = await RecoverableStore.open({ dir })
    const binary = new Uint8Array(Array.from({ length: 256 }, (_, i) => i))
    await store.put('bin', binary)
    await store.close()
    store = await RecoverableStore.open({ dir })
    expect([...(store.get('bin') as Uint8Array)]).toEqual([...binary])
  })

  it('applies a batch as one transaction and rejects invalid mutations', async () => {
    store = await RecoverableStore.open({ dir })
    const seq = await store.batch([
      { op: 'put', key: 'a', value: bytes('1') },
      { op: 'put', key: 'b', value: bytes('2') },
      { op: 'delete', key: 'a' }
    ])
    expect(seq).toBe(1)
    expect(store.keys()).toEqual(['b'])
    expect(store.watermark).toBe(1)
    // Boundary validation throws synchronously (like the journal's append).
    expect(() => store?.put('', bytes('x'))).toThrow(/store key/)
    expect(() => store?.put('k', 'not-bytes' as unknown as Uint8Array)).toThrow(/Uint8Array/)
    expect(() => store?.batch([])).toThrow(/non-empty/)
  })

  it('coalesces concurrent transactions into fewer writes and fsyncs', async () => {
    store = await RecoverableStore.open({ dir })
    const pending: Array<Promise<number>> = []
    for (let i = 0; i < 40; i++) pending.push(store.put(`k${i}`, bytes(`v${i}`)))
    const seqs = await Promise.all(pending)
    expect(new Set(seqs).size).toBe(40)
    const stats = store.journalStats()
    expect(stats).not.toBeNull()
    expect(stats?.writes).toBeLessThan(40)
    expect(stats?.fsyncs).toBeLessThan(40)
    expect(store.size).toBe(40)
    // Every value is on disk: a reopen replays all 40.
    await store.close()
    store = await RecoverableStore.open({ dir })
    expect(store.size).toBe(40)
    expect(text(store.get('k39'))).toBe('v39')
  })
})

describe('checkpoints', () => {
  it('writes a verified checkpoint and recovers from it', async () => {
    store = await RecoverableStore.open({ dir })
    await store.put('a', bytes('1'))
    await store.put('b', bytes('2'))
    const info = await store.checkpoint()
    expect(info.seq).toBe(1)
    expect(info.entryCount).toBe(2)
    expect(await exists(join(dir, CHECKPOINT_POINTER_FILENAME))).toBe(true)
    expect(await exists(join(dir, CHECKPOINTS_DIRNAME, info.name))).toBe(true)
    // Mutate after the checkpoint, then reopen: checkpoint base + WAL tail.
    await store.put('c', bytes('3'))
    await store.close()
    store = await RecoverableStore.open({ dir })
    expect(store.lastRecovery().checkpointSource).toBe('pointer')
    expect(store.lastRecovery().checkpoint?.seq).toBe(1)
    expect(store.keys()).toEqual(['a', 'b', 'c'])
    expect(store.checkpointSequence).toBe(1)
  })

  it('falls back to the newest consistent checkpoint when the pointer is corrupt', async () => {
    store = await RecoverableStore.open({ dir })
    await store.put('a', bytes('1'))
    await store.checkpoint()
    await store.close()
    store = null
    await writeFile(join(dir, CHECKPOINT_POINTER_FILENAME), '{not json')
    store = await RecoverableStore.open({ dir })
    expect(store.lastRecovery().checkpointSource).toBe('scan')
    expect(text(store.get('a'))).toBe('1')
  })

  it('rejects a tampered checkpoint and replays from the WAL instead', async () => {
    store = await RecoverableStore.open({ dir })
    await store.put('a', bytes('1'))
    const info = await store.checkpoint()
    await store.close()
    store = null
    const path = join(dir, CHECKPOINTS_DIRNAME, info.name)
    const doc = JSON.parse(await readFile(path, 'utf8')) as { entries: Record<string, string> }
    doc.entries.a = Buffer.from('tampered').toString('base64')
    await writeFile(path, JSON.stringify(doc))
    store = await RecoverableStore.open({ dir })
    expect(store.lastRecovery().checkpoint).toBeNull()
    expect(store.lastRecovery().issues.some((issue) => issue.includes('failed verification'))).toBe(true)
    expect(text(store.get('a'))).toBe('1')
  })

  it('compacts: the WAL shrinks, state survives and recovery stays pointer-based', async () => {
    store = await RecoverableStore.open({ dir })
    for (let i = 0; i < 30; i++) await store.put(`k${i}`, bytes(`v${i}`))
    const digestBefore = store.stateDigest()
    const sizeBefore = (await stat(walPath())).size
    const result = await store.compact()
    expect(result.journalBytesAfter).toBeLessThan(sizeBefore)
    expect(result.checkpoint.seq).toBeGreaterThanOrEqual(1)
    expect(store.stateDigest()).toBe(digestBefore)
    await store.put('after', bytes('compact'))
    await store.close()
    store = await RecoverableStore.open({ dir })
    expect(store.lastRecovery().checkpointSource).toBe('pointer')
    expect(store.lastRecovery().tornTail).toBe(false)
    expect(store.size).toBe(31)
    expect(text(store.get('after'))).toBe('compact')
    expect(store.stateDigest()).toBe(
      stateDigestOf(new Map(Array.from({ length: 30 }, (_, i) => [`k${i}`, bytes(`v${i}`)]).concat([['after', bytes('compact')]])))
    )
  })

  it('refuses to open empty when the only checkpoint is unverifiable after compaction', async () => {
    store = await RecoverableStore.open({ dir })
    await store.put('a', bytes('1'))
    const info = await store.checkpoint()
    const compacted = await store.compact()
    expect(compacted.checkpoint.seq).toBeGreaterThanOrEqual(info.seq)
    await store.close()
    store = null
    // The WAL was truncated by compaction: these checkpoints are the only history.
    for (const name of await readdir(join(dir, CHECKPOINTS_DIRNAME))) {
      await writeFile(join(dir, CHECKPOINTS_DIRNAME, name), '{not a checkpoint')
    }
    await expect(RecoverableStore.open({ dir })).rejects.toMatchObject({ code: 'STORAGE_CORRUPT' })
  })
})

describe('crash repair', () => {
  it('quarantines and truncates a torn tail, keeping every committed entry', async () => {
    store = await RecoverableStore.open({ dir })
    await store.put('a', bytes('1'))
    await store.close()
    store = null
    const before = (await readFile(walPath())).length
    await writeFile(walPath(), Buffer.concat([await readFile(walPath()), Buffer.from([0, 0, 0, 20, 1, 2, 3])]))
    store = await RecoverableStore.open({ dir })
    expect(store.lastRecovery().tornTail).toBe(true)
    expect(store.lastRecovery().repairedBytes).toBeGreaterThan(0)
    expect((await stat(walPath())).size).toBe(before)
    expect(text(store.get('a'))).toBe('1')
    const quarantine = await readdir(join(dir, '.quarantine'))
    expect(quarantine.length).toBeGreaterThan(0)
  })

  it('discards an uncommitted trailing transaction', async () => {
    store = await RecoverableStore.open({ dir })
    await store.put('a', bytes('1'))
    await store.close()
    store = null
    const at = new Date().toISOString()
    const begin = encodeRawFrame(Buffer.from(JSON.stringify({ v: 1, tx: 99, op: 'begin', at })))
    const put = encodeRawFrame(
      Buffer.from(JSON.stringify({ v: 1, tx: 99, op: 'put', at, key: 'ghost', value: Buffer.from('x').toString('base64') }))
    )
    await writeFile(walPath(), Buffer.concat([await readFile(walPath()), begin, put]))
    store = await RecoverableStore.open({ dir })
    expect(store.lastRecovery().uncommittedTail).toBe(true)
    expect(store.has('ghost')).toBe(false)
    expect(text(store.get('a'))).toBe('1')
    // The writer continues cleanly after the discarded transaction.
    await store.put('b', bytes('2'))
    await store.close()
    store = await RecoverableStore.open({ dir })
    expect(store.keys()).toEqual(['a', 'b'])
  })

  it('never silently repairs bit rot: a CRC mismatch is STORAGE_CORRUPT', async () => {
    store = await RecoverableStore.open({ dir })
    await store.put('a', bytes('important'))
    await store.close()
    store = null
    const raw = await readFile(walPath())
    // Flip a payload byte of the first frame (header is 8 bytes).
    raw[8] = raw[8] ^ 0xff
    await writeFile(walPath(), raw)
    await expect(RecoverableStore.open({ dir })).rejects.toMatchObject({ code: 'STORAGE_CORRUPT' })
  })

  it('re-runs recovery on demand with a fresh report', async () => {
    store = await RecoverableStore.open({ dir })
    await store.put('a', bytes('1'))
    const report = await store.recover()
    expect(report.entryCount).toBe(1)
    expect(report.watermark).toBeGreaterThanOrEqual(1)
    expect(store.lastRecovery()).toBe(report)
  })
})
