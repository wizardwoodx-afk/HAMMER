/**
 * SelfImpulse protocol layer — logical channels over one secure session.
 *
 * The multiplexer sits above the session and does no cryptography: it turns
 * `(channelId, payload)` traffic into control bodies and control bodies back
 * into channel events. The host seals the bodies through
 * `SecureSession.sendControl` and feeds decrypted `control` events back in,
 * so channel state is always carried inside the session's authentication.
 *
 * Control body: `[op:1][channelId:2][length:4][data:*]`
 * - `open`  — the sender opened a channel (empty data)
 * - `data`  — one queued payload for the channel
 * - `close` — the sender closed its end (data is a one-byte reason)
 *
 * Semantics:
 * - Channel ids are u16; 0 is reserved for the control plane and never legal
 *   on the wire.
 * - Per-channel bounded queues give backpressure: `trySend` reports false
 *   when the outbound queue is full, `send` raises a typed error. The caller
 *   decides whether to shed load, wait, or tear the channel down.
 * - `drain` serves channels round-robin from a rotating cursor, so a chatty
 *   channel cannot starve the others across passes (not just within one).
 * - Local close emits a close body and drops the local queue; receiving a
 *   close marks both the remote and the local end closed, because nobody is
 *   left to read the local queue.
 */

import { SelfImpulseError } from '@shared/sovereign'
import { concat } from '../ciphercore'
import { u16be, u32be, WireReader } from './wire'

/** Multiplex operation codes. */
export const MuxOp = {
  open: 1,
  data: 2,
  close: 3
} as const

/** Reserved channel id — never legal on the wire. */
export const MUX_RESERVED_CHANNEL = 0

/** `[op:1][channelId:2][length:4]`. */
export const MUX_HEADER_LEN = 7

/** Default per-channel outbound queue capacity. */
export const DEFAULT_MUX_QUEUE_CAPACITY = 128

/** Default largest single payload on a channel (1 MiB minus framing). */
export const DEFAULT_MUX_MAX_PAYLOAD = (1 << 20) - 64

export interface MultiplexOptions {
  /** Per-channel outbound queue capacity. Default 128. */
  readonly queueCapacity?: number
  /** Largest single payload accepted on a channel. Default ~1 MiB. */
  readonly maxPayloadBytes?: number
}

/** Channel-level event produced by an inbound control body. */
export type MuxEvent =
  | { readonly kind: 'open'; readonly channelId: number }
  | { readonly kind: 'data'; readonly channelId: number; readonly payload: Uint8Array }
  | { readonly kind: 'close'; readonly channelId: number; readonly reason: number }

interface LocalChannel {
  readonly queue: Uint8Array[]
  localClosed: boolean
  remoteClosed: boolean
}

interface RemoteChannel {
  open: boolean
  closed: boolean
}

/** Encode one control body. */
export function encodeChannelControl(op: number, channelId: number, data: Uint8Array): Uint8Array {
  if (op !== MuxOp.open && op !== MuxOp.data && op !== MuxOp.close) {
    throw new SelfImpulseError('INVALID_INPUT', 'encodeChannelControl: unknown operation', { details: { op } })
  }
  if (!Number.isSafeInteger(channelId) || channelId <= MUX_RESERVED_CHANNEL || channelId > 0xffff) {
    throw new SelfImpulseError('INVALID_INPUT', 'encodeChannelControl: channel id out of range', {
      details: { channelId }
    })
  }
  if (!(data instanceof Uint8Array)) {
    throw new SelfImpulseError('INVALID_INPUT', 'encodeChannelControl: data must be a Uint8Array')
  }
  return concat(Uint8Array.of(op), u16be(channelId), u32be(data.length), data)
}

/** Decode one control body, refusing truncation and trailing bytes. */
export function decodeChannelControl(body: Uint8Array): { op: number; channelId: number; data: Uint8Array } {
  const reader = new WireReader(body, 'mux-control')
  const op = reader.u8('op')
  const channelId = reader.u16('channelId')
  const data = reader.bytes(reader.u32('length'), 'data')
  reader.expectEnd('multiplex control body')
  if (channelId === MUX_RESERVED_CHANNEL) {
    throw new SelfImpulseError('CIPHERCORE_FRAMING', 'reserved channel id on the wire', {
      details: { channelId }
    })
  }
  if (op !== MuxOp.open && op !== MuxOp.data && op !== MuxOp.close) {
    throw new SelfImpulseError('CIPHERCORE_FRAMING', 'unknown multiplex operation', { details: { op } })
  }
  return { op, channelId, data }
}

/**
 * Per-connection channel multiplexer. Pure data structure: no crypto, no
 * sockets, no timers.
 */
export class ChannelMultiplexer {
  readonly #channels = new Map<number, LocalChannel>()
  readonly #remote = new Map<number, RemoteChannel>()
  readonly #queueCapacity: number
  readonly #maxPayload: number
  #lastServed = 0
  #drained = 0
  #received = 0

