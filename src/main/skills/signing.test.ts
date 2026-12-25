/**
 * SelfImpulse — skill signing tests: Ed25519 sign/verify over the
 * canonical manifest, key fingerprints and the never-throws verification
 * contract.
 *
 * The fingerprint assertion recomputes SHA-256 over the RAW 32-byte
 * public key with node:crypto directly in the test (independent of the
 * module under test), so the "not the DER blob" claim is verified
 * against a hand-rolled second implementation, not by trusting the code
 * under test.
 */

import { describe, expect, it } from 'vitest'
import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync
} from 'node:crypto'
import {
  SKILL_PUBLIC_KEY_BYTES,
  SKILL_SIGNATURE_BYTES,
  generateSkillKey,
  keyFingerprint,
  rawPublicKeyFromPem,
  signBytes,
  signManifest,
  verifyBytes,
  verifyManifest
} from './signing'
import { canonicalManifestString, parseSkillMarkdown } from './manifest'
import { isSelfImpulseError } from '@shared/sovereign'
import { BUNDLED_SKILLS } from './bundled'

/** A canonical manifest string used across the sign/verify tests. */
const CANONICAL = [
  'name: inbox-zero-triage',
  'purpose: Triage an inbox down to zero with deterministic rules every time.',
  'rings: ring1, ring2',
  'title: Inbox Zero Triage',
  'tools: mail.search, mail.label',
  'version: 1.0.0'
].join('\n') + '\n'

/** Assert a sync call throws a SelfImpulseError with the given code. */
function expectCode(fn: () => unknown, code: string): void {
  let caught: unknown = null
  try {
    fn()
  } catch (e) {
    caught = e
  }
  expect(caught, 'expected the call to throw').not.toBeNull()
  expect(isSelfImpulseError(caught)).toBe(true)
  expect((caught as { code: string }).code).toBe(code)
}

describe('generateSkillKey', () => {
  it('produces parseable PKCS#8 + SPKI PEMs of the right key type', () => {
    const key = generateSkillKey()
    expect(key.privateKeyPem).toMatch(/^-----BEGIN PRIVATE KEY-----/)
    expect(key.publicKeyPem).toMatch(/^-----BEGIN PUBLIC KEY-----/)
    expect(createPrivateKey(key.privateKeyPem).asymmetricKeyType).toBe('ed25519')
    expect(createPublicKey(key.publicKeyPem).asymmetricKeyType).toBe('ed25519')
  })

  it('produces unique keys across calls', () => {
    const a = generateSkillKey()
    const b = generateSkillKey()
    expect(a.privateKeyPem).not.toBe(b.privateKeyPem)
    expect(a.fingerprint).not.toBe(b.fingerprint)
  })

  it('exports the documented size constants', () => {
    expect(SKILL_SIGNATURE_BYTES).toBe(64)
    expect(SKILL_PUBLIC_KEY_BYTES).toBe(32)
  })
})

describe('keyFingerprint', () => {
  it('is SHA-256 (hex) of the raw 32-byte public key — recomputed by hand', () => {
    const key = generateSkillKey()
    // Independent derivation: SPKI DER blob minus its fixed 12-byte header.
    const spki = createPublicKey(key.publicKeyPem).export({ type: 'spki', format: 'der' })
    const raw = spki.subarray(spki.length - 32)
    expect(raw.length).toBe(32)
    const handComputed = createHash('sha256').update(raw).digest('hex')
    expect(key.fingerprint).toBe(handComputed)
    expect(key.fingerprint).toMatch(/^[0-9a-f]{64}$/)
  })

  it('rawPublicKeyFromPem returns exactly the trailing 32 bytes of the SPKI blob', () => {
    const key = generateSkillKey()
    const raw = rawPublicKeyFromPem(key.publicKeyPem)
    expect(raw.length).toBe(32)
    const spki = createPublicKey(key.publicKeyPem).export({ type: 'spki', format: 'der' })
    expect(raw).toEqual(spki.subarray(spki.length - 32))
  })

  it('keyFingerprint equals the module function over the same PEM', () => {
    const key = generateSkillKey()
    expect(keyFingerprint(key.publicKeyPem)).toBe(key.fingerprint)
  })

  it('is stable across repeated calls (no randomness in the fingerprint)', () => {
    const key = generateSkillKey()
    expect(keyFingerprint(key.publicKeyPem)).toBe(keyFingerprint(key.publicKeyPem))
  })

  it('rejects malformed PEMs and non-Ed25519 keys with INVALID_INPUT', () => {
    expectCode(() => keyFingerprint('not a pem'), 'INVALID_INPUT')
    expectCode(() => keyFingerprint(''), 'INVALID_INPUT')
    const { publicKey } = generateKeyPairSync('ed25519') // sanity: works
    expect(createPublicKey(publicKey.export({ type: 'spki', format: 'pem' })).asymmetricKeyType)
      .toBe('ed25519')
    const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 })
    expectCode(
      () => keyFingerprint(rsa.publicKey.export({ type: 'spki', format: 'pem' }).toString()),
      'INVALID_INPUT'
    )
    const ec = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
    expectCode(
      () => keyFingerprint(ec.publicKey.export({ type: 'spki', format: 'pem' }).toString()),
      'INVALID_INPUT'
    )
  })
})

