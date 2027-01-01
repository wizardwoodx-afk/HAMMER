/**
 * SelfImpulse protocol layer — wire framing and message splitting.
 *
 * Every byte that crosses a protocol boundary travels in a versioned frame:
 *
 *   `[kind:1][flags:1][length:4][payload:*]`
 *
 * - `kind` covers the whole protocol surface: the three handshake flights,
 *   application data, multiplex control, keepalives, teardown and rekey.
 * - `flags` carries caller hints that are authenticated later by the session
 *   AAD. The compression bit is reserved for a future version: encoders never
 *   emit it and decoders reject it instead of mis-parsing the payload.
 * - `length` is a u32 but always bounded by a frame-size policy (1 MiB by
 *   default). A decoder validates the declared length against the policy
 *   BEFORE using it, so a hostile length field can never force an oversized
 *   allocation.
 *
 * Errors are typed: malformed or hostile wire shapes raise
 * `CIPHERCORE_FRAMING`, bad caller arguments raise `INVALID_INPUT`.
 *
 * Large application messages are split into bounded parts, each carrying a
 * fixed 8-byte header `[messageId:4][index:2][count:2]`; {@link PartAssembler}
 * reassembles them with explicit memory bounds (a peer cannot grow the
 * reassembly buffer without limit).
 */

import { SelfImpulseError } from '@shared/sovereign'
import { concat } from '../ciphercore'
import { WireReader, readU32be, u16be, u32be } from './wire'

/** Major protocol version governing the frame format. */
export const PROTOCOL_VERSION = 1

/** Frame header: `[kind:1][flags:1][length:4]`. */
export const FRAME_HEADER_LEN = 6

/** Default maximum total frame size (header + payload): 1 MiB. */
export const DEFAULT_MAX_FRAME_BYTES = 1 << 20

/** Absolute floor so the size policy cannot be configured meaninglessly. */
export const MIN_MAX_FRAME_BYTES = FRAME_HEADER_LEN + 16

/** Frame kinds of the wire protocol. */
export const FrameKind = {
  /** First handshake flight (initiator -> responder). */
  handshakeInit: 1,
  /** Second handshake flight (responder -> initiator). */
  handshakeReply: 2,
  /** Third handshake flight (initiator -> responder). */
  handshakeFinish: 3,
  /** Sealed application payload (possibly one part of a split message). */
  data: 4,
  /** Sealed multiplex control body. */
  control: 5,
  /** Sealed keepalive payload. */
  heartbeat: 6,
  /** Sealed session teardown. */
  close: 7,
  /** Sealed key-rotation announcement. */
  rekey: 8
} as const

export type FrameKindValue = (typeof FrameKind)[keyof typeof FrameKind]

const FRAME_KIND_LABELS: Readonly<Record<number, string>> = {
  [FrameKind.handshakeInit]: 'handshake-init',
  [FrameKind.handshakeReply]: 'handshake-reply',
  [FrameKind.handshakeFinish]: 'handshake-finish',
  [FrameKind.data]: 'data',
  [FrameKind.control]: 'control',
  [FrameKind.heartbeat]: 'heartbeat',
  [FrameKind.close]: 'close',
  [FrameKind.rekey]: 'rekey'
}

/** Stable human label for a frame kind (diagnostics and error details). */
export function frameKindLabel(kind: number): string {
  return FRAME_KIND_LABELS[kind] ?? `unknown(${kind})`
}

/** Frame flag bits. */
export const FrameFlag = {
  /** Reserved for a future compression layer; illegal in version 1. */
  compressed: 0b0000_0001,
  /** Urgent delivery hint, authenticated, caller-defined semantics. */
  urgent: 0b0000_0010
} as const

const KNOWN_FLAGS = FrameFlag.compressed | FrameFlag.urgent

export interface EncodeFrameOptions {
  /** Flag bits to set (only `urgent` is legal in version 1). Default 0. */
  readonly flags?: number
  /** Frame-size policy override. Default {@link DEFAULT_MAX_FRAME_BYTES}. */
  readonly maxFrameBytes?: number
}

