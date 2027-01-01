/**
 * SelfImpulse — skill package signing (Ed25519, node:crypto).
 *
 * Every skill installed into the registry carries an Ed25519 signature
 * over the canonical manifest string. The security model is simple
 * and strict:
 *
 * - A keypair is generated locally (`generateSkillKey`) — the private
 *   half never leaves the process that created it unless the caller
 *   deliberately persists the PEM; the public half travels with every
 *   installed skill.
 * - The signature is over the canonical manifest bytes (see
 *   `canonicalManifestString` in manifest.ts) — deterministic
 *   serialization is what makes a signature meaningful.
 * - `verifyManifest` never throws on bad input: malformed PEMs,
 *   wrong key types, wrong signature lengths and tampered payloads
 *   all return `false`. A signature is either verified or it is not;
 *   callers translate `false` into `SKILL_SIGNATURE_INVALID`.
 * - The key fingerprint is SHA-256 over the RAW 32-byte Ed25519
 *   public key (RFC 8032 encoding), not the DER blob — compact,
 *   stable, and identical to what other SelfImpulse subsystems stamp
 *   into receipts.
 *
 * The module is deliberately self-contained (no sphragis imports):
 * skill signing keys are a separate trust domain from the sphragis
 * seal, and must stay independently revocable.
 *
 * Public surface: `SkillKeyPair`, `SKILL_SIGNATURE_BYTES`,
 * `SKILL_PUBLIC_KEY_BYTES`, `generateSkillKey`, `signManifest`,
 * `verifyManifest`, `keyFingerprint`, `signBytes`, `verifyBytes`,
 * `rawPublicKeyFromPem`.
 */

import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign as ed25519Sign, verify as ed25519Verify, type KeyObject
} from 'node:crypto'
import { SelfImpulseError } from '@shared/sovereign'

/** Raw Ed25519 signature length (RFC 8032). */
export const SKILL_SIGNATURE_BYTES = 64

/** Raw Ed25519 public key length (RFC 8032). */
export const SKILL_PUBLIC_KEY_BYTES = 32

/** DER SPKI prefix for an Ed25519 public key: 12 bytes + 32 raw bytes. */
const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex')

/** A generated skill signing keypair (PEMs + fingerprint). */
export interface SkillKeyPair {
  /** PKCS#8 PEM — the signing half. Guard it; it can mint skills. */
  privateKeyPem: string
  /** SPKI PEM — the verifying half. Ship it with every signed skill. */
  publicKeyPem: string
  /** SHA-256 hex (64 chars) of the raw 32-byte public key. */
  fingerprint: string
}

/**
 * Generate a fresh Ed25519 skill-signing keypair.
 *
 * The private key is exported as unencrypted PKCS#8 PEM; the public
 * key as SPKI PEM. The fingerprint is SHA-256 over the raw 32-byte
 * public key material (the DER SPKI blob minus its fixed 12-byte
 * header), lowercase hex.
 */
export function generateSkillKey(): SkillKeyPair {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const privateKeyPem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
  const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' }).toString()
  return {
    privateKeyPem,
    publicKeyPem,
    fingerprint: keyFingerprint(publicKeyPem)
  }
}

/**
 * The raw 32-byte Ed25519 public key extracted from an SPKI PEM.
 * Throws on malformed PEMs or wrong key material — callers that must
 * not throw use the boolean wrappers (`verifyManifest`).
 */
export function rawPublicKeyFromPem(publicKeyPem: string): Buffer {
  const publicKey = parsePublicKey(publicKeyPem)
  const spki = publicKey.export({ type: 'spki', format: 'der' }) as Buffer
  return spki.subarray(spki.length - SKILL_PUBLIC_KEY_BYTES)
}

/**
 * The key fingerprint: SHA-256 hex (lowercase, 64 chars) over the raw
 * 32-byte Ed25519 public key. Throws on malformed input — a key that
 * cannot be parsed has no honest fingerprint.
 */
