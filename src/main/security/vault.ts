/**
 * SelfImpulse — the credential vault.
 *
 * The vault stores provider API keys, channel tokens and other secrets
 * (never artifacts, never transcripts) encrypted at rest, and returns them
 * only to callers inside the main process. Two backends:
 *
 * - **safeStorage** — when the app is wired with Electron's OS-backed
 *   keychain (via the injected {@link SafeStorageAdapter}), encryption and
 *   decryption are delegated to it wholesale.
 * - **aes-gcm-file** — the fallback when no OS keychain is available
 *   (tests, plain node, damaged keychain): AES-256-GCM under a master key
 *   derived with scrypt (N=2^17, r=8, p=1) from a per-device key and a
 *   device salt. The material is loaded through the injected
 *   {@link DeviceKeyStore} when one is supplied (the OS-keychain protection
 *   domain) and only otherwise created as `0600` files beside the entries.
 *   The file fallback is as strong as file permissions: copying the entries
 *   elsewhere without the device key yields authenticated-encryption
 *   garbage, and the module never attempts to outsource trust it does not
 *   have.
 *
 * On-disk layout under `dir`:
 *
 * ```text
 * index.json     { version, entries: { <key>: { file, createdAt, updatedAt } } }
 * entries/*.bin  one encrypted blob per secret (never plaintext)
 * device.key     file fallback only (no deviceKeyStore) — 32 random bytes, 0600
 * device.salt    file fallback only (no deviceKeyStore) — 16 random bytes, 0600
 * index.lock     advisory FileLock taken during index mutations
 * ```
 *
 * Every blob is versioned and *bound to its key name*: the 37-byte header
 * (`SIV`, version, backend, sha256(key)) is AES-GCM additional
 * authenticated data for the fallback backend, and is constant-time
 * compared on read for the safeStorage backend — in both cases an entry
 * cannot be silently swapped under a different key name. Each write uses
 * a fresh 12-byte IV. All index writes are atomic (temp file + rename)
 * and serialized across processes with {@link FileLock}.
 */

import { createCipheriv, createDecipheriv, randomBytes, scrypt, timingSafeEqual } from 'node:crypto'
import { mkdir, open, readFile, rename, unlink } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { canonicalJson, SelfImpulseError } from '@shared/contracts'
import { sha256, toHex, utf8Bytes } from './hashing'
import { FileLock } from './lock'

/**
 * Encryption/decryption seam over Electron's safeStorage. The composition
 * root (src/main/app) constructs one adapter around the real
 * `safeStorage` API and injects it here; the vault never imports Electron.
 */
export interface SafeStorageAdapter {
  /** Encrypt plaintext bytes. Output format is the adapter's own. */
  encrypt(plain: Uint8Array): Uint8Array
  /** Inverse of {@link SafeStorageAdapter.encrypt}; throws on tampering. */
  decrypt(data: Uint8Array): Uint8Array
}

/**
 * Protection seam for the fallback backend's device key material. A
 * composition root backed by the OS keychain (or a user-passphrase store)
 * keeps the device key in a separate protection domain, so copying the vault
 * directory alone never yields the master key.
 */
export interface DeviceKeyStore {
  /** Read one named secret, or null when it was never stored. */
  read(name: string): Promise<Uint8Array | null>
  /** Persist one named secret in the backing protection domain. */
  write(name: string, value: Uint8Array): Promise<void>
}

/** Constructor options. */
export interface VaultOptions {
  /** Directory holding index, entries and device key material. */
  dir: string
  /** Optional OS-keychain adapter; absent means the AES-256-GCM file backend. */
  safeStorage?: SafeStorageAdapter
  /**
   * Optional protection store for the fallback backend's device key + salt.
   * When supplied, no key material is written inside `dir`.
   */
  deviceKeyStore?: DeviceKeyStore
}

