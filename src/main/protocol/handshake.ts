/**
 * SelfImpulse protocol layer — post-quantum hybrid authenticated handshake.
 *
 * A three-flight key exchange in the Noise-XX spirit, built on this app's
 * primitives: the hybrid ML-KEM-768 + X25519 key wrapping from
 * `security/postQuantum`, ML-DSA-65 (FIPS 204) signatures, Ed25519 signatures
 * from the platform, HKDF-SHA-256 from ciphercore, and XChaCha-style AEAD
 * framing in the session layer above.
 *
 * ## Why hybrid
 *
 * The adversary worth designing against is a store-now-decrypt-later
 * quantum-capable network attacker. Every key agreement therefore mixes
 * ML-KEM-768 with X25519 (break either algorithm and the exchange still
 * holds), and every identity signature is dual: Ed25519 AND ML-DSA-65. Both
 * halves must verify.
 *
 * ## Shape of the exchange
 *
 * Three KEM-style secrets feed the session master, one per encapsulation:
 *
 * - `ss0` — initiator-selected secret sealed to the responder's STATIC hybrid
 *   identity key. The same sealed blob carries the initiator's identity
 *   introduction, so long-term identities never appear in cleartext.
 * - `ss1` — responder-selected secret sealed to the initiator's EPHEMERAL
 *   hybrid key; carries the responder identity introduction.
 * - `ss2` — initiator-selected secret sealed to the responder's EPHEMERAL
 *   hybrid key.
 *
 * A transcript hash (SHA-256 over every flight byte in order) is signed at
 * each authentication point with a domain-separated message, so reordering,
 * substituting or replaying a flight breaks verification. Signatures are
 * verified BEFORE any session key is derived: an unauthenticated peer can
 * never cause key material to exist.
 *
 * ## Flights
 *
 * ```
 * F1  I -> R : [ver][mode][nonce1:16][lp16 eI.kem][lp16 eI.x25519][lp16 sealed(ss0 || I.identity)]
 * F2  R -> I : [ver][mode][nonce2:16][lp16 sealed(ss1 || R.identity)]
 *              [lp16 eR.kem][lp16 eR.x25519][lp16 sigR(transcript)]
 * F3  I -> R : [ver][mode][lp16 sealed(ss2)][lp16 sigI(transcript)]
 * ```
 *
 * ## Rules enforced here
 *
 * - The responder rejects replayed initiation nonces through a bounded
 *   {@link NonceCache}; share one cache across responder instances for the
 *   check to span connections (a process-wide cache is the default).
 * - The initiator pins the responder identity: the decrypted introduction
 *   must byte-match the pinned identity.
 * - The responder may pin the initiator by fingerprint (trust-on-first-use
 *   otherwise).
 * - State-machine violations raise `HANDSHAKE_FAILED`; replays raise
 *   `CIPHERCORE_AUTH`.
 *
 * ## Key schedule
 *
 * ```
 * master = HKDF-SHA256(ikm = ss0 || ss1 || ss2,
 *                      salt = transcript digest,
 *                      info = "selfimpulse/protocol/handshake/master/v1",
 *                      length = 128)
 * [0:32)   initiator send key     [32:64)  responder send key
 * [64:88)  initiator nonce base   [88:112) responder nonce base
 * [112:128) session id
 * ```
 *
 * The mirror rule holds by construction: initiator send key equals responder
 * receive key (and the reverse), asserted by tests.
 *
 * The clock (`now`) and the nonce source (`random`) are injectable; key
 * generation and KEM encapsulation always draw from the platform CSPRNG.
 */

import {
  createPrivateKey,
  generateKeyPairSync,
  randomBytes,
  sign as edSign,
  verify as edVerify,
  type KeyObject
} from 'node:crypto'
import { SelfImpulseError } from '@shared/sovereign'
import {
  concat,
  constantTimeEqual,
  ed25519PublicFromRaw,
  fromHex,
  hkdfSha256,
  toHex,
  utf8,
  zeroize
} from '../ciphercore'
import {
  generateHybridRecipientKeys,
  generateMlDsa65KeyPair,
  mlDsa65Sign,
  mlDsa65Verify,
  openHybrid,
  sealHybrid,
  type HybridSeal
} from '../security/postQuantum'
import { domainDigest, sha256 } from './hash'
import { NonceCache } from './replay'
import { WireReader, lp16, readU32be, u8, u16be } from './wire'

/** Handshake wire version. */
export const HANDSHAKE_VERSION = 1

/** Full (identity-based) handshake mode byte. */
export const HANDSHAKE_MODE_FULL = 0

/** Length of per-flight random nonces. */
export const FLIGHT_NONCE_LEN = 16

/** Length of one session AEAD key. */
export const SESSION_KEY_LEN = 32

/** Length of a session nonce base (XChaCha20-Poly1305 nonce width). */
export const SESSION_NONCE_BASE_LEN = 24

/** Length of the session identifier. */
export const SESSION_ID_LEN = 16

