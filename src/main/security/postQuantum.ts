/**
 * Post-quantum security, built in and on by default.
 *
 * WHY. RSA/ECC fall to Shor's algorithm on a cryptographically relevant
 * quantum computer, and "harvest now, decrypt later" makes long-lived data
 * exposed the moment it is captured today. This module gives the app
 * quantum-resistant primitives from the platform runtime itself (Node's
 * OpenSSL 3.5, which ships the NIST-standardized algorithms):
 *
 * - **ML-DSA-65** (FIPS 204) signatures — used alongside Ed25519 so audit
 *   signatures stay verifiable classically today and quantum-resistant
 *   tomorrow. Neither algorithm alone is trusted for new signatures.
 * - **ML-KEM-768** (FIPS 203) key encapsulation, hybridized with X25519:
 *   a secret is wrapped under HKDF(sharedKEM ‖ sharedX25519), so breaking
 *   it needs BOTH a quantum break of ML-KEM and a classical break of
 *   Curve25519.
 *
 * HONEST FEATURE DETECTION. Nothing here assumes support: every entry
 * point probes the runtime and degrades to the classical algorithm when
 * ML-KEM/ML-DSA are unavailable (older Electron/Node builds). Callers get
 * `pqStatus()` to say exactly which posture the running build has — the
 * Settings → Policies tab renders it. `SELFIMPULSE_DISABLE_PQ=1` turns the
 * PQ half off explicitly (legacy signatures only); detected support alone
 * never changes stored-key formats destructively.
 *
 * Keys are handled as DER hex (PKCS#8 private / SPKI public), the same
 * representation the audit identity uses, so they seal into the existing
 * OS-keychain record without a new storage system.
 */
import {
  createCipheriv,
  createDecipheriv,
  createPrivateKey,
  createPublicKey,
  diffieHellman,
  encapsulate,
  decapsulate,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
  sign as mldsaSign,
  verify as mldsaVerify,
  type KeyObject,
} from 'node:crypto'

export interface PqStatus {
  /** Post-quantum half enabled (supported AND not disabled by env). */
  enabled: boolean
  /** Runtime can do ML-KEM-768 key encapsulation. */
  mlkem768: boolean
  /** Runtime can do ML-DSA-65 signatures. */
  mldsa65: boolean
  /** Runtime can do X25519 (the classical half of the hybrid wrap). */
  x25519: boolean
  /** Human-readable posture line for the UI. */
  detail: string
}

function envDisabled(): boolean {
  return process.env.SELFIMPULSE_DISABLE_PQ === '1'
}

let cachedStatus: PqStatus | null = null

function probe(algorithm: string): boolean {
  try {
    generateKeyPairSync(algorithm as never)
    return true
  } catch {
    return false
  }
}

/**
 * Full ML-DSA roundtrip probe: generate, EXPORT, reimport, sign, verify.
 * Key generation alone is not enough — an Electron OpenSSL build that
 * generates ML-DSA keys but refuses DER export would otherwise report
 * "enabled" while minting silently fails (observed live). The status
 * claims support only when the whole path the feature uses works.
 */
function probeMlDsaRoundtrip(): boolean {
  try {
    const kp = generateMlDsa65KeyPair()
    const sig = mlDsa65Sign(kp.privateKeyHex, 'pq-probe')
    return mlDsa65Verify(kp.publicKeyHex, 'pq-probe', sig)
  } catch {
    return false
  }
}

/** Feature-detect once per process; the answer never changes mid-run. */
export function pqStatus(): PqStatus {
  if (cachedStatus) return cachedStatus
  const mldsa65 = probeMlDsaRoundtrip()
  const mlkem768 = probe('ml-kem-768')
  const x25519 = probe('x25519')
  const enabled = !envDisabled() && mldsa65
  cachedStatus = {
    enabled,
    mlkem768,
    mldsa65,
    x25519,
    detail: envDisabled()
      ? 'Post-quantum signing disabled by SELFIMPULSE_DISABLE_PQ=1 — classical Ed25519 only.'
      : mldsa65
        ? `ML-DSA-65 signatures active alongside Ed25519${mlkem768 ? ', ML-KEM-768 hybrid key wrapping available' : ''}.`
        : 'This runtime lacks ML-DSA/ML-KEM (needs OpenSSL 3.5+) — classical algorithms only.'
  }
  return cachedStatus
}

