/**
 * Multiplexing tests: channel lifecycle between two peers, backpressure,
 * fair draining, and every wire violation.
 */

import { describe, expect, it } from 'vitest'
import { isSelfImpulseError } from '@shared/sovereign'
import {
  ChannelMultiplexer,
  MUX_RESERVED_CHANNEL,
  MuxOp,
  decodeChannelControl,
  encodeChannelControl
} from './mux'

function expectCode(fn: () => unknown, code: string): void {
  let caught: unknown = null
  try {
    fn()
  } catch (error) {
    caught = error
  }
  expect(caught, 'expected the call to throw').not.toBeNull()
  expect(isSelfImpulseError(caught)).toBe(true)
  expect((caught as { code: string }).code).toBe(code)
}

/** Deliver every drained body of `from` into `to`, returning all events. */
function pump(from: ChannelMultiplexer, to: ChannelMultiplexer): ReturnType<ChannelMultiplexer['receive']> {
  const events: ReturnType<ChannelMultiplexer['receive']> = []
  for (const body of from.drain()) {
    events.push(...to.receive(body))
  }
  return events
}

describe('channel control codec', () => {
  it('round-trips each operation', () => {
    for (const op of [MuxOp.open, MuxOp.data, MuxOp.close]) {
      const data = op === MuxOp.open ? new Uint8Array(0) : Uint8Array.of(7)
      const decoded = decodeChannelControl(encodeChannelControl(op, 9, data))
      expect(decoded.op).toBe(op)
      expect(decoded.channelId).toBe(9)
      expect([...decoded.data]).toEqual([...data])
    }
  })

  it('rejects the reserved channel, unknown ops and malformed bodies', () => {
    expectCode(() => encodeChannelControl(MuxOp.data, MUX_RESERVED_CHANNEL, new Uint8Array(0)), 'INVALID_INPUT')
    expectCode(() => encodeChannelControl(9, 1, new Uint8Array(0)), 'INVALID_INPUT')
    const reserved = encodeChannelControl(MuxOp.data, 1, Uint8Array.of(1))
    reserved[1] = 0
    reserved[2] = 0
    expectCode(() => decodeChannelControl(reserved), 'CIPHERCORE_FRAMING')
    const unknownOp = encodeChannelControl(MuxOp.data, 1, Uint8Array.of(1))
    unknownOp[0] = 99
    expectCode(() => decodeChannelControl(unknownOp), 'CIPHERCORE_FRAMING')
    expectCode(() => decodeChannelControl(Uint8Array.of(1, 0)), 'CIPHERCORE_FRAMING')
  })
})

