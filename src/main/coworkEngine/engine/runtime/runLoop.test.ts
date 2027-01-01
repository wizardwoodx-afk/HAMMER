import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { EventLedger, type EventSink } from '../events/ledger'
import type { HostCrypto } from '../host/types'
import { LedgerWriter, raceWithTimeout } from './runLoop'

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

const started = { goal: 'note', config: {}, workspaceRoot: '/workspace', principal: 'local:user' }

describe('LedgerWriter persistence failure', () => {
  it('handles fire-and-forget rejection and stops later appends', async () => {
    const sink: EventSink = {
      write: vi.fn().mockRejectedValue(new Error('disk full')),
      latestSeq: async () => 0,
      readRange: async () => []
    }
    const onFailure = vi.fn()
    const writer = new LedgerWriter(new EventLedger('run_1', crypto, sink), onFailure)
    const unhandled = vi.fn()
    process.on('unhandledRejection', unhandled)
    try {
      writer.fire('run.started', started)
      await vi.waitFor(() => expect(onFailure).toHaveBeenCalledTimes(1))
      await expect(writer.append('run.started', started)).rejects.toThrow(/durably committed/i)
      expect(sink.write).toHaveBeenCalledTimes(1)
      expect(unhandled).not.toHaveBeenCalled()
    } finally {
      process.off('unhandledRejection', unhandled)
    }
  })
})

describe('raceWithTimeout (the plan review deadline)', () => {
  it('returns the decision and clears the deadline when the plan is answered', async () => {
    vi.useFakeTimers()
    try {
      const result = await raceWithTimeout(Promise.resolve('approved'), 60_000, () => 'timed-out')
      expect(result).toBe('approved')
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('runs the timeout branch once the deadline passes with no answer', async () => {
    vi.useFakeTimers()
    try {
      const onTimeout = vi.fn(() => 'paused')
      const pending = raceWithTimeout(new Promise<string>(() => undefined), 60_000, onTimeout)
      await vi.advanceTimersByTimeAsync(59_999)
      expect(onTimeout).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1)
      await expect(pending).resolves.toBe('paused')
      expect(onTimeout).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('settles with the timeout branch even when it is asynchronous', async () => {
    vi.useFakeTimers()
    try {
      const pending = raceWithTimeout(new Promise<string>(() => undefined), 1_000, async () => {
        await Promise.resolve()
        return 'async-pause'
      })
      await vi.advanceTimersByTimeAsync(1_000)
      await expect(pending).resolves.toBe('async-pause')
    } finally {
      vi.useRealTimers()
    }
  })
})
