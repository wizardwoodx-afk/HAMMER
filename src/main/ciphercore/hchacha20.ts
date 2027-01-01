/**
 * SelfImpulse — HChaCha20 (pure TypeScript).
 *
 * XChaCha20-Poly1305 needs the HChaCha20 core to stretch a 192-bit nonce
 * down to a 256-bit ChaCha key. No Node primitive exposes it, so this file
 * implements the draft-irtf-cfrg-xchacha construction directly:
 *
 * ```text
 *   state  = sigma ‖ key(8 words LE) ‖ nonce(4 words LE)   // 16 words
 *   for 10 iterations: doubleRound(state)                  // 20 rounds
 *   out    = state[0..3] ‖ state[12..15]                    // NO feed-forward
 * ```
 *
 * The two details that trip up reimplementations — and the two this file
 * gets right and pins with the draft's test vectors in
 * `tests/main/ciphercore/aead.test.ts`:
 *
 * 1. HChaCha20 **omits** the feed-forward addition (`x + initial`) that
 *    the ChaCha20 block function applies. The raw post-round state words
 *    0–3 and 12–15 are the output.
 * 2. All words serialize little-endian, keys included.
 *
 * The module also exposes the plain `chacha20Block` (with feed-forward)
 * so the self-test can cross-check the round function against RFC 8439
 * §2.4.2, and `expandKeyStream` for the self-test only — production
 * encryption always goes through `aead.ts`, never a hand-rolled stream.
 *
 * Public surface: `hchacha20`, `chacha20Block`, `expandKeyStream`,
 * `SIGMA_WORDS`.
 */

import { SelfImpulseError } from '@shared/sovereign'
import { readU32le } from './bytes'

/** The ChaCha constant words, ASCII `"expand 32-byte k"` little-endian. */
export const SIGMA_WORDS = [0x61707865, 0x3320646e, 0x79622d32, 0x6b206574] as const

/** State word count for the ChaCha family: 4 constants + 8 key + 4 rest. */
const STATE_WORDS = 16
/** A double round is 8 quarter rounds; 10 double rounds = 20 rounds. */
const DOUBLE_ROUNDS = 10
const KEY_BYTES = 32
const NONCE_BYTES = 16

/** Rotate a 32-bit word left by `c` without sign-extension surprises. */
function rotl(v: number, c: number): number {
  return ((v << c) | (v >>> (32 - c))) >>> 0
}

/** One ChaCha quarter round over state words a, b, c, d. */
function quarterRound(s: Int32Array, a: number, b: number, c: number, d: number): void {
  s[a] = (s[a] + s[b]) >>> 0
  s[d] = rotl(s[d] ^ s[a], 16)
  s[c] = (s[c] + s[d]) >>> 0
  s[b] = rotl(s[b] ^ s[c], 12)
  s[a] = (s[a] + s[b]) >>> 0
  s[d] = rotl(s[d] ^ s[a], 8)
  s[c] = (s[c] + s[d]) >>> 0
  s[b] = rotl(s[b] ^ s[c], 7)
}

/**
 * One ChaCha double round: column round followed by diagonal round. The
 * word triples follow RFC 8439 §2.3 exactly.
 */
function doubleRound(s: Int32Array): void {
  // Column round.
  quarterRound(s, 0, 4, 8, 12)
  quarterRound(s, 1, 5, 9, 13)
  quarterRound(s, 2, 6, 10, 14)
  quarterRound(s, 3, 7, 11, 15)
  // Diagonal round.
  quarterRound(s, 0, 5, 10, 15)
  quarterRound(s, 1, 6, 11, 12)
  quarterRound(s, 2, 7, 8, 13)
  quarterRound(s, 3, 4, 9, 14)
}

/** Load a 16-word initial state from key (32 bytes) and 4 nonce words. */
function loadState(key: Uint8Array, nonceWords: ReadonlyArray<number>, counter: number): Int32Array {
  const s = new Int32Array(STATE_WORDS)
  s[0] = SIGMA_WORDS[0]
  s[1] = SIGMA_WORDS[1]
  s[2] = SIGMA_WORDS[2]
  s[3] = SIGMA_WORDS[3]
  for (let i = 0; i < 8; i++) {
    s[4 + i] = readU32le(key, i * 4)
  }
  s[12] = counter
  s[13] = nonceWords[0]!
  s[14] = nonceWords[1]!
  s[15] = nonceWords[2]!
  return s
}

