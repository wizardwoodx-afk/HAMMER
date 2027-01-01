/**
 * Merge contract: the LWW total order, tombstone discipline, conflict
 * retention, replay idempotency, hook isolation, durability across engines,
 * corrupt-state refusal, and the batch validator's strict/lenient split.
 */
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { staticSyncJournalKeySource } from './crypto'
import type { SyncEntry } from './journal'
import {
  SyncMergeEngine,
  isRace,
  lwwWinner,
  validateBatch,
  type SyncApplyHook
} from './merge'

const KEY = new Uint8Array(32).fill(11)
const T0 = Date.UTC(2026, 0, 1, 12, 0, 0)

let nextId = 0
function entry(overrides: Partial<SyncEntry> = {}): SyncEntry {
  const merged: SyncEntry = {
    id: `sje_merge_${++nextId}`,
    seq: 1,
    stream: 'skills',
    op: 'put',
    key: 'k',
    at: T0,
    origin: 'device-a',
    payload: { v: 1 },
    ...overrides
  }
  if (merged.op === 'delete') {
    const { payload: _payload, ...rest } = merged
    return rest
  }
  return merged
}

function makeEngine(options: { rootDir?: string; hook?: SyncApplyHook } = {}): {
  engine: SyncMergeEngine
  rootDir: string
  setNow: (value: number) => void
} {
  const rootDir = options.rootDir ?? mkdtempSync(join(tmpdir(), 'si-sync-merge-'))
  let now = T0
  const engine = new SyncMergeEngine({
    rootDir,
    keySource: staticSyncJournalKeySource(KEY),
    clock: () => now,
    ...(options.hook !== undefined ? { applyHook: options.hook } : {})
  })
  return { engine, rootDir, setNow: (value) => (now = value) }
}

describe('the LWW total order', () => {
  it('is deterministic: time, tombstone, origin, then seq', () => {
    const state = (at: number, origin: string, op: 'put' | 'delete' = 'put', seq = 1): Parameters<typeof lwwWinner>[1] => ({
      id: `sje_${seq}`,
      seq,
      op,
      at,
      origin,
      ...(op === 'put' ? { payload: {} } : {})
    })
    expect(lwwWinner(entry({ at: 10 }), state(11, 'z'))).toBe('current')
    expect(lwwWinner(entry({ at: 12 }), state(11, 'z'))).toBe('incoming')
    // equal time: the tombstone wins
    expect(lwwWinner(entry({ at: 10 }), state(10, 'z', 'delete'))).toBe('current')
    expect(lwwWinner(entry({ at: 10, op: 'delete' }), state(10, 'z', 'put'))).toBe('incoming')
    // equal time + same op: origin tiebreak
    expect(lwwWinner(entry({ at: 10, origin: 'peer_b' }), state(10, 'peer_a'))).toBe('incoming')
    expect(lwwWinner(entry({ at: 10, origin: 'peer_a' }), state(10, 'peer_b'))).toBe('current')
    // same origin: higher seq is the later intent
    expect(lwwWinner(entry({ at: 10, origin: 'peer_a', seq: 2 }), state(10, 'peer_a', 'put', 1))).toBe('incoming')
    expect(lwwWinner(entry({ at: 10, origin: 'peer_a', seq: 1 }), state(10, 'peer_a', 'put', 2))).toBe('current')
  })

  it('defines a race as equal timestamps only', () => {
    const state = { id: 'sje_1', seq: 1, op: 'put', at: T0, origin: 'a' } as const
    expect(isRace(entry({ at: T0 }), state)).toBe(true)
    expect(isRace(entry({ at: T0 + 1 }), state)).toBe(false)
  })
})

