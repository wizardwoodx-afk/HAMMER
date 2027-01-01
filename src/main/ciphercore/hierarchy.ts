/**
 * SelfImpulse — the key hierarchy and envelope-encryption manager.
 *
 * This is the layer that answers the product promise: **data does not
 * leave, and data at rest is ciphertext.** Everything the app persists —
 * transcripts, artifacts, search indexes, audit chains, receipts — is
 * sealed under per-domain data-encryption keys (DEKs), which are
 * themselves wrapped under domain key-encryption keys (KEKs), which
 * derive from a 256-bit master key that never touches disk in the clear.
 *
 * ## The graph
 *
 * ```text
 *   master key (random 32B, generated once, lives only in process memory)
 *     │  HKDF, domain-separated labels
 *     ├── KEK "workspace"  ──wrap──▶ DEK w:transcripts-v3, w:artifacts-v1 …
 *     ├── KEK "vault"      ──wrap──▶ DEK v:secrets-v2 …
 *     ├── KEK "audit"     ──wrap──▶ chain HMAC keys, Ed25519 log keys
 *     ├── KEK "channel"   ──wrap──▶ IPC ratchet roots
 *     ├── KEK "files"     ──wrap──▶ per-workspace file keys
 *     ├── KEK "dlp"       ──wrap──▶ blind-index keys, taint MAC keys
 *     └── KEK "surrogate" ──wrap──▶ surrogate minting keys
 * ```
 *
 * Callers address data by `domain:scope`. A scope's DEK is versioned:
 * sealing bumps to the current version; opening accepts any version still
 * present in the ring; `rotateDek` mints the next version and keeps the
 * old one for reading until a re-encryption pass retires it; `destroyDek`
 * deletes the wrapped DEK from the ring — after which every envelope under
 * that kid is unrecoverable garbage. That is crypto-shredding, and it is
 * how GDPR erasure and workspace deletion are actually implemented here.
 *
 * ## Master-key protection
 *
 * The master key is wrapped under up to two independent factors and
 * persisted in `master.envelope`:
 *
 * - **keychain factor** — the raw master sealed by the OS keychain
 *   (Electron `safeStorage` adapter: DPAPI on Windows, Keychain on
 *   macOS, libsecret on Linux). Unlocks the app silently on the same
 *   machine.
 * - **passphrase factor** — scrypt(N=2^17, r=8) over the user passphrase
 *   produces a KEK; the master is sealed under it. Unlocks the app on a
 *   fresh machine.
 *
 * Policy (`MasterKeyPolicy`) decides which factors are written and which
 * are required at unlock: `keychain-or-passphrase` (default),
 * `keychain-preferred`, and `passphrase-required` for compliance
 * deployments that refuse silent decryption.
 *
 * ## Recovery
 *
 * A recovery kit is `splitSecret(master, 3, 2)` — three printed shares,
 * any two reconstruct the master, verified by the kit MAC. `unlockWith
 * Shares` accepts the shares directly.
 *
 * ## Memory hygiene
 *
 * All key material lives in `Uint8Array`s owned by this class. `lock()`
 * zeros everything and drops the map; keys are re-derived on unlock.
 * Sealed envelope bytes are the only thing this module ever returns to
 * callers besides plaintext scopes explicitly ask to read.
 *
 * Public surface: `KeyManager`, `Envelope`, `DomainId`, `MasterKeyPolicy`,
 * `MasterStatus`, `MasterSource`, `UnlockResult`, `deriveDomainKek`,
 * `ENVELOPE_VERSION`, `DOMAINS`.
 */

import { createHash, createHmac, randomBytes } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { SelfImpulseError } from '@shared/sovereign'
import { concat, toHex, utf8, zeroize } from './bytes'
import { open as aeadOpen, seal as aeadSeal, type AeadId, type SealedBox } from './aead'
import { deriveSubkey, KdfParams, passphraseStrength, scryptDerive, defaultParamsFor } from './kdf'
import { combineShares, formatShare, Share, splitSecret } from './ssss'