/** Serialize 4 little-endian words of state into 16 output bytes. */
function wordsToBytes(s: Int32Array, from: number, out: Uint8Array, at: number): void {
  for (let w = 0; w < 4; w++) {
    const v = s[from + w]! >>> 0
    out[at + w * 4] = v & 0xff
    out[at + w * 4 + 1] = (v >>> 8) & 0xff
    out[at + w * 4 + 2] = (v >>> 16) & 0xff
    out[at + w * 4 + 3] = (v >>> 24) & 0xff
  }
}

function assertKeyNonce(key: Uint8Array, nonce: Uint8Array, who: string): void {
  if (key.length !== KEY_BYTES) {
    throw new SelfImpulseError('INVALID_INPUT', `${who}: key must be 32 bytes, got ${key.length}`)
  }
  if (nonce.length !== NONCE_BYTES) {
    throw new SelfImpulseError('INVALID_INPUT', `${who}: nonce must be 16 bytes, got ${nonce.length}`)
  }
}

/**
 * HChaCha20: derive a 32-byte subkey from a 256-bit key and a 128-bit
 * nonce (draft-irtf-cfrg-xchacha §2.2). Runs 20 rounds over the state
 * and returns words 0–3 and 12–15 **without** the feed-forward addition
 * that the ChaCha20 block applies.
 */
export function hchacha20(key: Uint8Array, nonce: Uint8Array): Uint8Array {
  assertKeyNonce(key, nonce, 'hchacha20')
  const s = new Int32Array(STATE_WORDS)
  s[0] = SIGMA_WORDS[0]
  s[1] = SIGMA_WORDS[1]
  s[2] = SIGMA_WORDS[2]
  s[3] = SIGMA_WORDS[3]
  for (let i = 0; i < 8; i++) {
    s[4 + i] = readU32le(key, i * 4)
  }
  for (let i = 0; i < 4; i++) {
    s[12 + i] = readU32le(nonce, i * 4)
  }
  for (let i = 0; i < DOUBLE_ROUNDS; i++) {
    doubleRound(s)
  }
  const out = new Uint8Array(32)
  wordsToBytes(s, 0, out, 0)
  wordsToBytes(s, 12, out, 16)
  return out
}

/**
 * The plain ChaCha20 block function (RFC 8439 §2.3): state with a 32-bit
 * block counter, 20 rounds, **with** feed-forward addition, serialized
 * little-endian. Exposed for the RFC test vector and as documentation of
 * the HChaCha20 contrast — not used by production encryption paths.
 */
export function chacha20Block(key: Uint8Array, nonce12: Uint8Array, counter: number): Uint8Array {
  if (key.length !== KEY_BYTES) {
    throw new SelfImpulseError('INVALID_INPUT', `chacha20Block: key must be 32 bytes, got ${key.length}`)
  }
  if (nonce12.length !== 12) {
    throw new SelfImpulseError('INVALID_INPUT', `chacha20Block: nonce must be 12 bytes, got ${nonce12.length}`)
  }
  const nonceWords = [readU32le(nonce12, 0), readU32le(nonce12, 4), readU32le(nonce12, 8)]
  const initial = loadState(key, nonceWords, counter)
  const s = new Int32Array(initial)
  for (let i = 0; i < DOUBLE_ROUNDS; i++) {
    doubleRound(s)
  }
  const out = new Uint8Array(64)
  for (let w = 0; w < STATE_WORDS; w++) {
    const v = (s[w]! + initial[w]!) >>> 0
    out[w * 4] = v & 0xff
    out[w * 4 + 1] = (v >>> 8) & 0xff
    out[w * 4 + 2] = (v >>> 16) & 0xff
    out[w * 4 + 3] = (v >>> 24) & 0xff
  }
  return out
}

/**
 * Expand `chacha20Block` into a keystream of `length` bytes (self-test
 * helper). Counter wraps at 2^32 — callers that need more than 2^32
 * blocks must rekey; every real caller here uses far less.
 */
export function expandKeyStream(key: Uint8Array, nonce12: Uint8Array, length: number): Uint8Array {
  if (!Number.isInteger(length) || length < 0 || length > 0x4000_0000) {
    throw new SelfImpulseError('INVALID_INPUT', `expandKeyStream: unreasonable length ${length}`)
  }
  const out = new Uint8Array(length)
  let counter = 0
  for (let at = 0; at < length; at += 64) {
    const block = chacha20Block(key, nonce12, counter)
    const take = Math.min(64, length - at)
    out.set(block.subarray(0, take), at)
    counter++
  }
  return out
}
