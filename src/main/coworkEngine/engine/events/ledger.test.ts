import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { EventLedger, type EventSink, type LedgerRecord } from './ledger'
import type { HostCrypto } from '../host/types'

const crypto: HostCrypto = {
  sha256Hex: (input) => createHash('sha256').update(input).digest('hex'),
  sha256HexOfParts: (parts) => createHash('sha256').update(parts.join('|')).digest('hex'),
  hmacSha256Hex: (key, input) => createHash('sha256').update(key).update(input).digest('hex'),
  randomBytes: (count) => randomBytes(count),
  randomUuid: randomUUID,
  timingSafeEqual: (left, right) => left === right,
  base64Encode: (input) => Buffer.from(input).toString('base64'),
  base64Decode: (input) => Buffer.from(input, 'base64').toString()
}

function sink() {
  const records: LedgerRecord[] = []
  const write = vi.fn(async (record: LedgerRecord) => { records.push(record) })
  const port: EventSink = {
    write,
    latestSeq: async () => records.length,
    readRange: async (from, to) => records.filter((record) => record.seq >= from && record.seq <= to)
  }
  return { port, records, write }
}

const started = {
  goal: 'Write a note',
  config: {},
  workspaceRoot: '/workspace',
  principal: 'local:user'
}

describe('EventLedger durability boundary', () => {
  it('does not publish or advance its head when the sink rejects', async () => {
    const port = sink()
    port.write.mockRejectedValueOnce(new Error('disk full'))
    const ledger = new EventLedger('run_1', crypto, port.port)
    const listener = vi.fn()
    ledger.subscribe(listener)

    await expect(ledger.append('run.started', started)).rejects.toThrow('disk full')
    expect(ledger.all()).toEqual([])
    expect(ledger.stats().headHash).toBeNull()
    expect(listener).not.toHaveBeenCalled()

    await expect(ledger.append('run.started', started)).rejects.toThrow(/durably committed/i)
    expect(port.write).toHaveBeenCalledTimes(1)
  })

  it('serializes concurrent appends without assigning duplicate sequence numbers', async () => {
    const port = sink()
    const ledger = new EventLedger('run_1', crypto, port.port)
    const events = await Promise.all([
      ledger.append('run.started', started),
      ledger.append('run.started', started),
      ledger.append('run.started', started)
    ])
    expect(events.map((event) => event.seq)).toEqual([1, 2, 3])
    expect(events[1]?.prevHash).toBe(events[0]?.hash)
    expect(events[2]?.prevHash).toBe(events[1]?.hash)
    expect(ledger.verifyChain()).toEqual({ intact: true })
  })

  it('rejects a sequence gap on load without replacing the current ledger', async () => {
    const source = new EventLedger('run_1', crypto, sink().port)
    const first = await source.append('run.started', started)
    const third = { ...first, id: 'other', seq: 3, prevHash: first.hash }
    const target = new EventLedger('run_1', crypto)
    const loaded = target.loadRecorded([first, third])
    expect(loaded).toMatchObject({ ok: false, brokenAtSeq: 3 })
    expect(target.all()).toEqual([])
  })

  it('rejects a broken hash chain on load', async () => {
    const source = new EventLedger('run_1', crypto, sink().port)
    const first = await source.append('run.started', started)
    const target = new EventLedger('run_1', crypto)
    expect(target.loadRecorded([{ ...first, hash: 'tampered' }])).toMatchObject({
      ok: false,
      brokenAtSeq: 1,
      reason: 'hash_mismatch'
    })
  })
})