/** Length of the HKDF master output. */
export const SESSION_MASTER_LEN = 128

/** Default session lifetime. */
export const DEFAULT_SESSION_TTL_MS = 3_600_000

/** Upper bound for any encoded identity field on the wire. */
export const MAX_IDENTITY_FIELD_BYTES = 8192

/** Injectable clock (milliseconds). */
export type Clock = () => number

/** Injectable nonce source. Key material always uses the platform CSPRNG. */
export type RandomSource = (length: number) => Uint8Array

/**
 * Process-wide initiation-nonce cache. Sharing it across responder instances
 * is what makes replay detection meaningful across connections; hosts that
 * want strict isolation between profiles can inject their own cache.
 */
const sharedInitiationNonceCache = new NonceCache(4096)

// ---------------------------------------------------------------------------
// Identities
// ---------------------------------------------------------------------------

/**
 * Public half of a protocol identity: a dual signing key (Ed25519 +
 * ML-DSA-65) and a static hybrid key-agreement key (ML-KEM-768 + X25519).
 */
export interface IdentityPublic {
  /** Raw 32-byte Ed25519 public key. */
  readonly ed25519PublicKey: Uint8Array
  /** ML-DSA-65 public key (DER hex, or the runtime's `jwk:` fallback form). */
  readonly mlDsaPublicKeyHex: string
  /** ML-KEM-768 public key (SPKI DER hex). */
  readonly kemPublicKeyHex: string
  /** X25519 public key (SPKI DER hex). */
  readonly x25519PublicKeyHex: string
}

/** Secret halves of an identity. Never leaves the owning process. */
export interface IdentitySecrets {
  readonly public: IdentityPublic
  /** PKCS#8 PEM of the Ed25519 signing key. */
  readonly ed25519PrivateKeyPem: string
  /** ML-DSA-65 private key (DER hex or `jwk:` fallback). */
  readonly mlDsaPrivateKeyHex: string
  /** ML-KEM-768 private key (PKCS#8 DER hex). */
  readonly kemPrivateKeyHex: string
  /** X25519 private key (PKCS#8 DER hex). */
  readonly x25519PrivateKeyHex: string
}

function rawPublicKeyBytes(publicKey: KeyObject): Uint8Array {
  const jwk = publicKey.export({ format: 'jwk' }) as { x?: string }
  if (typeof jwk.x !== 'string') {
    throw new SelfImpulseError('CIPHERCORE_STATE', 'identity: public key has no JWK x coordinate')
  }
  return new Uint8Array(Buffer.from(jwk.x, 'base64url'))
}

/** Generate a fresh full identity (dual signing key + static hybrid KEM key). */
export function generateIdentity(): IdentitySecrets {
  const ed = generateKeyPairSync('ed25519')
  const signing = generateMlDsa65KeyPair()
  const agreement = generateHybridRecipientKeys()
  return {
    public: {
      ed25519PublicKey: rawPublicKeyBytes(ed.publicKey),
      mlDsaPublicKeyHex: signing.publicKeyHex,
      kemPublicKeyHex: agreement.kem.publicKeyHex,
      x25519PublicKeyHex: agreement.x25519.publicKeyHex
    },
    ed25519PrivateKeyPem: ed.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    mlDsaPrivateKeyHex: signing.privateKeyHex,
    kemPrivateKeyHex: agreement.kem.privateKeyHex,
    x25519PrivateKeyHex: agreement.x25519.privateKeyHex
  }
}

/** Project an identity to its public half. */
export function publicIdentity(identity: IdentitySecrets): IdentityPublic {
  return identity.public
}

const IDENTITY_FORMAT = 1

/**
 * Canonical wire bytes of a public identity:
 * `[format:1][lp16 ed25519][lp16 ml-dsa][lp16 ml-kem][lp16 x25519]`.
 * This is the transcript and fingerprint basis.
 */
export function identityBytes(identity: IdentityPublic): Uint8Array {
  if (!(identity.ed25519PublicKey instanceof Uint8Array) || identity.ed25519PublicKey.length !== 32) {
    throw new SelfImpulseError('INVALID_INPUT', 'identity: Ed25519 public key must be 32 bytes')
  }
  if (typeof identity.mlDsaPublicKeyHex !== 'string' || identity.mlDsaPublicKeyHex.length === 0) {
    throw new SelfImpulseError('INVALID_INPUT', 'identity: ML-DSA public key required')
  }
  return concat(
    u8(IDENTITY_FORMAT),
    lp16(identity.ed25519PublicKey),
    lp16(utf8(identity.mlDsaPublicKeyHex)),
    lp16(fromHex(identity.kemPublicKeyHex)),
    lp16(fromHex(identity.x25519PublicKeyHex))
  )
}