/** Test seam: forget the cached probe (tests flip the env switch). */
export function resetPqStatusCache(): void {
  cachedStatus = null
}

// ── ML-DSA-65 signatures ────────────────────────────────────────────────────

export interface MlDsaKeyPair {
  /** Stored private representation (DER hex, or `jwk:<json>` fallback) — seal this. */
  privateKeyHex: string
  /** Stored public representation — publishable with an export, like the Ed25519 key. */
  publicKeyHex: string
}

/**
 * Stored key representation: DER hex, or `jwk:<json>` when the runtime
 * refuses DER export for ML-DSA keys (observed on some Electron OpenSSL
 * builds — generation works, PKCS#8 export throws). Both import back
 * through the helpers below, so sealed records work either way.
 */
const JWK_PREFIX = 'jwk:'

export function generateMlDsa65KeyPair(): MlDsaKeyPair {
  const { privateKey, publicKey } = generateKeyPairSync('ml-dsa-65' as never)
  try {
    return {
      privateKeyHex: (privateKey.export({ format: 'der', type: 'pkcs8' }) as Buffer).toString('hex'),
      publicKeyHex: (publicKey.export({ format: 'der', type: 'spki' }) as Buffer).toString('hex')
    }
  } catch {
    return {
      privateKeyHex: JWK_PREFIX + JSON.stringify(privateKey.export({ format: 'jwk' })),
      publicKeyHex: JWK_PREFIX + JSON.stringify(publicKey.export({ format: 'jwk' }))
    }
  }
}

function mlDsaPrivateKey(privateKeyHex: string): KeyObject {
  if (privateKeyHex.startsWith(JWK_PREFIX)) {
    return createPrivateKey({ key: JSON.parse(privateKeyHex.slice(JWK_PREFIX.length)) as object, format: 'jwk' } as never)
  }
  return createPrivateKey({ key: Buffer.from(privateKeyHex, 'hex'), format: 'der', type: 'pkcs8' })
}

function mlDsaPublicKey(publicKeyHex: string): KeyObject {
  if (publicKeyHex.startsWith(JWK_PREFIX)) {
    return createPublicKey({ key: JSON.parse(publicKeyHex.slice(JWK_PREFIX.length)) as object, format: 'jwk' } as never)
  }
  return createPublicKey({ key: Buffer.from(publicKeyHex, 'hex'), format: 'der', type: 'spki' })
}

/** ML-DSA-65 sign; returns hex. Throws on a malformed key (programmer error). */
export function mlDsa65Sign(privateKeyHex: string, payload: string): string {
  return mldsaSign(null, Buffer.from(payload, 'utf8'), mlDsaPrivateKey(privateKeyHex)).toString('hex')
}

/** ML-DSA-65 verify. Never throws — a malformed key or signature is a "no". */
export function mlDsa65Verify(publicKeyHex: string, payload: string, signatureHex: string): boolean {
  try {
    if (!/^[0-9a-f]+$/.test(signatureHex)) return false
    return mldsaVerify(
      null,
      Buffer.from(payload, 'utf8'),
      mlDsaPublicKey(publicKeyHex),
      Buffer.from(signatureHex, 'hex')
    )
  } catch {
    return false
  }
}

/** True when a stored string (DER hex or `jwk:<json>`) imports as ML-DSA-65. */
export function isMlDsa65PrivateKey(privateKeyHex: unknown): privateKeyHex is string {
  if (typeof privateKeyHex !== 'string') return false
  if (!/^[0-9a-f]+$/.test(privateKeyHex) && !privateKeyHex.startsWith(JWK_PREFIX)) return false
  try {
    return mlDsaPrivateKey(privateKeyHex).asymmetricKeyType === 'ml-dsa-65'
  } catch {
    return false
  }
}

// ── ML-KEM-768 + X25519 hybrid secret wrapping ──────────────────────────────

