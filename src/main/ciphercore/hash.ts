/**
 * SelfImpulse — hashing and MAC front end for ciphercore.
 *
 * One auditable place for the digests every other ciphercore module
 * consumes, over `node:crypto` (OpenSSL) so no digest arithmetic is
 * hand-rolled here.
 *
 * Domain separation is structural, not conventional: {@link domainHash}
 * mixes in a module tag and the caller's domain string and length-prefixes
 * every part,
 *
 * ```text
 * domainHash(alg, D, P1..Pn) = H(tag ‖ D ‖ u32le(|P1|) ‖ P1 ‖ … ‖ u32le(|Pn|) ‖ Pn)
 * ```
 *
 * so a digest computed for one purpose can never collide with another, and
 * `(a, b)` can never collide with `(ab)` at a part boundary. Incremental
 * hashing exists for streaming integrity passes (files, audit snapshots)
 * where the input cannot be held in memory at once.
 *
 * Public surface: `HashAlg`, `DOMAIN_TAG`, `hashOutputBytes`, `hashBytes`,
 * `domainHash`, `domainHash256`, `domainHash512`, `hmacSha256`,
 * `hmacSha512`, `keyFingerprint`, `safetyNumber`, `createIncremental`,
 * `IncrementalHash`.
 */

import { createHash, createHmac } from 'node:crypto'
import { SelfImpulseError } from '@shared/sovereign'
import { concat, lexCompare, u32le, utf8 } from './bytes'

/** Digests available through the platform crypto provider. */
export type HashAlg =
  | 'sha256'
  | 'sha384'
  | 'sha512'
  | 'sha3-256'
  | 'sha3-512'
  | 'blake2b512'
  | 'blake2s256'

/** Fixed tag mixed into every domain hash. */
export const DOMAIN_TAG = 'selfimpulse/domain-hash/v1'

const OUTPUT_BYTES: Readonly<Record<HashAlg, number>> = {
  sha256: 32,
  sha384: 48,
  sha512: 64,
  'sha3-256': 32,
  'sha3-512': 64,
  blake2b512: 64,
  blake2s256: 32
}

function assertAlg(alg: HashAlg): void {
  if (typeof alg !== 'string' || !(alg in OUTPUT_BYTES)) {
    throw new SelfImpulseError('INVALID_INPUT', `hash: unknown algorithm ${String(alg)}`)
  }
}

/** Output width of a digest algorithm in bytes. */
export function hashOutputBytes(alg: HashAlg): number {
  assertAlg(alg)
  return OUTPUT_BYTES[alg]
}

/** Plain preimage hash. */
export function hashBytes(alg: HashAlg, data: Uint8Array): Uint8Array {
  assertAlg(alg)
  if (!(data instanceof Uint8Array)) {
    throw new SelfImpulseError('INVALID_INPUT', 'hash: data must be a Uint8Array')
  }
  return new Uint8Array(createHash(alg).update(data).digest())
}

/**
 * Length-prefixed, domain-separated hash over any number of parts. The
 * encoding is collision-free with respect to part boundaries.
 */
export function domainHash(alg: HashAlg, domain: string, ...parts: ReadonlyArray<Uint8Array>): Uint8Array {
  assertAlg(alg)
  if (typeof domain !== 'string' || domain.length === 0) {
    throw new SelfImpulseError('INVALID_INPUT', 'hash: domain must be a non-empty string')
  }
  const pieces: Uint8Array[] = [utf8(DOMAIN_TAG), utf8(domain)]
  for (const part of parts) {
    if (!(part instanceof Uint8Array)) {
      throw new SelfImpulseError('INVALID_INPUT', 'hash: every part must be a Uint8Array')
    }
    pieces.push(u32le(part.length), part)
  }
  return hashBytes(alg, concat(...pieces))
}

/** Convenience: domain-separated SHA-256. */
export function domainHash256(domain: string, ...parts: ReadonlyArray<Uint8Array>): Uint8Array {
  return domainHash('sha256', domain, ...parts)
}