/** Parse canonical identity bytes, refusing truncation and trailing garbage. */
export function parseIdentity(bytes: Uint8Array, stage = 'identity'): IdentityPublic {
  const reader = new WireReader(bytes, stage)
  try {
    const format = reader.u8('format')
    if (format !== IDENTITY_FORMAT) {
      throw new SelfImpulseError('HANDSHAKE_FAILED', 'unknown identity format', {
        details: { stage, format, supported: IDENTITY_FORMAT }
      })
    }
    const ed25519PublicKey = reader.bytes(reader.u16('ed25519 length'), 'ed25519 key')
    if (ed25519PublicKey.length !== 32) {
      throw new SelfImpulseError('HANDSHAKE_FAILED', 'identity Ed25519 key length mismatch', { details: { stage } })
    }
    const mlDsaPublicKeyHex = new TextDecoder().decode(reader.bytes(reader.u16('ml-dsa length'), 'ml-dsa key'))
    if (mlDsaPublicKeyHex.length === 0 || mlDsaPublicKeyHex.length > MAX_IDENTITY_FIELD_BYTES) {
      throw new SelfImpulseError('HANDSHAKE_FAILED', 'identity ML-DSA key out of bounds', { details: { stage } })
    }
    const kemBytes = reader.bytes(reader.u16('ml-kem length'), 'ml-kem key')
    const xBytes = reader.bytes(reader.u16('x25519 length'), 'x25519 key')
    if (kemBytes.length === 0 || xBytes.length === 0) {
      throw new SelfImpulseError('HANDSHAKE_FAILED', 'identity agreement keys must be non-empty', {
        details: { stage }
      })
    }
    reader.expectEnd('identity')
    return {
      ed25519PublicKey: ed25519PublicKey.slice(),
      mlDsaPublicKeyHex,
      kemPublicKeyHex: toHex(kemBytes),
      x25519PublicKeyHex: toHex(xBytes)
    }
  } catch (cause) {
    if (cause instanceof SelfImpulseError && cause.code === 'HANDSHAKE_FAILED') throw cause
    throw new SelfImpulseError('HANDSHAKE_FAILED', 'identity introduction rejected', { details: { stage }, cause })
  }
}

/** Stable fingerprint (SHA-256 hex) of a public identity. */
export function identityFingerprint(identity: IdentityPublic): string {
  return toHex(domainDigest('selfimpulse/protocol/identity-fingerprint/v1', identityBytes(identity)))
}

function compareByteStrings(a: Uint8Array, b: Uint8Array): number {
  const shared = Math.min(a.length, b.length)
  for (let i = 0; i < shared; i++) {
    if (a[i] !== b[i]) return a[i]! - b[i]!
  }
  return a.length - b.length
}

/**
 * Human-verifiable safety number shared by both endpoints: 12 groups of five
 * digits derived from both canonical identities in sorted order (so each side
 * computes the same string). Intended for out-of-band comparison.
 */
export function safetyNumber(a: IdentityPublic, b: IdentityPublic): string {
  const aBytes = identityBytes(a)
  const bBytes = identityBytes(b)
  const ordered = compareByteStrings(aBytes, bBytes) <= 0 ? concat(aBytes, bBytes) : concat(bBytes, aBytes)
  const seed = domainDigest('selfimpulse/protocol/safety-number/v1', ordered)
  const groups: string[] = []
  for (let i = 0; i < 12; i++) {
    const block = sha256(seed, u8(i))
    groups.push(String(readU32be(block, 0) % 100_000).padStart(5, '0'))
  }
  return groups.join(' ')
}

// ---------------------------------------------------------------------------
// Dual signatures
// ---------------------------------------------------------------------------

/**
 * Dual signature over a transcript message:
 * `[u16 edLen][Ed25519 sig][ML-DSA sig]`. Both halves cover the same message.
 */
export function signTranscript(identity: IdentitySecrets, message: Uint8Array): Uint8Array {
  const ed25519Signature = new Uint8Array(
    edSign(null, message, createPrivateKey(identity.ed25519PrivateKeyPem))
  )
  const mlDsaSignature = fromHex(mlDsa65Sign(identity.mlDsaPrivateKeyHex, toHex(message)))
  return concat(u16be(ed25519Signature.length), ed25519Signature, mlDsaSignature)
}

/**
 * Verify a dual signature: both the Ed25519 and the ML-DSA-65 half must pass.
 * Never throws — malformed input is simply "not verified".
 */
export function verifyTranscriptSignature(
  identity: IdentityPublic,
  message: Uint8Array,
  signature: Uint8Array
): boolean {
  try {
    const reader = new WireReader(signature, 'flight-signature')
    const edLength = reader.u16('ed25519 length')
    const ed25519Signature = reader.bytes(edLength, 'ed25519 signature')
    const mlDsaSignature = reader.takeRest()
    if (edLength !== 64 || mlDsaSignature.length === 0) return false
    const edOk = edVerify(null, message, ed25519PublicFromRaw(identity.ed25519PublicKey), ed25519Signature)
    const pqOk = mlDsa65Verify(identity.mlDsaPublicKeyHex, toHex(message), toHex(mlDsaSignature))
    return edOk && pqOk
  } catch {
    return false
  }
}