export interface DecodeFrameOptions {
  /** Frame-size policy override. Default {@link DEFAULT_MAX_FRAME_BYTES}. */
  readonly maxFrameBytes?: number
}

export interface DecodedFrame {
  readonly kind: number
  readonly flags: number
  /** View into the input buffer — copy it before retaining it. */
  readonly payload: Uint8Array
  /** Total encoded size (header + payload). */
  readonly totalLength: number
}

function assertMaxFrameBytes(value: number): void {
  if (!Number.isSafeInteger(value) || value < MIN_MAX_FRAME_BYTES || value > 0xffff_ffff) {
    throw new SelfImpulseError('INVALID_INPUT', 'maxFrameBytes: out of policy range', {
      details: { value, min: MIN_MAX_FRAME_BYTES }
    })
  }
}

/** Largest payload a frame may carry under the given policy. */
export function maxFramePayload(maxFrameBytes: number = DEFAULT_MAX_FRAME_BYTES): number {
  assertMaxFrameBytes(maxFrameBytes)
  return maxFrameBytes - FRAME_HEADER_LEN
}

/** Encode one frame. Throws `CIPHERCORE_FRAMING` when the payload exceeds policy. */
export function encodeFrame(kind: number, payload: Uint8Array, opts: EncodeFrameOptions = {}): Uint8Array {
  if (!Number.isInteger(kind) || FRAME_KIND_LABELS[kind] === undefined) {
    throw new SelfImpulseError('INVALID_INPUT', 'encodeFrame: unknown frame kind', { details: { kind } })
  }
  if (!(payload instanceof Uint8Array)) {
    throw new SelfImpulseError('INVALID_INPUT', 'encodeFrame: payload must be a Uint8Array')
  }
  const flags = opts.flags ?? 0
  if (!Number.isInteger(flags) || (flags & ~KNOWN_FLAGS) !== 0) {
    throw new SelfImpulseError('INVALID_INPUT', 'encodeFrame: unknown flag bits', {
      details: { flags, known: KNOWN_FLAGS }
    })
  }
  if ((flags & FrameFlag.compressed) !== 0) {
    throw new SelfImpulseError('INVALID_INPUT', 'encodeFrame: the compression flag is reserved and never emitted')
  }
  const max = opts.maxFrameBytes ?? DEFAULT_MAX_FRAME_BYTES
  assertMaxFrameBytes(max)
  if (payload.length > max - FRAME_HEADER_LEN) {
    throw new SelfImpulseError('CIPHERCORE_FRAMING', 'frame payload exceeds the frame-size policy', {
      details: { payloadLength: payload.length, maxPayload: max - FRAME_HEADER_LEN }
    })
  }
  return concat(Uint8Array.of(kind, flags), u32be(payload.length), payload)
}

/**
 * Strict single-frame decode: the buffer must hold EXACTLY one frame.
 *
 * Unknown kind, reserved flags, an oversized declared length or trailing
 * bytes raise `CIPHERCORE_FRAMING`; a short header or payload also raises
 * `CIPHERCORE_FRAMING` (the streaming entry point distinguishes it at the
 * offset level instead).
 */
