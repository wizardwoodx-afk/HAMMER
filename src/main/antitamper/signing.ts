/**
 * SelfImpulse anti-tamper - signature schemes.
 *
 * Signed artifacts (integrity manifests, sealed licenses) carry their signature
 * as `[schemeId u8][signature bytes]`, so a verifier reads the algorithm from
 * the artifact itself instead of trusting a side-channel hint. Ed25519 is the
 * built-in scheme; the registry is open so a hybrid post-quantum scheme can be
 * added by the host (this app already has ML-DSA-65 support in
 * `src/main/security/postQuantum.ts`) without changing any wire format.
 *
 * Key material is DER as bytes - PKCS#8 for secret keys, SPKI for public keys -
 * the same representation the rest of the app's security code uses.
 */

import {
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  sign as nodeSign,
  verify as nodeVerify
} from 'node:crypto'
import { SelfImpulseError } from '@shared/contracts'

export interface SigningKeyPair {
  /** SPKI DER public key bytes. */
  readonly publicKey: Uint8Array
  /** PKCS#8 DER secret key bytes. */
  readonly secretKey: Uint8Array
}

/** One signature algorithm, addressed by the id written into artifacts. */
export interface SignatureScheme {
  /** Stable wire id (1..255), unique across the registry. */
  readonly id: number
  /** Human-readable name for reports and errors. */
  readonly name: string
  sign(secretKey: Uint8Array, message: Uint8Array): Uint8Array
  verify(publicKey: Uint8Array, message: Uint8Array, signature: Uint8Array): boolean
}

export interface DecodedSignature {
  readonly schemeId: number
  readonly scheme: SignatureScheme
  readonly signature: Uint8Array
}

const schemes = new Map<number, SignatureScheme>()

/** Registers a scheme; duplicate ids are rejected, never silently replaced. */
export function registerSignatureScheme(scheme: SignatureScheme): SignatureScheme {
  if (!Number.isSafeInteger(scheme.id) || scheme.id < 1 || scheme.id > 255) {
    throw new SelfImpulseError('INVALID_INPUT', 'signature scheme id must be 1..255', {
      details: { id: scheme.id }
    })
  }
  if (schemes.has(scheme.id)) {
    throw new SelfImpulseError('INVALID_INPUT', 'signature scheme id already registered', {
      details: { id: scheme.id }
    })
  }
  schemes.set(scheme.id, scheme)
  return scheme
}

/** Looks a scheme up by wire id; unknown ids are refused. */
export function getSignatureScheme(id: number): SignatureScheme {
  const scheme = schemes.get(id)
  if (!scheme) {
    throw new SelfImpulseError('SIGNATURE_INVALID', 'unknown signature scheme id', {
      details: { id }
    })
  }
  return scheme
}

/** Ids currently registered, sorted. */
export function registeredSignatureSchemeIds(): number[] {
  return [...schemes.keys()].sort((a, b) => a - b)
}

/** The scheme signed artifacts use unless a caller names another. */
export const DEFAULT_SIGNATURE_SCHEME_ID = 1

const ed25519: SignatureScheme = {
  id: 1,
  name: 'ed25519',
  sign(secretKey, message) {
    const key = createPrivateKey({ key: Buffer.from(secretKey), format: 'der', type: 'pkcs8' })
    return new Uint8Array(nodeSign(null, message, key))
  },
  verify(publicKey, message, signature) {
    const key = createPublicKey({ key: Buffer.from(publicKey), format: 'der', type: 'spki' })
    return nodeVerify(null, message, key, signature)
  }
}

registerSignatureScheme(ed25519)

/** Fresh Ed25519 key pair as DER bytes. */
export function generateSigningKeyPair(): SigningKeyPair {
  const pair = generateKeyPairSync('ed25519')
  return {
    publicKey: new Uint8Array(pair.publicKey.export({ format: 'der', type: 'spki' })),
    secretKey: new Uint8Array(pair.privateKey.export({ format: 'der', type: 'pkcs8' }))
  }
}

/** Encodes `[schemeId][signature]` - the tail every signed artifact carries. */
export function encodeSignatureBlob(schemeId: number, signature: Uint8Array): Uint8Array {
  if (!Number.isSafeInteger(schemeId) || schemeId < 1 || schemeId > 255) {
    throw new SelfImpulseError('INVALID_INPUT', 'signature scheme id must be 1..255')
  }
  if (signature.length === 0) {
    throw new SelfImpulseError('INVALID_INPUT', 'signature must not be empty')
  }
  const out = new Uint8Array(1 + signature.length)
  out[0] = schemeId
  out.set(signature, 1)
  return out
}

/** Decodes `[schemeId][signature]` and resolves the scheme. */
export function decodeSignatureBlob(blob: Uint8Array): DecodedSignature {
  if (blob.length < 2) {
    throw new SelfImpulseError('SIGNATURE_INVALID', 'signature blob is truncated')
  }
  const schemeId = blob[0] as number
  const scheme = getSignatureScheme(schemeId)
  return { schemeId, scheme, signature: blob.subarray(1) }
}

/** Signs with a registered scheme. */
export function signMessage(
  schemeId: number,
  secretKey: Uint8Array,
  message: Uint8Array
): Uint8Array {
  const scheme = getSignatureScheme(schemeId)
  try {
    return scheme.sign(secretKey, message)
  } catch (cause) {
    throw new SelfImpulseError('SIGNATURE_INVALID', `signing failed (${scheme.name})`, {
      details: { schemeId },
      cause
    })
  }
}

/** Verifies with a registered scheme; a thrown key error answers false. */
export function verifyMessage(
  schemeId: number,
  publicKey: Uint8Array,
  message: Uint8Array,
  signature: Uint8Array
): boolean {
  const scheme = schemes.get(schemeId)
  if (!scheme) return false
  try {
    return scheme.verify(publicKey, message, signature)
  } catch {
    // Bad key material or a signature of the wrong shape: not a valid
    // signature. Never let a verifier throw for an attacker-controlled blob.
    return false
  }
}