// ---------------------------------------------------------------------------
// Transcript and key schedule
// ---------------------------------------------------------------------------

/** Incremental transcript: every flight byte, in order, hashed with SHA-256. */
class Transcript {
  readonly #chunks: Uint8Array[] = []

  update(chunk: Uint8Array): this {
    this.#chunks.push(chunk.slice())
    return this
  }

  digest(): Uint8Array {
    return sha256(...this.#chunks)
  }
}

/** Domain-separated message covered by flight signatures. */
function flightSignatureMessage(flight: 1 | 2 | 3, transcriptDigest: Uint8Array): Uint8Array {
  return domainDigest('selfimpulse/protocol/handshake/flight-signature/v1', u8(flight), transcriptDigest)
}

/**
 * Full-mode master secret: HKDF-SHA-256 over the three KEM secrets, salted
 * with the transcript digest. Exported so tests can cross-validate the exact
 * computation.
 */
export function deriveSessionMaster(secrets: ReadonlyArray<Uint8Array>, transcriptDigest: Uint8Array): Uint8Array {
  if (secrets.length !== 3) {
    throw new SelfImpulseError('INVALID_INPUT', 'deriveSessionMaster: exactly three KEM secrets are required')
  }
  for (const secret of secrets) {
    if (!(secret instanceof Uint8Array) || secret.length !== SESSION_KEY_LEN) {
      throw new SelfImpulseError('INVALID_INPUT', 'deriveSessionMaster: every secret must be 32 bytes')
    }
  }
  return hkdfSha256(
    concat(...secrets),
    transcriptDigest,
    utf8('selfimpulse/protocol/handshake/master/v1'),
    SESSION_MASTER_LEN
  )
}

/** Everything the session layer needs to run after a completed handshake. */
export interface SessionMaterial {
  readonly sessionId: Uint8Array
  /** AEAD key for OUR send direction (the peer's receive key). */
  readonly sendKey: Uint8Array
  /** AEAD key for OUR receive direction (the peer's send key). */
  readonly recvKey: Uint8Array
  /** Nonce base for OUR send direction. */
  readonly sendNonceBase: Uint8Array
  /** Nonce base for OUR receive direction. */
  readonly recvNonceBase: Uint8Array
  /** Fingerprint of the authenticated peer identity. */
  readonly peerFingerprint: string
  /** Out-of-band verifiable safety number shared by both endpoints. */
  readonly safetyNumber: string
  /** Absolute expiry on the injected clock. */
  readonly expiresAt: number
  readonly isInitiator: boolean
}

function buildSessionMaterial(
  master: Uint8Array,
  isInitiator: boolean,
  peerFingerprint: string,
  safety: string,
  expiresAt: number
): SessionMaterial {
  if (master.length !== SESSION_MASTER_LEN) {
    throw new SelfImpulseError('INVALID_INPUT', 'handshake master output must be 128 bytes', {
      details: { length: master.length }
    })
  }
  const initiatorSendKey = master.subarray(0, 32)
  const responderSendKey = master.subarray(32, 64)
  const initiatorNonceBase = master.subarray(64, 88)
  const responderNonceBase = master.subarray(88, 112)
  const sessionId = master.subarray(112, 128)
  return {
    sessionId: sessionId.slice(),
    sendKey: (isInitiator ? initiatorSendKey : responderSendKey).slice(),
    recvKey: (isInitiator ? responderSendKey : initiatorSendKey).slice(),
    sendNonceBase: (isInitiator ? initiatorNonceBase : responderNonceBase).slice(),
    recvNonceBase: (isInitiator ? responderNonceBase : initiatorNonceBase).slice(),
    peerFingerprint,
    safetyNumber: safety,
    expiresAt,
    isInitiator
  }
}

// ---------------------------------------------------------------------------
// Wire helpers
// ---------------------------------------------------------------------------

function drawRandom(source: RandomSource | undefined, length: number): Uint8Array {
  const out = source === undefined ? new Uint8Array(randomBytes(length)) : source(length)
  if (!(out instanceof Uint8Array) || out.length !== length) {
    throw new SelfImpulseError('INVALID_INPUT', 'random source returned the wrong number of bytes', {
      details: { requested: length, got: out instanceof Uint8Array ? out.length : typeof out }
    })
  }
  return out
}

function freshSecret(): Uint8Array {
  return new Uint8Array(randomBytes(SESSION_KEY_LEN))
}

/** Space-efficient wire encoding of the runtime's hybrid seal object. */
function encodeHybridSeal(seal: HybridSeal): Uint8Array {
  const kemCiphertext = Buffer.from(seal.kemCiphertext, 'base64')
  const ephemeralPublic = Buffer.from(seal.ephPublicKey, 'base64')
  const iv = Buffer.from(seal.iv, 'base64')
  const data = Buffer.from(seal.data, 'base64')
  const tag = Buffer.from(seal.tag, 'base64')
  if (kemCiphertext.length === 0 || ephemeralPublic.length === 0 || iv.length !== 12 || tag.length !== 16) {
    throw new SelfImpulseError('HANDSHAKE_FAILED', 'hybrid seal is malformed')
  }
  return concat(lp16(kemCiphertext), lp16(ephemeralPublic), iv, lp16(data), tag)
}

function decodeHybridSeal(bytes: Uint8Array, stage: string): HybridSeal {
  const reader = new WireReader(bytes, stage)
  const kemCiphertext = reader.bytes(reader.u16('kem ciphertext length'), 'kem ciphertext')
  const ephemeralPublic = reader.bytes(reader.u16('ephemeral key length'), 'ephemeral key')
  const iv = reader.bytes(12, 'iv')
  const data = reader.bytes(reader.u16('data length'), 'data')
  const tag = reader.bytes(16, 'tag')
  reader.expectEnd('hybrid seal')
  if (kemCiphertext.length === 0 || ephemeralPublic.length === 0) {
    throw new SelfImpulseError('HANDSHAKE_FAILED', 'hybrid seal is missing key material', { details: { stage } })
  }
  return {
    kemCiphertext: Buffer.from(kemCiphertext).toString('base64'),
    ephPublicKey: Buffer.from(ephemeralPublic).toString('base64'),
    iv: Buffer.from(iv).toString('base64'),
    data: Buffer.from(data).toString('base64'),
    tag: Buffer.from(tag).toString('base64')
  }
}

function readFlightHeader(reader: WireReader, stage: string): void {
  const version = reader.u8('version')
  if (version !== HANDSHAKE_VERSION) {
    throw new SelfImpulseError('HANDSHAKE_FAILED', 'unsupported handshake version', {
      details: { stage, version, supported: HANDSHAKE_VERSION }
    })
  }
  const mode = reader.u8('mode')
  if (mode !== HANDSHAKE_MODE_FULL) {
    throw new SelfImpulseError('HANDSHAKE_FAILED', 'unsupported handshake mode', { details: { stage, mode } })
  }
}

function normalizeFlightError(cause: unknown, stage: string): SelfImpulseError {
  if (cause instanceof SelfImpulseError) {
    if (cause.code === 'HANDSHAKE_FAILED' || cause.code === 'CIPHERCORE_AUTH') return cause
    return new SelfImpulseError('HANDSHAKE_FAILED', `handshake ${stage} rejected`, { details: { stage }, cause })
  }
  return new SelfImpulseError('HANDSHAKE_FAILED', `handshake ${stage} rejected`, { details: { stage }, cause })
}

function expiryFor(now: Clock | undefined, ttlMs: number | undefined): number {
  const ttl = ttlMs ?? DEFAULT_SESSION_TTL_MS
  if (!Number.isSafeInteger(ttl) || ttl <= 0) {
    throw new SelfImpulseError('INVALID_INPUT', 'session TTL must be a positive integer', { details: { ttl } })
  }
  return (now ?? Date.now)() + ttl
}

// ---------------------------------------------------------------------------
// Initiator
// ---------------------------------------------------------------------------

export interface InitiatorConfig {
  /** Our full identity. */
  readonly identity: IdentitySecrets
  /** Pinned responder identity. */
  readonly peerIdentity: IdentityPublic
  /** Session lifetime in ms. Default {@link DEFAULT_SESSION_TTL_MS}. */
  readonly sessionTtlMs?: number
  /** Injectable clock. Default `Date.now`. */
  readonly now?: Clock
  /** Injectable nonce source. Default the platform CSPRNG. */
  readonly random?: RandomSource
}

/** Initiator side of the three-flight handshake. One instance, one handshake. */
export class HandshakeInitiator {
  readonly #cfg: InitiatorConfig
  readonly #transcript = new Transcript()
  #phase: 'idle' | 'awaiting-reply' | 'complete' = 'idle'
  #ephemeral: ReturnType<typeof generateHybridRecipientKeys> | null = null
  #ss0: Uint8Array | null = null

