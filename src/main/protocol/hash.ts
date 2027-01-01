/**
 * SelfImpulse protocol layer — domain-separated hashing.
 *
 * One place decides how protocol transcripts, signature messages and key
 * confirmations are hashed: SHA-256 with an explicit domain string, a zero
 * separator, then the ordered parts. Domain separation means a digest produced
 * for one purpose can never be replayed as another (a flight-2 signature
 * message is not a rekey confirmation even if the inputs collide).
 */

import { createHash } from 'node:crypto'
import { SelfImpulseError } from '@shared/sovereign'
import { utf8 } from '../ciphercore'

/** SHA-256 over the concatenation of `parts`. */
export function sha256(...parts: ReadonlyArray<Uint8Array>): Uint8Array {
  const hash = createHash('sha256')
  for (const part of parts) {
    if (!(part instanceof Uint8Array)) {
      throw new SelfImpulseError('INVALID_INPUT', 'sha256: every part must be a Uint8Array')
    }
    hash.update(part)
  }
  return new Uint8Array(hash.digest())
}

/**
 * Domain-separated SHA-256: `SHA256(domain ‖ 0x00 ‖ parts…)`.
 *
 * The zero byte keeps the domain unambiguous even when a part starts with
 * bytes that could extend the domain string.
 */
export function domainDigest(domain: string, ...parts: ReadonlyArray<Uint8Array>): Uint8Array {
  if (typeof domain !== 'string' || domain.length === 0) {
    throw new SelfImpulseError('INVALID_INPUT', 'domainDigest: domain must be a non-empty string')
  }
  return sha256(utf8(domain), Uint8Array.of(0), ...parts)
}