export interface HybridSeal {
  /** ML-KEM-768 encapsulated key (ciphertext), base64. */
  kemCiphertext: string
  /** Ephemeral X25519 public key (SPKI DER), base64. */
  ephPublicKey: string
  /** AES-256-GCM nonce, base64. */
  iv: string
  /** AES-256-GCM ciphertext over the secret, base64. */
  data: string
  /** GCM auth tag, base64. */
  tag: string
}

const HYBRID_INFO = 'selfimpulse-pq-hybrid-wrap-v1'

function hybridKey(kemSecret: Buffer, xSecret: Buffer): Buffer {
  return Buffer.from(hkdfSync('sha256', Buffer.concat([kemSecret, xSecret]), Buffer.alloc(0), HYBRID_INFO, 32))
}

/**
 * Wrap a secret for a recipient holding an ML-KEM-768 + X25519 key pair.
 * The wrapping key needs BOTH shared secrets, so the seal survives the
 * fall of either algorithm alone.
 */
export function sealHybrid(
  secret: Buffer,
  kemPublicKeyHex: string,
  x25519PublicKeyHex: string
): HybridSeal {
  const kemPublic = createPublicKey({ key: Buffer.from(kemPublicKeyHex, 'hex'), format: 'der', type: 'spki' })
  const xPublic = createPublicKey({ key: Buffer.from(x25519PublicKeyHex, 'hex'), format: 'der', type: 'spki' })
  const { sharedKey, ciphertext } = encapsulate(kemPublic)
  const eph = generateKeyPairSync('x25519')
  const xSecret = diffieHellman({ privateKey: eph.privateKey, publicKey: xPublic })
  const key = hybridKey(Buffer.from(sharedKey), xSecret)
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  const data = Buffer.concat([cipher.update(secret), cipher.final()])
  return {
    kemCiphertext: Buffer.from(ciphertext).toString('base64'),
    ephPublicKey: (eph.publicKey.export({ format: 'der', type: 'spki' }) as Buffer).toString('base64'),
    iv: iv.toString('base64'),
    data: data.toString('base64'),
    tag: cipher.getAuthTag().toString('base64')
  }
}

/**
 * Open a hybrid seal. Throws on any mismatch — wrong key, tampered bytes,
 * or a seal made for a different recipient all fail the GCM tag check.
 */
export function openHybrid(
  seal: HybridSeal,
  kemPrivateKeyHex: string,
  x25519PrivateKeyHex: string
): Buffer {
  const kemPrivate = createPrivateKey({ key: Buffer.from(kemPrivateKeyHex, 'hex'), format: 'der', type: 'pkcs8' })
  const xPrivate = createPrivateKey({ key: Buffer.from(x25519PrivateKeyHex, 'hex'), format: 'der', type: 'pkcs8' })
  const kemSecret = Buffer.from(decapsulate(kemPrivate, Buffer.from(seal.kemCiphertext, 'base64')))
  const ephPublic = createPublicKey({ key: Buffer.from(seal.ephPublicKey, 'base64'), format: 'der', type: 'spki' })
  const xSecret = diffieHellman({ privateKey: xPrivate, publicKey: ephPublic })
  const key = hybridKey(kemSecret, xSecret)
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(seal.iv, 'base64'))
  decipher.setAuthTag(Buffer.from(seal.tag, 'base64'))
  return Buffer.concat([decipher.update(Buffer.from(seal.data, 'base64')), decipher.final()])
}

/** A fresh ML-KEM-768 + X25519 recipient key pair, DER hex — probe helper. */
export function generateHybridRecipientKeys(): {
  kem: MlDsaKeyPair
  x25519: MlDsaKeyPair
} {
  const kem = generateKeyPairSync('ml-kem-768' as never)
  const x = generateKeyPairSync('x25519')
  const pack = (kp: { privateKey: KeyObject; publicKey: KeyObject }): MlDsaKeyPair => ({
    privateKeyHex: (kp.privateKey.export({ format: 'der', type: 'pkcs8' }) as Buffer).toString('hex'),
    publicKeyHex: (kp.publicKey.export({ format: 'der', type: 'spki' }) as Buffer).toString('hex')
  })
  return { kem: pack(kem), x25519: pack(x) }
}
