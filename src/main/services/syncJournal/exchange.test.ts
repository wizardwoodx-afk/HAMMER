/**
 * Exchange contract: two devices converge through sealed messages over an
 * injected transport, cursors make repeats cheap, LWW converges, and the
 * hostile cases (transport failure, replay, tamper, stale batches, wrong
 * direction) are typed refusals rather than silent desync.
 *
 * No sockets: the transport is an in-process function pair.
 */
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { deriveSyncExchangeKey, staticSyncJournalKeySource } from './crypto'
import { DeviceCursorStore } from './deviceCursor'
import {
  SyncExchange,
  sanitizeCursors,
  sealExchangeMessage,
  type SyncTransportPort,
  type SyncTransportResult
} from './exchange'
import { SyncJournal, type JsonValue, type SyncEntry } from './journal'
import { SyncMergeEngine } from './merge'

const KEY = new Uint8Array(32).fill(31)
const T0 = Date.UTC(2026, 0, 1, 12, 0, 0)

interface Device {
  id: string
  rootDir: string
  journal: SyncJournal
  merge: SyncMergeEngine
  cursors: DeviceCursorStore
  exchange: SyncExchange
  transport: SyncTransportPort
  peer: Device | null
  deliver: (message: JsonValue) => Promise<SyncTransportResult>
}

function makeDevice(id: string, options: { maxBatch?: number } = {}): Device {
  const rootDir = mkdtempSync(join(tmpdir(), `si-exchange-${id}-`))
  const keySource = staticSyncJournalKeySource(KEY)
  let nextId = 0
  const journal = new SyncJournal({
    rootDir,
    keySource,
    clock: () => T0,
    idFactory: () => `sje_${id.replace(/-/g, '')}_${++nextId}`
  })
  const merge = new SyncMergeEngine({ rootDir, keySource, clock: () => T0 })
  const cursors = new DeviceCursorStore({ rootDir, keySource, clock: () => T0 })
  const device = { id, rootDir, journal, merge, cursors, peer: null } as unknown as Device
  device.deliver = async (message) => {
    const peer = device.peer
    if (peer === null) return { ok: false, error: { code: 'no-peer', message: 'no peer wired' } }
    try {
      return { ok: true, value: await peer.exchange.serveExchange(message, device.id) }
    } catch (error) {
      return {
        ok: false,
        error: { code: 'serve-failed', message: error instanceof Error ? error.message : String(error) }
      }
    }
  }
  device.transport = { send: (message) => device.deliver(message) }
  device.exchange = new SyncExchange({
    deviceId: id,
    journal,
    merge,
    cursors,
    transport: device.transport,
    keySource,
    ...(options.maxBatch !== undefined ? { maxBatch: options.maxBatch } : {})
  })
  return device
}

function makePair(options: { maxBatch?: number } = {}): { a: Device; b: Device } {
  const a = makeDevice('device-a', { ...(options.maxBatch !== undefined ? { maxBatch: options.maxBatch } : {}) })
  const b = makeDevice('device-b', { ...(options.maxBatch !== undefined ? { maxBatch: options.maxBatch } : {}) })
  a.peer = b
  b.peer = a
  return { a, b }
}

async function put(device: Device, stream: string, key: string, at: number, payload: unknown): Promise<SyncEntry> {
  return device.exchange.appendLocal({
    stream,
    op: 'put',
    key,
    at,
    origin: device.id,
    payload: payload as JsonValue
  })
}

