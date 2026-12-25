/**
 * SelfImpulse anti-tamper - byte and digest primitives.
 *
 * One small, auditable layer under the integrity manifest and license sealing:
 * UTF-8/hex encoders, length-prefixed big-endian integers, SHA-256, domain
 * separated hashing, HMAC-SHA256 and constant-time comparison. Everything here
 * is built on `node:crypto`, so this module is main-process only.
 *
 * Domain separation is the rule that keeps two hashes over equal bytes from
 * ever meaning the same thing: every structured digest starts with its own
 * textual domain and a NUL separator, then the payload. A Merkle node hash can
 * therefore never collide with a file hash, a signature preimage or a leaf.
 */

import {
  createHash,
  createHmac,
  randomBytes as nodeRandomBytes,
  timingSafeEqual
} from 'node:crypto'
import { SelfImpulseError } from '@shared/contracts'

const utf8Encoder = new TextEncoder()
const utf8Decoder = new TextDecoder('utf-8', { fatal: true })

/** UTF-8 encode a string. */
export function utf8(text: string): Uint8Array {
  return utf8Encoder.encode(text)
}

/**
 * Strict UTF-8 decode. Malformed bytes are an error, never replacement
 * characters: a manifest body signed as bytes must decode to exactly the text
 * that was signed, and U+FFFD would silently merge two distinct inputs.
 */
export function utf8Strict(bytes: Uint8Array): string {
  return utf8Decoder.decode(bytes)
}

/** Lowercase hex encoding. */
export function toHex(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('hex')
}

/** Strict hex decoding: even length, `[0-9a-fA-F]` only. */
export function fromHex(hex: string): Uint8Array {
  if (typeof hex !== 'string' || !/^(?:[0-9a-fA-F]{2})*$/.test(hex)) {
    throw new SelfImpulseError('INVALID_INPUT', 'fromHex: expected an even-length hex string')
  }
  return new Uint8Array(Buffer.from(hex, 'hex'))
}

/** Concatenate byte sequences into one fresh buffer. */
export function concat(...parts: readonly Uint8Array[]): Uint8Array {
  let total = 0
  for (const part of parts) total += part.length
  const out = new Uint8Array(total)
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

/** 4-byte big-endian unsigned integer. */
export function writeU32be(value: number): Uint8Array {
  if (!Number.isSafeInteger(value) || value < 0 || value > 0xffffffff) {
    throw new SelfImpulseError('INVALID_INPUT', 'writeU32be: value out of range', {
      details: { value }
    })
  }
  const out = new Uint8Array(4)
  new DataView(out.buffer).setUint32(0, value, false)
  return out
}

/** 8-byte big-endian unsigned integer. */
export function writeU64be(value: number | bigint): Uint8Array {
  const big = typeof value === 'bigint' ? value : BigInt(value)
  if (big < 0n || big > 0xffffffffffffffffn) {
    throw new SelfImpulseError('INVALID_INPUT', 'writeU64be: value out of range')
  }
  const out = new Uint8Array(8)
  new DataView(out.buffer).setBigUint64(0, big, false)
  return out
}

/** Read a 4-byte big-endian unsigned integer at `offset`. */
export function readU32be(bytes: Uint8Array, offset = 0): number {
  if (offset < 0 || offset + 4 > bytes.length) {
    throw new SelfImpulseError('INVALID_INPUT', 'readU32be: out of bounds', {
      details: { offset, length: bytes.length }
    })
  }
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(offset, false)
}

/** SHA-256 digest as bytes. */
export function sha256(bytes: Uint8Array): Uint8Array {
  return new Uint8Array(createHash('sha256').update(bytes).digest())
}

/** SHA-256 digest as lowercase hex. */
export function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

/**
 * Domain-separated SHA-256: `sha256(domain || 0x00 || chunks...)`.
 *
 * The NUL byte is a separator no domain name or chunk boundary can forge, so
 * `domainHash('a', utf8('bc'))` and `domainHash('ab', utf8('c'))` differ.
 */
export function domainHash(domain: string, ...chunks: readonly Uint8Array[]): Uint8Array {
  return sha256(concat(utf8(domain), Uint8Array.of(0), ...chunks))
}

/** HMAC-SHA256 over raw bytes. */
export function hmacSha256(key: Uint8Array, data: Uint8Array): Uint8Array {
  return new Uint8Array(createHmac('sha256', key).update(data).digest())
}

/** Constant-time equality; unequal lengths answer false without comparing. */
export function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false
  return timingSafeEqual(Buffer.from(a), Buffer.from(b))
}

/** Cryptographically strong random bytes. */
export function randomBytes(length: number): Uint8Array {
  if (!Number.isSafeInteger(length) || length < 1 || length > 4096) {
    throw new SelfImpulseError('INVALID_INPUT', 'randomBytes: length out of range', {
      details: { length }
    })
  }
  return new Uint8Array(nodeRandomBytes(length))
}