describe('apply batch', () => {
  it('materializes the newest put and counts what it applied', async () => {
    const { engine } = makeEngine()
    const outcome = await engine.applyBatch([
      entry({ key: 'k', at: T0 + 1, payload: { v: 1 } }),
      entry({ key: 'k', at: T0 + 2, payload: { v: 2 } })
    ])
    expect(outcome.applied).toBe(2)
    expect(outcome.conflicts).toBe(0)
    expect(await engine.materialized('skills', 'k')).toEqual({ v: 2 })
    expect(await engine.snapshot()).toEqual({ states: 1, conflicts: 0 })
  })

  it('a delete beats a put at equal time and the race is retained with both sides', async () => {
    const { engine, setNow } = makeEngine()
    setNow(T0 + 50)
    await engine.applyBatch([entry({ key: 'gone', at: T0, origin: 'device-a', payload: { keep: 'me' } })])
    const outcome = await engine.applyBatch([entry({ key: 'gone', at: T0, origin: 'device-b', op: 'delete' })])
    expect(outcome.conflicts).toBe(1)
    expect(outcome.conflictsDropped).toBe(1)
    expect((await engine.appliedState('skills', 'gone'))?.op).toBe('delete')
    expect(await engine.materialized('skills', 'gone')).toBeUndefined()
    const retained = await engine.conflict('skills', 'gone')
    expect(retained?.at).toBe(T0)
    expect(retained?.recordedAt).toBe(T0 + 50)
    expect(retained?.incoming.op).toBe('delete')
    expect(retained?.current.payload).toEqual({ keep: 'me' })
    expect((await engine.conflictList()).map((record) => record.key)).toEqual(['gone'])
  })

  it('replaying the same entry id applies nothing', async () => {
    const { engine } = makeEngine()
    const record = entry({ id: 'sje_replay_1', key: 'r' })
    expect((await engine.applyBatch([record])).applied).toBe(1)
    const replay = await engine.applyBatch([record])
    expect(replay.applied).toBe(0)
    expect(replay.conflicts).toBe(0)
    expect(await engine.materialized('skills', 'r')).toEqual({ v: 1 })
  })

  it('sorts a shuffled batch by seq: the last-in-seq record wins the key', async () => {
    const { engine } = makeEngine()
    const records = [
      entry({ seq: 3, key: 'k', at: T0 + 30, payload: { seq: 3 } }),
      entry({ seq: 1, key: 'k', at: T0 + 10, payload: { seq: 1 } }),
      entry({ seq: 2, key: 'k', at: T0 + 20, payload: { seq: 2 } })
    ]
    const outcome = await engine.applyBatch(records)
    expect(outcome.applied).toBe(3)
    expect((await engine.appliedState('skills', 'k'))?.payload).toEqual({ seq: 3 })
  })

  it('runs hooks on winners and race losers, and a throwing hook never breaks the merge', async () => {
    const seen: Array<{ key: string; winner: boolean }> = []
    const hook: SyncApplyHook = (_stream, delta) => {
      seen.push({ key: delta.entry.key, winner: delta.winner })
      if (delta.entry.key === 'boom') throw new Error('writer failed')
    }
    const { engine } = makeEngine({ hook })
    await engine.applyBatch([entry({ key: 'ok', at: T0 })])
    const outcome = await engine.applyBatch([
      entry({ key: 'ok', at: T0, origin: 'device-b' }), // race: may lose, still seen by the hook
      entry({ key: 'boom', at: T0 + 1 })
    ])
    expect(seen.map((row) => row.key)).toContain('ok')
    expect(seen.map((row) => row.key)).toContain('boom')
    expect(outcome.hookFailures).toBe(1)
    expect(await engine.materialized('skills', 'boom')).toEqual({ v: 1 })
  })

  it('state survives a new engine over the same directory', async () => {
    const { engine, rootDir } = makeEngine()
    await engine.applyBatch([entry({ key: 'durable', payload: { kept: true } })])
    const reborn = new SyncMergeEngine({ rootDir, keySource: staticSyncJournalKeySource(KEY) })
    expect(await reborn.materialized('skills', 'durable')).toEqual({ kept: true })
  })

  it('refuses a corrupt merge state instead of resetting it', async () => {
    const { engine, rootDir } = makeEngine()
    await engine.applyBatch([entry({ key: 'k' })])
    const path = join(rootDir, 'sync-journal', 'merge-state.json')
    const original = readFileSync(path, 'utf8')
    writeFileSync(path, '{"v":1,"states":"not-an-object","conflicts":{}}')
    const broken = new SyncMergeEngine({ rootDir, keySource: staticSyncJournalKeySource(KEY) })
    await expect(broken.materialized('skills', 'k')).rejects.toMatchObject({
      code: 'syncJournal/sealed-store-corrupt'
    })
    expect(readFileSync(path, 'utf8')).toBe('{"v":1,"states":"not-an-object","conflicts":{}}')
    expect(original.length).toBeGreaterThan(0)
  })
})

describe('batch validation', () => {
  it('strict refuses stale and duplicate sequences', () => {
    const records = [entry({ seq: 1 }), entry({ seq: 1, key: 'other' })]
    expect(() => validateBatch(records, {}, { strict: true, maxBatch: 10 })).toThrowError(
      expect.objectContaining({ code: 'syncJournal/invalid-batch' })
    )
    expect(() =>
      validateBatch([entry({ seq: 2 })], { skills: 2 }, { strict: true, maxBatch: 10 })
    ).toThrowError(expect.objectContaining({ code: 'syncJournal/invalid-batch' }))
  })

  it('lenient dedupes already-known records but still advances knownThrough', () => {
    const result = validateBatch(
      [entry({ seq: 1 }), entry({ seq: 2 }), entry({ seq: 2, key: 'dup' }), entry({ seq: 3 })],
      { skills: 1 },
      { strict: false, maxBatch: 10 }
    )
    expect(result.fresh.map((record) => record.seq)).toEqual([2, 3])
    expect(result.knownThrough).toEqual({ skills: 2 })
  })

  it('refuses oversized and malformed batches', () => {
    expect(() => validateBatch([entry()], {}, { strict: false, maxBatch: 0 })).toThrowError(
      expect.objectContaining({ code: 'syncJournal/invalid-batch' })
    )
    expect(() => validateBatch([entry(), entry()], {}, { strict: false, maxBatch: 1 })).toThrowError(
      expect.objectContaining({ code: 'syncJournal/batch-too-large' })
    )
    const bad = { ...entry(), seq: 'nope' }
    expect(() => validateBatch([bad], {}, { strict: false, maxBatch: 10 })).toThrowError(
      expect.objectContaining({ code: 'syncJournal/invalid-batch' })
    )
  })
})
