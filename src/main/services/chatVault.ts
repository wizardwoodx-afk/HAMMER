/**
 * Conversation Vault — end-to-end encrypted conversations for the main process.
 *
 * The vault combines four mechanisms into one service:
 *
 * 1. **Prekey establishment.** Each party owns a long-term identity: an
 *    X25519 key-agreement pair plus an Ed25519 signing pair. To start a
 *    conversation the responder publishes a signed, single-use prekey bundle
 *    (identity keys, one-time prekey agreement key, one-time prekey ratchet
 *    key, id, creation time, signature). The initiator verifies the bundle's
 *    signature and freshness BEFORE any secret exists, mixes two Diffie-
 *    Hellman results (one against the long-term identity key, one against
 *    the one-time prekey) into a root key over a transcript hash, and signs
 *    the whole initial message. The responder verifies both signatures,
 *    consumes the prekey (single use: a replay is a typed error), derives
 *    the same root and proves it against the initiator's signed root binding
 *    before a session exists. Every failure is fail-closed and typed.
 *
 * 2. **Ratchet sealing.** A double-ratchet style session: a symmetric chain
 *    per direction (each message key destroyed after use) plus a DH step on
 *    every direction change (fresh ephemeral key pair, fresh root). Skipped
 *    message keys are cached in a bounded window so out-of-order delivery
 *    works; duplicates and beyond-window gaps are typed errors.
 *
 * 3. **Sealed transcript with a hash chain.** Messages are framed, AEAD-
 *    sealed (XChaCha20-Poly1305 through ciphercore) with the frame header,
 *    session id and counters as AAD. The sealed plaintext commits to the
 *    previous message's chain hash, so dropping, reordering or editing a
 *    stored record breaks verification. The transcript file is an append-only
 *    log of length+CRC framed records (the durable-journal framing idea); a
 *    torn tail is reported without losing earlier records. Conversation
 *    metadata lives in a sealed index under the vault key.
 *
 * 4. **Migration + verification.** A live session (ratchet snapshot,
 *    establishment secrets, chain head) can be sealed under a passphrase and
 *    restored on another device exactly where it left off. Establishment
 *    replay verification recomputes the root from stored artifacts, and the
 *    transcript chain verifier checks record linkage.
 *
 * Ports: the clock, randomness and storage are injected (system adapters are
 * provided). Key generation itself uses the platform CSPRNG.
 *
 * Nothing secret is ever returned unsealed: the transcript store holds
 * already-sealed conversation frames, the index is sealed under a key derived
 * from the vault key, and the migration export is sealed under a
 * passphrase-derived key.
 */

import * as nodeCrypto from 'node:crypto'
import { mkdir, open as fsOpen, readFile, readdir, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import { atomicWriteFile } from '../atomic'
import {
  concat,
  constantTimeEqual,
  fromB64Url,
  fromHex,
  fromUtf8,
  hkdfSha256,
  openAead as aeadOpen,
  parseSealedBox,
  ratchetStep,
  sealAead as aeadSeal,
  serializeSealedBox,
  toB64Url,
  toHex,
  utf8,
  zeroize
} from '../ciphercore'
import { defaultParamsFor, deriveWithParams, scryptDerive } from '../ciphercore/kdf'
import type { KdfParams } from '../ciphercore/kdf'

// ---------------------------------------------------------------------------
// Typed errors
// ---------------------------------------------------------------------------

/** Stable machine codes for every conversation-vault failure. */
export type ChatVaultErrorCode =
  | 'chatvault/locked'
  | 'chatvault/invalid-argument'
  | 'chatvault/handshake-failed'
  | 'chatvault/version-mismatch'
  | 'chatvault/replay'
  | 'chatvault/session-expired'
  | 'chatvault/bad-frame'
  | 'chatvault/chain-broken'
  | 'chatvault/record-corrupt'
  | 'chatvault/limit-exceeded'
  | 'chatvault/bad-passphrase'

/**
 * Every failure in this module is a `ChatVaultError` carrying a stable code
 * and JSON-safe details. Details never contain key material or plaintext.
 */
export class ChatVaultError extends Error {
  override readonly name: string = 'ChatVaultError'
  readonly code: ChatVaultErrorCode
  readonly details: Readonly<Record<string, unknown>>

  constructor(code: ChatVaultErrorCode, message: string, details: Record<string, unknown> = {}, cause?: unknown) {
    super(`${code}: ${message}`, cause === undefined ? undefined : { cause })
    this.code = code
    this.details = details
  }
}

/** True when `value` is a ChatVaultError (works across realms by code). */
export function isChatVaultError(value: unknown): value is ChatVaultError {
  return value instanceof ChatVaultError
}

// ---------------------------------------------------------------------------
// Ports: clock, randomness, storage
// ---------------------------------------------------------------------------

/** Wall-clock seam (tests drive time by hand). */
export interface ChatVaultClock {
  now(): number
}

/** CSPRNG seam; must return exactly `length` bytes. */
export interface ChatVaultRandom {
  bytes(length: number): Uint8Array
}

/** One environment of injected ports. */
export interface ChatVaultEnv {
  readonly clock: ChatVaultClock
  readonly random: ChatVaultRandom
}

/** Production adapters. */
export const systemChatVaultEnv: ChatVaultEnv = {
  clock: { now: () => Date.now() },
  random: { bytes: (length) => new Uint8Array(nodeCrypto.randomBytes(length)) }
}

/** Fills any omitted port with its system adapter. */
export function resolveChatVaultEnv(env?: Partial<ChatVaultEnv>): ChatVaultEnv {
  return { clock: env?.clock ?? systemChatVaultEnv.clock, random: env?.random ?? systemChatVaultEnv.random }
}

/**
 * Storage seam for the transcript vault. Paths are vault-relative and are
 * always produced by the vault itself. `write` must replace atomically;
 * `append` must be durable before it resolves.
 */
export interface ChatVaultStorage {
  read(path: string): Promise<Uint8Array | null>
  write(path: string, data: Uint8Array): Promise<void>
  append(path: string, data: Uint8Array): Promise<void>
  remove(path: string): Promise<void>
  list(dir: string): Promise<readonly string[]>
  mkdir(dir: string): Promise<void>
}

/** Node-backed storage adapter (profile files under the vault root). */
export function nodeChatVaultStorage(): ChatVaultStorage {
  return {
    async read(path) {
      try {
        return new Uint8Array(await readFile(path))
      } catch (cause) {
        if ((cause as NodeJS.ErrnoException).code === 'ENOENT') return null
        throw cause
      }
    },
    async write(path, data) {
      await atomicWriteFile(path, data)
    },
    async append(path, data) {
      await mkdir(dirname(path), { recursive: true })
      const handle = await fsOpen(path, 'a')
      try {
        await handle.writeFile(data)
        await handle.sync()
      } finally {
        await handle.close()
      }
    },
    async remove(path) {
      await rm(path, { force: true })
    },
    async list(dir) {
      try {
        return await readdir(dir)
      } catch (cause) {
        if ((cause as NodeJS.ErrnoException).code === 'ENOENT') return []
        throw cause
      }
    },
    async mkdir(dir) {
      await mkdir(dir, { recursive: true })
    }
  }
}

// ---------------------------------------------------------------------------
// Byte helpers (big-endian framing; ciphercore frames little-endian)
// ---------------------------------------------------------------------------

const X25519_KEY_BYTES = 32
const ED25519_PUBLIC_BYTES = 32
const SIGNATURE_MAX_BYTES = 64
const ROOT_BINDING_BYTES = 32
const HASH_BYTES = 32

function writeU16be(value: number): Uint8Array {
  if (!Number.isInteger(value) || value < 0 || value > 0xffff) {
    throw new ChatVaultError('chatvault/invalid-argument', 'u16 out of range', { value })
  }
  return Uint8Array.of((value >>> 8) & 0xff, value & 0xff)
}

function writeU32be(value: number): Uint8Array {
  if (!Number.isInteger(value) || value < 0 || value > 0xffff_ffff) {
    throw new ChatVaultError('chatvault/invalid-argument', 'u32 out of range', { value })
  }
  return Uint8Array.of((value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff)
}

function writeU64be(value: number): Uint8Array {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new ChatVaultError('chatvault/invalid-argument', 'u64 out of range', { value })
  }
  let rest = BigInt(value)
  const out = new Uint8Array(8)
  for (let i = 7; i >= 0; i--) {
    out[i] = Number(rest & 0xffn)
    rest >>= 8n
  }
  return out
}

function readU16be(buf: Uint8Array, offset: number): number {
  if (offset + 2 > buf.length) throw new ChatVaultError('chatvault/bad-frame', 'u16 read past end')
  return ((buf[offset]! << 8) | buf[offset + 1]!) & 0xffff
}

function readU32be(buf: Uint8Array, offset: number): number {
  if (offset + 4 > buf.length) throw new ChatVaultError('chatvault/bad-frame', 'u32 read past end')
  return ((buf[offset]! << 24) | (buf[offset + 1]! << 16) | (buf[offset + 2]! << 8) | buf[offset + 3]!) >>> 0
}

/** Domain-separated SHA-256 over length-committed parts. */
function domainHash(label: string, ...parts: readonly Uint8Array[]): Uint8Array {
  const hash = nodeCrypto.createHash('sha256').update(utf8(label))
  for (const part of parts) {
    hash.update(Uint8Array.of(0))
    hash.update(part)
  }
  return new Uint8Array(hash.digest())
}

/**
 * CRC32 (IEEE 802.3, reflected) - the record-framing checksum that lets a
 * torn or bit-flipped tail be detected without touching earlier records,
 * the same framing discipline the durable execution journal uses.
 */
const CRC32_TABLE: readonly number[] = (() => {
  const table = new Array<number>(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  return table
})()

export function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff
  for (let i = 0; i < bytes.length; i++) c = CRC32_TABLE[(c ^ bytes[i]!) & 0xff]! ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function b64u(bytes: Uint8Array): string {
  return toB64Url(bytes)
}

// ---------------------------------------------------------------------------
// Raw-key adapters over the platform crypto engine
// ---------------------------------------------------------------------------

interface AgreementKeyPair {
  readonly publicKey: Uint8Array
  readonly secretKey: Uint8Array
}

interface SigningKeyPair {
  readonly publicKey: Uint8Array
  readonly secretKey: Uint8Array
}

function agreementKeyPair(): AgreementKeyPair {
  const { publicKey, privateKey } = nodeCrypto.generateKeyPairSync('x25519')
  const pub = publicKey.export({ format: 'jwk' }) as { x?: string }
  const priv = privateKey.export({ format: 'jwk' }) as { d?: string }
  if (typeof pub.x !== 'string' || typeof priv.d !== 'string') {
    throw new ChatVaultError('chatvault/handshake-failed', 'platform refused to export an agreement key')
  }
  return { publicKey: fromB64Url(pub.x), secretKey: fromB64Url(priv.d) }
}

function signingKeyPair(): SigningKeyPair {
  const { publicKey, privateKey } = nodeCrypto.generateKeyPairSync('ed25519')
  const pub = publicKey.export({ format: 'jwk' }) as { x?: string }
  const priv = privateKey.export({ format: 'jwk' }) as { d?: string }
  if (typeof pub.x !== 'string' || typeof priv.d !== 'string') {
    throw new ChatVaultError('chatvault/handshake-failed', 'platform refused to export a signing key')
  }
  return { publicKey: fromB64Url(pub.x), secretKey: fromB64Url(priv.d) }
}

function agreementPublic(raw: Uint8Array): nodeCrypto.KeyObject {
  assertKeyLength(raw, 'agreement public key')
  return nodeCrypto.createPublicKey({
    key: { kty: 'OKP', crv: 'X25519', x: b64u(raw) },
    format: 'jwk'
  } as never)
}

function agreementPrivate(secret: Uint8Array, publicKey: Uint8Array): nodeCrypto.KeyObject {
  assertKeyLength(secret, 'agreement secret key')
  assertKeyLength(publicKey, 'agreement public key')
  return nodeCrypto.createPrivateKey({
    key: { kty: 'OKP', crv: 'X25519', d: b64u(secret), x: b64u(publicKey) },
    format: 'jwk'
  } as never)
}

/** X25519(secret, peerPublic) with the caller's public half supplied. */
function agree(secret: Uint8Array, publicKey: Uint8Array, peerPublic: Uint8Array): Uint8Array {
  return new Uint8Array(
    nodeCrypto.diffieHellman({ privateKey: agreementPrivate(secret, publicKey), publicKey: agreementPublic(peerPublic) })
  )
}

function signingPublic(raw: Uint8Array): nodeCrypto.KeyObject {
  assertKeyLength(raw, 'signing public key')
  return nodeCrypto.createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: b64u(raw) }, format: 'jwk' } as never)
}

function signingPrivate(secret: Uint8Array, publicKey: Uint8Array): nodeCrypto.KeyObject {
  assertKeyLength(secret, 'signing secret key')
  assertKeyLength(publicKey, 'signing public key')
  return nodeCrypto.createPrivateKey({
    key: { kty: 'OKP', crv: 'Ed25519', d: b64u(secret), x: b64u(publicKey) },
    format: 'jwk'
  } as never)
}

function signBytes(secret: Uint8Array, publicKey: Uint8Array, message: Uint8Array): Uint8Array {
  return new Uint8Array(nodeCrypto.sign(null, Buffer.from(message), signingPrivate(secret, publicKey)))
}

/** Signature verification never throws: malformed input is simply a "no". */
function verifyBytes(publicKey: Uint8Array, message: Uint8Array, signature: Uint8Array): boolean {
  try {
    return nodeCrypto.verify(null, Buffer.from(message), signingPublic(publicKey), Buffer.from(signature))
  } catch {
    return false
  }
}

