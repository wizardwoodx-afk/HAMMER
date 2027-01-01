/**
 * Post-quantum built-ins: ML-DSA-65 dual signatures on the audit identity
 * and ML-KEM-768 + X25519 hybrid secret wrapping. The composite-signature
 * contract is the compatibility core: legacy Ed25519 hex still verifies,
 * new signatures carry both halves, and a holder of both public keys
 * requires both halves.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { generateKeyPairSync, randomBytes } from 'node:crypto'
import {
  generateHybridRecipientKeys,
  generateMlDsa65KeyPair,
  isMlDsa65PrivateKey,
  mlDsa65Sign,
  mlDsa65Verify,
  openHybrid,
  pqStatus,
  resetPqStatusCache,
  sealHybrid
} from './postQuantum'
import {
  AUDIT_PQ_SIGNATURE,
  AUDIT_SIGNATURE_HEX,
  auditIdentityFromSeed,
  auditVerifierFromPublicKey,
  newAuditSeed,
  verifyWithPublicKey
} from '../audit/identity'

const supported = pqStatus().mldsa65 && pqStatus().mlkem768
const describePq = supported ? describe : describe.skip

afterEach(() => {
  delete process.env.SELFIMPULSE_DISABLE_PQ
  resetPqStatusCache()
})

describePq('post-quantum primitives', () => {
  it('reports ML-DSA-65 and ML-KEM-768 support on this runtime', () => {
    const status = pqStatus()
    expect(status.mldsa65).toBe(true)
    expect(status.mlkem768).toBe(true)
    expect(status.enabled).toBe(true)
    expect(status.detail).toMatch(/ML-DSA-65/)
  })

  it('signs and verifies with ML-DSA-65, and rejects tampering', () => {
    const kp = generateMlDsa65KeyPair()
    expect(isMlDsa65PrivateKey(kp.privateKeyHex)).toBe(true)
    const sig = mlDsa65Sign(kp.privateKeyHex, 'payload')
    expect(mlDsa65Verify(kp.publicKeyHex, 'payload', sig)).toBe(true)
    expect(mlDsa65Verify(kp.publicKeyHex, 'other', sig)).toBe(false)
    expect(mlDsa65Verify(kp.publicKeyHex, 'payload', 'zz')).toBe(false)
    expect(mlDsa65Verify('00', 'payload', sig)).toBe(false)
  })

  it('accepts the JWK stored representation (Electron DER-export fallback)', () => {
    const kp = generateKeyPairSync('ml-dsa-65' as never)
    const priv = 'jwk:' + JSON.stringify(kp.privateKey.export({ format: 'jwk' }))
    const pub = 'jwk:' + JSON.stringify(kp.publicKey.export({ format: 'jwk' }))
    expect(isMlDsa65PrivateKey(priv)).toBe(true)
    const sig = mlDsa65Sign(priv, 'payload')
    expect(mlDsa65Verify(pub, 'payload', sig)).toBe(true)
    expect(mlDsa65Verify(pub, 'other', sig)).toBe(false)
  })

  it('wraps and unwraps a secret under ML-KEM-768 + X25519 hybrid', () => {
    const recipient = generateHybridRecipientKeys()
    const secret = randomBytes(32)
    const seal = sealHybrid(secret, recipient.kem.publicKeyHex, recipient.x25519.publicKeyHex)
    const opened = openHybrid(seal, recipient.kem.privateKeyHex, recipient.x25519.privateKeyHex)
    expect(opened.equals(secret)).toBe(true)
  })

  it('hybrid wrap fails closed on tamper and on the wrong recipient', () => {
    const recipient = generateHybridRecipientKeys()
    const other = generateHybridRecipientKeys()
    const seal = sealHybrid(randomBytes(16), recipient.kem.publicKeyHex, recipient.x25519.publicKeyHex)
    expect(() =>
      openHybrid({ ...seal, data: Buffer.from('tampered-bytes').toString('base64') }, recipient.kem.privateKeyHex, recipient.x25519.privateKeyHex)
    ).toThrow()
    expect(() =>
      openHybrid(seal, other.kem.privateKeyHex, other.x25519.privateKeyHex)
    ).toThrow()
  })
})

describePq('audit identity dual signatures', () => {
  it('dual-signs with a PQ key and verifies both halves', () => {
    const pq = generateMlDsa65KeyPair()
    const identity = auditIdentityFromSeed(newAuditSeed(), pq.privateKeyHex)
    expect(identity.pqPublicKey).toBeTruthy()
    const sig = identity.sign('evidence')
    expect(AUDIT_PQ_SIGNATURE.test(sig)).toBe(true)
    expect(identity.verify('evidence', sig)).toBe(true)
    expect(identity.verify('other', sig)).toBe(false)

    const strongAuditor = auditVerifierFromPublicKey(identity.publicKey, identity.pqPublicKey)
    expect(strongAuditor.verify('evidence', sig)).toBe(true)

    /* An auditor holding only the Ed25519 key still verifies the classical
     * half — the pre-PQ security level, never weaker. */
    const legacyAuditor = auditVerifierFromPublicKey(identity.publicKey)
    expect(legacyAuditor.verify('evidence', sig)).toBe(true)

    /* A forged PQ half fails the strong verifier. */
    const parts = sig.split(':')
    const forged = `${parts[0]}:${parts[1]}:${'00'.repeat(3309)}` as string
    expect(strongAuditor.verify('evidence', forged)).toBe(false)
    expect(verifyWithPublicKey('evidence', forged, identity.publicKey, identity.pqPublicKey)).toBe(false)
  })

  it('keeps legacy single signatures verifying after the PQ upgrade', () => {
    const seed = newAuditSeed()
    const legacy = auditIdentityFromSeed(seed)
    const legacySig = legacy.sign('old evidence')
    expect(AUDIT_SIGNATURE_HEX.test(legacySig)).toBe(true)

    const pq = generateMlDsa65KeyPair()
    const upgraded = auditIdentityFromSeed(seed, pq.privateKeyHex)
    expect(upgraded.verify('old evidence', legacySig)).toBe(true)
    expect(upgraded.publicKey).toBe(legacy.publicKey)
  })

  it('falls back to legacy signatures when PQ is disabled by env', () => {
    process.env.SELFIMPULSE_DISABLE_PQ = '1'
    resetPqStatusCache()
    expect(pqStatus().enabled).toBe(false)
    const pq = generateMlDsa65KeyPair()
    const identity = auditIdentityFromSeed(newAuditSeed(), pq.privateKeyHex)
    expect(identity.pqPublicKey).toBeUndefined()
    expect(AUDIT_SIGNATURE_HEX.test(identity.sign('evidence'))).toBe(true)
  })
})
