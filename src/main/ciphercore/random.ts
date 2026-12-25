/**
 * SelfImpulse — randomness front end over the platform CSPRNG.
 *
 * Every random value ciphercore needs comes from `node:crypto` through this
 * module so the two classic mistakes cannot recur:
 *
 * - **Modulo bias.** {@link randomInt} uses rejection sampling: it draws a
 *   32-bit word and retries while the word falls in the biased tail, so every
 *   outcome in `[min, max]` is exactly equally likely.
 * - **Unordered ids.** {@link uuidV7} is the time-ordered UUID (RFC 9562):
 *   48-bit millisecond timestamp, then a 12-bit monotonic counter, then
 *   random bits. Lexicographic order equals creation order, which is what
 *   journals, audit chains and vault record ids actually want, and the
 *   counter makes ids unique even within one millisecond.
 *
 * {@link randomToken} produces URL-safe opaque tokens, {@link shuffled} and
 * {@link randomChoice} are the CSPRNG-backed array helpers (never
 * `Math.random`), and {@link NONCE} names the standard nonce widths.
 *
 * Public surface: `randomBytes`, `randomInt`, `randomToken`, `randomId`,
 * `uuidV7`, `shuffled`, `randomChoice`, `NONCE`.
 */

import { randomBytes as nodeRandomBytes } from 'node:crypto'
import { SelfImpulseError } from '@shared/sovereign'
import { toB64Url } from './bytes'

/** Largest single random draw this module will make (defense, not policy). */
const MAX_RANDOM_BYTES = 1 << 20
const U32_SPACE = 0x1_0000_0000

/** Cryptographically strong random bytes of the requested length. */
export function randomBytes(length: number): Uint8Array {
  if (!Number.isSafeInteger(length) || length < 0 || length > MAX_RANDOM_BYTES) {
    throw new SelfImpulseError('INVALID_INPUT', `random: byte length ${String(length)} out of range`)
  }
  return new Uint8Array(nodeRandomBytes(length))
}

function drawU32(): number {
  const b = randomBytes(4)
  return ((b[0]! << 24) | (b[1]! << 16) | (b[2]! << 8) | b[3]!) >>> 0
}

/**
 * Uniform integer in `[minInclusive, maxInclusive]` by rejection sampling
 * (no modulo bias). The full range must fit in 32 bits.
 */
export function randomInt(minInclusive: number, maxInclusive: number): number {
  if (!Number.isSafeInteger(minInclusive) || !Number.isSafeInteger(maxInclusive)) {
    throw new SelfImpulseError('INVALID_INPUT', 'random: bounds must be safe integers')
  }
  if (minInclusive > maxInclusive) {
    throw new SelfImpulseError('INVALID_INPUT', 'random: min > max')
  }
  const range = maxInclusive - minInclusive + 1
  if (range > U32_SPACE) {
    throw new SelfImpulseError('INVALID_INPUT', 'random: range exceeds 32 bits')
  }
  if (range === 1) return minInclusive
  const limit = U32_SPACE - (U32_SPACE % range)
  for (;;) {
    const word = drawU32()
    if (word < limit) return minInclusive + (word % range)
  }
}

/** URL-safe opaque token from `bytesLength` random bytes (default 192 bits). */
export function randomToken(bytesLength = 24): string {
  if (!Number.isSafeInteger(bytesLength) || bytesLength < 8 || bytesLength > 256) {
    throw new SelfImpulseError('INVALID_INPUT', 'random: token length must be 8..256 bytes')
  }
  return toB64Url(randomBytes(bytesLength))
}

const ID_ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyz'

/**
 * Sortable URL-safe id: `<prefix>_<base36 time><base36 random>`. The prefix
 * must be a lowercase slug so ids stay greppable and type-prefixed.
 */
export function randomId(prefix: string): string {
  if (typeof prefix !== 'string' || !/^[a-z][a-z0-9]*$/.test(prefix)) {
    throw new SelfImpulseError('INVALID_INPUT', 'random: id prefix must be a lowercase slug')
  }
  const raw = randomBytes(10)
  let randPart = ''
  for (const byte of raw) randPart += ID_ALPHABET[byte & 0x3f]
  return `${prefix}_${Date.now().toString(36)}${randPart}`
}

let lastV7Ms = -1
let v7Sequence = 0

/**
 * RFC 9562 UUIDv7: time-ordered (48-bit unix-ms), version 7, variant 10.
 * Monotonic within the process: repeated calls in the same millisecond bump
 * a 12-bit counter (borrowing the next millisecond on overflow), and a
 * backwards clock never produces an id smaller than one already issued.
 */
export function uuidV7(now: number = Date.now()): string {
  if (!Number.isSafeInteger(now) || now < 0 || now > 0xffff_ffff_ffff) {
    throw new SelfImpulseError('INVALID_INPUT', 'random: uuidV7 timestamp out of 48-bit range')
  }
  if (now > lastV7Ms) {
    lastV7Ms = now
    v7Sequence = randomInt(0, 0x0fff)
  } else {
    v7Sequence = (v7Sequence + 1) & 0x0fff
    if (v7Sequence === 0) {
      if (lastV7Ms >= 0xffff_ffff_ffff) {
        throw new SelfImpulseError('CIPHERCORE_STATE', 'random: uuidV7 timestamp space exhausted')
      }
      lastV7Ms += 1
    }
  }
  const bytes = new Uint8Array(16)
  let ts = lastV7Ms
  for (let i = 5; i >= 0; i--) {
    bytes[i] = ts & 0xff
    ts = Math.floor(ts / 256)
  }
  bytes[6] = 0x70 | ((v7Sequence >> 8) & 0x0f)
  bytes[7] = v7Sequence & 0xff
  const rand = randomBytes(8)
  bytes[8] = 0x80 | (rand[0]! & 0x3f)
  for (let i = 1; i < 8; i++) bytes[8 + i] = rand[i]!
  let hex = ''
  for (const byte of bytes) hex += byte.toString(16).padStart(2, '0')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

/** Fisher–Yates shuffle under the CSPRNG; the input is not mutated. */
export function shuffled<T>(items: readonly T[]): T[] {
  if (!Array.isArray(items)) {
    throw new SelfImpulseError('INVALID_INPUT', 'random: shuffled expects an array')
  }
  const out = items.slice()
  for (let i = out.length - 1; i > 0; i--) {
    const j = randomInt(0, i)
    const swap = out[i]!
    out[i] = out[j]!
    out[j] = swap
  }
  return out
}

/** One uniformly random element; throws on an empty list. */
export function randomChoice<T>(items: readonly T[]): T {
  if (!Array.isArray(items) || items.length === 0) {
    throw new SelfImpulseError('INVALID_INPUT', 'random: randomChoice over an empty list')
  }
  return items[randomInt(0, items.length - 1)]!
}

/** Standard nonce widths used across ciphercore, in bytes. */
export const NONCE = {
  /** 96-bit nonce for AES-GCM and IETF ChaCha20-Poly1305. */
  gcm12: 12,
  /** 192-bit nonce for XChaCha20-Poly1305 (safe to generate at random). */
  xchacha24: 24
} as const