function assertKeyLength(bytes: Uint8Array, what: string): void {
  if (!(bytes instanceof Uint8Array) || bytes.length !== 32) {
    throw new ChatVaultError('chatvault/invalid-argument', `${what} must be 32 bytes`, { actual: bytes?.length })
  }
}

/** RFC 4122 version-7 UUID from the injected clock and randomness. */
export function uuidV7(env: ChatVaultEnv): string {
  const out = new Uint8Array(16)
  let ts = BigInt(env.clock.now())
  for (let i = 5; i >= 0; i--) {
    out[i] = Number(ts & 0xffn)
    ts >>= 8n
  }
  out.set(env.random.bytes(10), 6)
  out[6] = (out[6]! & 0x0f) | 0x70
  out[8] = (out[8]! & 0x3f) | 0x80
  const hex = toHex(out)
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

// ---------------------------------------------------------------------------
// Identity
// ---------------------------------------------------------------------------

/** Public half of a conversation identity (freely distributable). */
export interface ChatIdentityPublic {
  readonly kemPublicKey: Uint8Array
  readonly sigPublicKey: Uint8Array
}

/** Secret half; never persisted unsealed (the host seals it via its key store). */
export interface ChatIdentitySecret {
  readonly kemSecretKey: Uint8Array
  readonly sigSecretKey: Uint8Array
}

/** A complete conversation identity. */
export interface ChatIdentity {
  readonly public: ChatIdentityPublic
  readonly secret: ChatIdentitySecret
}

/** Generates a fresh identity (agreement pair + signing pair). */
export function generateChatIdentity(): ChatIdentity {
  const kem = agreementKeyPair()
  const sig = signingKeyPair()
  return {
    public: { kemPublicKey: kem.publicKey, sigPublicKey: sig.publicKey },
    secret: { kemSecretKey: kem.secretKey, sigSecretKey: sig.secretKey }
  }
}

function assertIdentityPublic(p: ChatIdentityPublic): void {
  assertKeyLength(p?.kemPublicKey, 'identity agreement public key')
  assertKeyLength(p?.sigPublicKey, 'identity signing public key')
}

/**
 * Canonical identity bytes: `[version:1][kemLen:2][kem][sigLen:2][sig]`.
 * Frozen by construction - fingerprints and safety numbers depend on it.
 */
export function canonicalIdentityBytes(p: ChatIdentityPublic): Uint8Array {
  assertIdentityPublic(p)
  return concat(
    Uint8Array.of(1),
    writeU16be(p.kemPublicKey.length),
    p.kemPublicKey,
    writeU16be(p.sigPublicKey.length),
    p.sigPublicKey
  )
}

/** Stable printable fingerprint: four dotted groups of eight hex chars. */
export function identityFingerprint(p: ChatIdentityPublic): string {
  const hex = toHex(domainHash('chatvault/identity-fingerprint', canonicalIdentityBytes(p)))
  return [hex.slice(0, 8), hex.slice(8, 16), hex.slice(16, 24), hex.slice(24, 32)].join('.')
}

/**
 * Order-independent 30-digit safety number: both parties sort the two
 * canonical identity strings and derive the same digits. Compare it
 * out-of-band (read aloud / scan) to rule out a substituted key.
 */
export function identitySafetyNumber(a: ChatIdentityPublic, b: ChatIdentityPublic): string {
  const ab = concat(canonicalIdentityBytes(a), canonicalIdentityBytes(b))
  const ba = concat(canonicalIdentityBytes(b), canonicalIdentityBytes(a))
  const [first, second] = lexLess(ab, ba) ? [ab, ba] : [ba, ab]
  const digest = domainHash('chatvault/safety-number', first, second)
  let out = ''
  for (let group = 0; group < 6; group++) {
    const at = group * 4
    const word = ((digest[at]! << 24) | (digest[at + 1]! << 16) | (digest[at + 2]! << 8) | digest[at + 3]!) >>> 0
    out += String(word % 100000).padStart(5, '0')
  }
  return out
}

function lexLess(a: Uint8Array, b: Uint8Array): boolean {
  const n = Math.min(a.length, b.length)
  for (let i = 0; i < n; i++) {
    if (a[i] !== b[i]) return a[i]! < b[i]!
  }
  return a.length < b.length
}

// ---------------------------------------------------------------------------
// Prekey bundles
// ---------------------------------------------------------------------------

/** Prekey bundles older than this are rejected at initiation. */
export const PREKEY_BUNDLE_TTL_MS = 30 * 24 * 60 * 60 * 1000
/** Bundles dated further in the future than this are rejected (clock skew). */
export const MAX_CLOCK_SKEW_MS = 5 * 60 * 1000
/** Maximum unconsumed prekeys held by one store. */
export const MAX_PREKEYS = 128
/** Default skipped-key window handed to the ratchet. */
export const DEFAULT_RATCHET_WINDOW = 64
/** Establishment wire version. */
export const ESTABLISHMENT_VERSION = 1
/** Genesis chain head: the first message commits to this. */
export const CHAIN_GENESIS = ''

/** The signed part of a prekey bundle. */
export interface PrekeyBundleBody {
  readonly version: number
  readonly prekeyId: string
  readonly createdAt: number
  readonly identityKemPub: Uint8Array
  readonly identitySigPub: Uint8Array
  readonly prekeyKemPub: Uint8Array
  readonly prekeyDhPub: Uint8Array
}

/** A published, signed prekey bundle. */
export interface PrekeyBundle extends PrekeyBundleBody {
  readonly signature: Uint8Array
}

/** Domain-separated digest of the canonical bundle bytes (the receipt). */
export function prekeyBundleReceipt(canonical: Uint8Array): Uint8Array {
  return domainHash('chatvault/bundle-receipt', canonical)
}

/**
 * Canonical bundle bytes:
 * `[ver:1][idLen:2][id][createdAt:8][kemLen:2][kem][sigLen:2][sig]
 *  [prekeyKemLen:2][prekeyKem][prekeyDhLen:2][prekeyDh]`.
 */
export function canonicalPrekeyBundleBytes(b: PrekeyBundleBody): Uint8Array {
  const prekeyId = utf8(b.prekeyId)
  if (prekeyId.length === 0 || prekeyId.length > 0xffff) {
    throw new ChatVaultError('chatvault/invalid-argument', 'prekey id length out of range', { length: prekeyId.length })
  }
  return concat(
    Uint8Array.of(b.version & 0xff),
    writeU16be(prekeyId.length),
    prekeyId,
    writeU64be(b.createdAt),
    writeU16be(b.identityKemPub.length),
    b.identityKemPub,
    writeU16be(b.identitySigPub.length),
    b.identitySigPub,
    writeU16be(b.prekeyKemPub.length),
    b.prekeyKemPub,
    writeU16be(b.prekeyDhPub.length),
    b.prekeyDhPub
  )
}

/** Domain-separated hash of the canonical bundle bytes. */
export function prekeyBundleHash(b: PrekeyBundleBody): Uint8Array {
  return domainHash('chatvault/prekey-bundle', canonicalPrekeyBundleBytes(b))
}

/** Verifies a published bundle's identity signature. Never throws. */
export function verifyPrekeyBundle(b: PrekeyBundle): boolean {
  try {
    if (b.identityKemPub.length !== X25519_KEY_BYTES || b.prekeyKemPub.length !== X25519_KEY_BYTES) return false
    if (b.identitySigPub.length !== ED25519_PUBLIC_BYTES || b.prekeyDhPub.length !== X25519_KEY_BYTES) return false
    if (b.signature.length > SIGNATURE_MAX_BYTES) return false
    return verifyBytes(b.identitySigPub, prekeyBundleReceipt(canonicalPrekeyBundleBytes(b)), b.signature)
  } catch {
    return false
  }
}

/** JSON transport form (base64url byte fields). */
export function prekeyBundleToJson(b: PrekeyBundle): string {
  return JSON.stringify({
    version: b.version,
    prekeyId: b.prekeyId,
    createdAt: b.createdAt,
    identityKemPub: b64u(b.identityKemPub),
    identitySigPub: b64u(b.identitySigPub),
    prekeyKemPub: b64u(b.prekeyKemPub),
    prekeyDhPub: b64u(b.prekeyDhPub),
    signature: b64u(b.signature)
  })
}

/** Parses a transported bundle; malformed input is a typed handshake error. */
export function prekeyBundleFromJson(text: string): PrekeyBundle {
  const r = jsonObject(text, 'prekey bundle')
  return {
    version: jsonNumber(r, 'version', 'prekey bundle'),
    prekeyId: jsonString(r, 'prekeyId', 'prekey bundle'),
    createdAt: jsonNumber(r, 'createdAt', 'prekey bundle'),
    identityKemPub: jsonBytes(r, 'identityKemPub', 'prekey bundle'),
    identitySigPub: jsonBytes(r, 'identitySigPub', 'prekey bundle'),
    prekeyKemPub: jsonBytes(r, 'prekeyKemPub', 'prekey bundle'),
    prekeyDhPub: jsonBytes(r, 'prekeyDhPub', 'prekey bundle'),
    signature: jsonBytes(r, 'signature', 'prekey bundle')
  }
}

interface PrekeyRecord {
  readonly prekeyId: string
  readonly kem: AgreementKeyPair
  readonly dh: AgreementKeyPair
  readonly createdAt: number
  consumedAt: number | null
  bundle: PrekeyBundle | null
}

/**
 * One-time prekeys for inbound session requests.
 *
 * A prekey is tombstones the first time it is consumed; a second attempt is
 * `chatvault/replay`. Consumed secrets stay in memory (never reusable) so the
 * establishment can be replayed for audits; `dispose()` wipes everything.
 */
export class PrekeyStore {
  private readonly records = new Map<string, PrekeyRecord>()
  private readonly env: ChatVaultEnv
  private disposed = false

  constructor(env?: Partial<ChatVaultEnv>) {
    this.env = resolveChatVaultEnv(env)
  }

  /** Generates a fresh one-time prekey. */
  generatePrekey(): {
    prekeyId: string
    prekeyKemPub: Uint8Array
    prekeyDhPub: Uint8Array
    createdAt: number
  } {
    this.assertNotDisposed()
    if (this.records.size >= MAX_PREKEYS) {
      throw new ChatVaultError('chatvault/limit-exceeded', 'prekey store is full', {
        held: this.records.size,
        max: MAX_PREKEYS
      })
    }
    const kem = agreementKeyPair()
    const dh = agreementKeyPair()
    const prekeyId = uuidV7(this.env)
    const createdAt = this.env.clock.now()
    this.records.set(prekeyId, { prekeyId, kem, dh, createdAt, consumedAt: null, bundle: null })
    return { prekeyId, prekeyKemPub: kem.publicKey, prekeyDhPub: dh.publicKey, createdAt }
  }

  /**
   * Builds (and remembers) the signed bundle for the oldest unconsumed
   * prekey, generating a new prekey when none is available. One bundle per
   * prekey: the signature covers the id and creation time.
   */
  buildBundle(identity: ChatIdentity): PrekeyBundle {
    this.assertNotDisposed()
    let record: PrekeyRecord | undefined
    for (const candidate of this.records.values()) {
      if (candidate.consumedAt === null) {
        record = candidate
        break
      }
    }
    if (!record) record = this.records.get(this.generatePrekey().prekeyId)!
    const body: PrekeyBundleBody = {
      version: ESTABLISHMENT_VERSION,
      prekeyId: record.prekeyId,
      createdAt: record.createdAt,
      identityKemPub: identity.public.kemPublicKey,
      identitySigPub: identity.public.sigPublicKey,
      prekeyKemPub: record.kem.publicKey,
      prekeyDhPub: record.dh.publicKey
    }
    const signature = signBytes(identity.secret.sigSecretKey, identity.public.sigPublicKey, prekeyBundleReceipt(canonicalPrekeyBundleBytes(body)))
    const bundle: PrekeyBundle = { ...body, signature }
    record.bundle = bundle
    return bundle
  }

  /** Raw record lookup (consumed records included) - audit replay use. */
  lookup(prekeyId: string): PrekeyRecord | undefined {
    return this.records.get(prekeyId)
  }

  /** Tombstones and returns the prekey. A second use is a typed replay. */
  consume(prekeyId: string): PrekeyRecord {
    this.assertNotDisposed()
    const record = this.records.get(prekeyId)
    if (!record) {
      throw new ChatVaultError('chatvault/session-expired', 'unknown prekey id - the bundle is stale', { prekeyId })
    }
    if (record.consumedAt !== null) {
      throw new ChatVaultError('chatvault/replay', 'prekey already consumed - replayed establishment rejected', {
        prekeyId,
        consumedAt: record.consumedAt
      })
    }
    record.consumedAt = this.env.clock.now()
    return record
  }

  /** Count of still-unconsumed prekeys. */
  activeCount(): number {
    let count = 0
    for (const record of this.records.values()) if (record.consumedAt === null) count++
    return count
  }

  /** Wipes every retained prekey secret. */
  dispose(): void {
    this.disposed = true
    for (const record of this.records.values()) {
      zeroize(record.kem.secretKey, record.dh.secretKey)
    }
    this.records.clear()
  }

  private assertNotDisposed(): void {
    if (this.disposed) throw new ChatVaultError('chatvault/invalid-argument', 'prekey store disposed')
  }
}

// ---------------------------------------------------------------------------
// Ratchet
// ---------------------------------------------------------------------------

interface RatchetHeader {
  readonly dh: Uint8Array
  readonly pn: number
  readonly n: number
}

/** Serializable ratchet state (sealed by the migration export). */
export interface RatchetSnapshot {  readonly rootKey: string
  readonly selfDh: { readonly public: string; readonly secret: string }
  readonly remoteDh: string | null
  readonly sendChain: string | null
  readonly recvChain: string | null
  readonly sendCount: number
  readonly recvCount: number
  readonly prevSendCount: number
  readonly skipped: ReadonlyArray<readonly [string, string]>
}

/** Deep copy of every mutable ratchet field, used to roll back a failed receive step. */
interface RatchetStateCopy {
  rootKey: Uint8Array
  selfDh: AgreementKeyPair
  remoteDh: Uint8Array | null
  sendChain: Uint8Array | null
  recvChain: Uint8Array | null
  sendCount: number
  recvCount: number
  prevSendCount: number
  skipped: Map<string, Uint8Array>
}

/**
 * A compact ratcheting session: symmetric chain steps per message plus a DH step
 * whenever the remote party presents a new agreement key. Message keys are
 * single-use; skipped keys are cached up to the configured window so
 * out-of-order delivery works without weakening replay rejection.
 */
export class ConversationRatchet {
  private rootKey: Uint8Array
  private selfDh: AgreementKeyPair
  private remoteDh: Uint8Array | null
  private sendChain: Uint8Array | null = null
  private recvChain: Uint8Array | null = null
  private sendCount = 0
  private recvCount = 0
  private prevSendCount = 0
  private readonly skipped = new Map<string, Uint8Array>()
  private readonly maxSkip: number
  private disposed = false

  constructor(rootKey: Uint8Array, selfDh: AgreementKeyPair, remoteDh: Uint8Array | null, maxSkip = DEFAULT_RATCHET_WINDOW) {
    if (!(rootKey instanceof Uint8Array) || rootKey.length !== HASH_BYTES) {
      throw new ChatVaultError('chatvault/invalid-argument', 'ratchet root key must be 32 bytes')
    }
    assertKeyLength(selfDh?.publicKey, 'ratchet self public key')
    assertKeyLength(selfDh?.secretKey, 'ratchet self secret key')
    if (remoteDh !== null) assertKeyLength(remoteDh, 'ratchet remote public key')
    if (!Number.isSafeInteger(maxSkip) || maxSkip < 1 || maxSkip > 4096) {
      throw new ChatVaultError('chatvault/invalid-argument', 'ratchet window out of range', { maxSkip })
    }
    this.rootKey = rootKey.slice()
    this.selfDh = { publicKey: selfDh.publicKey.slice(), secretKey: selfDh.secretKey.slice() }
    this.remoteDh = remoteDh === null ? null : remoteDh.slice()
    this.maxSkip = maxSkip
  }

  /** Messages sent on the current chain (rekey recommendation input). */
  sendCounter(): number {
    return this.sendCount
  }

  /**
   * Initiator-only: performs the first sending DH step against the remote
   * prekey ratchet key. After this the initiator can send immediately.
   */
  initiateSend(): void {
    this.assertLive()
    if (this.remoteDh === null) {
      throw new ChatVaultError('chatvault/handshake-failed', 'cannot initiate send without a remote ratchet key')
    }
    if (this.sendChain !== null) {
      throw new ChatVaultError('chatvault/invalid-argument', 'sending chain already initiated')
    }
    this.dhStepSend()
  }

  /** Next outbound message key plus the header that must travel with it. */
  nextSendMessageKey(): { key: Uint8Array; header: RatchetHeader } {
    this.assertLive()
    if (this.sendChain === null) {
      if (this.remoteDh === null) {
        throw new ChatVaultError('chatvault/handshake-failed', 'no remote ratchet key for the first send')
      }
      this.dhStepSend()
    }
    const [nextChain, messageKey] = ratchetStep(this.sendChain!)
    zeroize(this.sendChain!)
    this.sendChain = nextChain
    const n = this.sendCount++
    return { key: messageKey, header: { dh: this.selfDh.publicKey.slice(), pn: this.prevSendCount, n } }
  }

  /**
   * Next inbound message key. A new remote DH key advances the DH ratchet
   * (caching the tail of the old chain); counters within a chain cache
   * skipped keys. Duplicates and gaps beyond the window are typed errors.
   */
  nextRecvMessageKey(header: RatchetHeader): Uint8Array {
    this.assertLive()
    if (!(header?.dh instanceof Uint8Array) || header.dh.length !== X25519_KEY_BYTES) {
      throw new ChatVaultError('chatvault/bad-frame', 'message header carries an invalid ratchet key')
    }
    if (!Number.isSafeInteger(header.pn) || header.pn < 0 || !Number.isSafeInteger(header.n) || header.n < 0) {
      throw new ChatVaultError('chatvault/bad-frame', 'message header counters out of range', { pn: header.pn, n: header.n })
    }
    if (this.remoteDh === null || !constantTimeEqual(header.dh, this.remoteDh)) {
      this.skipMessageKeys(header.pn)
      this.dhStepReceive(header.dh)
    }
    const cacheKey = this.skipKey(header.dh, header.n)
    const cached = this.skipped.get(cacheKey)
    if (cached !== undefined) {
      this.skipped.delete(cacheKey)
      return cached
    }
    if (header.n < this.recvCount) {
      throw new ChatVaultError('chatvault/replay', 'message key already used (duplicate or replayed frame)', {
        n: header.n,
        recvCount: this.recvCount
      })
    }
    this.skipMessageKeys(header.n)
    const [nextChain, messageKey] = ratchetStep(this.recvChain!)
    zeroize(this.recvChain!)
    this.recvChain = nextChain
    this.recvCount = header.n + 1
    return messageKey
  }

  /**
   * Runs one receive step as an all-or-nothing transaction: the ratchet
   * state (chains, DH step, skipped keys, counters) commits only when
   * `consume` returns; any throw restores the pre-frame state. An
   * unauthenticated frame can therefore never advance the ratchet or
   * permanently wreck the session.
   */
  withNextRecvMessageKey<T>(header: RatchetHeader, consume: (messageKey: Uint8Array) => T): T {
    this.assertLive()
    const saved = this.captureState()
    try {
      const result = consume(this.nextRecvMessageKey(header))
      this.discardState(saved)
      return result
    } catch (cause) {
      this.restoreState(saved)
      throw cause
    }
  }

  /** Serializes the full state for sealed migration. */
  snapshot(): RatchetSnapshot {
    return {
      rootKey: toHex(this.rootKey),
      selfDh: { public: toHex(this.selfDh.publicKey), secret: toHex(this.selfDh.secretKey) },
      remoteDh: this.remoteDh === null ? null : toHex(this.remoteDh),
      sendChain: this.sendChain === null ? null : toHex(this.sendChain),
      recvChain: this.recvChain === null ? null : toHex(this.recvChain),
      sendCount: this.sendCount,
      recvCount: this.recvCount,
      prevSendCount: this.prevSendCount,
      skipped: [...this.skipped.entries()].map(([key, value]) => [key, toHex(value)] as const)
    }
  }

  /** Restores a migrated ratchet. Field shapes are validated before use. */
  static fromSnapshot(snapshot: RatchetSnapshot, maxSkip = DEFAULT_RATCHET_WINDOW): ConversationRatchet {
    if (
      !snapshot ||
      typeof snapshot.rootKey !== 'string' ||
      !snapshot.selfDh ||
      typeof snapshot.selfDh.public !== 'string' ||
      typeof snapshot.selfDh.secret !== 'string' ||
      !Number.isSafeInteger(snapshot.sendCount) ||
      snapshot.sendCount < 0 ||
      !Number.isSafeInteger(snapshot.recvCount) ||
      snapshot.recvCount < 0 ||
      !Number.isSafeInteger(snapshot.prevSendCount) ||
      snapshot.prevSendCount < 0 ||
      !Array.isArray(snapshot.skipped)
    ) {
      throw new ChatVaultError('chatvault/record-corrupt', 'ratchet snapshot is malformed')
    }
    let ratchet: ConversationRatchet
    try {
      ratchet = new ConversationRatchet(
        fromHex(snapshot.rootKey),
        { publicKey: fromHex(snapshot.selfDh.public), secretKey: fromHex(snapshot.selfDh.secret) },
        snapshot.remoteDh === null ? null : fromHex(snapshot.remoteDh),
        maxSkip
      )
      ratchet.sendChain = snapshot.sendChain === null ? null : fromHex(snapshot.sendChain)
      ratchet.recvChain = snapshot.recvChain === null ? null : fromHex(snapshot.recvChain)
    } catch (cause) {
      throw new ChatVaultError('chatvault/record-corrupt', 'ratchet snapshot carries invalid key material', {}, cause)
    }
    ratchet.sendCount = snapshot.sendCount
    ratchet.recvCount = snapshot.recvCount
    ratchet.prevSendCount = snapshot.prevSendCount
    for (const pair of snapshot.skipped) {
      if (!Array.isArray(pair) || typeof pair[0] !== 'string' || typeof pair[1] !== 'string') {
        ratchet.dispose()
        throw new ChatVaultError('chatvault/record-corrupt', 'ratchet snapshot skipped-key entry malformed')
      }
      ratchet.skipped.set(pair[0], fromHex(pair[1]))
    }
    return ratchet
  }

  /** Wipes every resident key. The ratchet is unusable afterwards. */
  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    zeroize(this.rootKey, this.selfDh.secretKey, this.sendChain ?? undefined, this.recvChain ?? undefined)
    for (const key of this.skipped.values()) zeroize(key)
    this.skipped.clear()
  }

  /** Copies every mutable field so a failed receive step can be undone. */
  private captureState(): RatchetStateCopy {
    return {
      rootKey: this.rootKey.slice(),
      selfDh: { publicKey: this.selfDh.publicKey.slice(), secretKey: this.selfDh.secretKey.slice() },
      remoteDh: this.remoteDh === null ? null : this.remoteDh.slice(),
      sendChain: this.sendChain === null ? null : this.sendChain.slice(),
      recvChain: this.recvChain === null ? null : this.recvChain.slice(),
      sendCount: this.sendCount,
      recvCount: this.recvCount,
      prevSendCount: this.prevSendCount,
      skipped: new Map([...this.skipped.entries()].map(([key, value]) => [key, value.slice()]))
    }
  }

  /** Zeroizes a saved copy that will not be restored (the step committed). */
  private discardState(saved: RatchetStateCopy): void {
    zeroize(
      saved.rootKey,
      saved.selfDh.secretKey,
      saved.remoteDh ?? undefined,
      saved.sendChain ?? undefined,
      saved.recvChain ?? undefined
    )
    for (const key of saved.skipped.values()) zeroize(key)
    saved.skipped.clear()
  }

  /** Zeroizes the state a failed step produced, then reinstates the saved copy. */
  private restoreState(saved: RatchetStateCopy): void {
    zeroize(
      this.rootKey,
      this.selfDh.secretKey,
      this.remoteDh ?? undefined,
      this.sendChain ?? undefined,
      this.recvChain ?? undefined
    )
    for (const key of this.skipped.values()) zeroize(key)
    this.rootKey = saved.rootKey
    this.selfDh = saved.selfDh
    this.remoteDh = saved.remoteDh
    this.sendChain = saved.sendChain
    this.recvChain = saved.recvChain
    this.sendCount = saved.sendCount
    this.recvCount = saved.recvCount
    this.prevSendCount = saved.prevSendCount
    this.skipped.clear()
    for (const [key, value] of saved.skipped) this.skipped.set(key, value)
  }

  private assertLive(): void {
    if (this.disposed) throw new ChatVaultError('chatvault/locked', 'ratchet disposed')
  }

  private dhStepSend(): void {
    const shared = agree(this.selfDh.secretKey, this.selfDh.publicKey, this.remoteDh!)
    const step = this.kdfRoot(shared)
    zeroize(shared, this.rootKey)
    this.rootKey = step.root
    this.sendChain = step.chain
    this.prevSendCount = this.sendCount
    this.sendCount = 0
  }

  private dhStepReceive(remoteDh: Uint8Array): void {
    if (this.remoteDh !== null) {
      // The old remote key belongs to the finished receive chain.
      zeroize(this.remoteDh)
    }
    this.remoteDh = remoteDh.slice()
    const sharedRecv = agree(this.selfDh.secretKey, this.selfDh.publicKey, this.remoteDh)
    const recvStep = this.kdfRoot(sharedRecv)
    zeroize(sharedRecv, this.rootKey, this.recvChain ?? undefined)
    this.rootKey = recvStep.root
    this.recvChain = recvStep.chain
    this.recvCount = 0
    // Rotate our agreement key so the next sending chain is fresh.
    zeroize(this.selfDh.secretKey)
    this.selfDh = agreementKeyPair()
    const sharedSend = agree(this.selfDh.secretKey, this.selfDh.publicKey, this.remoteDh)
    const sendStep = this.kdfRoot(sharedSend)
    zeroize(sharedSend, this.rootKey, this.sendChain ?? undefined)
    this.rootKey = sendStep.root
    this.sendChain = sendStep.chain
    this.prevSendCount = this.sendCount
    this.sendCount = 0
  }

  /** chain' = HKDF(dh, salt=root, info='root'); root' and chain in one pass. */
  private kdfRoot(dhOutput: Uint8Array): { root: Uint8Array; chain: Uint8Array } {
    const okm = hkdfSha256(dhOutput, this.rootKey, utf8('chatvault/ratchet-root'), 64)
    return { root: okm.slice(0, 32), chain: okm.slice(32, 64) }
  }

  private skipMessageKeys(until: number): void {
    if (this.recvChain === null || this.remoteDh === null) return
    if (until < this.recvCount) return
    if (until - this.recvCount > this.maxSkip) {
      throw new ChatVaultError('chatvault/limit-exceeded', 'message gap exceeds the skipped-key window', {
        gap: until - this.recvCount,
        window: this.maxSkip
      })
    }
    while (this.recvCount < until) {
      const [nextChain, messageKey] = ratchetStep(this.recvChain)
      zeroize(this.recvChain)
      this.recvChain = nextChain
      this.skipped.set(this.skipKey(this.remoteDh, this.recvCount), messageKey)
      this.recvCount++
    }
    this.evictSkipped()
  }

  private evictSkipped(): void {
    while (this.skipped.size > this.maxSkip) {
      const oldest = this.skipped.keys().next().value as string | undefined
      if (oldest === undefined) return
      zeroize(this.skipped.get(oldest))
      this.skipped.delete(oldest)
    }
  }

  private skipKey(dh: Uint8Array, n: number): string {
    return `${toHex(dh)}:${n}`
  }
}