const FORMAT_VERSION = 0x01
const BACKEND_SAFE_STORAGE = 0x01
const BACKEND_AES_GCM_FILE = 0x02
const MAGIC = [0x53, 0x49, 0x56] as const // "SIV"
const MAGIC_BYTES = 3
const HEADER_BYTES = MAGIC_BYTES + 1 + 1 + 32 // magic + version + backend + key hash
const IV_BYTES = 12
const TAG_BYTES = 16
const KEY_BYTES = 32
const SALT_BYTES = 16
/**
 * scrypt cost parameters for the file fallback. N=2^17 with r=8 needs 128 MiB
 * of memory per derivation, making offline guessing against a stolen device
 * key materially expensive (the OS-keychain path never derives at all).
 */
const SCRYPT_PARAMS = { N: 1 << 17, r: 8, p: 1, maxmem: 192 * 1024 * 1024 } as const
const INDEX_VERSION = 1
const INDEX_FILE = 'index.json'
const ENTRIES_DIR = 'entries'
const DEVICE_KEY_FILE = 'device.key'
const DEVICE_SALT_FILE = 'device.salt'
const LOCK_TIMEOUT_MS = 5_000
const MAX_SECRET_CHARS = 1_000_000

/** Entry names: readable, filesystem-safe, never used as file names directly. */
const KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/

interface VaultIndexEntry {
  file: string
  createdAt: string
  updatedAt: string
}

interface VaultIndex {
  version: number
  entries: Record<string, VaultIndexEntry>
}

export interface VaultEntrySummary {
  key: string
  updatedAt: string
}

export interface VaultStatus {
  unlocked: boolean
  entries: number
  backend: 'safeStorage' | 'aes-gcm-file'
}

/**
 * Encrypted secret store. Construct, then `await init()` once; every other
 * method throws `VAULT_LOCKED` before that. All mutations are durable and
 * multi-process safe: entry blobs are written atomically before the index
 * is updated under an advisory lock, so a crash at any point leaves either
 * the old or the new state — never a half-written secret.
 */
export class Vault {
  readonly #dir: string
  readonly #adapter: SafeStorageAdapter | undefined
  readonly #deviceKeyStore: DeviceKeyStore | undefined
  #index: VaultIndex | null = null
  #masterKey: Uint8Array | null = null
  #unlocked = false

  constructor(opts: VaultOptions) {
    if (typeof opts !== 'object' || opts === null) {
      throw new SelfImpulseError('INVALID_INPUT', 'Vault: options object required')
    }
    if (typeof opts.dir !== 'string' || opts.dir.length === 0) {
      throw new SelfImpulseError('INVALID_INPUT', 'Vault: dir must be a non-empty string')
    }
    if (opts.safeStorage !== undefined) {
      const adapter: SafeStorageAdapter = opts.safeStorage
      if (
        typeof adapter !== 'object' ||
        adapter === null ||
        typeof adapter.encrypt !== 'function' ||
        typeof adapter.decrypt !== 'function'
      ) {
        throw new SelfImpulseError('INVALID_INPUT', 'Vault: safeStorage must implement encrypt(plain) and decrypt(data)')
      }
    }
    if (opts.deviceKeyStore !== undefined) {
      const protection: DeviceKeyStore = opts.deviceKeyStore
      if (
        typeof protection !== 'object' ||
        protection === null ||
        typeof protection.read !== 'function' ||
        typeof protection.write !== 'function'
      ) {
        throw new SelfImpulseError('INVALID_INPUT', 'Vault: deviceKeyStore must implement read(name) and write(name, value)')
      }
    }
    this.#dir = opts.dir
    this.#adapter = opts.safeStorage
    this.#deviceKeyStore = opts.deviceKeyStore
  }