  constructor(cfg: InitiatorConfig) {
    if (cfg?.identity === undefined || cfg.peerIdentity === undefined) {
      throw new SelfImpulseError('INVALID_INPUT', 'HandshakeInitiator: identity and peerIdentity are required')
    }
    this.#cfg = cfg
  }

  /** Build the first flight. Calling it twice is a state error. */
  start(): Uint8Array {
    this.#assertPhase('idle', 'start')
    const ephemeral = generateHybridRecipientKeys()
    const nonce1 = drawRandom(this.#cfg.random, FLIGHT_NONCE_LEN)
    const ss0 = freshSecret()
    const introduction = concat(ss0, identityBytes(publicIdentity(this.#cfg.identity)))
    const sealed = sealHybrid(
      Buffer.from(introduction),
      this.#cfg.peerIdentity.kemPublicKeyHex,
      this.#cfg.peerIdentity.x25519PublicKeyHex
    )
    const flight = concat(
      u8(HANDSHAKE_VERSION),
      u8(HANDSHAKE_MODE_FULL),
      nonce1,
      lp16(fromHex(ephemeral.kem.publicKeyHex)),
      lp16(fromHex(ephemeral.x25519.publicKeyHex)),
      lp16(encodeHybridSeal(sealed))
    )
    this.#ephemeral = ephemeral
    this.#ss0 = ss0
    this.#transcript.update(flight)
    this.#phase = 'awaiting-reply'
    return flight
  }

  /**
   * Consume the second flight, verify the responder's dual signature BEFORE
   * deriving anything, build the third flight and derive the session.
   */
  finish(flight2: Uint8Array): { flight3: Uint8Array; session: SessionMaterial } {
    this.#assertPhase('awaiting-reply', 'finish')
    const ephemeral = this.#ephemeral!
    const ss0 = this.#ss0!

    let parsed: ParsedReply
    try {
      parsed = parseReply(flight2)
    } catch (cause) {
      throw normalizeFlightError(cause, 'reply')
    }

    let ss1: Uint8Array
    let responderIdentity: IdentityPublic
    try {
      const opened = openHybrid(parsed.seal, ephemeral.kem.privateKeyHex, ephemeral.x25519.privateKeyHex)
      if (opened.length <= SESSION_KEY_LEN) {
        throw new SelfImpulseError('HANDSHAKE_FAILED', 'responder introduction is too short')
      }
      ss1 = new Uint8Array(opened.subarray(0, SESSION_KEY_LEN))
      responderIdentity = parseIdentity(opened.subarray(SESSION_KEY_LEN), 'reply-introduction')
    } catch (cause) {
      throw normalizeFlightError(cause, 'reply')
    }

    // Identity pinning: the introduction must be EXACTLY the pinned peer, so
    // unknown-key-share and identity-substitution attacks die here.
    if (!constantTimeEqual(identityBytes(responderIdentity), identityBytes(this.#cfg.peerIdentity))) {
      throw new SelfImpulseError('HANDSHAKE_FAILED', 'responder identity does not match the pinned peer identity', {
        details: { stage: 'identity-pin' }
      })
    }

    this.#transcript.update(parsed.core)
    if (
      !verifyTranscriptSignature(
        responderIdentity,
        flightSignatureMessage(2, this.#transcript.digest()),
        parsed.signature
      )
    ) {
      throw new SelfImpulseError('HANDSHAKE_FAILED', 'handshake reply signature verification failed', {
        details: { stage: 'reply-signature' }
      })
    }

    // Authenticated from here on: contribute the last secret and finish.
    const ss2 = freshSecret()
    const sealed2 = sealHybrid(
      Buffer.from(ss2),
      toHex(parsed.ephemeralKemPublic),
      toHex(parsed.ephemeralX25519Public)
    )
    const flight3Core = concat(u8(HANDSHAKE_VERSION), u8(HANDSHAKE_MODE_FULL), lp16(encodeHybridSeal(sealed2)))
    this.#transcript.update(flight3Core)
    const finalDigest = this.#transcript.digest()
    const signature = signTranscript(this.#cfg.identity, flightSignatureMessage(3, finalDigest))
    const master = deriveSessionMaster([ss0, ss1, ss2], finalDigest)
    const session = buildSessionMaterial(
      master,
      true,
      identityFingerprint(responderIdentity),
      safetyNumber(publicIdentity(this.#cfg.identity), responderIdentity),
      expiryFor(this.#cfg.now, this.#cfg.sessionTtlMs)
    )
    zeroize(ss0, ss1, ss2, master)
    this.#ss0 = null
    this.#ephemeral = null
    this.#phase = 'complete'
    return { flight3: concat(flight3Core, lp16(signature)), session }
  }

  #assertPhase(expected: 'idle' | 'awaiting-reply', action: string): void {
    if (this.#phase !== expected) {
      throw new SelfImpulseError('HANDSHAKE_FAILED', 'invalid handshake state transition', {
        details: { action, phase: this.#phase }
      })
    }
  }
}

interface ParsedReply {
  readonly seal: HybridSeal
  readonly ephemeralKemPublic: Uint8Array
  readonly ephemeralX25519Public: Uint8Array
  readonly signature: Uint8Array
  /** Exact bytes covered by the transcript (everything before the signature). */
  readonly core: Uint8Array
}

function parseReply(bytes: Uint8Array): ParsedReply {
  const reader = new WireReader(bytes, 'handshake-reply')
  readFlightHeader(reader, 'reply')
  reader.bytes(FLIGHT_NONCE_LEN, 'nonce')
  const seal = decodeHybridSeal(reader.bytes(reader.u16('seal length'), 'sealed introduction'), 'reply-seal')
  const ephemeralKemPublic = reader.bytes(reader.u16('kem length'), 'ephemeral kem key')
  const ephemeralX25519Public = reader.bytes(reader.u16('x25519 length'), 'ephemeral x25519 key')
  const coreEnd = reader.position
  const signature = reader.bytes(reader.u16('signature length'), 'signature')
  reader.expectEnd('handshake reply')
  if (ephemeralKemPublic.length === 0 || ephemeralX25519Public.length === 0) {
    throw new SelfImpulseError('HANDSHAKE_FAILED', 'reply is missing the responder ephemeral keys')
  }
  return {
    seal,
    ephemeralKemPublic: ephemeralKemPublic.slice(),
    ephemeralX25519Public: ephemeralX25519Public.slice(),
    signature: signature.slice(),
    core: bytes.subarray(0, coreEnd).slice()
  }
}

// ---------------------------------------------------------------------------
// Responder
// ---------------------------------------------------------------------------

export interface ResponderConfig {
  /** Our full identity (its static KEM secret opens the initiation). */
  readonly identity: IdentitySecrets
  /** Optional pin: required fingerprint of the initiator identity. */
  readonly expectedInitiatorFingerprint?: string
  /** Session lifetime in ms. Default {@link DEFAULT_SESSION_TTL_MS}. */
  readonly sessionTtlMs?: number
  /** Injectable clock. Default `Date.now`. */
  readonly now?: Clock
  /** Injectable nonce source. Default the platform CSPRNG. */
  readonly random?: RandomSource
  /** Replay cache for initiation nonces. Defaults to the shared process cache. */
  readonly nonceCache?: NonceCache
}

/** Responder side of the three-flight handshake. One instance, one handshake. */
export class HandshakeResponder {
  readonly #cfg: ResponderConfig
  readonly #transcript = new Transcript()
  #phase: 'idle' | 'awaiting-finish' | 'complete' = 'idle'
  #ss0: Uint8Array | null = null
  #ss1: Uint8Array | null = null
  #ephemeral: ReturnType<typeof generateHybridRecipientKeys> | null = null
  #initiatorIdentity: IdentityPublic | null = null

  constructor(cfg: ResponderConfig) {
    if (cfg?.identity === undefined) {
      throw new SelfImpulseError('INVALID_INPUT', 'HandshakeResponder: identity is required')
    }
    this.#cfg = cfg
  }

  /**
   * Consume the first flight and produce the second. A replayed initiation
   * nonce is rejected before the state machine is consulted: the replay is
   * the specific, security-relevant diagnosis.
   */
  respond(flight1: Uint8Array): Uint8Array {
    let peekNonce: Uint8Array
    try {
      const peek = new WireReader(flight1, 'handshake-init')
      readFlightHeader(peek, 'initiation')
      peekNonce = peek.bytes(FLIGHT_NONCE_LEN, 'nonce')
    } catch (cause) {
      throw normalizeFlightError(cause, 'initiation')
    }
    const cache = this.#cfg.nonceCache ?? sharedInitiationNonceCache
    if (!cache.record(peekNonce)) {
      throw new SelfImpulseError('CIPHERCORE_AUTH', 'handshake initiation nonce replayed', {
        details: { stage: 'initiation' }
      })
    }
    this.#assertPhase('idle', 'respond')

    let parsed: ParsedInitiation
    try {
      parsed = parseInitiation(flight1)
    } catch (cause) {
      throw normalizeFlightError(cause, 'initiation')
    }
    if (!constantTimeEqual(parsed.nonce1, peekNonce)) {
      throw new SelfImpulseError('HANDSHAKE_FAILED', 'initiation nonce shifted between parse passes')
    }

    let ss0: Uint8Array
    let initiatorIdentity: IdentityPublic
    try {
      const opened = openHybrid(parsed.seal, this.#cfg.identity.kemPrivateKeyHex, this.#cfg.identity.x25519PrivateKeyHex)
      if (opened.length <= SESSION_KEY_LEN) {
        throw new SelfImpulseError('HANDSHAKE_FAILED', 'initiator introduction is too short')
      }
      ss0 = new Uint8Array(opened.subarray(0, SESSION_KEY_LEN))
      initiatorIdentity = parseIdentity(opened.subarray(SESSION_KEY_LEN), 'initiation-introduction')
    } catch (cause) {
      throw normalizeFlightError(cause, 'initiation')
    }
    if (
      this.#cfg.expectedInitiatorFingerprint !== undefined &&
      identityFingerprint(initiatorIdentity) !== this.#cfg.expectedInitiatorFingerprint
    ) {
      throw new SelfImpulseError('HANDSHAKE_FAILED', 'initiator identity does not match the pinned fingerprint', {
        details: { stage: 'identity-pin' }
      })
    }

    this.#initiatorIdentity = initiatorIdentity
    this.#ss0 = ss0
    this.#transcript.update(flight1)

    // Encapsulate to the initiator's EPHEMERAL keys from flight 1, not its
    // static identity keys: only the live handshake peer can open this.
    const ephemeral = generateHybridRecipientKeys()
    const ss1 = freshSecret()
    const introduction = concat(ss1, identityBytes(publicIdentity(this.#cfg.identity)))
    const sealed = sealHybrid(
      Buffer.from(introduction),
      parsed.ephemeralKemPublicHex,
      parsed.ephemeralX25519PublicHex
    )

    const nonce2 = drawRandom(this.#cfg.random, FLIGHT_NONCE_LEN)
    const flight2Core = concat(
      u8(HANDSHAKE_VERSION),
      u8(HANDSHAKE_MODE_FULL),
      nonce2,
      lp16(encodeHybridSeal(sealed)),
      lp16(fromHex(ephemeral.kem.publicKeyHex)),
      lp16(fromHex(ephemeral.x25519.publicKeyHex))
    )
    this.#transcript.update(flight2Core)
    const signature = signTranscript(
      this.#cfg.identity,
      flightSignatureMessage(2, this.#transcript.digest())
    )
    this.#ss1 = ss1
    this.#ephemeral = ephemeral
    this.#phase = 'awaiting-finish'
    return concat(flight2Core, lp16(signature))
  }

  /** Consume the third flight; verify the initiator signature before deriving. */
  finish(flight3: Uint8Array): SessionMaterial {
    this.#assertPhase('awaiting-finish', 'finish')
    const ephemeral = this.#ephemeral!
    const ss0 = this.#ss0!
    const ss1 = this.#ss1!
    const initiatorIdentity = this.#initiatorIdentity!

    let parsed: ParsedFinish
    try {
      const reader = new WireReader(flight3, 'handshake-finish')
      readFlightHeader(reader, 'finish')
      const seal = decodeHybridSeal(reader.bytes(reader.u16('seal length'), 'sealed secret'), 'finish-seal')
      const coreEnd = reader.position
      const signature = reader.bytes(reader.u16('signature length'), 'signature')
      reader.expectEnd('handshake finish')
      parsed = { seal, signature: signature.slice(), core: flight3.subarray(0, coreEnd).slice() }
    } catch (cause) {
      throw normalizeFlightError(cause, 'finish')
    }

    let ss2: Uint8Array
    try {
      const opened = openHybrid(parsed.seal, ephemeral.kem.privateKeyHex, ephemeral.x25519.privateKeyHex)
      if (opened.length !== SESSION_KEY_LEN) {
        throw new SelfImpulseError('HANDSHAKE_FAILED', 'final KEM secret has the wrong length')
      }
      ss2 = new Uint8Array(opened)
    } catch (cause) {
      throw normalizeFlightError(cause, 'finish')
    }

    this.#transcript.update(parsed.core)
    const finalDigest = this.#transcript.digest()
    if (!verifyTranscriptSignature(initiatorIdentity, flightSignatureMessage(3, finalDigest), parsed.signature)) {
      throw new SelfImpulseError('HANDSHAKE_FAILED', 'handshake finish signature verification failed', {
        details: { stage: 'finish-signature' }
      })
    }

    const master = deriveSessionMaster([ss0, ss1, ss2], finalDigest)
    const material = buildSessionMaterial(
      master,
      false,
      identityFingerprint(initiatorIdentity),
      safetyNumber(initiatorIdentity, publicIdentity(this.#cfg.identity)),
      expiryFor(this.#cfg.now, this.#cfg.sessionTtlMs)
    )
    zeroize(ss0, ss1, ss2, master)
    this.#ss0 = null
    this.#ss1 = null
    this.#ephemeral = null
    this.#phase = 'complete'
    return material
  }

  #assertPhase(expected: 'idle' | 'awaiting-finish', action: string): void {
    if (this.#phase !== expected) {
      throw new SelfImpulseError('HANDSHAKE_FAILED', 'invalid handshake state transition', {
        details: { action, phase: this.#phase }
      })
    }
  }
}

interface ParsedInitiation {
  readonly nonce1: Uint8Array
  readonly ephemeralKemPublicHex: string
  readonly ephemeralX25519PublicHex: string
  readonly seal: HybridSeal
}

function parseInitiation(bytes: Uint8Array): ParsedInitiation {
  const reader = new WireReader(bytes, 'handshake-init')
  readFlightHeader(reader, 'initiation')
  const nonce1 = reader.bytes(FLIGHT_NONCE_LEN, 'nonce')
  const ephemeralKemPublic = reader.bytes(reader.u16('kem length'), 'ephemeral kem key')
  const ephemeralX25519Public = reader.bytes(reader.u16('x25519 length'), 'ephemeral x25519 key')
  const seal = decodeHybridSeal(reader.bytes(reader.u16('seal length'), 'sealed introduction'), 'initiation-seal')
  reader.expectEnd('handshake initiation')
  if (ephemeralKemPublic.length === 0 || ephemeralX25519Public.length === 0) {
    throw new SelfImpulseError('HANDSHAKE_FAILED', 'initiation is missing the initiator ephemeral keys')
  }
  return {
    nonce1: nonce1.slice(),
    ephemeralKemPublicHex: toHex(ephemeralKemPublic),
    ephemeralX25519PublicHex: toHex(ephemeralX25519Public),
    seal
  }
}

interface ParsedFinish {
  readonly seal: HybridSeal
  readonly signature: Uint8Array
  readonly core: Uint8Array
}