// ---------------------------------------------------------------------------
// Establishment: initial message + session
// ---------------------------------------------------------------------------

/**
 * The single flight the initiator sends to open the conversation. In an
 * agreement-key establishment the ephemeral public key IS the ciphertext for
 * both addressed keys - the shared secrets are computed by each side and
 * never travel.
 */
export interface InitialEstablishmentMessage {
  readonly version: number
  readonly sessionId: string
  readonly bundleHash: Uint8Array
  readonly prekeyId: string
  /** initiator's ephemeral ratchet public key */
  readonly initiatorDhPub: Uint8Array
  readonly initiatorKemPub: Uint8Array
  readonly initiatorSigPub: Uint8Array
  /** skipped-key window the initiator configured (responder adopts it) */
  readonly ratchetWindow: number
  readonly establishedAt: number
  /**
   * Key-confirmation binding over the derived root. Agreement output is not
   * self-authenticating against a tampered ciphertext, so the responder
   * re-derives the binding from its own root and fails closed on mismatch.
   * It rides inside the signed message digest and cannot be swapped.
   */
  readonly rootBinding: Uint8Array
  /** identity signature over the message digest */
  readonly signature: Uint8Array
}

export type SessionRole = 'initiator' | 'responder'

/** Rekey recommendation policy for one session. */
export interface RekeyPolicy {
  readonly maxChainLength: number
}

