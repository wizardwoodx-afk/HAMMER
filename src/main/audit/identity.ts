/**
 * The audit signing identity — Ed25519, and the reason the audit ledger is
 * honestly tamper-evident rather than merely self-consistent.
 *
 * WHY ASYMMETRIC. The audit seal used to be an HMAC-SHA-256 keyed by a secret
 * derived from the keychain. That has a fatal property for an evidence format:
 * verification needs the SAME secret as signing, so anyone holding the secret
 * can also forge a contradiction-free log, and no third party (an auditor, a
 * later build of this app, the receiver of an export) can verify anything
 * without being handed the signing key. Ed25519 splits those powers: the
 * ledger is signed with the sealed private seed, and the public key alone —
 * not a secret, publishable with an export — is enough to verify it.
 *
 * The private seed never leaves the main process (the same rule the Sphragis
 * receipt signer follows in `src/main/sphragis/signer.ts`), and an identity
 * built from the public key alone (`auditVerifierFromPublicKey`) cannot sign.
 *
 * The key pair is derived DETERMINISTICALLY from a 32-byte seed, so a profile
 * restored from backup reproduces exactly the same public key and keeps
 * verifying the evidence it signed before the restore.
 */
import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  randomBytes,
  sign as ed25519Sign,
  verify as ed25519Verify,
  type KeyObject
} from 'node:crypto'
import { isMlDsa65PrivateKey, mlDsa65Sign, mlDsa65Verify, pqStatus } from '../security/postQuantum'

/** PKCS#8 DER prefix for a 32-byte Ed25519 seed (same constant as sphragis). */
const ED25519_PKCS8_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex')

/** An Ed25519 signature is 64 bytes — 128 hex characters. */
export const AUDIT_SIGNATURE_HEX = /^[0-9a-f]{128}$/

/**
 * Post-quantum composite signature: `pq1:<ed25519-hex>:<ml-dsa-65-hex>`.
 * New signatures from a PQ-capable identity carry BOTH halves; verification
 * by the keypair holder requires both, verification with only the Ed25519
 * public key checks the Ed25519 half (the pre-PQ security level, never
 * weaker), and legacy 128-hex signatures verify exactly as before.
 */
export const AUDIT_PQ_SIGNATURE = /^pq1:([0-9a-f]{128}):([0-9a-f]+)$/

/** True for either signature format the chain may legitimately carry. */
export function isAuditSignature(value: unknown): value is string {
  return typeof value === 'string' && (AUDIT_SIGNATURE_HEX.test(value) || AUDIT_PQ_SIGNATURE.test(value))
}

export interface AuditIdentity {
  readonly algorithm: 'ed25519'
  /** The SPKI public key, hex-encoded — verifiable without any secret. */
  readonly publicKey: string
  /** The ML-DSA-65 SPKI public key (hex) when this identity dual-signs. */
  readonly pqPublicKey?: string
  /** Whether this identity holds the sealed private half and can write anchors. */
  readonly canSign: boolean
  /** Sign a payload string; returns the signature. Throws without a secret. */
  sign(payload: string): string
  /** Verify a signature over a payload string. Never throws. */
  verify(payload: string, signature: string): boolean
}

function privateKeyFromSeed(seed: Buffer): KeyObject {
  if (!Buffer.isBuffer(seed) || seed.length !== 32) {
    throw new Error('an Ed25519 audit signing seed is exactly 32 bytes')
  }
  return createPrivateKey({
    key: Buffer.concat([ED25519_PKCS8_PREFIX, seed]),
    format: 'der',
    type: 'pkcs8'
  })
}

function publicKeyHexOf(privateKey: KeyObject): string {
  const publicKey = createPublicKey(privateKey)
  return Buffer.from(publicKey.export({ format: 'der', type: 'spki' }) as Buffer).toString('hex')
}

/** A short stable handle for a key, so a report can name which key signed. */
export function auditKeyId(publicKey: string): string {
  return createHash('sha256').update(publicKey, 'utf8').digest('hex').slice(0, 16)
}

function verifyEd25519(payload: string, signatureHex: string, publicKey: string): boolean {
  try {
    const key = createPublicKey({ key: Buffer.from(publicKey, 'hex'), format: 'der', type: 'spki' })
    return ed25519Verify(null, Buffer.from(payload, 'utf8'), key, Buffer.from(signatureHex, 'hex'))
  } catch {
    return false
  }
}

/**
 * Verify with a hex-encoded SPKI public key; a malformed signature is a no,
 * not a throw. Legacy 128-hex signatures check Ed25519 only. Composite
 * `pq1:` signatures check the Ed25519 half always, and the ML-DSA-65 half
 * too when the PQ public key is supplied — the strong form.
 */