  /**
   * Prepare the vault: create directories, load (or create) device key
   * material for the fallback backend, verify the injected adapter with a
   * canary round-trip, and load (or create) the entry index. Idempotent —
   * calling it again re-derives everything from disk.
   */
  async init(): Promise<void> {
    await mkdir(this.#dir, { recursive: true })
    await mkdir(join(this.#dir, ENTRIES_DIR), { recursive: true })

    if (this.#adapter !== undefined) {
      verifyAdapterCanary(this.#adapter)
    } else {
      const deviceKey = await this.#loadOrCreateDeviceSecret(DEVICE_KEY_FILE, KEY_BYTES)
      try {
        const deviceSalt = await this.#loadOrCreateDeviceSecret(DEVICE_SALT_FILE, SALT_BYTES)
        try {
          this.#masterKey = await deriveMasterKey(deviceKey, deviceSalt)
        } finally {
          deviceSalt.fill(0)
        }
      } finally {
        deviceKey.fill(0)
      }
    }

    this.#index = await this.#loadOrCreateIndex()
    this.#unlocked = true
  }

  /**
   * Store (or overwrite) a secret under `key`, encrypted at rest. The
   * plaintext never touches disk: the entry blob is written atomically
   * first, then the index entry is committed under the advisory lock.
   */
  async set(key: string, secret: string): Promise<void> {
    this.#ensureUnlocked()
    validateKey(key)
    if (typeof secret !== 'string') {
      throw new SelfImpulseError('INVALID_INPUT', 'Vault.set: secret must be a string')
    }
    if (secret.length > MAX_SECRET_CHARS) {
      throw new SelfImpulseError('INVALID_INPUT', `Vault.set: secret exceeds ${MAX_SECRET_CHARS} characters`)
    }

    const blob = this.#encryptEntry(key, utf8Bytes(secret))
    await atomicWriteFile(this.#entryPath(key), blob)

    const now = new Date().toISOString()
    await this.#mutateIndex((index) => {
      const previous = index.entries[key]
      index.entries[key] = {
        file: entryFileName(key),
        createdAt: previous?.createdAt ?? now,
        updatedAt: now
      }
    })
  }

  /**
   * Retrieve and decrypt a secret. Returns null when the key was never
   * stored. A stored-but-unreadable entry (tampered blob, wrong device
   * key material) throws `STORAGE_CORRUPT` — never silently null, since
   * that would make a damaged vault indistinguishable from an empty one.
   */
  async get(key: string): Promise<string | null> {
    this.#ensureUnlocked()
    validateKey(key)
    const index = this.#requireIndex()
    if (index.entries[key] === undefined) return null

    let blob: Buffer
    try {
      blob = await readFile(this.#entryPath(key))
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw wrapIo('Vault.get: read entry', key, e)
    }
    const plain = this.#decryptEntry(key, blob)
    return new TextDecoder().decode(plain)
  }

  /**
   * Remove a secret: the index entry is committed first, then the blob is
   * unlinked. Returns true when the key existed, false when it did not.
   */
  async delete(key: string): Promise<boolean> {
    this.#ensureUnlocked()
    validateKey(key)
    let removed = false
    await this.#mutateIndex((index) => {
      // The `delete` operator alone cannot report existence — it returns
      // true for absent keys on plain objects — so consult the index first.
      removed = Object.prototype.hasOwnProperty.call(index.entries, key)
      if (removed) delete index.entries[key]
    })
    if (!removed) return false
    try {
      await unlink(this.#entryPath(key))
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw wrapIo('Vault.delete: unlink entry', key, e)
      }
    }
    return true
  }

  /** True when the key exists in the index (never touches the blob). */
  async has(key: string): Promise<boolean> {
    this.#ensureUnlocked()
    validateKey(key)
    return this.#requireIndex().entries[key] !== undefined
  }

  /**
   * Every stored key with its last-update timestamp, sorted by key.
   * Never returns plaintext — this is the surface the renderer sees.
   */
  async list(): Promise<VaultEntrySummary[]> {
    this.#ensureUnlocked()
    const index = this.#requireIndex()
    return Object.keys(index.entries)
      .sort()
      .map((key) => ({ key, updatedAt: index.entries[key].updatedAt }))
  }

  /** Current vault status; safe to call before {@link Vault.init}. */
  status(): VaultStatus {
    return {
      unlocked: this.#unlocked,
      entries: this.#index === null ? 0 : Object.keys(this.#index.entries).length,
      backend: this.#adapter === undefined ? 'aes-gcm-file' : 'safeStorage'
    }
  }

  // -------------------------------------------------------------------------
  // Internals
  // -------------------------------------------------------------------------

  #ensureUnlocked(): void {
    if (!this.#unlocked || this.#index === null) {
      throw new SelfImpulseError('VAULT_LOCKED', 'Vault: init() must complete before use')
    }
  }

  #requireIndex(): VaultIndex {
    this.#ensureUnlocked()
    return this.#index as VaultIndex
  }

