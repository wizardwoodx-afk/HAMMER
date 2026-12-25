/**
 * SelfImpulse — ciphercore byte primitives.
 *
 * The entire ciphercore module funnels its raw byte handling through this
 * file so that every concatenation, comparison, serialization and wipe in
 * the encryption engine has exactly one auditable implementation. Anything
 * that touches key material, nonces or ciphertext goes through these
 * helpers — no ad-hoc `Buffer.concat` with magic offsets elsewhere.
 *
 * Design rules enforced here:
 *
 * - **No cross-contamination.** Every reader is bounds-checked and throws
 *   `CIPHERCORE_FRAMING` on truncation instead of returning short reads
 *   that callers might mistake for complete messages.
 * - **Constant-time comparisons.** `timingSafeEqual` from `node:crypto`
 *   for authentication decisions; exposed as {@link constantTimeEqual}
 *   so nobody reaches for `===` on secrets.
 * - **Zeroization.** {@link zeroize} overwrites buffers with zeros in a
 *   way the JIT cannot elide (a loop plus a final fill). {@link
 *   ScopedSecret} keeps a byte array alive exactly as long as a
 *   decryption scope needs it, then wipes it on `close()`.
 * - **Little-endian everywhere.** ChaCha family, Poly1305 lengths and the
 *   on-disk framing are all little-endian; the two big-endian spots
 *   (network order in `egress.ts`, checksum words) are explicit.
 *
 * Public surface: `concat`, `u32le`, `u64le`, `readU32le`, `readU64le`,
 * `ByteCursor`, `constantTimeEqual`, `zeroize`, `ScopedSecret`,
 * `SecretBytes`, `toHex`, `fromHex`, `toB64Url`, `fromB64Url`, `utf8`,
 * `fromUtf8`, `xorBytes`, `splitFixed`, `lexCompare`, `startsWith`,
 * `isAllZero`, `WIDTH`.
 */

import { timingSafeEqual } from 'node:crypto'
import { SelfImpulseError } from '@shared/sovereign'

/** Shared byte widths used across ciphercore framing. */
export const WIDTH = {
  /** 128-bit value (HMAC digest half, SSS checksum). */
  u128: 16,
  /** 192-bit value. */
  u192: 24,
  /** 256-bit key (XChaCha, AES-256, Ed25519 scalar). */
  u256: 32,
  /** 96-bit AEAD nonce (GCM, IETF ChaCha20-Poly1305). */
  nonce96: 12,
  /** 192-bit nonce (XChaCha20-Poly1305). */
  nonce192: 24,
  /** 128-bit authentication tag. */
  tag128: 16,
  /** 512-bit digest (SHA-512 transcript hashes). */
  digest512: 64
} as const

/**
 * Concatenate byte views into one fresh `Uint8Array`. Accepts any typed
 * array or `DataView` so callers can hand over `Uint8Array` subarrays
 * without copying first. Returns an empty array when called with no parts.
 */
export function concat(...parts: ReadonlyArray<Uint8Array | DataView>): Uint8Array {
  let total = 0
  for (const part of parts) {
    total += part.byteLength
  }
  const out = new Uint8Array(total)
  let at = 0
  for (const part of parts) {
    if (part instanceof DataView) {
      const src = new Uint8Array(part.buffer, part.byteOffset, part.byteLength)
      out.set(src, at)
    } else {
      out.set(part, at)
    }
    at += part.byteLength
  }
  return out
}

/** Encode a 32-bit unsigned integer as 4 little-endian bytes. */
export function u32le(value: number): Uint8Array {
  if (!Number.isInteger(value) || value < 0 || value > 0xffff_ffff) {
    throw new SelfImpulseError('INVALID_INPUT', `u32le: value must be a uint32, got ${value}`)
  }
  const out = new Uint8Array(4)
  out[0] = value & 0xff
  out[1] = (value >>> 8) & 0xff
  out[2] = (value >>> 16) & 0xff
  out[3] = (value >>> 24) & 0xff
  return out
}