describe('signManifest / verifyManifest', () => {
  it('round-trips: a signature over the canonical manifest verifies', () => {
    const key = generateSkillKey()
    const signature = signManifest(CANONICAL, key.privateKeyPem)
    expect(verifyManifest(CANONICAL, signature, key.publicKeyPem)).toBe(true)
  })

  it('the raw signature decodes to exactly 64 bytes', () => {
    const key = generateSkillKey()
    const signature = signManifest(CANONICAL, key.privateKeyPem)
    expect(Buffer.from(signature, 'base64').length).toBe(SKILL_SIGNATURE_BYTES)
  })

  it('tamper detection: flipping one byte of the manifest breaks verification', () => {
    const key = generateSkillKey()
    const signature = signManifest(CANONICAL, key.privateKeyPem)
    // Flip one character deep inside the purpose text.
    const bytes = Buffer.from(CANONICAL, 'utf8')
    const mid = Math.floor(bytes.length / 2)
    bytes[mid] = bytes[mid] === 0x61 ? 0x62 : 0x61
    expect(verifyManifest(bytes.toString('utf8'), signature, key.publicKeyPem)).toBe(false)
    // And flipping one byte of the SIGNATURE breaks it too.
    const sigBytes = Buffer.from(signature, 'base64')
    sigBytes[0] = (sigBytes[0] + 1) % 256
    expect(verifyManifest(CANONICAL, sigBytes.toString('base64'), key.publicKeyPem)).toBe(false)
  })

  it('rejects a signature made with a different key (wrong key rejected)', () => {
    const signer = generateSkillKey()
    const other = generateSkillKey()
    const signature = signManifest(CANONICAL, signer.privateKeyPem)
    expect(verifyManifest(CANONICAL, signature, other.publicKeyPem)).toBe(false)
  })

  it('rejects a signature over different content than what verifies', () => {
    const key = generateSkillKey()
    const signature = signManifest(CANONICAL, key.privateKeyPem)
    const otherCanonical = CANONICAL.replace('version: 1.0.0', 'version: 2.0.0')
    expect(verifyManifest(otherCanonical, signature, key.publicKeyPem)).toBe(false)
  })

  it('never throws: malformed base64, wrong lengths, garbage keys all return false', () => {
    const key = generateSkillKey()
    const signature = signManifest(CANONICAL, key.privateKeyPem)
    expect(verifyManifest(CANONICAL, '!!!not-base64!!!', key.publicKeyPem)).toBe(false)
    expect(verifyManifest(CANONICAL, '', key.publicKeyPem)).toBe(false)
    // 63-byte and 65-byte signatures.
    const sig = Buffer.from(signature, 'base64')
    expect(
      verifyManifest(CANONICAL, sig.subarray(0, 63).toString('base64'), key.publicKeyPem)
    ).toBe(false)
    expect(
      verifyManifest(CANONICAL, Buffer.concat([sig, Buffer.of(0)]).toString('base64'), key.publicKeyPem)
    ).toBe(false)
    expect(verifyManifest(CANONICAL, signature, 'garbage')).toBe(false)
    expect(verifyManifest(CANONICAL, signature, '')).toBe(false)
    // A valid Ed25519 signature checked against an RSA public key.
    const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 })
    expect(
      verifyManifest(
        CANONICAL,
        signature,
        rsa.publicKey.export({ type: 'spki', format: 'pem' }).toString()
      )
    ).toBe(false)
  })

  it('signs the canonical form of every bundled skill and each verifies', () => {
    const key = generateSkillKey()
    for (const skill of BUNDLED_SKILLS) {
      const fields = parseSkillMarkdown(skill.markdown).fields
      const canonical = canonicalManifestString(fields)
      const signature = signManifest(canonical, key.privateKeyPem)
      expect(verifyManifest(canonical, signature, key.publicKeyPem)).toBe(true)
      // Cross-skill signature must NOT verify (different canonical bytes).
      const next = BUNDLED_SKILLS[(BUNDLED_SKILLS.indexOf(skill) + 1) % BUNDLED_SKILLS.length]
      if (next.name !== skill.name) {
        const nextCanonical = canonicalManifestString(parseSkillMarkdown(next.markdown).fields)
        expect(verifyManifest(nextCanonical, signature, key.publicKeyPem)).toBe(false)
      }
    }
  })
})

describe('signBytes / verifyBytes', () => {
  it('signs and verifies arbitrary bytes', () => {
    const key = generateSkillKey()
    const payload = new TextEncoder().encode('arbitrary payload — 48 bytes of truth!!!!!!')
    const signature = signBytes(payload, key.privateKeyPem)
    expect(verifyBytes(payload, signature, key.publicKeyPem)).toBe(true)
    const tampered = new Uint8Array(payload)
    tampered[0] = (tampered[0] + 1) % 256
    expect(verifyBytes(tampered, signature, key.publicKeyPem)).toBe(false)
  })

  it('signing with garbage or wrong-type private keys throws INVALID_INPUT (loud signing)', () => {
    expectCode(() => signBytes(new Uint8Array([1]), 'not a pem'), 'INVALID_INPUT')
    expectCode(() => signBytes(new Uint8Array([1]), ''), 'INVALID_INPUT')
    const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 })
    expectCode(
      () =>
        signBytes(
          new Uint8Array([1]),
          rsa.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
        ),
      'INVALID_INPUT'
    )
  })
})
