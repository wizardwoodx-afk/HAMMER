/**
 * SelfImpulse — content hashing primitives (main process only).
 *
 * Everything that needs a stable digest — sphragis receipt bodies, artifact
 * content addressing, vault entry bindings, run-token MACs — funnels through
 * this file so there is exactly one definition of "how we hash". Digests are
 * always SHA-256; keyed MACs are always HMAC-SHA256. Where a value has to be
 * hashed as a *document* rather than a byte string, the canonical JSON form
 * from `@shared/contracts` is the preimage, which makes digests independent
 * of key order and formatting.
 *
 * This module depends only on Node builtins and `@shared/contracts`.
 */

import { createHash, createHmac, timingSafeEqual as nodeTimingSafeEqual } from 'node:crypto'
import { canonicalJson, SelfImpulseError } from '@shared/contracts'

const utf8 = new TextEncoder()

/**
 * SHA-256 digest of a string (UTF-8 encoded) or raw byte sequence,
 * returned as lowercase hex.
 *
 * Accepts `Buffer` inputs (a `Buffer` is a `Uint8Array` subclass). The empty
 * string hashes to its well-known digest `e3b0c442…`; there is no special
 * case for emptiness anywhere in this module.
 *
 * @example
 * sha256Hex('abc') // 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
 */
export function sha256Hex(input: string | Uint8Array): string {
  const bytes = toBytes(input, 'sha256Hex')
  return createHash('sha256').update(bytes).digest('hex')
}

/**
 * SHA-256 of the canonical JSON serialization of `value`.
 *
 * Two structurally equal values produce the same digest regardless of key
 * insertion order or nested formatting:
 *
 * @example
 * canonicalHash({ b: 1, a: 'x' }) === canonicalHash({ a: 'x', b: 1 }) // true
 *
 * Values that `canonicalJson` cannot serialize (functions, symbols, `NaN`,
 * ±Infinity) are rejected with `INVALID_INPUT` rather than hashed to some
 * lossy fallback — a silent fallback would produce digests that collide for
 * distinct values, which is unacceptable for receipt chaining.
 */
export function canonicalHash(value: unknown): string {
  let canonical: string
  try {
    canonical = canonicalJson(value)
  } catch (e) {
    const reason = e instanceof Error ? e.message : String(e)
    throw new SelfImpulseError('INVALID_INPUT', `canonicalHash: value is not canonically serializable (${reason})`)
  }
  return sha256Hex(canonical)
}

/**
 * Raw SHA-256 as bytes. Internal workhorse for modules inside
 * `@main/security` (vault key bindings, token payload MACs) that need the
 * digest as bytes rather than hex text.
 *
 * @internal
 */
export function sha256(input: Uint8Array): Uint8Array {
  const bytes = toBytes(input, 'sha256')
  return new Uint8Array(createHash('sha256').update(bytes).digest())
}

/**
 * HMAC-SHA256 keyed MAC (RFC 2104) over raw bytes.
 *
 * The key may be any length — the HMAC construction internally pads or
 * re-hashes oversized keys per the RFC — although callers minting keys
 * should use at least 32 random bytes. Returns a fresh 32-byte buffer; the
 * inputs are never mutated.
 *
 * RFC 4231 test case 1 (`key = 0x0b × 20`, `data = "Hi There"`) yields
 * `b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7`.
 */
export function hmacSha256(key: Uint8Array, data: Uint8Array): Uint8Array {
  const keyBytes = toBytes(key, 'hmacSha256', 'key')
  const dataBytes = toBytes(data, 'hmacSha256', 'data')
  const mac = createHmac('sha256', keyBytes).update(dataBytes).digest()
  return new Uint8Array(mac)
}

/**
 * Constant-time byte-array equality.
 *
 * Delegates to the platform `crypto.timingSafeEqual`, which compares every
 * byte regardless of where the first difference occurs. Lengths are compared
 * first: leaking the *length* of a digest or MAC is not a secret-leak
 * (lengths are public in every format we use), and refusing mismatched
 * lengths keeps the constant-time guarantee meaningful for equal-length
 * comparisons.
 *
 * @internal — exported for use by vault/tokens within `@main/security`.
 */
export function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (!(a instanceof Uint8Array) || !(b instanceof Uint8Array)) {
    throw new SelfImpulseError('INVALID_INPUT', 'constantTimeEqual: both arguments must be Uint8Array')
  }
  if (a.byteLength !== b.byteLength) return false
  // Buffer.from copies into a Buffer (a Uint8Array subtype) without sharing
  // memory with the caller, which keeps the comparison free of aliasing
  // surprises at zero practical cost.
  return nodeTimingSafeEqual(Buffer.from(a), Buffer.from(b))
}

/**
 * Lowercase hex encoding of a byte array.
 *
 * @internal — used by vault (entry file names) and tokens (nonces).
 */
export function toHex(bytes: Uint8Array): string {
  const input = toBytes(bytes, 'toHex')
  return Buffer.from(input).toString('hex')
}

/**
 * Strict hex decoder: requires an even number of `[0-9a-fA-F]` characters.
 * Anything else is `INVALID_INPUT` — lenient hex decoding would silently
 * truncate odd trailing nibbles and turn malformed input into a *valid*
 * (but wrong) key or digest.
 *
 * @internal
 */
export function fromHex(hex: string): Uint8Array {
  if (typeof hex !== 'string' || !/^(?:[0-9a-fA-F]{2})+$/.test(hex)) {
    throw new SelfImpulseError('INVALID_INPUT', 'fromHex: expected a non-empty, even-length hex string')
  }
  return new Uint8Array(Buffer.from(hex, 'hex'))
}

/** UTF-8 encode a string to a fresh byte buffer. @internal */
export function utf8Bytes(text: string): Uint8Array {
  if (typeof text !== 'string') {
    throw new SelfImpulseError('INVALID_INPUT', 'utf8Bytes: expected a string')
  }
  return utf8.encode(text)
}

/**
 * Shared input normalizer: strings are UTF-8 encoded, `Uint8Array`
 * (including `Buffer`) passes through, everything else is an input error
 * naming the offending parameter so the caller's error message is precise.
 */
function toBytes(input: string | Uint8Array, fn: string, param = 'input'): Uint8Array {
  if (typeof input === 'string') return utf8.encode(input)
  if (input instanceof Uint8Array) return input
  throw new SelfImpulseError('INVALID_INPUT', `${fn}: ${param} must be a string or Uint8Array`)
}