export const DEFAULT_REKEY_POLICY: RekeyPolicy = { maxChainLength: 2000 }

/**
 * Audit/migration view of the establishment. The live root key and our DH
 * secret are zeroized as soon as the ratchet has copied them: retaining them
 * for the session's lifetime would let a later memory compromise rewind the
 * ratchet to its start and defeat forward secrecy. Only a one-way digest and
 * the public agreement key remain.
 */
export interface EstablishmentState {
  readonly role: SessionRole
  /** One-way digest of the establishment root (audit replay binding). */
  readonly rootDigest: Uint8Array
  /** Public agreement key; the secret half is gone. */
  readonly ourDhPublicKey: Uint8Array
  readonly remoteDhPub: Uint8Array | null
}

/** Domain label of the retained establishment digest. */
const ESTABLISHMENT_ROOT_DIGEST_LABEL = 'chatvault/establishment-root-digest'

/** Domain-separated key-confirmation binding of an establishment root. */
export function establishmentRootBinding(rootKey: Uint8Array): Uint8Array {
  return domainHash('chatvault/establishment-root-binding', rootKey)
}

/**
 * Reduces the establishment inputs to their non-secret audit form and
 * zeroizes the live root and DH secret. Call only after the ratchet copied
 * them.
 */
function sealEstablishment(
  role: SessionRole,
  rootKey: Uint8Array,
  ourDh: { readonly publicKey: Uint8Array; readonly secretKey: Uint8Array },
  remoteDhPub: Uint8Array | null
): EstablishmentState {
  const rootDigest = domainHash(ESTABLISHMENT_ROOT_DIGEST_LABEL, rootKey)
  const ourDhPublicKey = ourDh.publicKey.slice()
  zeroize(rootKey, ourDh.secretKey)
  return { role, rootDigest, ourDhPublicKey, remoteDhPub: remoteDhPub === null ? null : remoteDhPub.slice() }
}

/** The digest the initiator signs and the responder verifies. */
export function initialMessageDigest(m: InitialEstablishmentMessage): Uint8Array {
  return domainHash(
    'chatvault/initial-message',
    utf8(m.sessionId),
    m.bundleHash,
    utf8(m.prekeyId),
    m.initiatorDhPub,
    canonicalIdentityBytes({ kemPublicKey: m.initiatorKemPub, sigPublicKey: m.initiatorSigPub }),
    writeU32be(m.ratchetWindow),
    writeU64be(m.establishedAt),
    m.rootBinding
  )
}

export function initialMessageToJson(m: InitialEstablishmentMessage): string {
  return JSON.stringify({
    version: m.version,
    sessionId: m.sessionId,
    bundleHash: b64u(m.bundleHash),
    prekeyId: m.prekeyId,
    initiatorDhPub: b64u(m.initiatorDhPub),
    initiatorKemPub: b64u(m.initiatorKemPub),
    initiatorSigPub: b64u(m.initiatorSigPub),
    ratchetWindow: m.ratchetWindow,
    establishedAt: m.establishedAt,
    rootBinding: b64u(m.rootBinding),
    signature: b64u(m.signature)
  })
}

export function initialMessageFromJson(text: string): InitialEstablishmentMessage {
  const r = jsonObject(text, 'initial message')
  return {
    version: jsonNumber(r, 'version', 'initial message'),
    sessionId: jsonString(r, 'sessionId', 'initial message'),
    bundleHash: jsonBytes(r, 'bundleHash', 'initial message'),
    prekeyId: jsonString(r, 'prekeyId', 'initial message'),
    initiatorDhPub: jsonBytes(r, 'initiatorDhPub', 'initial message'),
    initiatorKemPub: jsonBytes(r, 'initiatorKemPub', 'initial message'),
    initiatorSigPub: jsonBytes(r, 'initiatorSigPub', 'initial message'),
    ratchetWindow: jsonNumber(r, 'ratchetWindow', 'initial message'),
    establishedAt: jsonNumber(r, 'establishedAt', 'initial message'),
    rootBinding: jsonBytes(r, 'rootBinding', 'initial message'),
    signature: jsonBytes(r, 'signature', 'initial message')
  }
}

/**
 * A live conversation session: the ratchet plus identity binding and
 * transcript-chain bookkeeping. Only initiateSession/acceptSession and
 * importSession produce one.
 */
export class ConversationSession {
  readonly sessionId: string
  readonly role: SessionRole
  readonly ratchet: ConversationRatchet
  readonly peerFingerprint: string
  readonly safetyNumber: string
  readonly peerPublic: ChatIdentityPublic
  readonly establishedAt: number
  readonly window: number
  readonly rekey: RekeyPolicy
  readonly prekeyId: string | null
  readonly establishment: EstablishmentState
  /** Running transcript-chain head; advanced by seal/open. */
  chainHead: string
  private sendSeq: number
  private cachedTag: Uint8Array | null = null

  constructor(init: {
    sessionId: string
    role: SessionRole
    ratchet: ConversationRatchet
    peerFingerprint: string
    safetyNumber: string
    peerPublic: ChatIdentityPublic
    establishedAt: number
    window: number
    rekey: RekeyPolicy
    prekeyId: string | null
    establishment: EstablishmentState
    chainHead?: string
    sendSeq?: number
  }) {
    this.sessionId = init.sessionId
    this.role = init.role
    this.ratchet = init.ratchet
    this.peerFingerprint = init.peerFingerprint
    this.safetyNumber = init.safetyNumber
    this.peerPublic = init.peerPublic
    this.establishedAt = init.establishedAt
    this.window = init.window
    this.rekey = init.rekey
    this.prekeyId = init.prekeyId
    this.establishment = init.establishment
    this.chainHead = init.chainHead ?? CHAIN_GENESIS
    this.sendSeq = init.sendSeq ?? 0
  }

  /** Monotonic per-sender sequence number (content.seq). */
  allocateSendSeq(): number {
    return this.sendSeq++
  }

  /** Current send sequence (for export continuity). */
  currentSendSeq(): number {
    return this.sendSeq
  }

  /** 8-byte public tag binding every frame to this session. */
  sessionTag(): Uint8Array {
    if (!this.cachedTag) {
      this.cachedTag = domainHash('chatvault/session-tag', utf8(this.sessionId)).slice(0, 8)
    }
    return this.cachedTag
  }

  /** True when the current send chain should be refreshed by a turn. */
  needsRekey(): boolean {
    return this.ratchet.sendCounter() >= this.rekey.maxChainLength
  }

  /** Wipes resident secrets (logout). The session is unusable afterwards. */
  dispose(): void {
    zeroize(this.establishment.rootDigest)
    this.ratchet.dispose()
  }
}

/** Root derivation shared by both establishment roles. */
export function deriveEstablishmentRoot(input: {
  sessionId: string
  bundleHash: Uint8Array
  initiatorDhPub: Uint8Array
  initiatorPublic: ChatIdentityPublic
  ratchetWindow: number
  establishedAt: number
  ss1: Uint8Array
  ss2: Uint8Array
}): Uint8Array {
  const transcript = domainHash(
    'chatvault/establishment',
    utf8(input.sessionId),
    input.bundleHash,
    input.initiatorDhPub,
    canonicalIdentityBytes(input.initiatorPublic),
    writeU32be(input.ratchetWindow),
    writeU64be(input.establishedAt)
  )
  return hkdfSha256(concat(input.ss1, input.ss2), transcript, utf8('chatvault/establishment-root'), 32)
}

export interface EstablishOptions {
  /** skipped-key window (adopted by both ratchets) */
  readonly window?: number
  readonly rekey?: RekeyPolicy
  /** explicit clock value (defaults to the env clock) */
  readonly now?: number
  readonly env?: Partial<ChatVaultEnv>
}

/**
 * Initiates a session from the responder's published bundle. The bundle's
 * signature and freshness are verified BEFORE any key material exists.
 */
export function initiateSession(
  identity: ChatIdentity,
  bundle: PrekeyBundle,
  opts: EstablishOptions = {}
): { session: ConversationSession; initialMessage: InitialEstablishmentMessage } {
  const env = resolveChatVaultEnv(opts.env)
  const now = opts.now ?? env.clock.now()
  const window = opts.window ?? DEFAULT_RATCHET_WINDOW
  if (!Number.isSafeInteger(window) || window < 1 || window > 1024) {
    throw new ChatVaultError('chatvault/invalid-argument', 'ratchet window out of range', { window })
  }
  if (bundle.version !== ESTABLISHMENT_VERSION) {
    throw new ChatVaultError('chatvault/version-mismatch', 'unsupported prekey bundle version', { version: bundle.version })
  }
  if (
    bundle.identityKemPub.length !== X25519_KEY_BYTES ||
    bundle.prekeyKemPub.length !== X25519_KEY_BYTES ||
    bundle.identitySigPub.length !== ED25519_PUBLIC_BYTES ||
    bundle.prekeyDhPub.length !== X25519_KEY_BYTES ||
    bundle.prekeyId.length === 0 ||
    !Number.isSafeInteger(bundle.createdAt)
  ) {
    throw new ChatVaultError('chatvault/handshake-failed', 'malformed prekey bundle (field lengths)', {
      identityKemPub: bundle.identityKemPub.length,
      prekeyKemPub: bundle.prekeyKemPub.length,
      identitySigPub: bundle.identitySigPub.length,
      prekeyDhPub: bundle.prekeyDhPub.length
    })
  }
  const age = now - bundle.createdAt
  if (age > PREKEY_BUNDLE_TTL_MS) {
    throw new ChatVaultError('chatvault/session-expired', 'prekey bundle is stale', { ageMs: age, ttlMs: PREKEY_BUNDLE_TTL_MS })
  }
  if (age < -MAX_CLOCK_SKEW_MS) {
    throw new ChatVaultError('chatvault/handshake-failed', 'prekey bundle is dated in the future beyond the clock-skew bound', {
      ageMs: age
    })
  }
  if (!verifyPrekeyBundle(bundle)) {
    throw new ChatVaultError('chatvault/handshake-failed', 'prekey bundle signature verification failed')
  }

  const initiatorPublic = identity.public
  const sessionId = uuidV7(env)
  const establishedAt = now
  const ephDh = agreementKeyPair()
  const ss1 = agree(ephDh.secretKey, ephDh.publicKey, bundle.identityKemPub)
  const ss2 = agree(ephDh.secretKey, ephDh.publicKey, bundle.prekeyKemPub)
  const bundleHash = prekeyBundleHash(bundle)

  const rootKey = deriveEstablishmentRoot({
    sessionId,
    bundleHash,
    initiatorDhPub: ephDh.publicKey,
    initiatorPublic,
    ratchetWindow: window,
    establishedAt,
    ss1,
    ss2
  })
  zeroize(ss1, ss2)

  const ratchet = new ConversationRatchet(rootKey, ephDh, bundle.prekeyDhPub, window)
  ratchet.initiateSend()

  const unsigned: InitialEstablishmentMessage = {
    version: ESTABLISHMENT_VERSION,
    sessionId,
    bundleHash,
    prekeyId: bundle.prekeyId,
    initiatorDhPub: ephDh.publicKey,
    initiatorKemPub: initiatorPublic.kemPublicKey,
    initiatorSigPub: initiatorPublic.sigPublicKey,
    ratchetWindow: window,
    establishedAt,
    rootBinding: establishmentRootBinding(rootKey),
    signature: new Uint8Array()
  }
  const initialMessage: InitialEstablishmentMessage = {
    ...unsigned,
    signature: signBytes(identity.secret.sigSecretKey, identity.public.sigPublicKey, initialMessageDigest(unsigned))
  }

  const peerPublic: ChatIdentityPublic = {
    kemPublicKey: bundle.identityKemPub,
    sigPublicKey: bundle.identitySigPub
  }
  const session = new ConversationSession({
    sessionId,
    role: 'initiator',
    ratchet,
    peerFingerprint: identityFingerprint(peerPublic),
    safetyNumber: identitySafetyNumber(initiatorPublic, peerPublic),
    peerPublic,
    establishedAt,
    window,
    rekey: opts.rekey ?? DEFAULT_REKEY_POLICY,
    prekeyId: bundle.prekeyId,
    establishment: sealEstablishment('initiator', rootKey, ephDh, bundle.prekeyDhPub)
  })
  return { session, initialMessage }
}