/**
 * Encode a 64-bit value as 8 little-endian bytes. The value may be a
 * `bigint` or a safe integer; anything beyond `Number.MAX_SAFE_INTEGER`
 * must arrive as a `bigint` (frame counters can exceed 2^53 only for
 * exabyte-scale streams, but the API refuses to guess).
 */
export function u64le(value: bigint | number): Uint8Array {
  let rest: bigint
  if (typeof value === 'bigint') {
    rest = value
  } else {
    if (!Number.isInteger(value) || value < 0) {
      throw new SelfImpulseError('INVALID_INPUT', `u64le: value must be a non-negative integer, got ${value}`)
    }
    rest = BigInt(value)
  }
  if (rest < 0n || rest > 0xffff_ffff_ffff_ffffn) {
    throw new SelfImpulseError('INVALID_INPUT', 'u64le: value does not fit in uint64')
  }
  const out = new Uint8Array(8)
  for (let i = 0; i < 8; i++) {
    out[i] = Number(rest & 0xffn)
    rest >>= 8n
  }
  return out
}

/** Read a little-endian uint32 at `offset`, bounds-checked. */
export function readU32le(buf: Uint8Array, offset: number): number {
  assertRange(buf, offset, 4, 'readU32le')
  return (
    (buf[offset]! |
      (buf[offset + 1]! << 8) |
      (buf[offset + 2]! << 16) |
      (buf[offset + 3]! << 24)) >>>
    0
  )
}

/** Read a little-endian uint64 at `offset` as a `bigint`, bounds-checked. */
export function readU64le(buf: Uint8Array, offset: number): bigint {
  assertRange(buf, offset, 8, 'readU64le')
  let v = 0n
  for (let i = 7; i >= 0; i--) {
    v = (v << 8n) | BigInt(buf[offset + i]!)
  }
  return v
}

function assertRange(buf: Uint8Array, offset: number, length: number, who: string): void {
  if (!Number.isInteger(offset) || offset < 0) {
    throw new SelfImpulseError('CIPHERCORE_FRAMING', `${who}: offset must be a non-negative integer`)
  }
  if (offset + length > buf.length) {
    throw new SelfImpulseError(
      'CIPHERCORE_FRAMING',
      `${who}: need bytes [${offset}, ${offset + length}) but buffer holds ${buf.length}`
    )
  }
}

/**
 * Sequential reader over a framed buffer. Every primitive advances the
 * cursor by exactly its width and refuses overruns, so protocol parsers
 * built on it can never silently truncate. `remaining()` tells the caller
 * how many bytes are left; `expectEnd()` asserts zero remain.
 */
export class ByteCursor {
  #buf: Uint8Array
  #at: number

  constructor(buf: Uint8Array, startAt = 0) {
    if (!(buf instanceof Uint8Array)) {
      throw new SelfImpulseError('INVALID_INPUT', 'ByteCursor: expects a Uint8Array')
    }
    this.#buf = buf
    this.#at = startAt
  }

  /** Absolute cursor position. */
  get position(): number {
    return this.#at
  }

  /** Bytes left before the cursor hits the end. */
  remaining(): number {
    return this.#buf.length - this.#at
  }

  /** Throw unless the cursor consumed the entire buffer. */
  expectEnd(what: string): void {
    if (this.remaining() !== 0) {
      throw new SelfImpulseError(
        'CIPHERCORE_FRAMING',
        `${what}: ${this.remaining()} trailing byte(s) after parsed fields`
      )
    }
  }

