/**
 * Sync journal contract: per-stream sequencing, entry validation, encrypted
 * at rest, export cursors, reload continuity, tombstone-preserving compaction
 * with a verifiable ledger, torn-tail repair and corrupt-line accounting.
 *
 * Deterministic: fixed clock, counter id factory, real tmp directories (the
 * IO facts - torn tails, fsync'd appends - are what the tests exercise).
 */
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { staticSyncJournalKeySource } from './crypto'
import {
  COMPACTION_GENESIS,
  SyncJournal,
  verifyCompactionLedger,
  type SyncEntry
} from './journal'

const KEY = new Uint8Array(32).fill(7)
const T0 = Date.UTC(2026, 0, 1, 12, 0, 0)

function makeJournal(options: { keep?: number; maxPayloadBytes?: number } = {}): {
  journal: SyncJournal
  dir: string
  journalPath: string
  ledgerPath: string
} {
  const dir = mkdtempSync(join(tmpdir(), 'si-sync-journal-'))
  const now = T0
  let nextId = 0
  const journal = new SyncJournal({
    rootDir: dir,
    keySource: staticSyncJournalKeySource(KEY),
    clock: () => now,
    idFactory: () => `sje_fixture_${++nextId}`,
    ...(options.keep !== undefined ? { keepPerStream: options.keep } : {}),
    ...(options.maxPayloadBytes !== undefined ? { maxPayloadBytes: options.maxPayloadBytes } : {})
  })
  return {
    journal,
    dir,
    journalPath: join(dir, 'sync-journal', 'journal.ndjson'),
    ledgerPath: join(dir, 'sync-journal', 'compaction-ledger.json')
  }
}

function makeJournalAt(dir: string): SyncJournal {
  let nextId = 0
  return new SyncJournal({
    rootDir: dir,
    keySource: staticSyncJournalKeySource(KEY),
    clock: () => T0,
    idFactory: () => `sje_reborn_${++nextId}`
  })
}

async function put(journal: SyncJournal, stream: string, key: string, at: number, payload: unknown = { v: 1 }): Promise<SyncEntry> {
  return journal.append({ stream, op: 'put', key, at, origin: 'device-a', payload: payload as SyncEntry['payload'] })
}

async function del(journal: SyncJournal, stream: string, key: string, at: number): Promise<SyncEntry> {
  return journal.append({ stream, op: 'delete', key, at, origin: 'device-a' })
}