/** Convenience: domain-separated SHA-512. */
export function domainHash512(domain: string, ...parts: ReadonlyArray<Uint8Array>): Uint8Array {
  return domainHash('sha512', domain, ...parts)
}

function assertMacInput(key: Uint8Array, data: Uint8Array): void {
  if (!(key instanceof Uint8Array) || key.length === 0) {
    throw new SelfImpulseError('INVALID_INPUT', 'hash: MAC key must be a non-empty Uint8Array')
  }
  if (!(data instanceof Uint8Array)) {
    throw new SelfImpulseError('INVALID_INPUT', 'hash: MAC data must be a Uint8Array')
  }
}

/** HMAC-SHA-256. */
export function hmacSha256(key: Uint8Array, data: Uint8Array): Uint8Array {
  assertMacInput(key, data)
  return new Uint8Array(createHmac('sha256', key).update(data).digest())
}

/** HMAC-SHA-512. */
export function hmacSha512(key: Uint8Array, data: Uint8Array): Uint8Array {
  assertMacInput(key, data)
  return new Uint8Array(createHmac('sha512', key).update(data).digest())
}

/**
 * Stable short identifier for a public key, grouped for human comparison:
 * `aaaa.bbbb.cccc.dddd`. Identification only — never a substitute for the
 * full key in verification.
 */
export function keyFingerprint(publicKey: Uint8Array): string {
  if (!(publicKey instanceof Uint8Array) || publicKey.length === 0) {
    throw new SelfImpulseError('INVALID_INPUT', 'hash: public key must be a non-empty Uint8Array')
  }
  const digest = domainHash256('key-fingerprint', publicKey)
  let hex = ''
  for (const byte of digest.subarray(0, 8)) hex += byte.toString(16).padStart(2, '0')
  return `${hex.slice(0, 4)}.${hex.slice(4, 8)}.${hex.slice(8, 12)}.${hex.slice(12, 16)}`
}

/**
 * Sixty-digit safety number for out-of-band key verification, grouped as
 * twelve blocks of five. Symmetric in its arguments: both parties derive
 * the identical number regardless of who is called "A".
 */
export function safetyNumber(publicKeyA: Uint8Array, publicKeyB: Uint8Array): string {
  if (!(publicKeyA instanceof Uint8Array) || publicKeyA.length === 0) {
    throw new SelfImpulseError('INVALID_INPUT', 'hash: first public key must be a non-empty Uint8Array')
  }
  if (!(publicKeyB instanceof Uint8Array) || publicKeyB.length === 0) {
    throw new SelfImpulseError('INVALID_INPUT', 'hash: second public key must be a non-empty Uint8Array')
  }
  const [first, second] =
    lexCompare(publicKeyA, publicKeyB) <= 0 ? [publicKeyA, publicKeyB] : [publicKeyB, publicKeyA]
  const digest = domainHash('sha512', 'safety-number', first, second)
  let acc = 0n
  for (const byte of digest) acc = (acc << 8n) | BigInt(byte)
  const digits = (acc % 10n ** 60n).toString().padStart(60, '0')
  return (digits.match(/.{5}/g) ?? []).join(' ')
}

/** Streaming hash handle for inputs that arrive in pieces. */
export interface IncrementalHash {
  update(data: Uint8Array): IncrementalHash
  digest(): Uint8Array
}

/** Start an incremental hash. `digest()` finalizes and must be called once. */
export function createIncremental(alg: HashAlg): IncrementalHash {
  assertAlg(alg)
  const inner = createHash(alg)
  const api: IncrementalHash = {
    update(data: Uint8Array): IncrementalHash {
      if (!(data instanceof Uint8Array)) {
        throw new SelfImpulseError('INVALID_INPUT', 'hash: incremental update needs a Uint8Array')
      }
      inner.update(data)
      return api
    },
    digest(): Uint8Array {
      return new Uint8Array(inner.digest())
    }
  }
  return api
}