export interface AcceptOptions {
  /** pinned expected initiator fingerprint (address-book check) */
  readonly expectedPeerFingerprint?: string
  readonly rekey?: RekeyPolicy
  readonly now?: number
  readonly env?: Partial<ChatVaultEnv>
}

/**
 * Accepts an inbound establishment. Enforcement order (all fail-closed,
 * before any key derivation): structure and lengths; prekey known and
 * unconsumed; bundle hash matches the locally stored signed bundle; that
 * bundle's signature verifies; the initiator's signature verifies; the
 * optional pinned fingerprint matches. Only then is the prekey consumed,
 * the root derived, and the initiator's signed root binding confirmed.
 */
export function acceptSession(
  identity: ChatIdentity,
  prekeys: PrekeyStore,
  message: InitialEstablishmentMessage,
  opts: AcceptOptions = {}
): { session: ConversationSession } {
  const env = resolveChatVaultEnv(opts.env)
  const now = opts.now ?? env.clock.now()
  if (message.version !== ESTABLISHMENT_VERSION) {
    throw new ChatVaultError('chatvault/version-mismatch', 'unsupported establishment version', { version: message.version })
  }
  if (
    message.initiatorKemPub.length !== X25519_KEY_BYTES ||
    message.initiatorSigPub.length !== ED25519_PUBLIC_BYTES ||
    message.initiatorDhPub.length !== X25519_KEY_BYTES ||
    message.bundleHash.length !== HASH_BYTES ||
    message.rootBinding.length !== ROOT_BINDING_BYTES ||
    message.prekeyId.length === 0 ||
    !Number.isSafeInteger(message.ratchetWindow) ||
    message.ratchetWindow < 1 ||
    message.ratchetWindow > 1024 ||
    !Number.isSafeInteger(message.establishedAt)
  ) {
    throw new ChatVaultError('chatvault/handshake-failed', 'malformed initial message (field lengths)', {
      initiatorKemPub: message.initiatorKemPub.length,
      initiatorSigPub: message.initiatorSigPub.length,
      initiatorDhPub: message.initiatorDhPub.length,
      rootBinding: message.rootBinding.length,
      ratchetWindow: message.ratchetWindow
    })
  }

  const record = prekeys.lookup(message.prekeyId)
  if (!record) {
    throw new ChatVaultError('chatvault/session-expired', 'unknown prekey id - stale or forged establishment', {
      prekeyId: message.prekeyId
    })
  }
  if (record.consumedAt !== null) {
    throw new ChatVaultError('chatvault/replay', 'prekey already consumed - establishment replay rejected', {
      prekeyId: message.prekeyId,
      consumedAt: record.consumedAt
    })
  }
  const storedBundle = record.bundle
  if (!storedBundle) {
    throw new ChatVaultError('chatvault/handshake-failed', 'prekey exists but no signed bundle was published for it', {
      prekeyId: message.prekeyId
    })
  }
  if (!constantTimeEqual(prekeyBundleHash(storedBundle), message.bundleHash)) {
    throw new ChatVaultError('chatvault/handshake-failed', 'bundle hash mismatch - initiator used a bundle we did not sign')
  }
  if (!verifyPrekeyBundle(storedBundle)) {
    throw new ChatVaultError('chatvault/handshake-failed', 'stored prekey bundle signature invalid')
  }
  const age = now - storedBundle.createdAt
  if (age > PREKEY_BUNDLE_TTL_MS) {
    throw new ChatVaultError('chatvault/session-expired', 'stored prekey bundle is stale', { ageMs: age })
  }
  if (message.establishedAt > now + MAX_CLOCK_SKEW_MS) {
    throw new ChatVaultError('chatvault/handshake-failed', 'initial message is dated in the future beyond the clock-skew bound', {
      establishedAt: message.establishedAt,
      now
    })
  }

  const initiatorPublic: ChatIdentityPublic = {
    kemPublicKey: message.initiatorKemPub,
    sigPublicKey: message.initiatorSigPub
  }
  if (!verifyBytes(message.initiatorSigPub, initialMessageDigest(message), message.signature)) {
    throw new ChatVaultError('chatvault/handshake-failed', 'initiator signature verification failed')
  }
  const initiatorFp = identityFingerprint(initiatorPublic)
  if (opts.expectedPeerFingerprint !== undefined && initiatorFp !== opts.expectedPeerFingerprint) {
    throw new ChatVaultError('chatvault/handshake-failed', 'initiator fingerprint does not match the pinned peer', {
      expected: opts.expectedPeerFingerprint,
      actual: initiatorFp
    })
  }

  const consumed = prekeys.consume(message.prekeyId)
  const ss1 = agree(identity.secret.kemSecretKey, identity.public.kemPublicKey, message.initiatorDhPub)
  const ss2 = agree(consumed.kem.secretKey, consumed.kem.publicKey, message.initiatorDhPub)
  const rootKey = deriveEstablishmentRoot({
    sessionId: message.sessionId,
    bundleHash: message.bundleHash,
    initiatorDhPub: message.initiatorDhPub,
    initiatorPublic,
    ratchetWindow: message.ratchetWindow,
    establishedAt: message.establishedAt,
    ss1,
    ss2
  })
  zeroize(ss1, ss2)

  if (!constantTimeEqual(establishmentRootBinding(rootKey), message.rootBinding)) {
    zeroize(rootKey)
    throw new ChatVaultError('chatvault/handshake-failed', 'root confirmation failed - establishment is inconsistent')
  }

  const ratchet = new ConversationRatchet(rootKey, consumed.dh, null, message.ratchetWindow)
  const session = new ConversationSession({
    sessionId: message.sessionId,
    role: 'responder',
    ratchet,
    peerFingerprint: initiatorFp,
    safetyNumber: identitySafetyNumber(identity.public, initiatorPublic),
    peerPublic: initiatorPublic,
    establishedAt: message.establishedAt,
    window: message.ratchetWindow,
    rekey: opts.rekey ?? DEFAULT_REKEY_POLICY,
    prekeyId: message.prekeyId,
    establishment: sealEstablishment('responder', rootKey, consumed.dh, null)
  })
  return { session }
}

// ---------------------------------------------------------------------------
// Sealed message frames
// ---------------------------------------------------------------------------

export const MSG_VERSION = 1
export const MSG_TYPE_CHAT = 1
export const MSG_TYPE_CONTROL = 2
export const SESSION_TAG_LEN = 8
export const FRAME_PREFIX_LEN = 12
export const AEAD_TAG_LEN = 16
export const MAX_TEXT_BYTES = 1 << 20
export const MAX_ATTACHMENTS = 64

const KNOWN_MESSAGE_TYPES: ReadonlySet<number> = new Set([MSG_TYPE_CHAT, MSG_TYPE_CONTROL])

export type MessageRole = 'user' | 'agent' | 'system' | 'tool'

/** Attachment reference: the file vault owns the bytes, chat holds the pointer. */
export interface AttachmentRef {
  readonly fileVaultId: string
  readonly name: string
  readonly mime: string
  readonly size: number
}

/** Validated chat content (the sealed body minus the chain commitment). */
export interface MessageContent {
  readonly role: MessageRole
  readonly text: string
  readonly attachments?: readonly AttachmentRef[]
  readonly at: number
  readonly seq: number
}

export const attachmentRefSchema = z.strictObject({
  fileVaultId: z.string().min(1).max(256),
  name: z.string().min(1).max(512),
  mime: z.string().min(1).max(256),
  size: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER)
})

export const messageContentSchema = z.strictObject({
  role: z.enum(['user', 'agent', 'system', 'tool']),
  text: z.string().max(MAX_TEXT_BYTES),
  attachments: z.array(attachmentRefSchema).max(MAX_ATTACHMENTS).optional(),
  at: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  seq: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER)
})

const sealedContentSchema = z.strictObject({
  role: z.enum(['user', 'agent', 'system', 'tool']),
  text: z.string().max(MAX_TEXT_BYTES),
  attachments: z.array(attachmentRefSchema).max(MAX_ATTACHMENTS).nullish(),
  at: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  seq: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  prevChain: z.string().max(128)
})

type SealedContent = z.infer<typeof sealedContentSchema>

function schemaViolation(issues: readonly { path: PropertyKey[]; message: string }[]): never {
  const fields = issues.slice(0, 8).map((i) => `${i.path.length > 0 ? i.path.join('/') : '<root>'}: ${i.message}`)
  throw new ChatVaultError('chatvault/invalid-argument', 'chat message content schema violation', { fields })
}

/**
 * Canonical JSON of the sealed content (fixed key order, absent attachments
 * as null). The chain hash is taken over exactly these bytes.
 */
export function canonicalSealedContentJson(c: SealedContent): string {
  return JSON.stringify({
    role: c.role,
    text: c.text,
    attachments: c.attachments ?? null,
    at: c.at,
    seq: c.seq,
    prevChain: c.prevChain
  })
}

/** Hex chain hash over the exact sealed plaintext bytes. */
export function chainHashOf(plaintext: Uint8Array): string {
  return toHex(domainHash('chatvault/message-chain', plaintext))
}

function serializeHeader(header: RatchetHeader): Uint8Array {
  if (header.dh.length === 0 || header.dh.length > 0xffff) {
    throw new ChatVaultError('chatvault/bad-frame', 'ratchet key length out of frame range', { length: header.dh.length })
  }
  if (!Number.isInteger(header.pn) || header.pn < 0 || header.pn > 0xffff_ffff) {
    throw new ChatVaultError('chatvault/bad-frame', 'header pn out of range', { pn: header.pn })
  }
  if (!Number.isInteger(header.n) || header.n < 0 || header.n > 0xffff_ffff) {
    throw new ChatVaultError('chatvault/bad-frame', 'header n out of range', { n: header.n })
  }
  return concat(writeU16be(header.dh.length), header.dh, writeU32be(header.pn), writeU32be(header.n), Uint8Array.of(0))
}

interface ParsedFrame {
  readonly type: number
  readonly sessionTag: Uint8Array
  readonly header: RatchetHeader
  readonly headerBytes: Uint8Array
  readonly ciphertext: Uint8Array
  readonly framePrefix: Uint8Array
}

/**
 * Structural parse without decrypting or advancing the ratchet. Framing
 * sanity is proven before the version byte is interpreted, so garbage fails
 * as `chatvault/bad-frame` rather than masquerading as a version complaint.
 */
export function parseMessageFrame(blob: Uint8Array): ParsedFrame {
  if (!(blob instanceof Uint8Array) || blob.length < FRAME_PREFIX_LEN + AEAD_TAG_LEN) {
    throw new ChatVaultError('chatvault/bad-frame', 'message frame too small', { length: blob?.length })
  }
  const headerLen = readU16be(blob, 10)
  if (headerLen < 2 + X25519_KEY_BYTES + 4 + 4 + 1) {
    throw new ChatVaultError('chatvault/bad-frame', 'header length below minimum', { headerLen })
  }
  const headerStart = FRAME_PREFIX_LEN
  const headerEnd = headerStart + headerLen
  if (headerEnd + AEAD_TAG_LEN > blob.length) {
    throw new ChatVaultError('chatvault/bad-frame', 'frame truncated inside header or ciphertext', {
      headerLen,
      length: blob.length
    })
  }
  const version = blob[0]!
  if (version !== MSG_VERSION) {
    throw new ChatVaultError('chatvault/version-mismatch', 'unsupported message frame version', {
      version,
      expected: MSG_VERSION
    })
  }
  const type = blob[1]!
  if (!KNOWN_MESSAGE_TYPES.has(type)) {
    throw new ChatVaultError('chatvault/bad-frame', 'unknown message type', { type })
  }
  const sessionTag = blob.subarray(2, 2 + SESSION_TAG_LEN)
  const headerBytes = blob.subarray(headerStart, headerEnd)
  const ciphertext = blob.subarray(headerEnd)

  const dhLen = readU16be(headerBytes, 0)
  let at = 2
  if (dhLen !== X25519_KEY_BYTES || at + dhLen + 4 + 4 + 1 > headerBytes.length) {
    throw new ChatVaultError('chatvault/bad-frame', 'header agreement key invalid', { dhLen })
  }
  const dh = headerBytes.subarray(at, at + dhLen)
  at += dhLen
  const pn = readU32be(headerBytes, at)
  at += 4
  const n = readU32be(headerBytes, at)
  at += 4
  const flags = headerBytes[at]!
  at += 1
  if (flags !== 0) {
    throw new ChatVaultError('chatvault/bad-frame', 'unknown header flag bits set', { flags })
  }
  if (at !== headerBytes.length) {
    throw new ChatVaultError('chatvault/bad-frame', 'trailing bytes inside header', { trailing: headerBytes.length - at })
  }
  return {
    type,
    sessionTag,
    header: { dh, pn, n },
    headerBytes,
    ciphertext,
    framePrefix: blob.subarray(0, FRAME_PREFIX_LEN)
  }
}