export function keyFingerprint(publicKeyPem: string): string {
  const raw = rawPublicKeyFromPem(publicKeyPem)
  return createHash('sha256').update(raw).digest('hex')
}

/**
 * Sign the canonical manifest string with a private key (PKCS#8 PEM).
 * Returns the raw 64-byte Ed25519 signature, base64. Throws
 * INVALID_INPUT on an unparseable private key — signing failures must
 * be loud, never silently swallowed.
 */
export function signManifest(canonical: string, privateKeyPem: string): string {
  return signBytes(canonicalBytes(canonical), privateKeyPem)
}

/**
 * Verify a base64 Ed25519 signature over the canonical manifest string
 * against a public key (SPKI PEM). Returns false for ANY failure:
 * malformed key, malformed base64, wrong length, tampered canonical
 * text. Verification never throws.
 */
export function verifyManifest(
  canonical: string,
  signatureBase64: string,
  publicKeyPem: string
): boolean {
  return verifyBytes(canonicalBytes(canonical), signatureBase64, publicKeyPem)
}

/**
 * Sign arbitrary bytes with a PKCS#8 PEM private key. The signature is
 * the raw 64-byte Ed25519 signature, base64-encoded.
 */
export function signBytes(payload: Uint8Array, privateKeyPem: string): string {
  const privateKey = parsePrivateKey(privateKeyPem)
  return ed25519Sign(null, payload, privateKey).toString('base64')
}

/**
 * Verify a base64 Ed25519 signature over arbitrary bytes against an
 * SPKI PEM public key. Never throws; returns false on any malformed
 * input or a failed verification.
 */
export function verifyBytes(
  payload: Uint8Array,
  signatureBase64: string,
  publicKeyPem: string
): boolean {
  try {
    const signature = Buffer.from(signatureBase64, 'base64')
    if (signature.length !== SKILL_SIGNATURE_BYTES) return false
    const publicKey = parsePublicKey(publicKeyPem)
    return ed25519Verify(null, payload, publicKey, signature)
  } catch {
    return false
  }
}

/** UTF-8 bytes of a canonical string (no BOM, no newline translation). */
function canonicalBytes(canonical: string): Uint8Array {
  return Buffer.from(canonical, 'utf8')
}

/** Parse and validate a PKCS#8 PEM private key. Throws INVALID_INPUT. */
function parsePrivateKey(privateKeyPem: string): KeyObject {
  if (typeof privateKeyPem !== 'string' || privateKeyPem.trim().length === 0) {
    throw new SkillSigningError('private key PEM is required for signing')
  }
  try {
    const key = createPrivateKey(privateKeyPem)
    if (key.asymmetricKeyType !== 'ed25519') {
      throw new SkillSigningError(`expected an ed25519 private key, got ${key.asymmetricKeyType}`)
    }
    return key
  } catch (e) {
    if (e instanceof SkillSigningError) throw e
    throw new SkillSigningError('private key PEM could not be parsed')
  }
}

/** Parse and validate an SPKI PEM public key. Throws INVALID_INPUT. */
function parsePublicKey(publicKeyPem: string): KeyObject {
  if (typeof publicKeyPem !== 'string' || publicKeyPem.trim().length === 0) {
    throw new SkillSigningError('public key PEM is required for verification')
  }
  try {
    const key = createPublicKey(publicKeyPem)
    if (key.asymmetricKeyType !== 'ed25519') {
      throw new SkillSigningError(`expected an ed25519 public key, got ${key.asymmetricKeyType}`)
    }
    return key
  } catch (e) {
    if (e instanceof SkillSigningError) throw e
    throw new SkillSigningError('public key PEM could not be parsed')
  }
}

/** Signing-path error (bad key material, wrong key types). */
class SkillSigningError extends SelfImpulseError {
  constructor(message: string) {
    super('INVALID_INPUT', `skill signing: ${message}`)
    this.name = 'SkillSigningError'
  }
}