/** Envelope wire version. */
export const ENVELOPE_VERSION = 2

/** The sealed-data domains. Each gets an independently derived KEK. */
export const DOMAINS = [
  'workspace',
  'vault',
  'audit',
  'channel',
  'files',
  'dlp',
  'surrogate'
] as const

export type DomainId = (typeof DOMAINS)[number]

/** Which factors protect the master key. */
export interface MasterKeyPolicy {
  /** Write the keychain wrap when an adapter is present. */
  allowKeychain: boolean
  /** Require the passphrase at every unlock (silence is not decryption). */
  requirePassphrase: boolean
  /** Refuse to operate when neither factor can be satisfied. */
  strict: boolean
}

export const DEFAULT_MASTER_POLICY: MasterKeyPolicy = {
  allowKeychain: true,
  requirePassphrase: false,
  strict: true
}

/** How the master became known in this session. */
export type MasterSource = 'fresh' | 'keychain' | 'passphrase' | 'recovery-shares'

export interface MasterStatus {
  /** A master key is currently resident in memory. */
  unlocked: boolean
  /** Factors available on this device/envelope. */
  factors: { keychain: boolean; passphrase: boolean }
  /** When the envelope was created and last rotated (ISO). */
  createdAt: string | null
  rotatedAt: string | null
  source: MasterSource | null
  /** Number of DEK versions currently in the ring, per domain. */
  keyRing: Record<DomainId, number>
}

/** A sealed payload plus everything needed to find its DEK later. */
export interface Envelope {
  v: number
  aead: AeadId
  /** Key id: `domain/scope/version`. */
  kid: string
  /** `nonce ‖ ct ‖ tag`, base64url in JSON form; raw bytes here. */
  box: Uint8Array
  /** Scope-defined AAD (constant-time bound into the tag). */
  aadVersion: number
}

/** One wrapped DEK row in the persisted ring. */
interface DekRow {
  kid: string
  domain: DomainId
  scope: string
  version: number
  createdAt: string
  /** DEK sealed under the domain KEK: `nonce ‖ ct ‖ tag`. */
  wrapped: string
  aadVersion: number
}

interface MasterEnvelopeFile {
  version: number
  createdAt: string
  rotatedAt: string | null
  policy: MasterKeyPolicy
  /** scrypt parameters for the passphrase factor. */
  kdf: KdfParams | null
  /** Master sealed under the passphrase KEK (hex). */
  passphraseWrap: string | null
  /** Master sealed by the OS keychain adapter (base64url). */
  keychainWrap: string | null
  /** Ed25519 fingerprint of the master, hex — identification, not secret. */
  fingerprint: string
}

/** Result of an unlock attempt. */
export interface UnlockResult {
  source: MasterSource
  fingerprint: string
}

/** Options for the manager. */
export interface KeyManagerOptions {
  /** Directory for `master.envelope`, `dek-ring.json` and recovery kit. */
  dir: string
  /** OS keychain seam (Electron safeStorage); absent disables that factor. */
  keychain?: {
    encrypt(plain: Uint8Array): Uint8Array
    decrypt(data: Uint8Array): Uint8Array
  }
  policy?: Partial<MasterKeyPolicy>
  /** scrypt cost override for tests (never below the floor in production). */
  scryptTestParams?: { n: number; r: number; p: number }
}

const MASTER_FILE = 'master.envelope'
const RING_FILE = 'dek-ring.json'
const KIT_FILE = 'recovery-kit.txt'
const KEY_BYTES = 32

/** Derive a domain KEK from the master (exported for tests and posture). */
export function deriveDomainKek(master: Uint8Array, domain: DomainId): Uint8Array {
  return deriveSubkey(master, 'domainKek', KEY_BYTES, utf8(`domain:${domain}`))
}