  #entryPath(key: string): string {
    return join(this.#dir, ENTRIES_DIR, entryFileName(key))
  }

  /**
   * Mutate the index under the advisory lock, reloading from disk inside
   * the critical section so concurrent processes compose.
   */
  async #mutateIndex(mutate: (index: VaultIndex) => void): Promise<void> {
    const lock = await acquireIndexLock(join(this.#dir, 'index.lock'))
    try {
      const fresh = await this.#readIndexFromDisk()
      await mutate(fresh)
      await atomicWriteFile(join(this.#dir, INDEX_FILE), utf8Bytes(`${canonicalJson(fresh)}\n`))
      this.#index = fresh
    } finally {
      await lock.release()
    }
  }

  async #readIndexFromDisk(): Promise<VaultIndex> {
    let raw: Buffer
    try {
      raw = await readFile(join(this.#dir, INDEX_FILE))
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') {
        return { version: INDEX_VERSION, entries: {} }
      }
      throw wrapIo('Vault: read index', this.#dir, e)
    }
    return parseIndex(raw.toString('utf8'))
  }

  async #loadOrCreateIndex(): Promise<VaultIndex> {
    // Materialize the index under the same advisory lock mutations use, so
    // two processes racing init can never clobber a just-committed entry.
    const lock = await acquireIndexLock(join(this.#dir, 'index.lock'))
    try {
      const existing = await this.#readIndexFromDisk()
      if (!(await fileExists(join(this.#dir, INDEX_FILE)))) {
        await atomicWriteFile(join(this.#dir, INDEX_FILE), utf8Bytes(`${canonicalJson(existing)}\n`))
      }
      return existing
    } finally {
      await lock.release()
    }
  }

  /**
   * Load a device secret, or create it on first use. With a device key store
   * the material lives in that protection domain (never in the vault
   * directory); without one it is a `0600` file beside the entries, as
   * documented. Concurrent creators resolve by reading back the winner.
   */
  async #loadOrCreateDeviceSecret(name: string, byteLen: number): Promise<Uint8Array> {
    const protection = this.#deviceKeyStore
    if (protection !== undefined) {
      return this.#loadOrCreateProtectedSecret(protection, name, byteLen)
    }
    const filePath = join(this.#dir, name)
    let existing: Buffer | null = null
    try {
      existing = await readFile(filePath)
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw wrapIo(`Vault: read ${name}`, this.#dir, e)
      }
    }
    if (existing !== null) {
      if (existing.byteLength !== byteLen) {
        throw new SelfImpulseError('STORAGE_CORRUPT', `Vault: ${name} is ${existing.byteLength} bytes, expected ${byteLen}`)
      }
      return new Uint8Array(existing)
    }

    const secret = randomBytes(byteLen)
    let handle: Awaited<ReturnType<typeof open>>
    try {
      handle = await open(filePath, 'wx', 0o600)
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code
      if (code === 'EEXIST') {
        // Lost the creation race: adopt the winner's material so every
        // process on this machine derives the same master key.
        let raced: Buffer
        try {
          raced = await readFile(filePath)
        } catch (readErr) {
          throw wrapIo(`Vault: read back ${name} after creation race`, this.#dir, readErr)
        }
        if (raced.byteLength !== byteLen) {
          throw new SelfImpulseError('STORAGE_CORRUPT', `Vault: ${name} is ${raced.byteLength} bytes, expected ${byteLen}`)
        }
        return new Uint8Array(raced)
      }
      throw wrapIo(`Vault: create ${name}`, this.#dir, e)
    }
    try {
      await handle.write(secret)
      await handle.sync()
    } catch (e) {
      throw wrapIo(`Vault: write ${name}`, this.#dir, e)
    } finally {
      await handle.close()
    }
    return new Uint8Array(secret)
  }

  /**
   * Device material through the injected protection store (OS keychain or a
   * passphrase-backed store). The vault directory never sees it. The store is
   * expected to serialize concurrent writers; reading back after a write
   * adopts the winner if two processes raced.
   */
  async #loadOrCreateProtectedSecret(
    protection: DeviceKeyStore,
    name: string,
    byteLen: number
  ): Promise<Uint8Array> {
    const check = (value: Uint8Array | null): Uint8Array | null => {
      if (value === null) return null
      if (!(value instanceof Uint8Array) || value.byteLength !== byteLen) {
        throw new SelfImpulseError(
          'STORAGE_CORRUPT',
          `Vault: protected ${name} is ${value?.byteLength ?? 0} bytes, expected ${byteLen}`
        )
      }
      return new Uint8Array(value)
    }
    let existing: Uint8Array | null
    try {
      existing = check(await protection.read(name))
    } catch (e) {
      if (e instanceof SelfImpulseError) throw e
      throw new SelfImpulseError('INTERNAL', `Vault: device key store could not read ${name}: ${e instanceof Error ? e.message : String(e)}`)
    }
    if (existing !== null) return existing
    const secret = new Uint8Array(randomBytes(byteLen))
    try {
      await protection.write(name, secret)
      // Read back: a racing process may have won the create.
      const winner = check(await protection.read(name))
      if (winner === null) {
        throw new SelfImpulseError('INTERNAL', `Vault: device key store lost ${name} after write`)
      }
      return winner
    } catch (e) {
      if (e instanceof SelfImpulseError) throw e
      throw new SelfImpulseError('INTERNAL', `Vault: device key store could not write ${name}: ${e instanceof Error ? e.message : String(e)}`)
    } finally {
      secret.fill(0)
    }
  }

  #encryptEntry(key: string, plain: Uint8Array): Uint8Array {
    const keyHash = sha256(utf8Bytes(key))

    if (this.#adapter !== undefined) {
      const header = buildHeader(BACKEND_SAFE_STORAGE, keyHash)
      const payload = this.#adapter.encrypt(plain)
      if (!(payload instanceof Uint8Array) || payload.byteLength === 0) {
        throw new SelfImpulseError('INTERNAL', 'Vault: safeStorage adapter returned no ciphertext')
      }
      return concat(header, payload)
    }

    const masterKey = this.#masterKey
    if (masterKey === null) {
      throw new SelfImpulseError('INTERNAL', 'Vault: fallback backend used without a derived master key')
    }
    const iv = randomBytes(IV_BYTES)
    const header = buildHeader(BACKEND_AES_GCM_FILE, keyHash)
    const cipher = createCipheriv('aes-256-gcm', masterKey, iv)
    cipher.setAAD(header)
    const ciphertext = Buffer.concat([cipher.update(plain), cipher.final()])
    const tag = cipher.getAuthTag()
    return concat(header, iv, ciphertext, tag)
  }

  #decryptEntry(key: string, blob: Uint8Array): Uint8Array {
    if (blob.byteLength < HEADER_BYTES) {
      throw corruptEntry(key, 'entry shorter than its header')
    }
    for (let i = 0; i < MAGIC_BYTES; i++) {
      if (blob[i] !== MAGIC[i]) {
        throw corruptEntry(key, 'bad magic')
      }
    }
    if (blob[MAGIC_BYTES] !== FORMAT_VERSION) {
      throw corruptEntry(key, `unsupported entry version ${blob[MAGIC_BYTES]}`)
    }
    const backend = blob[MAGIC_BYTES + 1]
    const keyHash = sha256(utf8Bytes(key))
    const storedHash = blob.subarray(MAGIC_BYTES + 2, HEADER_BYTES)
    // Constant-time: an attacker who can swap blobs must not learn from
    // timing which part of the binding failed.
    if (!timingSafeEqual(Buffer.from(storedHash), Buffer.from(keyHash))) {
      throw corruptEntry(key, 'entry is bound to a different key')
    }
    const payload = blob.subarray(HEADER_BYTES)

    if (backend === BACKEND_SAFE_STORAGE) {
      if (this.#adapter === undefined) {
        throw corruptEntry(key, 'entry needs the safeStorage backend')
      }
      try {
        return this.#adapter.decrypt(payload)
      } catch (e) {
        throw corruptEntry(key, `safeStorage decrypt failed: ${e instanceof Error ? e.message : String(e)}`)
      }
    }
    if (backend === BACKEND_AES_GCM_FILE) {
      if (payload.byteLength < IV_BYTES + TAG_BYTES) {
        throw corruptEntry(key, 'ciphertext too short')
      }
      const masterKey = this.#masterKey
      if (masterKey === null) {
        throw corruptEntry(key, 'fallback backend used without a derived master key')
      }
      const iv = payload.subarray(0, IV_BYTES)
      const ciphertextAndTag = payload.subarray(IV_BYTES)
      const header = blob.subarray(0, HEADER_BYTES)
      try {
        const decipher = createDecipheriv('aes-256-gcm', masterKey, iv)
        decipher.setAAD(header)
        decipher.setAuthTag(Buffer.from(ciphertextAndTag.subarray(ciphertextAndTag.byteLength - TAG_BYTES)))
        const plaintext = Buffer.concat([
          decipher.update(ciphertextAndTag.subarray(0, ciphertextAndTag.byteLength - TAG_BYTES)),
          decipher.final()
        ])
        return new Uint8Array(plaintext)
      } catch {
        // GCM authentication failure or malformed ciphertext — either way
        // the entry (or the device key material) is not what encrypted it.
        throw corruptEntry(key, 'AES-256-GCM authentication failed')
      }
    }
    throw corruptEntry(key, `unknown backend byte ${backend}`)
  }
}

// ---------------------------------------------------------------------------
// Free functions
// ---------------------------------------------------------------------------

/** Deterministic, collision-free file name for a vault key. */
function entryFileName(key: string): string {
  return `${toHex(sha256(utf8Bytes(key)))}.bin`
}

function buildHeader(backend: number, keyHash: Uint8Array): Uint8Array {
  const header = new Uint8Array(HEADER_BYTES)
  header[0] = MAGIC[0]
  header[1] = MAGIC[1]
  header[2] = MAGIC[2]
  header[3] = FORMAT_VERSION
  header[4] = backend
  header.set(keyHash, MAGIC_BYTES + 2)
  return header
}

function concat(...chunks: Uint8Array[]): Uint8Array {
  let length = 0
  for (const chunk of chunks) length += chunk.byteLength
  const out = new Uint8Array(length)
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.byteLength
  }
  return out
}

async function fileExists(path: string): Promise<boolean> {
  try {
    await readFile(path)
    return true
  } catch {
    return false
  }
}

/** scrypt KDF wrapper: device key material + device salt → 32-byte master key. */
function deriveMasterKey(deviceKey: Uint8Array, deviceSalt: Uint8Array): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    scrypt(deviceKey, deviceSalt, KEY_BYTES, SCRYPT_PARAMS, (err, derived) => {
      if (err !== null) {
        reject(new SelfImpulseError('INTERNAL', `Vault: scrypt derivation failed: ${err.message}`))
      } else {
        resolve(new Uint8Array(derived))
      }
    })
  })
}

/** Prove the injected adapter round-trips bytes before trusting it. */
function verifyAdapterCanary(adapter: SafeStorageAdapter): void {
  const probe = randomBytes(16)
  let cipher: Uint8Array
  try {
    cipher = adapter.encrypt(probe)
  } catch (e) {
    throw new SelfImpulseError('INTERNAL', 'Vault: safeStorage adapter failed the encryption self-test', {
      details: { reason: e instanceof Error ? e.message : String(e) }
    })
  }
  if (!(cipher instanceof Uint8Array) || cipher.byteLength === 0) {
    throw new SelfImpulseError('INTERNAL', 'Vault: safeStorage adapter returned empty ciphertext')
  }
  let roundTrip: Uint8Array
  try {
    roundTrip = adapter.decrypt(cipher)
  } catch (e) {
    throw new SelfImpulseError('INTERNAL', 'Vault: safeStorage adapter failed the decryption self-test', {
      details: { reason: e instanceof Error ? e.message : String(e) }
    })
  }
  if (
    !(roundTrip instanceof Uint8Array) ||
    roundTrip.byteLength !== probe.byteLength ||
    !timingSafeEqual(Buffer.from(roundTrip), Buffer.from(probe))
  ) {
    throw new SelfImpulseError('INTERNAL', 'Vault: safeStorage adapter canary round-trip mismatch')
  }
}

function parseIndex(text: string): VaultIndex {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new SelfImpulseError('STORAGE_CORRUPT', 'Vault: index.json is not valid JSON')
  }
  if (typeof parsed !== 'object' || parsed === null) {
    throw new SelfImpulseError('STORAGE_CORRUPT', 'Vault: index.json is not an object')
  }
  const { version, entries } = parsed as Record<string, unknown>
  if (version !== INDEX_VERSION) {
    throw new SelfImpulseError('STORAGE_CORRUPT', `Vault: index version ${String(version)}, expected ${INDEX_VERSION}`)
  }
  if (typeof entries !== 'object' || entries === null || Array.isArray(entries)) {
    throw new SelfImpulseError('STORAGE_CORRUPT', 'Vault: index entries must be an object')
  }
  for (const [key, value] of Object.entries(entries as Record<string, unknown>)) {
    if (typeof value !== 'object' || value === null) {
      throw new SelfImpulseError('STORAGE_CORRUPT', `Vault: index entry '${key}' is malformed`)
    }
    const { file, createdAt, updatedAt } = value as Record<string, unknown>
    if (
      typeof file !== 'string' ||
      typeof createdAt !== 'string' ||
      typeof updatedAt !== 'string' ||
      Number.isNaN(Date.parse(createdAt)) ||
      Number.isNaN(Date.parse(updatedAt))
    ) {
      throw new SelfImpulseError('STORAGE_CORRUPT', `Vault: index entry '${key}' is malformed`)
    }
  }
  return { version: INDEX_VERSION, entries: entries as Record<string, VaultIndexEntry> }
}

function validateKey(key: string): void {
  if (typeof key !== 'string' || !KEY_PATTERN.test(key)) {
    throw new SelfImpulseError(
      'INVALID_INPUT',
      'Vault: key must match /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/ (no slashes, no leading dot)'
    )
  }
}

function corruptEntry(key: string, reason: string): SelfImpulseError {
  // The key *name* is not secret (it is what list() shows); only the
  // reason travels, never any decrypted material.
  return new SelfImpulseError('STORAGE_CORRUPT', `Vault: entry '${key}' is unreadable: ${reason}`)
}

function wrapIo(what: string, where: string, cause: unknown): SelfImpulseError {
  const message = cause instanceof Error ? cause.message : String(cause)
  return new SelfImpulseError('STORAGE_WRITE_FAILED', `${what} failed in ${where}: ${message}`)
}

/**
 * Acquire the vault's advisory index lock. On Windows a lock file that is
 * being released (or scanned by the OS) can surface as EPERM/EACCES instead
 * of the EEXIST the lock loop expects, so a bounded retry rides the transient
 * sharing violation out instead of failing an otherwise valid write.
 */
async function acquireIndexLock(lockPath: string): Promise<FileLock> {
  const deadline = Date.now() + LOCK_TIMEOUT_MS
  for (;;) {
    const remaining = Math.max(0, deadline - Date.now())
    try {
      return await FileLock.acquire(lockPath, remaining)
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error)
      if (Date.now() >= deadline || !/EPERM|EACCES/.test(text)) throw error
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
  }
}

/**
 * Crash-safe write: temp file in the same directory (so rename never
 * crosses a filesystem), fsync before rename, best-effort cleanup on error.
 */
async function atomicWriteFile(filePath: string, data: Uint8Array): Promise<void> {
  const dir = dirname(filePath)
  const tmp = join(dir, `.${basename(filePath)}.${randomBytes(6).toString('hex')}.tmp`)
  let handle: Awaited<ReturnType<typeof open>>
  try {
    handle = await open(tmp, 'w', 0o600)
  } catch (e) {
    throw wrapIo('Vault: create temp file', tmp, e)
  }
  try {
    await handle.writeFile(data)
    await handle.sync()
  } catch (e) {
    await handle.close().catch(() => {})
    await unlink(tmp).catch(() => {})
    throw wrapIo('Vault: write temp file', tmp, e)
  }
  await handle.close()
  try {
    await rename(tmp, filePath)
  } catch (e) {
    await unlink(tmp).catch(() => {})
    throw wrapIo('Vault: rename into place', filePath, e)
  }
}