  /** Take the next `length` raw bytes without interpretation. */
  bytes(length: number, what: string): Uint8Array {
    if (!Number.isInteger(length) || length < 0) {
      throw new SelfImpulseError('CIPHERCORE_FRAMING', `${what}: length must be non-negative integer`)
    }
    assertRange(this.#buf, this.#at, length, what)
    const out = this.#buf.subarray(this.#at, this.#at + length)
    this.#at += length
    return out
  }

  /** Take one byte. */
  u8(what: string): number {
    assertRange(this.#buf, this.#at, 1, what)
    const v = this.#buf[this.#at]!
    this.#at += 1
    return v
  }

  /** Take a little-endian uint32. */
  u32(what: string): number {
    const v = readU32le(this.#buf, this.#at)
    this.#at += 4
    return v
  }

  /** Take a little-endian uint64 as `bigint`. */
  u64(what: string): bigint {
    const v = readU64le(this.#buf, this.#at)
    this.#at += 8
    return v
  }

  /** Take `length` bytes and return their lowercase hex form. */
  hex(length: number, what: string): string {
    return toHex(this.bytes(length, what))
  }
}

/**
 * Constant-time equality over equal-length byte arrays. Returns `false`
 * immediately (and safely) when lengths differ — length is public framing
 * metadata, not a secret.
 */
export function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false
  return timingSafeEqual(a, b)
}

/**
 * Zeroize a byte array. Node cannot truly guarantee removal of every copy
 * the JIT made, but a plain loop plus fill is the accepted best effort
 * (V8 cannot eliminate the loop store) and defeats the common failure of
 * leaving key bytes in long-lived `Buffer` pool slabs. Never throws: a
 * wipe that throws gets skipped by exactly the error paths that need it.
 */
export function zeroize(...bufs: ReadonlyArray<Uint8Array | undefined | null>): void {
  for (const buf of bufs) {
    if (buf instanceof Uint8Array && buf.length > 0) {
      for (let i = 0; i < buf.length; i++) {
        buf[i] = 0
      }
      buf.fill(0)
    }
  }
}

/**
 * A scope-bound secret: holds key material for the duration of a decrypt
 * or unwrap operation and wipes it deterministically when the scope ends.
 * `use()` hands the raw bytes to a callback; the bytes are valid only
 * inside the callback and wiped right after — including on throw paths —
 * so key material cannot leak into closures that outlive the operation.
 */
export class ScopedSecret {
  #bytes: Uint8Array | null
  readonly #label: string

  constructor(bytes: Uint8Array, label: string) {
    if (!(bytes instanceof Uint8Array) || bytes.length === 0) {
      throw new SelfImpulseError('INVALID_INPUT', `ScopedSecret(${label}): bytes must be non-empty`)
    }
    this.#bytes = bytes
    this.#label = label
  }

  /** Whether bytes are still held; `false` once the scope was closed. */
  get held(): boolean {
    return this.#bytes !== null
  }

  /** Run `fn` with the secret bytes; wipes them when the call returns. */
  use<T>(fn: (bytes: Uint8Array) => T): T {
    if (this.#bytes === null) {
      throw new SelfImpulseError('CIPHERCORE_STATE', `ScopedSecret(${this.#label}): already closed`)
    }
    try {
      return fn(this.#bytes)
    } finally {
      zeroize(this.#bytes)
      this.#bytes = null
    }
  }

  /** Wipe and close the scope early. Idempotent. */
  close(): void {
    if (this.#bytes !== null) {
      zeroize(this.#bytes)
      this.#bytes = null
    }
  }
}

/**
 * Owner wrapper for a byte array whose lifetime the caller manages
 * manually but whose disposal discipline must be visible in the type.
 * Constructing from hex/base64 is supported for tests and recovery
 * flows; production code passes freshly derived bytes.
 */
export class SecretBytes {
  #bytes: Uint8Array
  #wiped = false

  constructor(bytes: Uint8Array) {
    if (!(bytes instanceof Uint8Array) || bytes.length === 0) {
      throw new SelfImpulseError('INVALID_INPUT', 'SecretBytes: must wrap a non-empty Uint8Array')
    }
    this.#bytes = bytes
  }

  /** Length in bytes (safe to expose — framing metadata). */
  get length(): number {
    return this.#bytes.length
  }

  /** Copy the secret into a fresh array. Caller owns the copy. */
  copy(): Uint8Array {
    this.assertLive()
    return this.#bytes.slice()
  }

  /** View without copying; valid until `wipe()`. */
  view(): Uint8Array {
    this.assertLive()
    return this.#bytes
  }

  /** Compare against another secret in constant time. */
  equals(other: SecretBytes): boolean {
    this.assertLive()
    return constantTimeEqual(this.#bytes, other.#bytes)
  }

  /** Wipe in place. Idempotent. */
  wipe(): void {
    if (!this.#wiped) {
      zeroize(this.#bytes)
      this.#wiped = true
    }
  }

  assertLive(): void {
    if (this.#wiped) {
      throw new SelfImpulseError('CIPHERCORE_STATE', 'SecretBytes: wiped')
    }
  }
}

const HEX = '0123456789abcdef'

/** Lowercase hex encoding. */
export function toHex(bytes: Uint8Array): string {
  let out = ''
  for (let i = 0; i < bytes.length; i++) {
    out += HEX[bytes[i]! >> 4]
    out += HEX[bytes[i]! & 0x0f]
  }
  return out
}

const HEX_VALUE = new Int8Array(128).fill(-1)
for (let i = 0; i < 10; i++) HEX_VALUE[48 + i] = i
for (let i = 0; i < 6; i++) {
  HEX_VALUE[97 + i] = 10 + i
  HEX_VALUE[65 + i] = 10 + i
}

/** Decode lowercase or uppercase hex; rejects odd length and non-hex. */
export function fromHex(text: string): Uint8Array {
  if (typeof text !== 'string' || text.length % 2 !== 0) {
    throw new SelfImpulseError('INVALID_INPUT', 'fromHex: hex string must have even length')
  }
  const out = new Uint8Array(text.length / 2)
  for (let i = 0; i < out.length; i++) {
    const hi = HEX_VALUE[text.charCodeAt(i * 2)]
    const lo = HEX_VALUE[text.charCodeAt(i * 2 + 1)]
    if (hi < 0 || lo < 0) {
      throw new SelfImpulseError('INVALID_INPUT', `fromHex: non-hex byte at index ${i * 2}`)
    }
    out[i] = (hi << 4) | lo
  }
  return out
}

const B64URL = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'

/** URL-safe base64 encoding without padding (wire format for tokens). */
export function toB64Url(bytes: Uint8Array): string {
  let out = ''
  let bits = 0
  let acc = 0
  for (let i = 0; i < bytes.length; i++) {
    acc = (acc << 8) | bytes[i]!
    bits += 8
    while (bits >= 6) {
      bits -= 6
      out += B64URL[(acc >> bits) & 0x3f]!
    }
  }
  if (bits > 0) {
    out += B64URL[(acc << (6 - bits)) & 0x3f]!
  }
  return out
}

const B64URL_VALUE = new Int8Array(128).fill(-1)
for (let i = 0; i < B64URL.length; i++) {
  B64URL_VALUE[B64URL.charCodeAt(i)] = i
}

/** Decode URL-safe base64 (with or without padding; also accepts `+ /`). */
export function fromB64Url(text: string): Uint8Array {
  if (typeof text !== 'string' || text.length === 0) {
    throw new SelfImpulseError('INVALID_INPUT', 'fromB64Url: non-empty string required')
  }
  const clean = text.replace(/=+$/, '')
  let acc = 0
  let bits = 0
  const chunks: number[] = []
  for (let i = 0; i < clean.length; i++) {
    const code = clean.charCodeAt(i)
    let v: number
    if (code === 43) v = 62 // '+'
    else if (code === 47) v = 63 // '/'
    else if (code < 128) v = B64URL_VALUE[code]!
    else v = -1
    if (v < 0) {
      throw new SelfImpulseError('INVALID_INPUT', `fromB64Url: invalid character at ${i}`)
    }
    acc = (acc << 6) | v
    bits += 6
    if (bits >= 8) {
      bits -= 8
      chunks.push((acc >> bits) & 0xff)
    }
  }
  // A 6-bit remainder means a lone character (an impossible base64 length).
  // For the valid remainders (2 or 4 bits) the leftover bits must be zero, or
  // the same bytes would carry several encodings (token malleability).
  if (bits !== 0 && bits !== 2 && bits !== 4) {
    throw new SelfImpulseError('INVALID_INPUT', 'fromB64Url: invalid length')
  }
  if (bits > 0) {
    const mask = (1 << bits) - 1
    if ((acc & mask) !== 0) {
      throw new SelfImpulseError('INVALID_INPUT', 'fromB64Url: non-canonical trailing bits')
    }
  }
  return Uint8Array.from(chunks)
}

/** UTF-8 encode a string. */
export function utf8(text: string): Uint8Array {
  return new TextEncoder().encode(text)
}

/** UTF-8 decode bytes to a string (replacement-character tolerant). */
export function fromUtf8(bytes: Uint8Array): string {
  return new TextDecoder('utf-8', { fatal: false }).decode(bytes)
}

/**
 * XOR `length` bytes of `a` and `b` into a fresh array (ratchet mixing and
 * self-test helpers). Lengths must cover `length`.
 */
export function xorBytes(a: Uint8Array, b: Uint8Array, length: number): Uint8Array {
  if (a.length < length || b.length < length) {
    throw new SelfImpulseError('INVALID_INPUT', 'xorBytes: source arrays shorter than length')
  }
  const out = new Uint8Array(length)
  for (let i = 0; i < length; i++) {
    out[i] = a[i]! ^ b[i]!
  }
  return out
}

/**
 * Deterministic subarray splitter used by key schedule code: cut `sizes`
 * slices off the front of `source` sequentially. Throws when the source
 * runs dry; used in key expansion where truncation is a bug.
 */
export function splitFixed(source: Uint8Array, ...sizes: ReadonlyArray<number>): Uint8Array[] {
  const out: Uint8Array[] = []
  let at = 0
  for (const size of sizes) {
    if (!Number.isInteger(size) || size < 0) {
      throw new SelfImpulseError('INVALID_INPUT', 'splitFixed: sizes must be non-negative integers')
    }
    if (at + size > source.length) {
      throw new SelfImpulseError('CIPHERCORE_FRAMING', `splitFixed: exhausted at +${size} of ${source.length}`)
    }
    out.push(source.subarray(at, at + size))
    at += size
  }
  if (at !== source.length) {
    throw new SelfImpulseError('CIPHERCORE_FRAMING', `splitFixed: ${source.length - at} byte(s) left unassigned`)
  }
  return out
}

/**
 * Compare two byte arrays by content for use in *non-secret* ordering
 * (kid sorting, canonical JSON stabilization). Secrets must use
 * {@link constantTimeEqual} instead.
 */
export function lexCompare(a: Uint8Array, b: Uint8Array): number {
  const n = Math.min(a.length, b.length)
  for (let i = 0; i < n; i++) {
    const d = a[i]! - b[i]!
    if (d !== 0) return d
  }
  return a.length - b.length
}

/** True when `bytes` begins with `prefix` (byte-wise, no allocation). */
export function startsWith(prefix: Uint8Array, bytes: Uint8Array): boolean {
  if (!(prefix instanceof Uint8Array) || !(bytes instanceof Uint8Array)) {
    throw new SelfImpulseError('INVALID_INPUT', 'startsWith: expects Uint8Array arguments')
  }
  if (prefix.length > bytes.length) return false
  for (let i = 0; i < prefix.length; i++) {
    if (prefix[i] !== bytes[i]) return false
  }
  return true
}

/** True when every byte is zero (an empty array counts as all-zero). */
export function isAllZero(bytes: Uint8Array): boolean {
  if (!(bytes instanceof Uint8Array)) {
    throw new SelfImpulseError('INVALID_INPUT', 'isAllZero: expects a Uint8Array')
  }
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] !== 0) return false
  }
  return true
}