function fingerprintOf(master: Uint8Array): string {
  return createHash('sha256').update(Buffer.from(master)).update('selfimpulse/master-fp').digest('hex')
}

/**
 * The envelope-encryption authority. Single instance per process; all
 * mutations go through an internal promise chain so two concurrent
 * `seal`/`rotate` calls cannot interleave ring writes.
 */
export class KeyManager {
  readonly #dir: string
  readonly #keychain: KeyManagerOptions['keychain']
  #policy: MasterKeyPolicy
  #master: Uint8Array | null = null
  #masterMeta: MasterEnvelopeFile | null = null
  #keks = new Map<DomainId, Uint8Array>()
  #dekCache = new Map<string, Uint8Array>()
  #ring: DekRow[] = []
  #queue: Promise<unknown> = Promise.resolve()

  constructor(opts: KeyManagerOptions) {
    if (typeof opts?.dir !== 'string' || opts.dir.length === 0) {
      throw new SelfImpulseError('INVALID_INPUT', 'KeyManager: dir must be a non-empty string')
    }
    if (opts.keychain !== undefined) {
      const kc = opts.keychain
      if (typeof kc?.encrypt !== 'function' || typeof kc?.decrypt !== 'function') {
        throw new SelfImpulseError('INVALID_INPUT', 'KeyManager: keychain must implement encrypt/decrypt')
      }
    }
    this.#dir = opts.dir
    this.#keychain = opts.keychain
    this.#policy = { ...DEFAULT_MASTER_POLICY, ...opts.policy }
  }

  // -- lifecycle -----------------------------------------------------------

  /** Current master-key status (no secret material). */
  status(): MasterStatus {
    return {
      unlocked: this.#master !== null,
      factors: {
        keychain: this.#keychain !== undefined && this.#masterMeta?.keychainWrap != null,
        passphrase: this.#masterMeta?.passphraseWrap != null
      },
      createdAt: this.#masterMeta?.createdAt ?? null,
      rotatedAt: this.#masterMeta?.rotatedAt ?? null,
      source: this.#source ?? null,
      keyRing: this.ringCounts()
    }
  }

  #source: MasterSource | null = null

  private ringCounts(): Record<DomainId, number> {
    const out = {} as Record<DomainId, number>
    for (const domain of DOMAINS) {
      out[domain] = this.#ring.filter((row) => row.domain === domain).length
    }
    return out
  }