export function verifyWithPublicKey(
  payload: string,
  signature: string,
  publicKey: string,
  pqPublicKey?: string
): boolean {
  if (typeof signature !== 'string') return false
  const pq = AUDIT_PQ_SIGNATURE.exec(signature)
  if (pq) {
    if (!verifyEd25519(payload, pq[1]!, publicKey)) return false
    return pqPublicKey === undefined ? true : mlDsa65Verify(pqPublicKey, payload, pq[2]!)
  }
  if (!AUDIT_SIGNATURE_HEX.test(signature)) return false
  return verifyEd25519(payload, signature, publicKey)
}

/**
 * The production identity: both halves, derived from the sealed seed. When
 * a post-quantum private key is supplied (the keychain loader seals one
 * beside the seed) and the runtime supports ML-DSA-65, signatures are
 * dual: Ed25519 + ML-DSA-65 composite. Without one — older profiles, older
 * runtimes, SELFIMPULSE_DISABLE_PQ=1 — signatures are the legacy Ed25519
 * hex, and verification by this identity requires both halves whenever a
 * composite signature is presented and the PQ public key is known.
 */
export function auditIdentityFromSeed(seed: Buffer, pqPrivateKeyHex?: string): AuditIdentity {
  const privateKey = privateKeyFromSeed(seed)
  const publicKey = publicKeyHexOf(privateKey)
  const pqUsable = isMlDsa65PrivateKey(pqPrivateKeyHex) && pqStatus().enabled
  const pqPublicKey = pqUsable
    ? Buffer.from(
        createPublicKey(
          createPrivateKey({ key: Buffer.from(pqPrivateKeyHex, 'hex'), format: 'der', type: 'pkcs8' })
        ).export({ format: 'der', type: 'spki' }) as Buffer
      ).toString('hex')
    : undefined
  return {
    algorithm: 'ed25519',
    publicKey,
    pqPublicKey,
    canSign: true,
    sign(payload: string): string {
      const edHex = ed25519Sign(null, Buffer.from(payload, 'utf8'), privateKey).toString('hex')
      if (!pqUsable) return edHex
      return `pq1:${edHex}:${mlDsa65Sign(pqPrivateKeyHex, payload)}`
    },
    verify(payload: string, signature: string): boolean {
      return verifyWithPublicKey(payload, signature, publicKey, pqPublicKey)
    }
  }
}

/**
 * A public-key-only verifier — what an auditor or a second machine holds.
 * It can verify every signed line and refuses, loudly, to sign anything.
 */
export function auditVerifierFromPublicKey(publicKey: string, pqPublicKey?: string): AuditIdentity {
  const normalized = (publicKey ?? '').toLowerCase()
  if (!/^[0-9a-f]+$/.test(normalized)) {
    throw new Error('an Ed25519 audit public key is hex-encoded SPKI')
  }
  /* Fail fast on an unusable key rather than at the first verify() call. */
  createPublicKey({ key: Buffer.from(normalized, 'hex'), format: 'der', type: 'spki' })
  const pqNormalized = pqPublicKey?.toLowerCase()
  if (pqNormalized !== undefined) {
    createPublicKey({ key: Buffer.from(pqNormalized, 'hex'), format: 'der', type: 'spki' })
  }
  return {
    algorithm: 'ed25519',
    publicKey: normalized,
    pqPublicKey: pqNormalized,
    canSign: false,
    sign(): string {
      throw new Error(
        'This audit identity holds only the public key, so it cannot sign. ' +
          'Load the sealed signing key from the profile that produced the evidence.'
      )
    },
    verify(payload: string, signature: string): boolean {
      return verifyWithPublicKey(payload, signature, normalized, pqNormalized)
    }
  }
}

/** A throwaway signing identity for tests — never persisted, never production. */
export function createTestAuditIdentity(): AuditIdentity {
  const { privateKey } = generateKeyPairSync('ed25519')
  const publicKey = Buffer.from(
    createPublicKey(privateKey).export({ format: 'der', type: 'spki' }) as Buffer
  ).toString('hex')
  return {
    algorithm: 'ed25519',
    publicKey,
    canSign: true,
    sign(payload: string): string {
      return ed25519Sign(null, Buffer.from(payload, 'utf8'), privateKey).toString('hex')
    },
    verify(payload: string, signature: string): boolean {
      return verifyWithPublicKey(payload, signature, publicKey)
    }
  }
}

/** A deterministic signing identity from a fixed passphrase — reproducible fixtures. */
export function testAuditIdentityFromPassphrase(passphrase: string): AuditIdentity {
  return auditIdentityFromSeed(createHash('sha256').update(passphrase, 'utf8').digest())
}

/** A fresh random seed for a newly minted production key. */
export function newAuditSeed(): Buffer {
  return randomBytes(32)
}