describe('exchange over an injected transport', () => {
  it('converges both directions in one round and repeats pull nothing new', async () => {
    const { a, b } = makePair()
    await put(a, 'skills', 'skl_a', T0 + 10, { who: 'a' })
    await put(b, 'routines', 'rtn_b', T0 + 5, { who: 'b' })
    const first = await a.exchange.exchange(b.id)
    expect(first.pushed).toBe(1)
    expect(first.pulled).toBe(1)
    expect(first.applied).toBe(1)
    // Serving the request already applied a's entry on b.
    expect(await b.merge.materialized('skills', 'skl_a')).toEqual({ who: 'a' })
    expect(await a.merge.materialized('routines', 'rtn_b')).toEqual({ who: 'b' })
    const second = await a.exchange.exchange(b.id)
    expect(second.pushed).toBe(0)
    expect(second.pulled).toBe(0)
  })

  it('converges on the later write (LWW by time)', async () => {
    const { a, b } = makePair()
    await put(a, 'skills', 'skl_x', T0 + 100, { who: 'a' })
    await put(b, 'skills', 'skl_x', T0 + 500, { who: 'b' })
    await a.exchange.exchange(b.id)
    expect(await a.merge.materialized('skills', 'skl_x')).toEqual({ who: 'b' })
    expect(await b.merge.materialized('skills', 'skl_x')).toEqual({ who: 'b' })
  })

  it('drains a batch cap across rounds by per-stream cursors', async () => {
    const { a, b } = makePair({ maxBatch: 2 })
    for (let index = 0; index < 5; index += 1) await put(b, 'skills', `bulk${index}`, T0 + index, { index })
    expect((await a.exchange.exchange(b.id)).pulled).toBe(2)
    expect((await a.exchange.exchange(b.id)).pulled).toBe(2)
    expect((await a.exchange.exchange(b.id)).pulled).toBe(1)
    expect((await a.exchange.exchange(b.id)).pulled).toBe(0)
    expect((await a.merge.snapshot()).states).toBe(5)
  })

  it('a transport failure is typed and the reserved send seq is burned, never reused', async () => {
    const { a, b } = makePair()
    const original = a.deliver
    a.deliver = async () => ({ ok: false, error: { code: 'offline', message: 'no route' } })
    await expect(a.exchange.exchange(b.id)).rejects.toMatchObject({ code: 'syncJournal/transport-failed' })
    expect((await a.cursors.get(b.id)).sendSeq).toBe(1)
    a.deliver = original
    await a.exchange.exchange(b.id)
    expect((await a.cursors.get(b.id)).sendSeq).toBe(2)
  })

  it('refuses a replayed response after authentication', async () => {
    const { a, b } = makePair()
    const original = a.deliver
    let captured: JsonValue | null = null
    a.deliver = async (message) => {
      const result = await original(message)
      if (result.ok) captured = result.value
      return result
    }
    await a.exchange.exchange(b.id)
    expect(captured).not.toBeNull()
    a.deliver = async () => ({ ok: true, value: captured as JsonValue })
    await expect(a.exchange.exchange(b.id)).rejects.toMatchObject({ code: 'syncJournal/replay' })
  })

  it('refuses a tampered box or header: authentication covers both', async () => {
    const { a, b } = makePair()
    const original = a.deliver
    a.deliver = async (message) => {
      const result = await original(message)
      if (!result.ok) return result
      const wire = { ...(result.value as Record<string, unknown>) }
      const box = String(wire['box'])
      wire['box'] = (box.startsWith('A') ? 'B' : 'A') + box.slice(1)
      return { ok: true, value: wire as JsonValue }
    }
    await expect(a.exchange.exchange(b.id)).rejects.toMatchObject({ code: 'syncJournal/exchange-invalid' })

    a.deliver = async (message) => {
      const result = await original(message)
      if (!result.ok) return result
      const wire = { ...(result.value as Record<string, unknown>), seq: Number((result.value as Record<string, unknown>)['seq']) + 1 }
      return { ok: true, value: wire as JsonValue }
    }
    await expect(a.exchange.exchange(b.id)).rejects.toMatchObject({ code: 'syncJournal/exchange-invalid' })
  })

  it('a crafted response with a duplicate seq is a strict batch refusal', async () => {
    const { a, b } = makePair()
    await a.exchange.exchange(b.id) // peerSeq is now 1; want cursors stay 0
    const key = deriveSyncExchangeKey(KEY, a.id, b.id)
    const duplicate = await put(b, 'skills', 'dup', T0, { v: 1 })
    const crafted = sealExchangeMessage(key, 'exchange.response', b.id, 2, {
      v: 1,
      kind: 'exchange.response',
      from: b.id,
      entries: [duplicate, { ...duplicate, key: 'dup-2' }],
      appliedThrough: {},
      applied: 0,
      conflicts: 0,
      conflictsDropped: 0
    })
    a.deliver = async () => ({ ok: true, value: crafted as unknown as JsonValue })
    await expect(a.exchange.exchange(b.id)).rejects.toMatchObject({ code: 'syncJournal/invalid-batch' })
  })

  it('refuses a message of the wrong direction or sender', async () => {
    const { a, b } = makePair()
    const key = deriveSyncExchangeKey(KEY, a.id, b.id)
    const wrongDirection = sealExchangeMessage(key, 'exchange', b.id, 1, {
      v: 1,
      kind: 'exchange',
      from: b.id,
      want: {},
      entries: []
    })
    a.deliver = async () => ({ ok: true, value: wrongDirection as unknown as JsonValue })
    await expect(a.exchange.exchange(b.id)).rejects.toMatchObject({ code: 'syncJournal/exchange-invalid' })

    const wrongSender = sealExchangeMessage(key, 'exchange.response', 'device-z', 1, {
      v: 1,
      kind: 'exchange.response',
      from: 'device-z',
      entries: [],
      appliedThrough: {},
      applied: 0,
      conflicts: 0,
      conflictsDropped: 0
    })
    a.deliver = async () => ({ ok: true, value: wrongSender as unknown as JsonValue })
    await expect(a.exchange.exchange(b.id)).rejects.toMatchObject({ code: 'syncJournal/exchange-invalid' })
  })

  it('a device cannot exchange or serve itself', async () => {
    const { a } = makePair()
    await expect(a.exchange.exchange(a.id)).rejects.toMatchObject({ code: 'syncJournal/exchange-invalid' })
    await expect(a.exchange.serveExchange({} as JsonValue, a.id)).rejects.toMatchObject({
      code: 'syncJournal/exchange-invalid'
    })
  })
})

describe('sanitizeCursors', () => {
  it('keeps only well-formed stream cursors', () => {
    expect(
      sanitizeCursors({ skills: 2, 'Bad Stream': 3, routines: -1, memory: 1.5, threads: 4, zero: 0 })
    ).toEqual({ skills: 2, threads: 4 })
    expect(sanitizeCursors(undefined)).toEqual({})
    expect(sanitizeCursors('nope')).toEqual({})
  })

  it('refuses a hostile oversized cursor map instead of iterating it', () => {
    const huge = Object.fromEntries(Array.from({ length: 129 }, (_, index) => [`s${index}`, 1]))
    expect(() => sanitizeCursors(huge)).toThrowError(expect.objectContaining({ code: 'syncJournal/exchange-invalid' }))
  })
})
