/**
 * Event-sourced storage contract.
 *
 * The three primitives are exercised against a real temp directory:
 * durable NDJSON appends with gapless sequence numbers across reopen, torn
 * tails dropped and mid-log corruption refused, the atomic mirror's
 * quarantine-and-heal behavior, and a concrete store proving that replay
 * reproduces live state byte for byte while concurrent mutations serialize.
 *
 * No Electron, no profile, no network; every clock is injected.
 */
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  AppendLog,
  EventSourcedStore,
  SnapshotFile,
  assertJsonSafe,
  deepClone,
  storeFilesFor,
  validateOrThrow,
  type StoreOptions,
  type WalEvent
} from './eventSourced'
import { z } from 'zod'

const dirs: string[] = []

function makeDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'si-eventsourced-'))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function fixedClock(start = 1_700_000_000_000): { now: () => number; advance: (ms: number) => void } {
  let at = start
  return { now: () => at, advance: (ms) => (at += ms) }
}

/* ── AppendLog ─────────────────────────────────────────────────────────── */

describe('AppendLog', () => {
  it('appends durable lines with gapless sequence numbers across reopen', async () => {
    const dir = makeDir()
    const clock = fixedClock()
    const first = new AppendLog(join(dir, 'log.ndjson'), clock.now)
    const a = await first.append('one', { n: 1 })
    clock.advance(5)
    const b = await first.append('two', { n: 2 })
    expect(a).toEqual({ seq: 1, kind: 'one', at: 1_700_000_000_000, body: { n: 1 } })
    expect(b.seq).toBe(2)
    await first.close()

    const second = new AppendLog(join(dir, 'log.ndjson'), clock.now)
    const events = await second.read()
    expect(events.map((e) => [e.seq, e.kind])).toEqual([
      [1, 'one'],
      [2, 'two']
    ])
    const c = await second.append('three', { n: 3 })
    expect(c.seq).toBe(3)
    await second.close()
  })

  it('drops a torn tail but refuses corruption before it', async () => {
    const dir = makeDir()
    const file = join(dir, 'log.ndjson')
    writeFileSync(
      file,
      JSON.stringify({ seq: 1, kind: 'one', at: 1, body: {} }) +
        '\n' +
        JSON.stringify({ seq: 2, kind: 'two', at: 2, body: {} }) +
        '\n{"seq":3,"kind":"to'
    )
    const log = new AppendLog(file, fixedClock().now)
    expect((await log.read()).map((e) => e.seq)).toEqual([1, 2])

    writeFileSync(
      file,
      JSON.stringify({ seq: 1, kind: 'one', at: 1, body: {} }) +
        '\nnot json\n' +
        JSON.stringify({ seq: 3, kind: 'three', at: 3, body: {} }) +
        '\n'
    )
    await expect(log.read()).rejects.toMatchObject({ code: 'STORAGE_CORRUPT' })
  })

  it('refuses a sequence gap and non-JSON-safe bodies', async () => {
    const dir = makeDir()
    const file = join(dir, 'log.ndjson')
    writeFileSync(
      file,
      JSON.stringify({ seq: 1, kind: 'one', at: 1, body: {} }) +
        '\n' +
        JSON.stringify({ seq: 3, kind: 'three', at: 3, body: {} }) +
        '\n'
    )
    const log = new AppendLog(file, fixedClock().now)
    await expect(log.read()).rejects.toMatchObject({ code: 'STORAGE_CORRUPT' })

    const fresh = new AppendLog(join(dir, 'fresh.ndjson'), fixedClock().now)
    await expect(fresh.append('bad', { value: Number.NaN })).rejects.toMatchObject({
      code: 'INVALID_INPUT'
    })
    await expect(fresh.append('bad', () => 1)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    await fresh.close()
  })

  it('refuses appends after close', async () => {
    const log = new AppendLog(join(makeDir(), 'log.ndjson'), fixedClock().now)
    await log.append('one', {})
    await log.close()
    await expect(log.append('two', {})).rejects.toMatchObject({ code: 'INTERNAL' })
  })
})

/* ── SnapshotFile ──────────────────────────────────────────────────────── */

describe('SnapshotFile', () => {
  const validate = (raw: unknown): { count: number } => {
    const parsed = z.object({ count: z.number().int().nonnegative() }).safeParse(raw)
    if (!parsed.success) throw new Error('bad snapshot')
    return parsed.data
  }

  it('round-trips a validated document atomically', async () => {
    const file = join(makeDir(), 'state.json')
    const snapshot = new SnapshotFile(file, validate, () => ({ count: 0 }), fixedClock().now)
    expect(await snapshot.read()).toEqual({ count: 0 })
    await snapshot.write({ count: 7 })
    expect(await snapshot.read()).toEqual({ count: 7 })
    const envelope = JSON.parse(readFileSync(file, 'utf8'))
    expect(envelope.siVersion).toBe(1)
    expect(envelope.value).toEqual({ count: 7 })
  })

  it('quarantines a corrupt mirror and returns the fallback', async () => {
    const dir = makeDir()
    const file = join(dir, 'state.json')
    writeFileSync(file, '{ not json')
    const snapshot = new SnapshotFile(file, validate, () => ({ count: 0 }), fixedClock().now)
    expect(await snapshot.read()).toEqual({ count: 0 })
    const quarantined = readdirSync(join(dir, '.quarantine'))
    expect(quarantined.length).toBe(1)
    expect(readdirSync(dir).includes('state.json')).toBe(false)
  })

  it('quarantines a wrong-version envelope and failed validation', async () => {
    const dir = makeDir()
    const file = join(dir, 'state.json')
    writeFileSync(file, JSON.stringify({ siVersion: 99, savedAt: 'x', value: { count: 1 } }))
    const snapshot = new SnapshotFile(file, validate, () => ({ count: 0 }), fixedClock().now)
    expect(await snapshot.read()).toEqual({ count: 0 })
    writeFileSync(file, JSON.stringify({ siVersion: 1, savedAt: 'x', value: { count: -1 } }))
    expect(await snapshot.read()).toEqual({ count: 0 })
    expect(readdirSync(join(dir, '.quarantine')).length).toBe(2)
  })
})

/* ── EventSourcedStore ────────────────────────────────────────────────── */

interface LedgerState {
  entries: Array<{ id: string; amount: number }>
  total: number
}

const zLedgerState = z.object({
  entries: z.array(z.object({ id: z.string(), amount: z.number() })),
  total: z.number()
})

function emptyLedger(): LedgerState {
  return { entries: [], total: 0 }
}

class LedgerStore extends EventSourcedStore<LedgerState> {
  constructor(opts: StoreOptions) {
    const files = storeFilesFor(opts.dir, 'ledger')
    super({
      logPath: files.logPath,
      snapshotPath: files.snapshotPath,
      fallback: emptyLedger,
      validateSnapshot: (raw) => {
        const parsed = zLedgerState.safeParse(raw)
        if (!parsed.success) throw new Error('bad ledger snapshot')
        return parsed.data
      },
      now: opts.now ?? Date.now
    })
  }

  protected get storeName(): string {
    return 'ledger'
  }

  protected applyEvent(state: LedgerState, event: WalEvent): LedgerState {
    switch (event.kind) {
      case 'entry.added': {
        const body = event.body as { id: string; amount: number }
        if (state.entries.some((entry) => entry.id === body.id)) {
          throw new Error(`duplicate entry ${body.id}`)
        }
        return {
          entries: [...state.entries, { id: body.id, amount: body.amount }],
          total: state.total + body.amount
        }
      }
      case 'entry.reversed': {
        const body = event.body as { id: string }
        const target = state.entries.find((entry) => entry.id === body.id)
        if (!target) throw new Error(`unknown entry ${body.id}`)
        return {
          entries: state.entries.filter((entry) => entry.id !== body.id),
          total: state.total - target.amount
        }
      }
      default:
        throw new Error(`unknown kind ${event.kind}`)
    }
  }

  add(id: string, amount: number): Promise<WalEvent> {
    return this.commit('entry.added', { id, amount })
  }

  async reverse(id: string): Promise<WalEvent> {
    // Preconditions are checked before committing: a reducer failure after
    // the WAL append would leave an unappliable event on the log.
    const exists = await this.view((state) => state.entries.some((entry) => entry.id === id))
    if (!exists) throw new Error(`unknown entry ${id}`)
    return this.commit('entry.reversed', { id })
  }

  total(): Promise<number> {
    return this.view((state) => state.total)
  }

  state(): Promise<LedgerState> {
    return this.snapshotState()
  }
}

describe('EventSourcedStore', () => {
  it('replays the WAL into identical state after a restart', async () => {
    const dir = makeDir()
    const first = new LedgerStore({ dir, now: fixedClock().now })
    await first.add('a', 10)
    await first.add('b', 5)
    await first.reverse('a')
    expect(await first.total()).toBe(5)
    await first.close()

    const second = new LedgerStore({ dir, now: fixedClock().now })
    expect(await second.total()).toBe(5)
    expect((await second.state()).entries).toEqual([{ id: 'b', amount: 5 }])
    expect(await second.eventCount()).toBe(3)
    await second.close()
  })

  it('heals a missing or corrupt mirror from the log', async () => {
    const dir = makeDir()
    const first = new LedgerStore({ dir, now: fixedClock().now })
    await first.add('a', 10)
    await first.close()

    // Remove the mirror: replay must rebuild it.
    rmSync(join(dir, 'ledger.json'))
    const second = new LedgerStore({ dir, now: fixedClock().now })
    expect(await second.total()).toBe(10)
    const healed = JSON.parse(readFileSync(join(dir, 'ledger.json'), 'utf8'))
    expect(healed.value.total).toBe(10)
    await second.close()

    // Corrupt the mirror: it is quarantined and healed again.
    writeFileSync(join(dir, 'ledger.json'), 'garbage')
    const third = new LedgerStore({ dir, now: fixedClock().now })
    expect(await third.total()).toBe(10)
    expect(readdirSync(join(dir, '.quarantine')).length).toBe(1)
    await third.close()
  })

  it('serializes concurrent mutations instead of racing them', async () => {
    const dir = makeDir()
    const store = new LedgerStore({ dir, now: fixedClock().now })
    await Promise.all(Array.from({ length: 20 }, (_, i) => store.add(`e${i}`, 1)))
    expect(await store.total()).toBe(20)
    const events = await store.logEvents()
    expect(events.map((event) => event.seq)).toEqual(Array.from({ length: 20 }, (_, i) => i + 1))
    await store.close()
  })

  it('surfaces a reducer failure and keeps the log consistent on reload', async () => {
    const dir = makeDir()
    const store = new LedgerStore({ dir, now: fixedClock().now })
    await store.add('a', 1)
    await expect(store.reverse('missing')).rejects.toThrow(/unknown entry/)
    // The failed mutation was not applied in memory and no later commit was lost.
    await store.add('b', 2)
    expect(await store.total()).toBe(3)
    await store.close()

    const reopened = new LedgerStore({ dir, now: fixedClock().now })
    expect(await reopened.total()).toBe(3)
    await reopened.close()
  })

  it('quarantines a mirror whose document drifted structurally', async () => {
    const dir = makeDir()
    const first = new LedgerStore({ dir, now: fixedClock().now })
    await first.add('a', 1)
    await first.close()
    const envelope = JSON.parse(readFileSync(join(dir, 'ledger.json'), 'utf8'))
    envelope.value = { entries: 'nope', total: 1 }
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify(envelope))
    const second = new LedgerStore({ dir, now: fixedClock().now })
    expect(await second.total()).toBe(1)
    expect(readdirSync(join(dir, '.quarantine')).length).toBe(1)
    await second.close()
  })
})

/* ── small helpers ────────────────────────────────────────────────────── */

describe('helpers', () => {
  it('deepClone isolates callers from store state', () => {
    const value = { nested: { list: [1, 2] } }
    const copy = deepClone(value)
    copy.nested.list.push(3)
    expect(value.nested.list).toEqual([1, 2])
  })

  it('assertJsonSafe rejects non-JSON shapes and cycles', () => {
    expect(() => assertJsonSafe({ ok: ['x', 1, true, null] })).not.toThrow()
    expect(() => assertJsonSafe({ at: new Date() })).toThrow()
    expect(() => assertJsonSafe({ n: Infinity })).toThrow()
    const cyclic: Record<string, unknown> = {}
    cyclic.self = cyclic
    expect(() => assertJsonSafe(cyclic)).toThrow(/cyclic/)
  })

  it('validateOrThrow reports issues with INVALID_INPUT', () => {
    const schema = z.object({ name: z.string().min(1) })
    expect(validateOrThrow(schema, { name: 'ok' }, 'input')).toEqual({ name: 'ok' })
    expect(() => validateOrThrow(schema, { name: '' }, 'input')).toThrow(/input failed validation/)
  })
})