describe('sync journal sequencing', () => {
  it('assigns monotonic per-stream sequence numbers across interleaved streams', async () => {
    const { journal } = makeJournal()
    const s1 = await put(journal, 'skills', 'skl_a', T0)
    const t1 = await put(journal, 'threads', 'thr_a', T0)
    const s2 = await put(journal, 'skills', 'skl_b', T0 + 1)
    const t2 = await put(journal, 'threads', 'thr_b', T0 + 1)
    const s3 = await put(journal, 'skills', 'skl_a', T0 + 2)
    expect([s1.seq, s2.seq, s3.seq]).toEqual([1, 2, 3])
    expect([t1.seq, t2.seq]).toEqual([1, 2])
    expect(s1.id.startsWith('sje_')).toBe(true)
    expect(journal.cursor()).toEqual({ skills: 3, threads: 2 })
  })

  it('validates entry shape: puts need JSON-safe payloads, deletes must not carry one', async () => {
    const { journal } = makeJournal()
    const cases: Array<Promise<unknown>> = [
      journal.append({ stream: 'skills', op: 'put', key: 'k', at: T0, origin: 'device-a' }),
      journal.append({ stream: 'skills', op: 'delete', key: 'k', at: T0, origin: 'device-a', payload: { x: 1 } }),
      journal.append({ stream: 'Not A Stream' as string, op: 'put', key: 'k', at: T0, origin: 'device-a', payload: {} }),
      journal.append({ stream: 'skills', op: 'put', key: 'k', at: 1.5, origin: 'device-a', payload: {} }),
      journal.append({ stream: 'skills', op: 'put', key: 'k', at: T0, origin: 'bad origin!', payload: {} }),
      journal.append({ stream: 'skills', op: 'put', key: 'k', at: T0, origin: 'device-a', payload: { fn: () => 1 } as unknown as SyncEntry['payload'] })
    ]
    for (const attempt of cases) {
      await expect(attempt).rejects.toMatchObject({ name: 'SyncJournalError', code: 'syncJournal/invalid-entry' })
    }
    expect(journal.all()).toHaveLength(0)
  })

  it('enforces the payload byte ceiling', async () => {
    const { journal } = makeJournal({ maxPayloadBytes: 64 })
    await expect(put(journal, 'skills', 'k', T0, { text: 'x'.repeat(100) })).rejects.toMatchObject({
      code: 'syncJournal/invalid-entry'
    })
    await expect(put(journal, 'skills', 'k', T0, { ok: true })).resolves.toMatchObject({ seq: 1 })
  })

  it('exportSince slices per stream by cursor, keeping journal order', async () => {
    const { journal } = makeJournal()
    await put(journal, 'skills', 'a', T0)
    await put(journal, 'routines', 'r1', T0)
    await put(journal, 'skills', 'b', T0 + 1)
    await put(journal, 'skills', 'c', T0 + 2)
    expect(journal.exportSince({ skills: 1, routines: 1 }).map((entry) => entry.key)).toEqual(['b', 'c'])
    expect(journal.exportSince({ skills: 3, routines: 1 })).toHaveLength(0)
    expect(journal.exportSince()).toHaveLength(4)
  })

  it('reloads from disk and continues sequences from maxima, not lengths', async () => {
    const { journal, dir } = makeJournal()
    await put(journal, 'skills', 'a', T0)
    await put(journal, 'skills', 'b', T0 + 1)
    const reborn = makeJournalAt(dir)
    const loaded = await reborn.load()
    expect(loaded.total).toBe(2)
    expect(reborn.all()).toHaveLength(2)
    expect((await put(reborn, 'skills', 'c', T0 + 2)).seq).toBe(3)
    expect(reborn.exportSince()).toHaveLength(3)
  })
})

describe('sync journal encryption at rest', () => {
  it('never writes the key, origin or payload in the clear, and seals each line freshly', async () => {
    const { journal, journalPath } = makeJournal()
    await put(journal, 'skills', 'secret-key', T0, { secret: 'the-payload' })
    await put(journal, 'skills', 'secret-key', T0, { secret: 'the-payload' })
    const text = readFileSync(journalPath, 'utf8')
    expect(text).not.toContain('secret-key')
    expect(text).not.toContain('the-payload')
    expect(text).not.toContain('device-a')
    const lines = text.trim().split('\n')
    expect(lines).toHaveLength(2)
    // Fresh nonce per seal: identical plaintext produces different boxes.
    expect(JSON.parse(lines[0] as string).box).not.toBe(JSON.parse(lines[1] as string).box)
  })

  it('cannot be opened with a different key: the line counts as corrupt', async () => {
    const { journal, dir } = makeJournal()
    await put(journal, 'skills', 'k', T0, { v: 1 })
    const other = new SyncJournal({
      rootDir: dir,
      keySource: staticSyncJournalKeySource(new Uint8Array(32).fill(9))
    })
    const stats = await other.load()
    expect(stats.corrupt).toBe(1)
    expect(other.all()).toHaveLength(0)
  })
})