export function decodeFrame(bytes: Uint8Array, opts: DecodeFrameOptions = {}): DecodedFrame {
  if (!(bytes instanceof Uint8Array)) {
    throw new SelfImpulseError('INVALID_INPUT', 'decodeFrame: buffer must be a Uint8Array')
  }
  const max = opts.maxFrameBytes ?? DEFAULT_MAX_FRAME_BYTES
  assertMaxFrameBytes(max)
  if (bytes.length < FRAME_HEADER_LEN) {
    throw new SelfImpulseError('CIPHERCORE_FRAMING', 'frame header truncated', {
      details: { available: bytes.length, needed: FRAME_HEADER_LEN }
    })
  }
  const kind = bytes[0]!
  if (FRAME_KIND_LABELS[kind] === undefined) {
    throw new SelfImpulseError('CIPHERCORE_FRAMING', 'unknown frame kind', { details: { kind } })
  }
  const flags = bytes[1]!
  if ((flags & ~KNOWN_FLAGS) !== 0) {
    throw new SelfImpulseError('CIPHERCORE_FRAMING', 'unknown frame flag bits', { details: { flags } })
  }
  if ((flags & FrameFlag.compressed) !== 0) {
    throw new SelfImpulseError('CIPHERCORE_FRAMING', 'compressed frames are reserved and not accepted by this version')
  }
  const declared = readU32be(bytes, 2)
  if (declared > max - FRAME_HEADER_LEN) {
    throw new SelfImpulseError('CIPHERCORE_FRAMING', 'declared frame payload exceeds the frame-size policy', {
      details: { declared, maxPayload: max - FRAME_HEADER_LEN }
    })
  }
  const total = FRAME_HEADER_LEN + declared
  if (bytes.length < total) {
    throw new SelfImpulseError('CIPHERCORE_FRAMING', 'frame payload truncated', {
      details: { available: bytes.length, needed: total }
    })
  }
  if (bytes.length > total) {
    throw new SelfImpulseError('CIPHERCORE_FRAMING', 'trailing bytes after frame', {
      details: { trailing: bytes.length - total }
    })
  }
  return { kind, flags, payload: bytes.subarray(FRAME_HEADER_LEN, total), totalLength: total }
}

/**
 * Stream-friendly decode at an offset.
 *
 * Returns `null` when `offset` is exactly the end of the buffer (nothing more
 * to read). When a frame starts but does not fully fit, raises
 * `CIPHERCORE_FRAMING` so a caller buffering transport reads knows to wait for
 * more bytes. A complete frame is decoded strictly against its own slice, so
 * the no-trailing-bytes rule never sees the rest of the stream.
 */
export function tryDecodeFrameAt(
  bytes: Uint8Array,
  offset: number,
  opts: DecodeFrameOptions = {}
): { frame: DecodedFrame; nextOffset: number } | null {
  if (!Number.isSafeInteger(offset) || offset < 0) {
    throw new SelfImpulseError('INVALID_INPUT', 'tryDecodeFrameAt: offset must be a non-negative integer')
  }
  if (offset >= bytes.length) return null
  if (offset + FRAME_HEADER_LEN > bytes.length) {
    throw new SelfImpulseError('CIPHERCORE_FRAMING', 'frame header truncated at offset', {
      details: { available: bytes.length - offset, needed: FRAME_HEADER_LEN }
    })
  }
  const declared = readU32be(bytes, offset + 2)
  const total = FRAME_HEADER_LEN + declared
  if (offset + total > bytes.length) {
    throw new SelfImpulseError('CIPHERCORE_FRAMING', 'frame payload truncated at offset', {
      details: { available: bytes.length - offset, needed: total }
    })
  }
  const frame = decodeFrame(bytes.subarray(offset, offset + total), opts)
  return { frame, nextOffset: offset + frame.totalLength }
}

/** Decode a strict sequence of frames (no trailing bytes). */
export function decodeFrameSequence(bytes: Uint8Array, opts: DecodeFrameOptions = {}): DecodedFrame[] {
  const frames: DecodedFrame[] = []
  let offset = 0
  for (;;) {
    const next = tryDecodeFrameAt(bytes, offset, opts)
    if (next === null) break
    frames.push(next.frame)
    offset = next.nextOffset
  }
  return frames
}

/**
 * Declared total length of the frame starting at `offset`, or null when not
 * even the header is present. The value is attacker-controlled until a decode
 * validates it — use it only to size a buffer.
 */
export function frameLengthAt(bytes: Uint8Array, offset: number): number | null {
  if (!Number.isSafeInteger(offset) || offset < 0) return null
  if (offset + FRAME_HEADER_LEN > bytes.length) return null
  return FRAME_HEADER_LEN + readU32be(bytes, offset + 2)
}

// ---------------------------------------------------------------------------
// Message splitting and reassembly
// ---------------------------------------------------------------------------

/** Fixed part header inside every split application message. */
export const PART_HEADER_LEN = 8

/** Default bound on simultaneously reassembled messages. */
export const DEFAULT_MAX_PENDING_PARTS = 64