  constructor(opts: MultiplexOptions = {}) {
    this.#queueCapacity = opts.queueCapacity ?? DEFAULT_MUX_QUEUE_CAPACITY
    this.#maxPayload = opts.maxPayloadBytes ?? DEFAULT_MUX_MAX_PAYLOAD
    if (!Number.isSafeInteger(this.#queueCapacity) || this.#queueCapacity < 1 || this.#queueCapacity > 65_536) {
      throw new SelfImpulseError('INVALID_INPUT', 'ChannelMultiplexer: queue capacity out of range', {
        details: { queueCapacity: this.#queueCapacity }
      })
    }
    if (!Number.isSafeInteger(this.#maxPayload) || this.#maxPayload < 1) {
      throw new SelfImpulseError('INVALID_INPUT', 'ChannelMultiplexer: max payload out of range', {
        details: { maxPayload: this.#maxPayload }
      })
    }
  }

  /**
   * Open a local channel and return its open control body (transmit it
   * through the session like any other control payload).
   */
  open(channelId: number): Uint8Array {
    assertChannelId(channelId)
    if (this.#channels.has(channelId)) {
      throw new SelfImpulseError('CIPHERCORE_STATE', 'channel already open locally', { details: { channelId } })
    }
    this.#channels.set(channelId, { queue: [], localClosed: false, remoteClosed: false })
    return encodeChannelControl(MuxOp.open, channelId, new Uint8Array(0))
  }

  /**
   * Enqueue a payload on an open channel; throws when the queue is full or
   * the channel is not usable.
   */
  send(channelId: number, payload: Uint8Array): void {
    if (!this.trySend(channelId, payload)) {
      const channel = this.#channels.get(channelId)
      if (channel === undefined || channel.localClosed || channel.remoteClosed) {
        throw new SelfImpulseError('CIPHERCORE_STATE', 'channel is not open for sending', {
          details: { channelId }
        })
      }
      throw new SelfImpulseError('CIPHERCORE_STATE', 'channel send queue is full — apply backpressure', {
        details: { channelId, capacity: this.#queueCapacity, queued: channel.queue.length }
      })
    }
  }

  /**
   * Enqueue a payload; returns false when the channel's bounded queue is full
   * (non-throwing backpressure), or when the channel is unknown/closed.
   */
  trySend(channelId: number, payload: Uint8Array): boolean {
    assertChannelId(channelId)
    const channel = this.#channels.get(channelId)
    if (channel === undefined || channel.localClosed || channel.remoteClosed) return false
    if (!(payload instanceof Uint8Array)) {
      throw new SelfImpulseError('INVALID_INPUT', 'ChannelMultiplexer: payload must be a Uint8Array')
    }
    if (payload.length > this.#maxPayload) {
      throw new SelfImpulseError('INVALID_INPUT', 'ChannelMultiplexer: payload exceeds the channel bound', {
        details: { channelId, length: payload.length, max: this.#maxPayload }
      })
    }
    if (channel.queue.length >= this.#queueCapacity) return false
    channel.queue.push(encodeChannelControl(MuxOp.data, channelId, payload))
    return true
  }

  /**
   * Close a local channel: emits the close control body and drops its
   * pending queue. The remote end observes a `close` event.
   */
  close(channelId: number, reason: number = 0): Uint8Array {
    assertChannelId(channelId)
    if (!Number.isSafeInteger(reason) || reason < 0 || reason > 0xff) {
      throw new SelfImpulseError('INVALID_INPUT', 'ChannelMultiplexer: close reason must be a u8')
    }
    const channel = this.#channels.get(channelId)
    if (channel === undefined) {
      throw new SelfImpulseError('CIPHERCORE_STATE', 'unknown channel', { details: { channelId } })
    }
    if (channel.localClosed) {
      throw new SelfImpulseError('CIPHERCORE_STATE', 'channel already closed locally', { details: { channelId } })
    }
    channel.localClosed = true
    channel.queue.length = 0
    return encodeChannelControl(MuxOp.close, channelId, Uint8Array.of(reason))
  }

  /**
   * Emit queued control bodies with round-robin fairness, continuing from
   * where the previous drain stopped so no channel is permanently first.
   */
  drain(maxBodies: number = Number.POSITIVE_INFINITY): Uint8Array[] {
    if (!Number.isSafeInteger(maxBodies) && maxBodies !== Number.POSITIVE_INFINITY) {
      throw new SelfImpulseError('INVALID_INPUT', 'ChannelMultiplexer: maxBodies must be an integer or Infinity')
    }
    const out: Uint8Array[] = []
    const ids = [...this.#channels.keys()]
    if (ids.length === 0 || maxBodies <= 0) return out
    let start = ids.findIndex((id) => id > this.#lastServed)
    if (start < 0) start = 0
    let progressed = true
    while (out.length < maxBodies && progressed) {
      progressed = false
      for (let i = 0; i < ids.length && out.length < maxBodies; i++) {
        const id = ids[(start + i) % ids.length]!
        const channel = this.#channels.get(id)!
        const body = channel.queue.shift()
        if (body !== undefined) {
          out.push(body)
          this.#lastServed = id
          progressed = true
        }
      }
    }
    this.#drained += out.length
    return out
  }

  /**
   * Ingest one control body from the peer. Returns zero or one channel event.
   * Every wire violation raises `CIPHERCORE_FRAMING`.
   */
  receive(body: Uint8Array): MuxEvent[] {
    const { op, channelId, data } = decodeChannelControl(body)
    this.#received++
    switch (op) {
      case MuxOp.open:
        return this.#receiveOpen(channelId, data)
      case MuxOp.data:
        return this.#receiveData(channelId, data)
      case MuxOp.close:
        return this.#receiveClose(channelId, data)
      /* istanbul ignore next -- decodeChannelControl rejects unknown ops */
      default:
        throw new SelfImpulseError('CIPHERCORE_FRAMING', 'unknown multiplex operation', { details: { op } })
    }
  }

  // -----------------------------------------------------------------------
  // Introspection
  // -----------------------------------------------------------------------

  /** Outbound queue depth for a channel (0 when unknown). */
  queueDepth(channelId: number): number {
    return this.#channels.get(channelId)?.queue.length ?? 0
  }

  /** True when the channel is locally open and can accept payloads. */
  isChannelOpen(channelId: number): boolean {
    const channel = this.#channels.get(channelId)
    return channel !== undefined && !channel.localClosed && !channel.remoteClosed
  }

  /** True when the peer has opened this channel. */
  isRemoteChannelOpen(channelId: number): boolean {
    return this.#remote.get(channelId)?.open === true
  }

  /** Control bodies emitted so far. */
  drainedCount(): number {
    return this.#drained
  }

  /** Control bodies ingested so far. */
  receivedCount(): number {
    return this.#received
  }

  // -----------------------------------------------------------------------
  // Internals
  // -----------------------------------------------------------------------

  #receiveOpen(channelId: number, data: Uint8Array): MuxEvent[] {
    if (data.length !== 0) {
      throw new SelfImpulseError('CIPHERCORE_FRAMING', 'open control body must be empty', {
        details: { channelId, length: data.length }
      })
    }
    const remote = this.#remote.get(channelId)
    if (remote?.open) {
      throw new SelfImpulseError('CIPHERCORE_FRAMING', 'remote channel already open', { details: { channelId } })
    }
    if (remote?.closed) {
      throw new SelfImpulseError('CIPHERCORE_FRAMING', 'open on a closed remote channel', { details: { channelId } })
    }
    this.#remote.set(channelId, { open: true, closed: false })
    return [{ kind: 'open', channelId }]
  }

  #receiveData(channelId: number, data: Uint8Array): MuxEvent[] {
    const remote = this.#remote.get(channelId)
    if (remote === undefined || !remote.open || remote.closed) {
      throw new SelfImpulseError('CIPHERCORE_FRAMING', 'data on an unknown or closed remote channel', {
        details: { channelId }
      })
    }
    return [{ kind: 'data', channelId, payload: data.slice() }]
  }

  #receiveClose(channelId: number, data: Uint8Array): MuxEvent[] {
    if (data.length > 1) {
      throw new SelfImpulseError('CIPHERCORE_FRAMING', 'close control body carries at most one reason byte', {
        details: { channelId, length: data.length }
      })
    }
    const reason = data.length === 1 ? data[0]! : 0
    const remote = this.#remote.get(channelId)
    if (remote === undefined || !remote.open) {
      throw new SelfImpulseError('CIPHERCORE_FRAMING', 'close for an unknown remote channel', {
        details: { channelId }
      })
    }
    if (remote.closed) {
      throw new SelfImpulseError('CIPHERCORE_FRAMING', 'duplicate remote close', { details: { channelId } })
    }
    remote.open = false
    remote.closed = true
    // Nobody is left to read the local queue: mirror the close locally.
    const channel = this.#channels.get(channelId)
    if (channel !== undefined) {
      channel.remoteClosed = true
      channel.localClosed = true
      channel.queue.length = 0
    }
    return [{ kind: 'close', channelId, reason }]
  }
}

function assertChannelId(channelId: number): void {
  if (!Number.isSafeInteger(channelId) || channelId <= MUX_RESERVED_CHANNEL || channelId > 0xffff) {
    throw new SelfImpulseError('INVALID_INPUT', 'channel id must be an integer in [1, 65535]', {
      details: { channelId }
    })
  }
}