describe('sync journal compaction', () => {
  it('keeps the tail plus every tombstone and never regresses counters', async () => {
    const { journal } = makeJournal({ keep: 3 })
    for (let index = 0; index < 5; index += 1) await put(journal, 'skills', `k${index}`, T0 + index, { index })
    await del(journal, 'skills', 'k0', T0 + 10)
    const entry = await journal.compact()
    expect(entry.dropped).toHaveLength(3)
    expect(journal.all().map((record) => record.key)).toEqual(['k3', 'k4', 'k0'])
    expect(journal.all().filter((record) => record.op === 'delete')).toHaveLength(1)
    expect(journal.cursor()['skills']).toBe(6)
    const stats = journal.stats()
    expect(stats.total).toBe(3)
    expect(stats.perStream.find((row) => row.stream === 'skills')?.lastSeq).toBe(6)
  })

  it('chains the ledger and makes tampering detectable', async () => {
    const { journal } = makeJournal({ keep: 2 })
    for (let index = 0; index < 4; index += 1) await put(journal, 'skills', `k${index}`, T0 + index, { index })
    const first = await journal.compact()
    expect(first.prevDigest).toBe(COMPACTION_GENESIS)
    for (let index = 10; index < 14; index += 1) await put(journal, 'skills', `k${index}`, T0 + index, { index })
    const second = await journal.compact()
    expect(second.prevDigest).toBe(first.digest)
    const ledger = await journal.compactionLedger()
    expect(ledger).toHaveLength(2)
    expect(verifyCompactionLedger(ledger)).toBeNull()
    const tampered = [ledger[0]!, { ...ledger[1]!, digest: 'f'.repeat(64) }]
    expect(verifyCompactionLedger(tampered)).toBe(1)
  })

  it('is a digest run with an empty dropped list when nothing exceeds the bound', async () => {
    const { journal } = makeJournal({ keep: 10 })
    await put(journal, 'memory', 'm1', T0)
    const entry = await journal.compact()
    expect(entry.dropped).toHaveLength(0)
    expect(journal.all()).toHaveLength(1)
    expect(verifyCompactionLedger(await journal.compactionLedger())).toBeNull()
  })

  it('keeps the ledger sealed at rest', async () => {
    const { journal, ledgerPath } = makeJournal({ keep: 1 })
    await put(journal, 'skills', 'secret-key', T0, { secret: 'value' })
    await put(journal, 'skills', 'secret-key-2', T0 + 1, { secret: 'value-2' })
    await journal.compact()
    const text = readFileSync(ledgerPath, 'utf8')
    expect(text).not.toContain('secret-key')
    expect(text).not.toContain('"digest"')
  })
})

describe('sync journal crash tolerance', () => {
  it('repairs a torn tail and continues on a clean boundary', async () => {
    const { journal, journalPath, dir } = makeJournal()
    await put(journal, 'skills', 'a', T0)
    await put(journal, 'skills', 'b', T0 + 1)
    const partial = '{"v":1,"stream":"skills","seq":3,"box":"AAAA'
    appendFileSync(journalPath, partial)
    const reborn = makeJournalAt(dir)
    const loaded = await reborn.load()
    expect(loaded.torn).toBe(1)
    expect(reborn.all()).toHaveLength(2)
    await put(reborn, 'skills', 'c', T0 + 3)
    const text = readFileSync(journalPath, 'utf8')
    expect(text.endsWith('\n')).toBe(true)
    for (const line of text.trim().split('\n')) expect(() => JSON.parse(line)).not.toThrow()
    const third = makeJournalAt(dir)
    expect((await third.load()).torn).toBe(0)
    expect(third.all()).toHaveLength(3)
  })

  it('drops and counts lines that parse but fail authentication or shape', async () => {
    const { journal, journalPath, dir } = makeJournal()
    await put(journal, 'skills', 'good', T0, { v: 1 })
    // A well-formed line whose seq was edited: the AAD no longer matches.
    const line = JSON.parse(readFileSync(journalPath, 'utf8').trim().split('\n')[0] as string) as Record<string, unknown>
    appendFileSync(journalPath, `${JSON.stringify({ ...line, seq: 99 })}\n`)
    // A line that is valid JSON but not a journal line at all.
    appendFileSync(journalPath, `${JSON.stringify({ hello: 'world' })}\n`)
    const reborn = makeJournalAt(dir)
    const loaded = await reborn.load()
    expect(loaded.corrupt).toBe(2)
    expect(reborn.all()).toHaveLength(1)
    expect(reborn.stats().corrupt).toBe(2)
  })

  it('refuses to guess at a journal it cannot read', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'si-sync-journal-bad-'))
    // A directory where the journal file should be: readable as a path, not as a file.
    mkdirSync(join(dir, 'sync-journal', 'journal.ndjson'), { recursive: true })
    const broken = new SyncJournal({ rootDir: dir, keySource: staticSyncJournalKeySource(KEY) })
    await expect(broken.load()).rejects.toMatchObject({ code: 'syncJournal/journal-corrupt' })
  })
})