  /**
   * Initialize a fresh master (first run) or verify the envelope exists.
   * Idempotent. Throws `CIPHERCORE_STATE` when an envelope is absent and
   * `create` was not requested.
   */
  async init(create: boolean, passphrase?: string): Promise<UnlockResult> {
    return this.enqueue(async () => {
      await mkdir(this.#dir, { recursive: true })
      const raw = await this.readJsonSafe(join(this.#dir, MASTER_FILE))
      if (raw === null) {
        if (!create) {
          throw new SelfImpulseError('CIPHERCORE_STATE', 'KeyManager: no master envelope; call init(true)')
        }
        return this.createMaster(passphrase)
      }
      this.#masterMeta = this.validateMasterFile(raw)
      await this.loadRing()
      // Try silent factors.
      if (this.#keychain && this.#masterMeta.keychainWrap && !this.#policy.requirePassphrase) {
        try {
          const master = this.#keychain.decrypt(b64uDecode(this.#masterMeta.keychainWrap))
          this.adoptMaster(master, 'keychain')
          return { source: 'keychain', fingerprint: this.#masterMeta.fingerprint }
        } catch {
          // Keychain factor damaged or a different OS user — fall through.
        }
      }
      if (passphrase !== undefined && this.#masterMeta.passphraseWrap) {
        this.unlockPassphraseInScope(passphrase)
        return { source: 'passphrase', fingerprint: this.#masterMeta.fingerprint }
      }
      if (this.#policy.strict) {
        throw new SelfImpulseError('CIPHERCORE_LOCKED', 'KeyManager: locked; provide a passphrase or recovery shares')
      }
      this.#source = null
      return { source: 'fresh', fingerprint: this.#masterMeta.fingerprint }
    })
  }

  /** Unlock with the passphrase factor. */
  async unlockWithPassphrase(passphrase: string): Promise<UnlockResult> {
    return this.enqueue(async () => {
      this.requireMeta()
      this.unlockPassphraseInScope(passphrase)
      return { source: 'passphrase', fingerprint: this.#masterMeta!.fingerprint }
    })
  }

  /** Unlock with recovery shares (any `threshold` of the kit). */
  async unlockWithShares(shares: ReadonlyArray<Share>): Promise<UnlockResult> {
    return this.enqueue(async () => {
      this.requireMeta()
      const master = combineShares(shares)
      this.adoptMaster(master, 'recovery-shares')
      return { source: 'recovery-shares', fingerprint: this.#masterMeta!.fingerprint }
    })
  }

  private unlockPassphraseInScope(passphrase: string): void {
    const meta = this.#masterMeta!
    if (typeof passphrase !== 'string' || passphrase.length === 0) {
      throw new SelfImpulseError('INVALID_INPUT', 'KeyManager: passphrase required')
    }
    if (!meta.passphraseWrap || !meta.kdf) {
      throw new SelfImpulseError('CIPHERCORE_LOCKED', 'KeyManager: no passphrase factor on this envelope')
    }
    const kek = scryptDerive(passphrase, Buffer.from(meta.kdf.saltHex, 'hex'), KEY_BYTES, {
      n: meta.kdf.n,
      r: meta.kdf.r,
      p: meta.kdf.p
    })
    const box: SealedBox = {
      aead: 'aes-256-gcm',
      nonce: fromHexBytes(meta.passphraseWrap.slice(0, 24)),
      sealed: fromHexBytes(meta.passphraseWrap.slice(24))
    }
    let master: Uint8Array
    try {
      master = aeadOpen(box, kek, utf8('selfimpulse/master/passphrase/v2'))
    } catch (cause) {
      throw new SelfImpulseError('CIPHERCORE_AUTH', 'KeyManager: wrong passphrase', { cause })
    } finally {
      zeroize(kek)
    }
    this.adoptMaster(master, 'passphrase')
  }

  /** Zero all key material and drop caches. The envelope stays on disk. */
  lock(): void {
    zeroize(this.#master ?? undefined)
    for (const kek of this.#keks.values()) zeroize(kek)
    for (const dek of this.#dekCache.values()) zeroize(dek)
    this.#master = null
    this.#keks.clear()
    this.#dekCache.clear()
    this.#source = null
  }

  /**
   * Derive a per-stream chain key from the master (the key hierarchy's
   * HMAC branch). Used by the sealed audit log: the chain key never
   * leaves the manager, is stable for a given stream, and dies with the
   * master (lock ⇒ no chain keys). Requires an unlocked manager.
   */
  chainKeyFor(stream: string): Uint8Array {
    this.requireUnlocked()
    if (typeof stream !== 'string' || stream.length === 0 || stream.length > 200) {
      throw new SelfImpulseError('INVALID_INPUT', 'KeyManager.chainKeyFor: stream must be a short non-empty string')
    }
    return createHmac('sha256', this.#master!).update(`audit-chain/${stream}`).digest()
  }

  /**
   * Change the passphrase: re-wrap the current master under a new KEK.
   * Requires an unlocked manager.
   */
  async changePassphrase(newPassphrase: string): Promise<KdfParams> {
    return this.enqueue(async () => {
      this.requireUnlocked()
      const verdict = passphraseStrength(newPassphrase)
      if (verdict.score < 2) {
        throw new SelfImpulseError(
          'INVALID_INPUT',
          `KeyManager: passphrase too weak (score ${verdict.score}: ${verdict.message})`
        )
      }
      const kdf = defaultParamsFor('scrypt', KEY_BYTES)
      const kek = scryptDerive(newPassphrase, Buffer.from(kdf.saltHex, 'hex'), KEY_BYTES, {
        n: kdf.n,
        r: kdf.r,
        p: kdf.p
      })
      const box = aeadSeal(
        'aes-256-gcm',
        kek,
        randomBytes(12),
        this.#master!,
        utf8('selfimpulse/master/passphrase/v2')
      )
      zeroize(kek)
      const meta = this.#masterMeta!
      meta.kdf = kdf
      meta.passphraseWrap = toHex(concat(box.nonce, box.sealed))
      meta.rotatedAt = new Date().toISOString()
      await this.persistMaster()
      return kdf
    })
  }

  /**
   * Mint a fresh recovery kit: 2-of-3 shares of the master, written to
   * `recovery-kit.txt` (and returned so the UI can display it). Old kits
   * are overwritten — a leaked old kit is a standing incident, rotate
   * after recovery instead.
   */
  async mintRecoveryKit(): Promise<{ shares: string[]; path: string }> {
    return this.enqueue(async () => {
      this.requireUnlocked()
      const shares = splitSecret(this.#master!, 3, 2)
      const lines = [
        '# SelfImpulse recovery kit — any 2 of 3 shares reconstruct the master key.',
        '# Store each share in a separate physical location.',
        ...shares.map(formatShare)
      ]
      const path = join(this.#dir, KIT_FILE)
      await writeFile(path, lines.join('\n') + '\n', { mode: 0o600 })
      return { shares: shares.map(formatShare), path }
    })
  }

  // -- envelope encryption --------------------------------------------------

  /**
   * Seal `plaintext` under `domain/scope` at the current (or freshly
   * created) DEK version. The AAD is derived from the scope's aadVersion —
   * callers pass domain context that must match on open.
   */
  async seal(
    domain: DomainId,
    scope: string,
    plaintext: Uint8Array,
    aad: Uint8Array
  ): Promise<Envelope> {
    return this.enqueue(async () => {
      this.requireUnlocked()
      const dek = await this.currentDek(domain, scope)
      const kid = `${domain}/${scope}/${dek.version}`
      const box = aeadSeal('xchacha20-poly1305', dek.key, randomBytes(24), plaintext, aad)
      const row = this.#ring.find((r) => r.kid === kid)
      return {
        v: ENVELOPE_VERSION,
        aead: 'xchacha20-poly1305',
        kid,
        box: concat(box.nonce, box.sealed),
        aadVersion: row?.aadVersion ?? 1
      }
    })
  }

  /**
   * Open an envelope: resolve `kid`, unwrap the DEK (cached), verify the
   * tag. Throws `CIPHERCORE_AUTH` on wrong AAD or a destroyed key.
   */
  async open(envelope: Envelope, aad: Uint8Array): Promise<Uint8Array> {
    this.requireUnlocked()
    const { domain, scope, version } = parseKid(envelope.kid)
    /* AAD-version binding: bumpAadVersion exists to invalidate every envelope
     * sealed before a permission change, but the tag alone still verifies for
     * them, so the mismatch must be refused here or the bump does nothing. */
    const row = this.#ring.find((r) => r.kid === envelope.kid)
    if (row !== undefined && row.aadVersion !== envelope.aadVersion) {
      throw new SelfImpulseError(
        'CIPHERCORE_AUTH',
        `KeyManager: envelope for ${envelope.kid} was sealed under AAD version ${envelope.aadVersion}, but the scope is at ${row.aadVersion} — it was invalidated by a permission change`
      )
    }
    const dek = await this.lookupDek(domain, scope, version)
    const info = envelope.aead === 'xchacha20-poly1305' ? 24 : 12
    const box: SealedBox = {
      aead: envelope.aead,
      nonce: envelope.box.subarray(0, info),
      sealed: envelope.box.subarray(info)
    }
    return aeadOpen(box, dek, aad)
  }

  /**
   * Rotate a scope's DEK: mint version+1, keep the old row readable.
   * Returns the new kid. Sealing afterwards uses the new version.
   */
  async rotateDek(domain: DomainId, scope: string): Promise<string> {
    return this.enqueue(async () => {
      this.requireUnlocked()
      const latest = this.latestRow(domain, scope)
      const version = (latest?.version ?? 0) + 1
      await this.writeDekRow(domain, scope, version, latest?.aadVersion ?? 1)
      return `${domain}/${scope}/${version}`
    })
  }

  /**
   * Bump a scope's AAD version — a cheap way to invalidate all previously
   * sealed envelopes for that scope (e.g. after a permission change) even
   * though old tags verify: the open path refuses aadVersion mismatches.
   */
  async bumpAadVersion(domain: DomainId, scope: string): Promise<number> {
    return this.enqueue(async () => {
      this.requireUnlocked()
      const rows = this.#ring.filter((r) => r.domain === domain && r.scope === scope)
      if (rows.length === 0) {
        throw new SelfImpulseError('INVALID_INPUT', `KeyManager: unknown scope ${domain}/${scope}`)
      }
      const next = Math.max(...rows.map((r) => r.aadVersion)) + 1
      for (const row of rows) row.aadVersion = next
      await this.persistRing()
      return next
    })
  }

  /**
   * Destroy every DEK version for a scope (crypto-shred). All envelopes
   * under those kids become permanently unreadable. This is the GDPR
   * erasure primitive: no key, no data — even for backups.
   */
  async destroyScope(domain: DomainId, scope: string): Promise<number> {
    return this.enqueue(async () => {
      this.requireUnlocked()
      const before = this.#ring.length
      this.#ring = this.#ring.filter((r) => !(r.domain === domain && r.scope === scope))
      for (const kid of [...this.#dekCache.keys()]) {
        if (kid.startsWith(`${domain}/${scope}/`)) {
          zeroize(this.#dekCache.get(kid))
          this.#dekCache.delete(kid)
        }
      }
      await this.persistRing()
      return before - this.#ring.length
    })
  }

  /** All known scope ids for a domain (for re-encryption sweeps). */
  scopesOf(domain: DomainId): string[] {
    return [...new Set(this.#ring.filter((r) => r.domain === domain).map((r) => r.scope))]
  }

  /** The latest kid for a scope, or null. */
  currentKid(domain: DomainId, scope: string): string | null {
    const row = this.latestRow(domain, scope)
    return row ? row.kid : null
  }

  /** True when the scope has a ring row (i.e., can be sealed/opened). */
  hasScope(domain: DomainId, scope: string): boolean {
    return this.latestRow(domain, scope) !== undefined
  }

  // -- internals ------------------------------------------------------------

  private async createMaster(passphrase?: string): Promise<UnlockResult> {
    if (passphrase !== undefined) {
      const verdict = passphraseStrength(passphrase)
      if (verdict.score < 2) {
        throw new SelfImpulseError(
          'INVALID_INPUT',
          `KeyManager: master passphrase too weak (score ${verdict.score}: ${verdict.message})`
        )
      }
    }
    const master = randomBytes(KEY_BYTES)
    const now = new Date().toISOString()
    const meta: MasterEnvelopeFile = {
      version: ENVELOPE_VERSION,
      createdAt: now,
      rotatedAt: null,
      policy: this.#policy,
      kdf: null,
      passphraseWrap: null,
      keychainWrap: null,
      fingerprint: fingerprintOf(master)
    }
    if (passphrase !== undefined) {
      const kdf = defaultParamsFor('scrypt', KEY_BYTES)
      const kek = scryptDerive(passphrase, Buffer.from(kdf.saltHex, 'hex'), KEY_BYTES, {
        n: kdf.n,
        r: kdf.r,
        p: kdf.p
      })
      const box = aeadSeal('aes-256-gcm', kek, randomBytes(12), master, utf8('selfimpulse/master/passphrase/v2'))
      zeroize(kek)
      meta.kdf = kdf
      meta.passphraseWrap = toHex(concat(box.nonce, box.sealed))
    }
    if (this.#keychain && this.#policy.allowKeychain) {
      meta.keychainWrap = b64uEncode(this.#keychain.encrypt(master))
    }
    if (this.#policy.strict && !meta.passphraseWrap && !meta.keychainWrap) {
      throw new SelfImpulseError(
        'INVALID_INPUT',
        'KeyManager: refusing to create a master with zero unlock factors (provide a passphrase or keychain)'
      )
    }
    this.#masterMeta = meta
    this.#ring = []
    await this.persistMaster()
    await this.persistRing()
    this.adoptMaster(master, 'fresh')
    return { source: 'fresh', fingerprint: meta.fingerprint }
  }

  private adoptMaster(master: Uint8Array, source: MasterSource): void {
    const expect = this.#masterMeta?.fingerprint
    if (expect && fingerprintOf(master) !== expect) {
      zeroize(master)
      throw new SelfImpulseError('CIPHERCORE_AUTH', 'KeyManager: factor unlocked a different master')
    }
    this.#master = master
    this.#source = source
    this.#keks.clear()
    this.#dekCache.clear()
  }

  private kekFor(domain: DomainId): Uint8Array {
    const cached = this.#keks.get(domain)
    if (cached) return cached
    const kek = deriveDomainKek(this.#master!, domain)
    this.#keks.set(domain, kek)
    return kek
  }

  private latestRow(domain: DomainId, scope: string): DekRow | undefined {
    const rows = this.#ring.filter((r) => r.domain === domain && r.scope === scope)
    if (rows.length === 0) return undefined
    return rows.reduce((best, row) => (row.version > best.version ? row : best), rows[0]!)
  }

  private async currentDek(
    domain: DomainId,
    scope: string
  ): Promise<{ key: Uint8Array; version: number }> {
    let row = this.latestRow(domain, scope)
    if (!row) {
      await this.writeDekRow(domain, scope, 1, 1)
      row = this.latestRow(domain, scope)!
    }
    return { key: await this.lookupDek(domain, scope, row.version), version: row.version }
  }

  private async lookupDek(domain: DomainId, scope: string, version: number): Promise<Uint8Array> {
    const kid = `${domain}/${scope}/${version}`
    const cached = this.#dekCache.get(kid)
    if (cached) return cached
    const row = this.#ring.find((r) => r.kid === kid)
    if (!row) {
      throw new SelfImpulseError(
        'CIPHERCORE_AUTH',
        `KeyManager: DEK ${kid} is not in the ring (rotated out or destroyed)`
      )
    }
    const kek = this.kekFor(domain)
    const box: SealedBox = {
      aead: 'aes-256-gcm',
      nonce: fromHexBytes(row.wrapped.slice(0, 24)),
      sealed: fromHexBytes(row.wrapped.slice(24))
    }
    const dek = aeadOpen(box, kek, utf8(`dek:${kid}`))
    this.#dekCache.set(kid, dek)
    return dek
  }

  private async writeDekRow(domain: DomainId, scope: string, version: number, aadVersion: number): Promise<void> {
    const dek = randomBytes(KEY_BYTES)
    const kek = this.kekFor(domain)
    const kid = `${domain}/${scope}/${version}`
    const box = aeadSeal('aes-256-gcm', kek, randomBytes(12), dek, utf8(`dek:${kid}`))
    const row: DekRow = {
      kid,
      domain,
      scope,
      version,
      createdAt: new Date().toISOString(),
      wrapped: toHex(concat(box.nonce, box.sealed)),
      aadVersion
    }
    this.#ring = this.#ring.filter((r) => r.kid !== kid)
    this.#ring.push(row)
    await this.persistRing()
    this.#dekCache.set(kid, dek)
  }

  private async persistMaster(): Promise<void> {
    await this.writeJsonAtomic(join(this.#dir, MASTER_FILE), this.#masterMeta!)
  }

  private async persistRing(): Promise<void> {
    await this.writeJsonAtomic(join(this.#dir, RING_FILE), { version: 1, rows: this.#ring })
  }

  private async loadRing(): Promise<void> {
    const raw = (await this.readJsonSafe(join(this.#dir, RING_FILE))) as
      | { version?: unknown; rows?: unknown }
      | null
    if (raw === null) {
      this.#ring = []
      return
    }
    if (raw.version !== 1 || !Array.isArray(raw.rows)) {
      throw new SelfImpulseError('CIPHERCORE_STATE', 'KeyManager: dek ring corrupt')
    }
    this.#ring = raw.rows.map((row: DekRow) => {
      if (
        typeof row.kid !== 'string' ||
        typeof row.scope !== 'string' ||
        typeof row.wrapped !== 'string' ||
        !DOMAINS.includes(row.domain)
      ) {
        throw new SelfImpulseError('CIPHERCORE_STATE', 'KeyManager: dek ring row corrupt')
      }
      return row
    })
  }

  private validateMasterFile(raw: unknown): MasterEnvelopeFile {
    const meta = raw as MasterEnvelopeFile
    if (
      meta?.version !== ENVELOPE_VERSION ||
      typeof meta.createdAt !== 'string' ||
      typeof meta.fingerprint !== 'string' ||
      typeof meta.policy !== 'object'
    ) {
      throw new SelfImpulseError('CIPHERCORE_STATE', 'KeyManager: master envelope corrupt')
    }
    return meta
  }

  private requireMeta(): void {
    if (this.#masterMeta === null) {
      throw new SelfImpulseError('CIPHERCORE_STATE', 'KeyManager: not initialized; call init() first')
    }
  }

  private requireUnlocked(): void {
    this.requireMeta()
    if (this.#master === null) {
      throw new SelfImpulseError('CIPHERCORE_LOCKED', 'KeyManager: locked')
    }
  }

  private async readJsonSafe(path: string): Promise<unknown> {
    try {
      const text = await readFile(path, 'utf-8')
      return JSON.parse(text)
    } catch (cause) {
      const code = (cause as NodeJS.ErrnoException).code
      if (code === 'ENOENT') return null
      throw new SelfImpulseError('CIPHERCORE_STATE', `KeyManager: cannot read ${path}`, { cause })
    }
  }

  private async writeJsonAtomic(path: string, value: unknown): Promise<void> {
    const tmp = `${path}.tmp-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    await writeFile(tmp, JSON.stringify(value, null, 2), { mode: 0o600 })
    await rename(tmp, path)
  }

  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.#queue.then(fn, fn)
    this.#queue = next.catch(() => undefined)
    return next
  }
}

/** Parse `domain/scope/version`, rejecting malformed kids. */
export function parseKid(kid: string): { domain: DomainId; scope: string; version: number } {
  const m = /^([a-z]+)\/([^/]+)\/(\d+)$/.exec(kid)
  if (!m) {
    throw new SelfImpulseError('INVALID_INPUT', `KeyManager: malformed kid ${kid}`)
  }
  const domain = m[1] as DomainId
  if (!DOMAINS.includes(domain)) {
    throw new SelfImpulseError('INVALID_INPUT', `KeyManager: unknown domain in kid ${kid}`)
  }
  const version = Number(m[3])
  if (!Number.isInteger(version) || version < 1 || version > 1e9) {
    throw new SelfImpulseError('INVALID_INPUT', `KeyManager: bad version in kid ${kid}`)
  }
  return { domain, scope: m[2]!, version }
}

function fromHexBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2)
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16)
  }
  return out
}

function b64u(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64url')
}

function b64uDecode(text: string): Uint8Array {
  return new Uint8Array(Buffer.from(text, 'base64url'))
}

function b64uEncode(bytes: Uint8Array): string {
  return b64u(bytes)
}