/** Per-message key material derived from one ratchet message key. */
export interface MessageKeys {
  readonly encKey: Uint8Array
  readonly nonce: Uint8Array
}

/** Deterministic per-message keys (message keys are never reused). */
export function deriveMessageKeys(ratchetMessageKey: Uint8Array, headerBytes: Uint8Array): MessageKeys {
  const okm = hkdfSha256(ratchetMessageKey, headerBytes, utf8('chatvault/message-keys'), 56)
  return { encKey: okm.slice(0, 32), nonce: okm.slice(32, 56) }
}

/** AAD binds frame prefix, session id and the full header. */
export function frameAad(framePrefix: Uint8Array, sessionId: string, headerBytes: Uint8Array): Uint8Array {
  return concat(framePrefix, utf8(sessionId), headerBytes)
}

export interface SealContext {
  readonly type?: number
  readonly prekeyId?: string
}

export interface SealedOutgoing {
  readonly wire: Uint8Array
  readonly header: RatchetHeader
  readonly chainHash: string
  readonly prevChain: string
  readonly content: MessageContent
}

/**
 * Seals one message: validates content, takes the next ratchet message key,
 * AEAD-seals with the header bound as AAD and advances the chain head.
 */
export function sealMessage(session: ConversationSession, content: MessageContent, context: SealContext = {}): SealedOutgoing {
  const parsed = messageContentSchema.safeParse(content)
  if (!parsed.success) schemaViolation(parsed.error.issues)
  if (utf8(parsed.data.text).length > MAX_TEXT_BYTES) {
    throw new ChatVaultError('chatvault/invalid-argument', 'message text exceeds the byte limit', {
      bytes: utf8(parsed.data.text).length,
      max: MAX_TEXT_BYTES
    })
  }
  const sealed: SealedContent = {
    role: parsed.data.role,
    text: parsed.data.text,
    attachments: parsed.data.attachments,
    at: parsed.data.at,
    seq: parsed.data.seq,
    prevChain: session.chainHead
  }
  const plaintext = utf8(canonicalSealedContentJson(sealed))
  const type = context.type ?? MSG_TYPE_CHAT
  if (!KNOWN_MESSAGE_TYPES.has(type)) {
    throw new ChatVaultError('chatvault/invalid-argument', 'unknown message type requested', { type })
  }
  const messageKey = session.ratchet.nextSendMessageKey()
  const headerBytes = serializeHeader(messageKey.header)
  const prefix = new Uint8Array(FRAME_PREFIX_LEN)
  prefix[0] = MSG_VERSION
  prefix[1] = type
  prefix.set(session.sessionTag(), 2)
  prefix.set(writeU16be(headerBytes.length), 10)

  const keys = deriveMessageKeys(messageKey.key, headerBytes)
  zeroize(messageKey.key)
  const box = aeadSeal('xchacha20-poly1305', keys.encKey, keys.nonce, plaintext, frameAad(prefix, session.sessionId, headerBytes))
  const wire = concat(prefix, headerBytes, box.sealed)
  const chainHash = chainHashOf(plaintext)
  session.chainHead = chainHash
  return {
    wire,
    header: messageKey.header,
    chainHash,
    prevChain: sealed.prevChain,
    content: {
      role: sealed.role,
      text: sealed.text,
      attachments: sealed.attachments ?? undefined,
      at: sealed.at,
      seq: sealed.seq
    }
  }
}

/** Decodes + schema-validates a sealed plaintext. */
export function decodeSealedPlaintext(plaintext: Uint8Array): { content: MessageContent; prevChain: string } {
  let json: unknown
  try {
    json = JSON.parse(fromUtf8(plaintext))
  } catch (cause) {
    throw new ChatVaultError('chatvault/bad-frame', 'sealed plaintext is not valid JSON', {}, cause)
  }
  const parsed = sealedContentSchema.safeParse(json)
  if (!parsed.success) schemaViolation(parsed.error.issues)
  const data = parsed.data
  return {
    prevChain: data.prevChain,
    content: {
      role: data.role,
      text: data.text,
      attachments: data.attachments ?? undefined,
      at: data.at,
      seq: data.seq
    }
  }
}

export interface OpenOptions {
  /** enforce a specific type byte (e.g. chat for the chat pipeline) */
  readonly expectedType?: number
}

export interface OpenedMessage {
  readonly content: MessageContent
  readonly header: RatchetHeader
  readonly type: number
  readonly chainHash: string
  readonly prevChain: string
}

/**
 * Opens a sealed frame: parse, drive the ratchet receive step (typed
 * replay/window errors surface untouched), AEAD-open, validate the content
 * schema, advance the chain head.
 */
export function openMessage(session: ConversationSession, wire: Uint8Array, opts: OpenOptions = {}): OpenedMessage {
  const frame = parseMessageFrame(wire)
  if (opts.expectedType !== undefined && frame.type !== opts.expectedType) {
    throw new ChatVaultError('chatvault/bad-frame', 'message type mismatch', {
      expected: opts.expectedType,
      actual: frame.type
    })
  }
  if (!constantTimeEqual(frame.sessionTag, session.sessionTag())) {
    throw new ChatVaultError('chatvault/bad-frame', 'session tag mismatch - frame belongs to another conversation', {
      sessionId: session.sessionId
    })
  }
  /* One transaction around the whole open: the ratchet commits only once
   * the frame authenticated and decoded. A forged frame leaves no trace. */
  const opened = session.ratchet.withNextRecvMessageKey(frame.header, (messageKey) => {
    const keys = deriveMessageKeys(messageKey, frame.headerBytes)
    zeroize(messageKey)
    let plaintext: Uint8Array
    try {
      plaintext = aeadOpen(
        { aead: 'xchacha20-poly1305', nonce: keys.nonce, sealed: frame.ciphertext },
        keys.encKey,
        frameAad(frame.framePrefix, session.sessionId, frame.headerBytes)
      )
    } catch (cause) {
      throw new ChatVaultError('chatvault/bad-frame', 'message authentication failed', {}, cause)
    } finally {
      zeroize(keys.encKey, keys.nonce)
    }
    const decoded = decodeSealedPlaintext(plaintext)
    return {
      type: frame.type,
      header: frame.header,
      chainHash: chainHashOf(plaintext),
      prevChain: decoded.prevChain,
      content: decoded.content
    }
  })
  session.chainHead = opened.chainHash
  return opened
}

// ---------------------------------------------------------------------------
// Sealed transcript store
// ---------------------------------------------------------------------------

export const TRANSCRIPT_INDEX_FILE = 'index.cvi'
export const CONVERSATIONS_DIR = 'conversations'
export const CONVERSATION_EXT = '.cvlog'
export const TRANSCRIPT_FORMAT = 'chatvault/transcript-index/1'
/** Maximum size of one stored record. */
export const MAX_RECORD_BYTES = 8 * 1024 * 1024
/** Frame overhead of one transcript record: length + CRC32. */
const RECORD_HEADER_BYTES = 8

const SESSION_ID_RE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/
const INDEX_AAD = utf8('chatvault/transcript-index/1')

/** Metadata the sealed index keeps per conversation. */
export interface ConversationIndexEntry {
  readonly sessionId: string
  peerFingerprint: string
  createdAt: number
  updatedAt: number
  lastSeq: number
  messageCount: number
  chainHead: string
  summary: string
}

export interface AppendMeta {
  readonly seq?: number
  /** transcript chain head AFTER this message */
  readonly chainHead?: string
  /** peer identity fingerprint (set on the first append) */
  readonly peerFingerprint?: string
}

export interface ReadConversationResult {
  readonly records: readonly Uint8Array[]
  /** Typed description of a detected trailing corruption; earlier records survive. */
  readonly tailError: ChatVaultError | null
}

export interface TranscriptVaultOptions {
  /** 32-byte vault key (from the host key hierarchy). */
  readonly vaultKey: Uint8Array
  /** Directory the vault owns (index + conversation logs). */
  readonly rootDir: string
  readonly storage?: ChatVaultStorage
  readonly fsync?: boolean
  readonly env?: Partial<ChatVaultEnv>
}

/**
 * Append-only encrypted transcript vault. Conversation logs hold already
 * end-to-end sealed frames (the store adds no second encryption layer to
 * message bytes - the ratchet keys are the only thing that can open them);
 * the metadata index is sealed under a key derived from the vault key.
 *
 * Corruption policy: a truncated or CRC-mismatched trailing record is
 * DETECTED and reported while every earlier record stays readable.
 */
export class TranscriptVault {
  readonly rootDir: string
  private readonly storage: ChatVaultStorage
  private readonly env: ChatVaultEnv
  private readonly fsync: boolean
  private readonly indexKey: Uint8Array
  private readonly conversationsDir: string
  private conversations = new Map<string, ConversationIndexEntry>()
  private loaded = false
  private loadPromise: Promise<void> | null = null
  private queue: Promise<unknown> = Promise.resolve()
  private locked = false

  constructor(opts: TranscriptVaultOptions) {
    if (!(opts?.vaultKey instanceof Uint8Array) || opts.vaultKey.length !== 32) {
      throw new ChatVaultError('chatvault/invalid-argument', 'vault key must be 32 bytes', { actual: opts.vaultKey?.length })
    }
    if (typeof opts.rootDir !== 'string' || opts.rootDir.length === 0) {
      throw new ChatVaultError('chatvault/invalid-argument', 'rootDir must be a non-empty path')
    }
    this.rootDir = opts.rootDir
    this.conversationsDir = join(this.rootDir, CONVERSATIONS_DIR)
    this.storage = opts.storage ?? nodeChatVaultStorage()
    this.env = resolveChatVaultEnv(opts.env)
    this.fsync = opts.fsync ?? true
    this.indexKey = hkdfSha256(opts.vaultKey, utf8('chatvault/index-key'), utf8('transcript-index/1'), 32)
  }

  isUnlocked(): boolean {
    return !this.locked
  }

  /** Drops the derived index key and cached metadata (lock screen). */
  lock(): void {
    this.locked = true
    zeroize(this.indexKey)
    this.conversations = new Map()
    this.loaded = false
  }

  async append(sessionId: string, sealedBlob: Uint8Array, meta: AppendMeta = {}): Promise<void> {
    this.requireUnlocked()
    if (!(sealedBlob instanceof Uint8Array) || sealedBlob.length === 0) {
      throw new ChatVaultError('chatvault/invalid-argument', 'sealed blob must not be empty')
    }
    if (sealedBlob.length > MAX_RECORD_BYTES) {
      throw new ChatVaultError('chatvault/limit-exceeded', 'record exceeds the maximum size', {
        size: sealedBlob.length,
        max: MAX_RECORD_BYTES
      })
    }
    const filePath = this.conversationPath(sessionId)
    await this.enqueue(async () => {
      await this.loadIndex()
      const frame = concat(writeU32be(sealedBlob.length), writeU32be(crc32(sealedBlob)), sealedBlob)
      await this.storage.mkdir(this.conversationsDir)
      await this.storage.append(filePath, frame)
      const now = this.env.clock.now()
      const existing = this.conversations.get(sessionId)
      this.conversations.set(sessionId, {
        sessionId,
        // the first non-empty value wins: a conversation never swaps peers
        peerFingerprint: existing?.peerFingerprint || meta.peerFingerprint || '',
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
        lastSeq: meta.seq ?? existing?.lastSeq ?? 0,
        messageCount: (existing?.messageCount ?? 0) + 1,
        chainHead: meta.chainHead ?? existing?.chainHead ?? '',
        summary: existing?.summary ?? ''
      })
      await this.persistIndex()
    })
  }

  /**
   * Reads every intact record in append order. A torn or CRC-mismatched
   * trailing record is reported via `tailError` without losing records
   * before it.
   */
  async readConversation(sessionId: string): Promise<ReadConversationResult> {
    this.requireUnlocked()
    const filePath = this.conversationPath(sessionId)
    const bytes = await this.storage.read(filePath)
    if (bytes === null) {
      throw new ChatVaultError('chatvault/record-corrupt', 'conversation log is missing', { sessionId })
    }
    const records: Uint8Array[] = []
    let at = 0
    let recordIndex = 0
    while (at < bytes.length) {
      if (at + RECORD_HEADER_BYTES > bytes.length) {
        return {
          records,
          tailError: new ChatVaultError('chatvault/record-corrupt', 'truncated record header at tail', {
            sessionId,
            recordIndex,
            offset: at,
            available: bytes.length - at
          })
        }
      }
      const length = readU32be(bytes, at)
      const checksum = readU32be(bytes, at + 4)
      at += RECORD_HEADER_BYTES
      if (length === 0 || length > MAX_RECORD_BYTES) {
        return {
          records,
          tailError: new ChatVaultError('chatvault/record-corrupt', 'implausible record length at tail', {
            sessionId,
            recordIndex,
            offset: at - RECORD_HEADER_BYTES,
            declaredLength: length
          })
        }
      }
      if (at + length > bytes.length) {
        return {
          records,
          tailError: new ChatVaultError('chatvault/record-corrupt', 'truncated trailing record', {
            sessionId,
            recordIndex,
            offset: at - RECORD_HEADER_BYTES,
            declaredLength: length,
            available: bytes.length - at
          })
        }
      }
      const blob = bytes.subarray(at, at + length)
      const actual = crc32(blob)
      if (actual !== checksum) {
        return {
          records,
          tailError: new ChatVaultError('chatvault/record-corrupt', 'record checksum mismatch', {
            sessionId,
            recordIndex,
            offset: at - RECORD_HEADER_BYTES,
            expected: checksum,
            actual
          })
        }
      }
      records.push(blob)
      at += length
      recordIndex++
    }
    return { records, tailError: null }
  }