/** Default bound on bytes buffered across all pending messages (8 MiB). */
export const DEFAULT_MAX_BUFFERED_PART_BYTES = 8 * 1024 * 1024

export interface PartHeader {
  readonly messageId: number
  readonly index: number
  readonly count: number
}

/** Splits `payload` into chunks of at most `maxChunk` bytes (views, not copies). */
export function splitPayload(payload: Uint8Array, maxChunk: number): Uint8Array[] {
  if (!(payload instanceof Uint8Array)) {
    throw new SelfImpulseError('INVALID_INPUT', 'splitPayload: payload must be a Uint8Array')
  }
  if (!Number.isSafeInteger(maxChunk) || maxChunk < 1) {
    throw new SelfImpulseError('INVALID_INPUT', 'splitPayload: chunk size must be a positive integer', {
      details: { maxChunk }
    })
  }
  if (payload.length <= maxChunk) return [payload]
  const chunks: Uint8Array[] = []
  for (let at = 0; at < payload.length; at += maxChunk) {
    chunks.push(payload.subarray(at, Math.min(at + maxChunk, payload.length)))
  }
  return chunks
}

function assertPartHeader(header: PartHeader): void {
  if (!Number.isSafeInteger(header.messageId) || header.messageId < 0 || header.messageId > 0xffff_ffff) {
    throw new SelfImpulseError('INVALID_INPUT', 'message part id out of u32 range', {
      details: { messageId: header.messageId }
    })
  }
  if (!Number.isSafeInteger(header.count) || header.count < 1 || header.count > 0xffff) {
    throw new SelfImpulseError('INVALID_INPUT', 'message part count out of u16 range', {
      details: { count: header.count }
    })
  }
  if (!Number.isSafeInteger(header.index) || header.index < 0 || header.index >= header.count) {
    throw new SelfImpulseError('INVALID_INPUT', 'message part index out of range', {
      details: { index: header.index, count: header.count }
    })
  }
}

/** Encode one message part: 8-byte header + chunk. */
export function encodePart(header: PartHeader, chunk: Uint8Array): Uint8Array {
  assertPartHeader(header)
  if (!(chunk instanceof Uint8Array)) {
    throw new SelfImpulseError('INVALID_INPUT', 'encodePart: chunk must be a Uint8Array')
  }
  return concat(u32be(header.messageId), u16be(header.index), u16be(header.count), chunk)
}

export interface DecodedPart {
  readonly header: PartHeader
  readonly chunk: Uint8Array
}

/** Decode one message part; malformed headers raise `CIPHERCORE_FRAMING`. */
export function decodePart(bytes: Uint8Array): DecodedPart {
  const reader = new WireReader(bytes, 'message-part')
  const messageId = reader.u32('messageId')
  const index = reader.u16('index')
  const count = reader.u16('count')
  if (count < 1 || index >= count) {
    throw new SelfImpulseError('CIPHERCORE_FRAMING', 'invalid message part header', {
      details: { messageId, index, count }
    })
  }
  return { header: { messageId, index, count }, chunk: reader.takeRest() }
}

interface PendingMessage {
  readonly count: number
  readonly parts: Array<Uint8Array | null>
  received: number
  bytes: number
}

/**
 * Reassembles split application messages out of order with hard memory
 * bounds.
 *
 * Two limits are enforced together: at most `maxPending` in-flight messages,
 * and at most `maxBufferedBytes` buffered across all of them. When a new part
 * would cross either bound, the oldest pending message is evicted (losing an
 * incomplete message beats unbounded attacker-driven buffering); a single
 * part larger than the whole bound is refused outright with
 * `CIPHERCORE_FRAMING`.
 */
export class PartAssembler {
  readonly #pending = new Map<number, PendingMessage>()
  readonly #maxPending: number
  readonly #maxBufferedBytes: number
  #bufferedBytes = 0
  #evictions = 0