describe('ChannelMultiplexer', () => {
  it('carries open, data and close between two peers', () => {
    const a = new ChannelMultiplexer()
    const b = new ChannelMultiplexer()

    const openBody = a.open(1)
    expect(b.receive(openBody)).toEqual([{ kind: 'open', channelId: 1 }])
    expect(b.isRemoteChannelOpen(1)).toBe(true)

    a.send(1, Uint8Array.of(4, 5))
    const events = pump(a, b)
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({ kind: 'data', channelId: 1 })
    expect([...(events[0] as { payload: Uint8Array }).payload]).toEqual([4, 5])

    const closeBody = a.close(1, 42)
    expect(b.receive(closeBody)).toEqual([{ kind: 'close', channelId: 1, reason: 42 }])
    expect(b.isRemoteChannelOpen(1)).toBe(false)
    expect(a.isChannelOpen(1)).toBe(false)
  })

  it('applies backpressure at the queue bound', () => {
    const mux = new ChannelMultiplexer({ queueCapacity: 2 })
    mux.open(1)
    expect(mux.trySend(1, Uint8Array.of(1))).toBe(true)
    expect(mux.trySend(1, Uint8Array.of(2))).toBe(true)
    expect(mux.trySend(1, Uint8Array.of(3))).toBe(false)
    expectCode(() => mux.send(1, Uint8Array.of(3)), 'CIPHERCORE_STATE')
    expect(mux.queueDepth(1)).toBe(2)
    mux.drain(1)
    expect(mux.trySend(1, Uint8Array.of(3))).toBe(true)
  })

  it('refuses sends on unknown, closed or remote-closed channels', () => {
    const a = new ChannelMultiplexer()
    const b = new ChannelMultiplexer()
    expect(a.trySend(1, Uint8Array.of(1))).toBe(false)
    expectCode(() => a.send(1, Uint8Array.of(1)), 'CIPHERCORE_STATE')

    const aOpen = a.open(1)
    const bOpen = b.open(1)
    b.receive(aOpen)
    a.receive(bOpen)
    b.receive(a.close(1))
    expect(b.trySend(1, Uint8Array.of(1))).toBe(false)
    expect(a.trySend(1, Uint8Array.of(1))).toBe(false)
  })

  it('drains round-robin with a rotating cursor across passes', () => {
    const mux = new ChannelMultiplexer()
    mux.open(1)
    mux.open(2)
    for (let i = 0; i < 3; i++) {
      mux.send(1, Uint8Array.of(1, i))
      mux.send(2, Uint8Array.of(2, i))
    }
    const served: number[] = []
    for (let i = 0; i < 6; i++) {
      const [body] = mux.drain(1)
      served.push(decodeChannelControl(body!).channelId)
    }
    expect(served).toEqual([1, 2, 1, 2, 1, 2])
    expect(mux.drainedCount()).toBe(6)
  })

  it('enforces channel and payload validity', () => {
    const mux = new ChannelMultiplexer({ maxPayloadBytes: 4 })
    expectCode(() => mux.open(0), 'INVALID_INPUT')
    expectCode(() => mux.open(0x10000), 'INVALID_INPUT')
    mux.open(1)
    expectCode(() => mux.open(1), 'CIPHERCORE_STATE')
    expectCode(() => mux.send(1, new Uint8Array(5)), 'INVALID_INPUT')
    expectCode(() => mux.close(2), 'CIPHERCORE_STATE')
    mux.close(1)
    expectCode(() => mux.close(1), 'CIPHERCORE_STATE')
    expectCode(() => mux.close(1, 256), 'INVALID_INPUT')
    expectCode(() => new ChannelMultiplexer({ queueCapacity: 0 }), 'INVALID_INPUT')
    expectCode(() => new ChannelMultiplexer({ maxPayloadBytes: 0 }), 'INVALID_INPUT')
  })

  it('rejects wire violations from the peer', () => {
    const mux = new ChannelMultiplexer()
    // data before open
    expectCode(() => mux.receive(encodeChannelControl(MuxOp.data, 1, Uint8Array.of(1))), 'CIPHERCORE_FRAMING')
    mux.receive(encodeChannelControl(MuxOp.open, 1, new Uint8Array(0)))
    // duplicate open
    expectCode(() => mux.receive(encodeChannelControl(MuxOp.open, 1, new Uint8Array(0))), 'CIPHERCORE_FRAMING')
    // non-empty open body
    expectCode(() => mux.receive(encodeChannelControl(MuxOp.open, 2, Uint8Array.of(1))), 'CIPHERCORE_FRAMING')
    // close then data
    mux.receive(encodeChannelControl(MuxOp.close, 1, new Uint8Array(0)))
    expectCode(() => mux.receive(encodeChannelControl(MuxOp.data, 1, Uint8Array.of(1))), 'CIPHERCORE_FRAMING')
    // duplicate close
    expectCode(() => mux.receive(encodeChannelControl(MuxOp.close, 1, new Uint8Array(0))), 'CIPHERCORE_FRAMING')
    // close for unknown channel
    expectCode(() => mux.receive(encodeChannelControl(MuxOp.close, 3, new Uint8Array(0))), 'CIPHERCORE_FRAMING')
    // oversized close reason
    mux.receive(encodeChannelControl(MuxOp.open, 4, new Uint8Array(0)))
    expectCode(() => mux.receive(encodeChannelControl(MuxOp.close, 4, Uint8Array.of(1, 2))), 'CIPHERCORE_FRAMING')
  })

  it('mirrors a remote close onto the local channel and drops its queue', () => {
    const a = new ChannelMultiplexer()
    const b = new ChannelMultiplexer()
    const aOpen = a.open(1)
    const bOpen = b.open(1)
    b.receive(aOpen)
    a.receive(bOpen)
    b.send(1, Uint8Array.of(1))
    b.send(1, Uint8Array.of(2))
    expect(b.queueDepth(1)).toBe(2)
    const aClose = a.close(1, 9)
    expect(b.queueDepth(1)).toBe(2) // b has not seen the close yet
    expect(b.receive(aClose)).toEqual([{ kind: 'close', channelId: 1, reason: 9 }])
    expect(b.queueDepth(1)).toBe(0)
    expect(b.isChannelOpen(1)).toBe(false)
  })
})