  async listConversations(): Promise<readonly ConversationIndexEntry[]> {
    this.requireUnlocked()
    await this.loadIndex()
    return [...this.conversations.values()].sort((a, b) => b.updatedAt - a.updatedAt)
  }

  async getConversationMeta(sessionId: string): Promise<ConversationIndexEntry> {
    this.requireUnlocked()
    await this.loadIndex()
    const entry = this.conversations.get(assertSessionId(sessionId))
    if (!entry) {
      throw new ChatVaultError('chatvault/record-corrupt', 'conversation not present in the index', { sessionId })
    }
    return { ...entry }
  }

  async hasConversation(sessionId: string): Promise<boolean> {
    this.requireUnlocked()
    await this.loadIndex()
    return this.conversations.has(assertSessionId(sessionId))
  }

  async updateConversationMeta(
    sessionId: string,
    patch: { peerFingerprint?: string; summary?: string; lastSeq?: number; chainHead?: string }
  ): Promise<ConversationIndexEntry> {
    this.requireUnlocked()
    return this.enqueue(async () => {
      await this.loadIndex()
      const existing = this.conversations.get(assertSessionId(sessionId))
      if (!existing) {
        throw new ChatVaultError('chatvault/record-corrupt', 'cannot update metadata of an unknown conversation', {
          sessionId
        })
      }
      const updated: ConversationIndexEntry = {
        ...existing,
        peerFingerprint: patch.peerFingerprint ?? existing.peerFingerprint,
        summary: patch.summary ?? existing.summary,
        lastSeq: patch.lastSeq ?? existing.lastSeq,
        chainHead: patch.chainHead ?? existing.chainHead,
        updatedAt: this.env.clock.now()
      }
      this.conversations.set(updated.sessionId, updated)
      await this.persistIndex()
      return { ...updated }
    })
  }

  /** Zero-overwrites the log (best effort) and drops the index entry. */
  async deleteConversation(sessionId: string): Promise<void> {
    this.requireUnlocked()
    await this.enqueue(async () => {
      await this.loadIndex()
      const filePath = this.conversationPath(sessionId)
      const bytes = await this.storage.read(filePath)
      if (bytes !== null) {
        await this.storage.write(filePath, new Uint8Array(bytes.length))
        await this.storage.remove(filePath)
      }
      this.conversations.delete(sessionId)
      await this.persistIndex()
    })
  }

  private requireUnlocked(): void {
    if (this.locked) throw new ChatVaultError('chatvault/locked', 'transcript vault is locked')
  }

  private conversationPath(sessionId: string): string {
    return join(this.conversationsDir, assertSessionId(sessionId) + CONVERSATION_EXT)
  }

  private enqueue<T>(action: () => Promise<T>): Promise<T> {
    const run = this.queue.then(action, action)
    this.queue = run.then(
      () => undefined,
      () => undefined
    )
    return run
  }

  private loadIndex(): Promise<void> {
    if (this.loaded) return Promise.resolve()
    if (this.loadPromise === null) {
      this.loadPromise = this.loadIndexOnce().finally(() => {
        this.loadPromise = null
      })
    }
    return this.loadPromise
  }

  private async loadIndexOnce(): Promise<void> {
    const indexPath = join(this.rootDir, TRANSCRIPT_INDEX_FILE)
    const raw = await this.storage.read(indexPath)
    if (raw === null) {
      this.conversations = new Map()
      this.loaded = true
      return
    }
    let plain: Uint8Array
    try {
      const box = parseSealedBox('xchacha20-poly1305', raw)
      plain = aeadOpen(box, this.indexKey, INDEX_AAD)
    } catch (cause) {
      throw new ChatVaultError('chatvault/record-corrupt', 'transcript index failed to open (wrong key or tampered)', {}, cause)
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(fromUtf8(plain))
    } catch (cause) {
      throw new ChatVaultError('chatvault/record-corrupt', 'transcript index is not valid JSON', {}, cause)
    }
    const shape = transcriptIndexSchema.safeParse(parsed)
    if (!shape.success) {
      throw new ChatVaultError('chatvault/record-corrupt', 'transcript index failed structural validation', {
        issues: shape.error.issues.slice(0, 5).map((i) => `${i.path.join('.')}: ${i.message}`)
      })
    }
    this.conversations = new Map(shape.data.conversations.map((entry) => [entry.sessionId, { ...entry }]))
    this.loaded = true
  }

  private async persistIndex(): Promise<void> {
    this.requireUnlocked()
    const payload = JSON.stringify({
      format: TRANSCRIPT_FORMAT,
      conversations: [...this.conversations.values()].sort((a, b) => (a.sessionId < b.sessionId ? -1 : 1))
    })
    const nonce = this.env.random.bytes(24)
    const box = aeadSeal('xchacha20-poly1305', this.indexKey, nonce, utf8(payload), INDEX_AAD)
    await this.storage.mkdir(this.rootDir)
    await this.storage.write(join(this.rootDir, TRANSCRIPT_INDEX_FILE), serializeSealedBox(box))
  }
}

const conversationIndexEntrySchema = z.strictObject({
  sessionId: z.string().regex(SESSION_ID_RE),
  peerFingerprint: z.string().max(128),
  createdAt: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative(),
  lastSeq: z.number().int().nonnegative(),
  messageCount: z.number().int().nonnegative(),
  chainHead: z.string().max(128),
  summary: z.string().max(16 * 1024)
})

const transcriptIndexSchema = z.strictObject({
  format: z.literal(TRANSCRIPT_FORMAT),
  conversations: z.array(conversationIndexEntrySchema).max(100_000)
})

function assertSessionId(sessionId: string): string {
  if (typeof sessionId !== 'string' || !SESSION_ID_RE.test(sessionId)) {
    throw new ChatVaultError('chatvault/invalid-argument', 'session id must be a UUID', { sessionId })
  }
  return sessionId.toLowerCase()
}

// ---------------------------------------------------------------------------
// Conversation channel (runtime API)
// ---------------------------------------------------------------------------

export type MessageDirection = 'out' | 'in'

/** One decrypted entry of the channel's in-memory transcript view. */
export interface TranscriptEntry {
  readonly direction: MessageDirection
  readonly content: MessageContent
  readonly chainHash: string
  readonly prevChain: string
  readonly type: number
  readonly observedAt: number
}

export interface SentMessage {
  readonly wire: Uint8Array
  readonly content: MessageContent
  readonly chainHash: string
  readonly prevChain: string
  readonly header: RatchetHeader
}

export interface ReceivedMessage {
  readonly content: MessageContent
  readonly chainHash: string
  readonly prevChain: string
  readonly header: RatchetHeader
  readonly type: number
}

export interface ConversationChannelOptions {
  /** append received peer frames to the store (default true) */
  readonly appendReceived?: boolean
  readonly env?: Partial<ChatVaultEnv>
}

/**
 * One live session plus one transcript store. Sends ratchet-seal and append;
 * receives open and append. History is the in-memory decrypted view (the
 * ratchet destroys old message keys, so a restarted channel cannot
 * re-decrypt old records - the durable path is the audit verifier).
 */
export class ConversationChannel {
  readonly session: ConversationSession
  readonly store: TranscriptVault
  private readonly appendReceived: boolean
  private readonly env: ChatVaultEnv
  private readonly transcript: TranscriptEntry[] = []

  constructor(session: ConversationSession, store: TranscriptVault, opts: ConversationChannelOptions = {}) {
    if (!session || !store) {
      throw new ChatVaultError('chatvault/invalid-argument', 'channel requires a session and a transcript store')
    }
    this.session = session
    this.store = store
    this.appendReceived = opts.appendReceived ?? true
    this.env = resolveChatVaultEnv(opts.env)
  }

  get sessionId(): string {
    return this.session.sessionId
  }

  /** Seals a chat message, appends it to the store and returns the wire blob. */
  async sendMessage(
    role: MessageRole,
    text: string,
    attachments?: readonly AttachmentRef[],
    context: SealContext = {}
  ): Promise<SentMessage> {
    const seq = this.session.allocateSendSeq()
    const sealed = sealMessage(
      this.session,
      { role, text, attachments: attachments ? [...attachments] : undefined, at: this.env.clock.now(), seq },
      context
    )
    await this.store.append(this.session.sessionId, sealed.wire, {
      seq,
      chainHead: sealed.chainHash,
      peerFingerprint: this.session.peerFingerprint
    })
    this.transcript.push({
      direction: 'out',
      content: sealed.content,
      chainHash: sealed.chainHash,
      prevChain: sealed.prevChain,
      type: context.type ?? MSG_TYPE_CHAT,
      observedAt: this.env.clock.now()
    })
    return sealed
  }

  /** Opens a peer frame, appends it to the store and returns its content. */
  async receiveWire(wire: Uint8Array, opts: OpenOptions = {}): Promise<ReceivedMessage> {
    const opened = openMessage(this.session, wire, opts)
    if (this.appendReceived) {
      await this.store.append(this.session.sessionId, wire, {
        seq: opened.content.seq,
        chainHead: opened.chainHash,
        peerFingerprint: this.session.peerFingerprint
      })
    }
    this.transcript.push({
      direction: 'in',
      content: opened.content,
      chainHash: opened.chainHash,
      prevChain: opened.prevChain,
      type: opened.type,
      observedAt: this.env.clock.now()
    })
    return opened
  }

  /** Decrypted transcript tail (append order). */
  history(limit?: number): readonly TranscriptEntry[] {
    if (limit === undefined) return [...this.transcript]
    if (!Number.isSafeInteger(limit) || limit < 0) {
      throw new ChatVaultError('chatvault/invalid-argument', 'history limit must be a non-negative integer', { limit })
    }
    return this.transcript.slice(Math.max(0, this.transcript.length - limit))
  }

  /** Conversation metadata from the sealed index. */
  async meta(): Promise<ConversationIndexEntry> {
    return this.store.getConversationMeta(this.session.sessionId)
  }

  /** Stores a conversation summary in the sealed index. */
  async setSummary(summary: string): Promise<void> {
    await this.store.updateConversationMeta(this.session.sessionId, { summary })
  }
}

// ---------------------------------------------------------------------------
// Verification
// ---------------------------------------------------------------------------

export interface VerificationCheck {
  readonly name: string
  readonly ok: boolean
  readonly code?: string
  readonly reason?: string
}

export interface EstablishmentVerifyReport {
  readonly ok: boolean
  readonly checks: readonly VerificationCheck[]
}

export interface ChainVerifyReport {
  readonly ok: boolean
  /** index of the first entry whose prevChain does not link */
  readonly breakIndex: number | null
  readonly reason?: string
}

/**
 * Recomputes the establishment from stored artifacts (the signed bundle,
 * both ciphertexts, both signatures) and compares the root against the live
 * session's ORIGINAL establishment root. Runs on the responder side, which
 * holds the decapsulation keys.
 */
export function verifySessionEstablishment(
  identity: ChatIdentity,
  prekeys: PrekeyStore,
  message: InitialEstablishmentMessage,
  session: ConversationSession
): EstablishmentVerifyReport {
  const checks: VerificationCheck[] = []
  const check = (name: string, ok: boolean, code?: string, reason?: string): void => {
    checks.push(ok ? { name, ok } : { name, ok, code, reason })
  }
  const isResponder = session.role === 'responder'
  check('session-role', isResponder, 'chatvault/invalid-argument', 'establishment replay runs on the responder side')
  const record = prekeys.lookup(message.prekeyId)
  check('prekey-known', record !== undefined, 'chatvault/session-expired', 'prekey id is not held by this store')
  const storedBundle = record?.bundle ?? null
  check('bundle-published', storedBundle !== null, 'chatvault/handshake-failed', 'no signed bundle for this prekey')
  check(
    'bundle-hash',
    storedBundle !== null && constantTimeEqual(prekeyBundleHash(storedBundle), message.bundleHash),
    'chatvault/handshake-failed',
    'initial message binds a different bundle than the one stored'
  )
  check(
    'bundle-signature',
    storedBundle !== null && verifyPrekeyBundle(storedBundle),
    'chatvault/handshake-failed',
    'stored bundle signature does not verify'
  )
  check(
    'initiator-signature',
    verifyBytes(message.initiatorSigPub, initialMessageDigest(message), message.signature),
    'chatvault/handshake-failed',
    'initiator signature over the initial message failed'
  )

  if (isResponder && record && storedBundle) {
    try {
      const ss1 = agree(identity.secret.kemSecretKey, identity.public.kemPublicKey, message.initiatorDhPub)
      const ss2 = agree(record.kem.secretKey, record.kem.publicKey, message.initiatorDhPub)
      const recomputed = deriveEstablishmentRoot({
        sessionId: message.sessionId,
        bundleHash: message.bundleHash,
        initiatorDhPub: message.initiatorDhPub,
        initiatorPublic: { kemPublicKey: message.initiatorKemPub, sigPublicKey: message.initiatorSigPub },
        ratchetWindow: message.ratchetWindow,
        establishedAt: message.establishedAt,
        ss1,
        ss2
      })
      // The live root is gone (forward secrecy); the retained digest still
      // binds the replay to the session that was established.
      const ok = constantTimeEqual(
        domainHash(ESTABLISHMENT_ROOT_DIGEST_LABEL, recomputed),
        session.establishment.rootDigest
      )
      zeroize(ss1, ss2, recomputed)
      check('root-recompute', ok, 'chatvault/chain-broken', 'recomputed root does not match the live session root')
    } catch (cause) {
      check(
        'root-recompute',
        false,
        'chatvault/handshake-failed',
        cause instanceof Error ? cause.message : String(cause)
      )
    }
  }
  return { ok: checks.every((entry) => entry.ok), checks }
}