  constructor(
    maxPending: number = DEFAULT_MAX_PENDING_PARTS,
    maxBufferedBytes: number = DEFAULT_MAX_BUFFERED_PART_BYTES
  ) {
    if (!Number.isSafeInteger(maxPending) || maxPending < 1 || maxPending > 1024) {
      throw new SelfImpulseError('INVALID_INPUT', 'PartAssembler: maxPending out of range', {
        details: { maxPending }
      })
    }
    if (!Number.isSafeInteger(maxBufferedBytes) || maxBufferedBytes < 1) {
      throw new SelfImpulseError('INVALID_INPUT', 'PartAssembler: maxBufferedBytes out of range', {
        details: { maxBufferedBytes }
      })
    }
    this.#maxPending = maxPending
    this.#maxBufferedBytes = maxBufferedBytes
  }

  /**
   * Feed one part. Returns the complete message when the last missing part
   * arrives, else null. Single-part messages take a fast path with no
   * bookkeeping.
   */
  push(header: PartHeader, chunk: Uint8Array): Uint8Array | null {
    assertPartHeader(header)
    if (!(chunk instanceof Uint8Array)) {
      throw new SelfImpulseError('INVALID_INPUT', 'PartAssembler: chunk must be a Uint8Array')
    }
    if (header.count === 1) return chunk
    if (chunk.length > this.#maxBufferedBytes) {
      throw new SelfImpulseError('CIPHERCORE_FRAMING', 'single message part exceeds the reassembly bound', {
        details: { messageId: header.messageId, length: chunk.length, max: this.#maxBufferedBytes }
      })
    }

    let entry = this.#pending.get(header.messageId)
    if (entry === undefined) {
      this.#makeRoomForNew(chunk.length)
      entry = {
        count: header.count,
        parts: new Array<Uint8Array | null>(header.count).fill(null),
        received: 0,
        bytes: 0
      }
      this.#pending.set(header.messageId, entry)
    } else if (entry.count !== header.count) {
      throw new SelfImpulseError('CIPHERCORE_FRAMING', 'part count mismatch for an in-flight message', {
        details: { messageId: header.messageId, expected: entry.count, got: header.count }
      })
    }

    if (entry.parts[header.index] == null) {
      // The byte bound applies to growing messages too: shed other pending
      // messages first, and refuse the part when even that is not enough.
      while (this.#bufferedBytes + chunk.length > this.#maxBufferedBytes && this.#evictOldest(header.messageId)) {
        // keep evicting until the part fits or nothing else can go
      }
      if (this.#bufferedBytes + chunk.length > this.#maxBufferedBytes) {
        throw new SelfImpulseError('CIPHERCORE_FRAMING', 'message exceeds the reassembly memory bound', {
          details: { messageId: header.messageId, buffered: this.#bufferedBytes, incoming: chunk.length }
        })
      }
      entry.parts[header.index] = chunk
      entry.received++
      entry.bytes += chunk.length
      this.#bufferedBytes += chunk.length
    }
    // A duplicate part is ignored: the transport is authenticated, so this is a
    // peer bug, and counting it twice would corrupt the completion math.

    if (entry.received === entry.count) {
      this.#pending.delete(header.messageId)
      this.#bufferedBytes -= entry.bytes
      return concat(...entry.parts.map((part) => part!))
    }
    return null
  }

  /** Messages awaiting more parts. */
  pendingCount(): number {
    return this.#pending.size
  }

  /** Bytes currently buffered across pending messages. */
  bufferedBytes(): number {
    return this.#bufferedBytes
  }

  /** Messages dropped to stay inside the bounds (diagnostics). */
  evictions(): number {
    return this.#evictions
  }

  #makeRoomForNew(incomingBytes: number): void {
    while (
      this.#pending.size > 0 &&
      (this.#pending.size >= this.#maxPending || this.#bufferedBytes + incomingBytes > this.#maxBufferedBytes)
    ) {
      if (!this.#evictOldest(null)) break
    }
  }

  /** Evict the oldest pending message except `keep`; true when one was dropped. */
  #evictOldest(keep: number | null): boolean {
    for (const id of this.#pending.keys()) {
      if (id === keep) continue
      const evicted = this.#pending.get(id)!
      this.#pending.delete(id)
      this.#bufferedBytes -= evicted.bytes
      this.#evictions++
      return true
    }
    return false
  }
}
