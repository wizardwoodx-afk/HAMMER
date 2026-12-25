/**
 * SelfImpulse protocol layer — strict big-endian wire codecs.
 *
 * Network byte order is big-endian, while ciphercore's byte helpers are
 * deliberately little-endian (the ChaCha/Poly1305 and on-disk framing). The
 * protocol layer therefore owns its own readers and writers: every length,
 * counter and identifier that crosses the wire is encoded here, and every read
 * goes through {@link WireReader}, which refuses truncation with a typed
 * `CIPHERCORE_FRAMING` error instead of returning a short read that callers
 * might mistake for a complete field.
 *
 * Nothing here touches secrets: these are framing primitives shared by the
 * handshake, session, multiplexing and heartbeat layers.
 */

import { SelfImpulseError } from '@shared/sovereign'
import { concat } from '../ciphercore'

function assertIntInRange(value: number, max: number, what: string): void {
  if (!Number.isInteger(value) || value < 0 || value > max) {
    throw new SelfImpulseError('INVALID_INPUT', `${what}: expected an integer in [0, ${max}], got ${String(value)}`)
  }
}

/** One byte. */
export function u8(value: number): Uint8Array {
  assertIntInRange(value, 0xff, 'u8')
  return Uint8Array.of(value)
}

/** Big-endian u16. */
export function u16be(value: number): Uint8Array {
  assertIntInRange(value, 0xffff, 'u16be')
  return Uint8Array.of(value >>> 8, value & 0xff)
}

/** Big-endian u32. */
export function u32be(value: number): Uint8Array {
  assertIntInRange(value, 0xffff_ffff, 'u32be')
  return Uint8Array.of(value >>> 24, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff)
}

/** Big-endian u64 from a `bigint`. */
export function u64be(value: bigint): Uint8Array {
  if (typeof value !== 'bigint' || value < 0n || value > 0xffff_ffff_ffff_ffffn) {
    throw new SelfImpulseError('INVALID_INPUT', 'u64be: value must be a bigint in [0, 2^64)')
  }
  const out = new Uint8Array(8)
  let rest = value
  for (let i = 7; i >= 0; i--) {
    out[i] = Number(rest & 0xffn)
    rest >>= 8n
  }
  return out
}

/** Length-prefixed field: `[u16 length][bytes]`. */
export function lp16(data: Uint8Array): Uint8Array {
  if (!(data instanceof Uint8Array)) {
    throw new SelfImpulseError('INVALID_INPUT', 'lp16: data must be a Uint8Array')
  }
  if (data.length > 0xffff) {
    throw new SelfImpulseError('INVALID_INPUT', `lp16: field of ${data.length} bytes exceeds the u16 length prefix`)
  }
  return concat(u16be(data.length), data)
}

function assertRange(buf: Uint8Array, offset: number, length: number, what: string): void {
  if (!(buf instanceof Uint8Array)) {
    throw new SelfImpulseError('INVALID_INPUT', `${what}: buffer must be a Uint8Array`)
  }
  if (!Number.isInteger(offset) || offset < 0) {
    throw new SelfImpulseError('INVALID_INPUT', `${what}: offset must be a non-negative integer`)
  }
  if (offset + length > buf.length) {
    throw new SelfImpulseError(
      'CIPHERCORE_FRAMING',
      `${what}: need ${length} byte(s) at offset ${offset} but the buffer holds ${buf.length}`
    )
  }
}

/** Read a big-endian u16 at `offset`, bounds-checked. */
export function readU16be(buf: Uint8Array, offset: number): number {
  assertRange(buf, offset, 2, 'readU16be')
  return ((buf[offset]! << 8) | buf[offset + 1]!) >>> 0
}

/** Read a big-endian u32 at `offset`, bounds-checked. */
export function readU32be(buf: Uint8Array, offset: number): number {
  assertRange(buf, offset, 4, 'readU32be')
  return ((buf[offset]! << 24) | (buf[offset + 1]! << 16) | (buf[offset + 2]! << 8) | buf[offset + 3]!) >>> 0
}

/** Read a big-endian u64 at `offset` as a `bigint`, bounds-checked. */
export function readU64be(buf: Uint8Array, offset: number): bigint {
  assertRange(buf, offset, 8, 'readU64be')
  let value = 0n
  for (let i = 0; i < 8; i++) {
    value = (value << 8n) | BigInt(buf[offset + i]!)
  }
  return value
}

/**
 * Sequential big-endian reader over one framed buffer.
 *
 * Every primitive advances the cursor by exactly its width and refuses to
 * read past the end (`CIPHERCORE_FRAMING`), so a parser built on it can never
 * silently truncate a field. `expectEnd()` turns unparsed trailing bytes into
 * an error instead of letting them ride along unnoticed.
 */
export class WireReader {
  readonly #buf: Uint8Array
  readonly #label: string
  #at = 0

  constructor(buf: Uint8Array, label = 'wire') {
    if (!(buf instanceof Uint8Array)) {
      throw new SelfImpulseError('INVALID_INPUT', 'WireReader: buffer must be a Uint8Array')
    }
    this.#buf = buf
    this.#label = label
  }

  /** Absolute cursor position (useful to slice an exact consumed prefix). */
  get position(): number {
    return this.#at
  }

  /** Bytes left before the cursor reaches the end. */
  remaining(): number {
    return this.#buf.length - this.#at
  }

  /** Take one byte. */
  u8(what = 'u8'): number {
    assertRange(this.#buf, this.#at, 1, `${this.#label}: ${what}`)
    return this.#buf[this.#at++]!
  }

  /** Take a big-endian u16. */
  u16(what = 'u16'): number {
    assertRange(this.#buf, this.#at, 2, `${this.#label}: ${what}`)
    const value = readU16be(this.#buf, this.#at)
    this.#at += 2
    return value
  }

  /** Take a big-endian u32. */
  u32(what = 'u32'): number {
    assertRange(this.#buf, this.#at, 4, `${this.#label}: ${what}`)
    const value = readU32be(this.#buf, this.#at)
    this.#at += 4
    return value
  }

  /** Take a big-endian u64. */
  u64(what = 'u64'): bigint {
    assertRange(this.#buf, this.#at, 8, `${this.#label}: ${what}`)
    const value = readU64be(this.#buf, this.#at)
    this.#at += 8
    return value
  }

  /** Take `length` raw bytes as a view (copy before retaining). */
  bytes(length: number, what = 'bytes'): Uint8Array {
    if (!Number.isInteger(length) || length < 0) {
      throw new SelfImpulseError('INVALID_INPUT', `${this.#label}: ${what}: length must be a non-negative integer`)
    }
    assertRange(this.#buf, this.#at, length, `${this.#label}: ${what}`)
    const out = this.#buf.subarray(this.#at, this.#at + length)
    this.#at += length
    return out
  }

  /** Take everything that remains (may be empty). */
  takeRest(): Uint8Array {
    const out = this.#buf.subarray(this.#at)
    this.#at = this.#buf.length
    return out
  }

  /** Throw unless the buffer was consumed exactly. */
  expectEnd(what = 'message'): void {
    if (this.remaining() !== 0) {
      throw new SelfImpulseError(
        'CIPHERCORE_FRAMING',
        `${this.#label}: ${what}: ${this.remaining()} trailing byte(s) after the parsed fields`
      )
    }
  }
}