/**
 * Strict hash-chain linkage over decrypted transcript entries: the first
 * entry commits to the genesis head and every later entry commits to its
 * predecessor's chain hash. A dropped, reordered, duplicated or edited
 * message breaks it.
 */
export function verifyTranscriptChain(entries: readonly { prevChain: string; chainHash: string }[]): ChainVerifyReport {
  if (entries.length === 0) return { ok: true, breakIndex: null }
  if (entries[0]!.prevChain !== CHAIN_GENESIS) {
    return { ok: false, breakIndex: 0, reason: 'first message does not commit to the chain genesis' }
  }
  for (let i = 1; i < entries.length; i++) {
    if (entries[i]!.prevChain !== entries[i - 1]!.chainHash) {
      return { ok: false, breakIndex: i, reason: `entry ${i} does not commit to entry ${i - 1}` }
    }
  }
  return { ok: true, breakIndex: null }
}

export interface SafetyCard {
  readonly sessionId: string
  readonly role: SessionRole
  readonly safetyNumber: string
  readonly peerFingerprint: string
  readonly selfFingerprint: string | null
  readonly establishedAt: number
  readonly sessionTag: string
}

/** Trust-dialog payload: compare the safety number with the peer out of band. */
export function exportSafetyCard(session: ConversationSession, selfPublic?: ChatIdentityPublic): SafetyCard {
  return {
    sessionId: session.sessionId,
    role: session.role,
    safetyNumber: session.safetyNumber,
    peerFingerprint: session.peerFingerprint,
    selfFingerprint: selfPublic ? identityFingerprint(selfPublic) : null,
    establishedAt: session.establishedAt,
    sessionTag: toHex(session.sessionTag())
  }
}

/** Two cards describe the same conversation when id and safety number agree. */
export function safetyCardsMatch(a: SafetyCard, b: SafetyCard): boolean {
  return a.sessionId === b.sessionId && a.safetyNumber === b.safetyNumber
}

// ---------------------------------------------------------------------------
// Device migration (sealed session export / import)
// ---------------------------------------------------------------------------

export const SESSION_EXPORT_FORMAT = 'chatvault/session-migration/1'
const SESSION_EXPORT_KEY_INFO = 'chatvault/session-migration-key'

interface SessionExportState {
  readonly sessionId: string
  readonly role: SessionRole
  readonly peerFingerprint: string
  readonly safetyNumber: string
  readonly establishedAt: number
  readonly window: number
  readonly chainHead: string
  readonly sendSeq: number
  readonly prekeyId: string | null
  readonly rekey: { readonly maxChainLength: number }
  readonly peerPublic: { readonly kemPublicKey: string; readonly sigPublicKey: string }
  readonly selfPublic: { readonly kemPublicKey: string; readonly sigPublicKey: string }
  readonly ratchet: RatchetSnapshot
  readonly establishment: {
    /** Digest of the establishment root; the root itself is never exported. */
    readonly rootDigest: string
    readonly ourDhPublic: string
    readonly remoteDhPub: string | null
    /** Legacy sealed exports (pre-digest format): accepted on import, then zeroized. */
    readonly rootKey?: string
    readonly ourDhSecret?: string
  }
}

export interface SessionExportOptions {
  /** scrypt parameters (tests lower the cost; floors are enforced on import). */
  readonly kdfParams?: KdfParams
  readonly env?: Partial<ChatVaultEnv>
}

/**
 * Exports the live session - ratchet snapshot (root key, DH secret, chain
 * keys, counters), establishment secrets and the chain head - sealed under a
 * passphrase-derived key. Only the sealed state carries secrets.
 */
export async function exportSession(
  session: ConversationSession,
  selfPublic: ChatIdentityPublic,
  passphrase: string,
  opts: SessionExportOptions = {}
): Promise<string> {
  if (typeof passphrase !== 'string' || passphrase.length === 0) {
    throw new ChatVaultError('chatvault/invalid-argument', 'passphrase must be a non-empty string')
  }
  const params = opts.kdfParams ?? defaultParamsFor('scrypt', 32)
  if (
    params.kdf !== 'scrypt' ||
    typeof params.saltHex !== 'string' ||
    params.saltHex.length < 16 ||
    !Number.isInteger(params.length) ||
    !Number.isInteger(params.n) ||
    !Number.isInteger(params.r) ||
    !Number.isInteger(params.p)
  ) {
    throw new ChatVaultError('chatvault/invalid-argument', 'kdf parameters must be a complete scrypt envelope')
  }
  const masterKey = scryptDerive(passphrase, fromHex(params.saltHex), params.length, {
    n: params.n,
    r: params.r,
    p: params.p
  })
  const kek = hkdfSha256(masterKey, utf8('chatvault/migration'), utf8(SESSION_EXPORT_KEY_INFO), 32)
  zeroize(masterKey)
  const state: SessionExportState = {
    sessionId: session.sessionId,
    role: session.role,
    peerFingerprint: session.peerFingerprint,
    safetyNumber: session.safetyNumber,
    establishedAt: session.establishedAt,
    window: session.window,
    chainHead: session.chainHead,
    sendSeq: session.currentSendSeq(),
    prekeyId: session.prekeyId,
    rekey: { maxChainLength: session.rekey.maxChainLength },
    peerPublic: { kemPublicKey: b64u(session.peerPublic.kemPublicKey), sigPublicKey: b64u(session.peerPublic.sigPublicKey) },
    selfPublic: { kemPublicKey: b64u(selfPublic.kemPublicKey), sigPublicKey: b64u(selfPublic.sigPublicKey) },
    ratchet: session.ratchet.snapshot(),
    establishment: {
      rootDigest: toHex(session.establishment.rootDigest),
      ourDhPublic: toHex(session.establishment.ourDhPublicKey),
      remoteDhPub: session.establishment.remoteDhPub === null ? null : toHex(session.establishment.remoteDhPub)
    }
  }
  const nonce = resolveChatVaultEnv(opts.env).random.bytes(24)
  const box = aeadSeal(
    'xchacha20-poly1305',
    kek,
    nonce,
    utf8(JSON.stringify(state)),
    utf8(SESSION_EXPORT_FORMAT)
  )
  zeroize(kek)
  return JSON.stringify({
    format: SESSION_EXPORT_FORMAT,
    kdf: { ...params, saltHex: params.saltHex },
    sealedState: b64u(serializeSealedBox(box))
  })
}

/**
 * Restores a migrated session. The ratchet resumes exactly where it left
 * off; pending out-of-order deliveries still inside the skipped window are
 * not recoverable (the peer must retransmit). A wrong passphrase or a
 * state whose safety number does not match its identities raises a typed
 * error.
 */
export async function importSession(exported: string, passphrase: string): Promise<ConversationSession> {
  const envelope = jsonObject(exported, 'session export')
  if (envelope['format'] !== SESSION_EXPORT_FORMAT) {
    throw new ChatVaultError('chatvault/invalid-argument', 'unknown session export format', {
      format: envelope['format']
    })
  }
  const paramsRaw = envelope['kdf']
  if (typeof paramsRaw !== 'object' || paramsRaw === null) {
    throw new ChatVaultError('chatvault/invalid-argument', 'session export is missing its kdf envelope')
  }
  const params = paramsRaw as KdfParams
  if (params.kdf !== 'scrypt' || typeof params.saltHex !== 'string') {
    throw new ChatVaultError('chatvault/invalid-argument', 'session export kdf must be scrypt')
  }
  const sealedText = envelope['sealedState']
  if (typeof sealedText !== 'string') {
    throw new ChatVaultError('chatvault/invalid-argument', 'session export is missing its sealed state')
  }
  let masterKey: Uint8Array
  try {
    masterKey = await deriveWithParams(passphrase, params)
  } catch (cause) {
    throw new ChatVaultError('chatvault/invalid-argument', 'session export kdf parameters rejected', {}, cause)
  }
  const kek = hkdfSha256(masterKey, utf8('chatvault/migration'), utf8(SESSION_EXPORT_KEY_INFO), 32)
  zeroize(masterKey)
  let plain: Uint8Array
  try {
    const box = parseSealedBox('xchacha20-poly1305', fromB64Url(sealedText))
    plain = aeadOpen(box, kek, utf8(SESSION_EXPORT_FORMAT))
  } catch (cause) {
    throw new ChatVaultError('chatvault/bad-passphrase', 'session export failed to open - wrong passphrase', {}, cause)
  } finally {
    zeroize(kek)
  }
  let state: SessionExportState
  try {
    state = JSON.parse(fromUtf8(plain)) as SessionExportState
  } catch (cause) {
    throw new ChatVaultError('chatvault/record-corrupt', 'sealed session state is not valid JSON', {}, cause)
  } finally {
    zeroize(plain)
  }
  if (
    !state ||
    typeof state !== 'object' ||
    typeof state.sessionId !== 'string' ||
    (state.role !== 'initiator' && state.role !== 'responder') ||
    !state.peerPublic ||
    !state.selfPublic ||
    !state.ratchet ||
    !state.establishment ||
    typeof state.safetyNumber !== 'string' ||
    !Number.isSafeInteger(state.window) ||
    !Number.isSafeInteger(state.sendSeq)
  ) {
    throw new ChatVaultError('chatvault/record-corrupt', 'sealed session state is structurally invalid')
  }

  try {
    const peerPublic: ChatIdentityPublic = {
      kemPublicKey: fromB64Url(state.peerPublic.kemPublicKey),
      sigPublicKey: fromB64Url(state.peerPublic.sigPublicKey)
    }
    const selfPublic: ChatIdentityPublic = {
      kemPublicKey: fromB64Url(state.selfPublic.kemPublicKey),
      sigPublicKey: fromB64Url(state.selfPublic.sigPublicKey)
    }
    const recomputed = identitySafetyNumber(selfPublic, peerPublic)
    if (recomputed !== state.safetyNumber) {
      throw new ChatVaultError('chatvault/record-corrupt', 'safety number does not match the exported identities', {
        expected: state.safetyNumber,
        recomputed
      })
    }
    const ratchet = ConversationRatchet.fromSnapshot(state.ratchet, state.window)
    /* Legacy sealed exports carried the establishment root and DH secret.
     * Reduce them to the digest form and zeroize them immediately. */
    let rootDigest: Uint8Array
    if (typeof state.establishment.rootDigest === 'string') {
      rootDigest = fromHex(state.establishment.rootDigest)
    } else if (typeof state.establishment.rootKey === 'string') {
      const legacyRoot = fromHex(state.establishment.rootKey)
      rootDigest = domainHash(ESTABLISHMENT_ROOT_DIGEST_LABEL, legacyRoot)
      zeroize(legacyRoot)
    } else {
      ratchet.dispose()
      throw new ChatVaultError('chatvault/record-corrupt', 'sealed establishment state has no root digest')
    }
    if (typeof state.establishment.ourDhSecret === 'string') zeroize(fromHex(state.establishment.ourDhSecret))
    return new ConversationSession({
      sessionId: state.sessionId,
      role: state.role,
      ratchet,
      peerFingerprint: state.peerFingerprint,
      safetyNumber: state.safetyNumber,
      peerPublic,
      establishedAt: state.establishedAt,
      window: state.window,
      rekey: { maxChainLength: state.rekey.maxChainLength },
      prekeyId: state.prekeyId,
      establishment: {
        role: state.role,
        rootDigest,
        ourDhPublicKey: fromHex(state.establishment.ourDhPublic),
        remoteDhPub: state.establishment.remoteDhPub === null ? null : fromHex(state.establishment.remoteDhPub)
      },
      chainHead: state.chainHead,
      sendSeq: state.sendSeq
    })
  } catch (cause) {
    if (isChatVaultError(cause)) throw cause
    throw new ChatVaultError('chatvault/record-corrupt', 'sealed session state failed to restore', {}, cause)
  }
}

// ---------------------------------------------------------------------------
// JSON transport helpers
// ---------------------------------------------------------------------------

function jsonObject(text: string, what: string): Record<string, unknown> {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch (cause) {
    throw new ChatVaultError('chatvault/handshake-failed', `${what} is not valid JSON`, {}, cause)
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new ChatVaultError('chatvault/handshake-failed', `${what} JSON is not an object`)
  }
  return parsed as Record<string, unknown>
}

function jsonString(r: Record<string, unknown>, name: string, what: string): string {
  const value = r[name]
  if (typeof value !== 'string' || value.length === 0) {
    throw new ChatVaultError('chatvault/handshake-failed', `${what} field ${name} is missing or empty`)
  }
  return value
}

function jsonNumber(r: Record<string, unknown>, name: string, what: string): number {
  const value = r[name]
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
    throw new ChatVaultError('chatvault/handshake-failed', `${what} field ${name} is not a safe integer`)
  }
  return value
}

function jsonBytes(r: Record<string, unknown>, name: string, what: string): Uint8Array {
  try {
    return fromB64Url(jsonString(r, name, what))
  } catch (cause) {
    if (isChatVaultError(cause)) throw cause
    throw new ChatVaultError('chatvault/handshake-failed', `${what} field ${name} is not base64url`, {}, cause)
  }
}
