/**
 * Encrypted connector token vault.
 *
 * The one place connector credentials live at rest: OAuth access/refresh
 * tokens, API keys, bot tokens, basic credentials and webhook signing
 * secrets, keyed by `connectorId::accountId`.
 *
 * Design (mechanism-level):
 *  - Every record is sealed ON ITS OWN with an authenticated envelope whose
 *    additional authenticated data is the record's slot. A sealed blob that
 *    is moved to another connector/account slot fails authentication instead
 *    of being accepted as that connector's credential.
 *  - The sealed file is written atomically at mode 0600 under
 *    `<profile>/connector-vault/tokens.enc.json`. The file holds base64
 *    ciphertext only - never a token, a scope or an account id in clear.
 *  - The in-memory map exists only while the vault is unlocked. lock()
 *    drops it, bumps a generation so in-flight mutations cannot repopulate
 *    it, and releases cached key material.
 *  - OAuth refresh is single-flight per slot: concurrent callers share one
 *    refresh request instead of stampeding the provider.
 *  - Views (listViews / put) never carry token material: a caller that only
 *    needs metadata cannot leak a secret by accident.
 *
 * The sealer is injected. Production uses the OS keychain (safeStorage) like
 * the rest of the profile's secret stores; a passphrase sealer built on
 * scrypt + AES-256-GCM is provided for headless use and tests. Both are real
 * authenticated encryption - the keychain variant has no AAD support in its
 * API, so it binds the slot by sealing it inside the plaintext and checking it
 * after decryption.
 */

import { createCipheriv, createDecipheriv, createHash, randomBytes, scrypt } from 'node:crypto'
import { existsSync, promises as fs } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { safeStorage } from 'electron'
import { getPaths } from '../paths'
import { atomicWriteFile } from '../atomic'
import type { CredentialProxy, CredentialRefView } from './credentialProxy'
import {
  ConnectorAuthError,
  ConnectorConfigError,
  ConnectorTokenMissingError,
  ConnectorVaultCorruptError,
  ConnectorVaultLockedError
} from './connectorCatalog/errors'

const scryptAsync = promisify(scrypt) as unknown as (
  password: string,
  salt: Buffer,
  keylen: number,
  options: { N: number; r: number; p: number; maxmem: number }
) => Promise<Buffer>

/* ── Records ────────────────────────────────────────────────────────────── */

export const CONNECTOR_TOKEN_KINDS = [
  'oauth-access',
  'oauth-refresh',
  'api-key',
  'bot-token',
  'basic',
  'hmac-secret',
  'personal-access-token'
] as const

export type ConnectorTokenKind = (typeof CONNECTOR_TOKEN_KINDS)[number]

export interface ConnectorTokenRecord {
  readonly connectorId: string
  readonly accountId: string
  readonly kind: ConnectorTokenKind
  /** Opaque provider access token / API key / bot token. */
  readonly accessToken: string
  /** Refresh token for OAuth records that support one. */
  readonly refreshToken?: string
  /** Epoch ms when accessToken expires; 0 = never expires. */
  readonly expiresAt: number
  readonly scopes: readonly string[]
  readonly createdAt: string
  readonly updatedAt: string
}

export type ConnectorTokenInput = Omit<ConnectorTokenRecord, 'createdAt' | 'updatedAt'> & {
  readonly createdAt?: string
}

/** Metadata view of a stored credential. Never carries token material. */
export interface ConnectorTokenView {
  readonly connectorId: string
  readonly accountId: string
  readonly kind: ConnectorTokenKind
  readonly expiresAt: number
  readonly scopes: readonly string[]
  readonly createdAt: string
  readonly updatedAt: string
  readonly hasAccessToken: true
  readonly hasRefreshToken: boolean
}

export interface ConnectorVaultStatus {
  /** True when a sealed vault file exists on disk. */
  readonly initialized: boolean
  /** True while records are available in memory. */
  readonly unlocked: boolean
  readonly records: number
}

/* ── Sealers ────────────────────────────────────────────────────────────── */

/**
 * Authenticated sealing for one vault record. `aad` binds the ciphertext to
 * its slot; an implementation without native AAD support must still refuse a
 * blob presented for a different `aad`.
 */
export interface ConnectorVaultSealer {
  /** Stable id recorded in the vault file; a vault refuses a different sealer. */
  readonly id: string
  seal(plaintext: Uint8Array, aad: string): Promise<Uint8Array>
  unseal(sealed: Uint8Array, aad: string): Promise<Uint8Array>
  /**
   * Drops cached key material. Must leave the sealer usable: the next call
   * re-derives whatever it needs. Called by the vault on lock().
   */
  destroy?(): void
}

export interface PassphraseSealerOptions {
  readonly scrypt?: { readonly N?: number; readonly r?: number; readonly p?: number; readonly maxmem?: number }
}

const SEALER_MAGIC = Buffer.from('CTV1', 'ascii')
const SALT_BYTES = 16
const IV_BYTES = 12
const TAG_BYTES = 16
const KEY_BYTES = 32
const ENVELOPE_HEADER_BYTES = SEALER_MAGIC.length + SALT_BYTES + IV_BYTES + TAG_BYTES
/** scrypt N=32768, r=8 needs ~34 MiB; Node's 32 MiB default would refuse it. */
const DEFAULT_SCRYPT_MAXMEM = 128 * 1024 * 1024

/**
 * Passphrase sealer: scrypt-derived AES-256-GCM with real AAD.
 * Envelope: magic(4) | salt(16) | iv(12) | tag(16) | ciphertext.
 * The derived key is cached per salt, so a vault full of records costs one
 * scrypt derivation, and destroy() drops it.
 */
export function createPassphraseSealer(passphrase: string, options: PassphraseSealerOptions = {}): ConnectorVaultSealer {
  const phrase = String(passphrase ?? '')
  if (!phrase) throw new ConnectorConfigError('A passphrase sealer needs a non-empty passphrase')
  const params = {
    N: options.scrypt?.N ?? 32768,
    r: options.scrypt?.r ?? 8,
    p: options.scrypt?.p ?? 1,
    maxmem: options.scrypt?.maxmem ?? DEFAULT_SCRYPT_MAXMEM
  }
  const keyCache = new Map<string, Buffer>()

  async function keyFor(salt: Buffer): Promise<Buffer> {
    const cacheKey = salt.toString('hex')
    const cached = keyCache.get(cacheKey)
    if (cached) return cached
    const derived = await scryptAsync(phrase, salt, KEY_BYTES, params)
    keyCache.set(cacheKey, derived)
    return derived
  }

  return {
    id: 'passphrase-scrypt-aes256gcm-v1',
    async seal(plaintext, aad) {
      const salt = randomBytes(SALT_BYTES)
      const iv = randomBytes(IV_BYTES)
      const key = await keyFor(salt)
      const cipher = createCipheriv('aes-256-gcm', key, iv)
      cipher.setAAD(Buffer.from(aad, 'utf8'))
      const ciphertext = Buffer.concat([cipher.update(Buffer.from(plaintext)), cipher.final()])
      return Buffer.concat([SEALER_MAGIC, salt, iv, cipher.getAuthTag(), ciphertext])
    },
    async unseal(sealed, aad) {
      const bytes = Buffer.from(sealed)
      if (bytes.length <= ENVELOPE_HEADER_BYTES || !bytes.subarray(0, SEALER_MAGIC.length).equals(SEALER_MAGIC)) {
        throw new ConnectorVaultCorruptError('sealed connector record has an unknown envelope')
      }
      let offset = SEALER_MAGIC.length
      const salt = bytes.subarray(offset, (offset += SALT_BYTES))
      const iv = bytes.subarray(offset, (offset += IV_BYTES))
      const tag = bytes.subarray(offset, (offset += TAG_BYTES))
      const ciphertext = bytes.subarray(offset)
      const key = await keyFor(salt)
      try {
        const decipher = createDecipheriv('aes-256-gcm', key, iv)
        decipher.setAAD(Buffer.from(aad, 'utf8'))
        decipher.setAuthTag(tag)
        return Buffer.concat([decipher.update(ciphertext), decipher.final()])
      } catch (cause) {
        throw new ConnectorVaultCorruptError('sealed connector record could not be opened (wrong passphrase or tampered vault)', { cause })
      }
    },
    destroy() {
      for (const key of keyCache.values()) key.fill(0)
      keyCache.clear()
    }
  }
}

/**
 * OS keychain sealer (safeStorage), matching the posture of the profile's
 * other secret stores. safeStorage has no AAD parameter, so the slot is bound
 * by sealing `{ aad, payload }` and rejecting a mismatch after decryption.
 */
export function createOsKeychainSealer(): ConnectorVaultSealer {
  const requireKeychain = (): void => {
    let available = false
    try {
      available = safeStorage.isEncryptionAvailable()
    } catch {
      available = false
    }
    if (!available) {
      throw new ConnectorConfigError(
        'OS secure storage is unavailable, so the connector vault cannot be sealed. Unlock the OS keychain and try again.'
      )
    }
  }
  return {
    id: 'os-keychain-v1',
    async seal(plaintext, aad) {
      requireKeychain()
      const wrapped = JSON.stringify({ a: aad, p: Buffer.from(plaintext).toString('base64') })
      return new Uint8Array(safeStorage.encryptString(wrapped))
    },
    async unseal(sealed, aad) {
      requireKeychain()
      let parsed: { a?: unknown; p?: unknown }
      try {
        parsed = JSON.parse(safeStorage.decryptString(Buffer.from(sealed))) as { a?: unknown; p?: unknown }
      } catch (cause) {
        throw new ConnectorVaultCorruptError('sealed connector record could not be decrypted', { cause })
      }
      if (parsed.a !== aad) {
        throw new ConnectorVaultCorruptError('sealed connector record is bound to a different slot')
      }
      if (typeof parsed.p !== 'string' || parsed.p.length === 0) {
        throw new ConnectorVaultCorruptError('sealed connector record has no payload')
      }
      return new Uint8Array(Buffer.from(parsed.p, 'base64'))
    }
  }
}

/* ── File shape ─────────────────────────────────────────────────────────── */

interface ConnectorVaultFile {
  readonly version: 1
  readonly sealer: string
  readonly records: Record<string, string>
}

const VAULT_VERSION = 1
const SLOT_SEPARATOR = '::'
const MAX_IDENTIFIER_LENGTH = 128

function slotKey(connectorId: string, accountId: string): string {
  return `${connectorId}${SLOT_SEPARATOR}${accountId}`
}

/**
 * Opaque on-disk key for a slot: SHA-256 of the slot string. The sealed file
 * must not reveal which connectors/accounts exist, so the readable slot lives
 * only inside the ciphertext; the digest doubles as the AAD commitment.
 */
function slotDigest(slot: string): string {
  return createHash('sha256').update(slot, 'utf8').digest('hex')
}

function recordAad(slotDigestValue: string): string {
  return `connector-vault/v1/${slotDigestValue}`
}

function assertIdentifier(what: 'connector' | 'account', value: string): void {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > MAX_IDENTIFIER_LENGTH ||
    value.includes(SLOT_SEPARATOR) ||
    /[\u0000-\u001f\u007f]/.test(value)
  ) {
    throw new ConnectorConfigError(
      `${what} id must be 1-${MAX_IDENTIFIER_LENGTH} printable characters without "${SLOT_SEPARATOR}"`
    )
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isTokenKind(value: unknown): value is ConnectorTokenKind {
  return typeof value === 'string' && (CONNECTOR_TOKEN_KINDS as readonly string[]).includes(value)
}

const SLOT_DIGEST_RE = /^[0-9a-f]{64}$/

/**
 * Rebuilds a record from untrusted decrypted JSON, checking every field and
 * proving the record still belongs to the slot digest it was stored under.
 */
function parseRecord(digest: string, plaintext: Uint8Array): ConnectorTokenRecord {
  let parsed: unknown
  try {
    parsed = JSON.parse(new TextDecoder().decode(plaintext))
  } catch (cause) {
    throw new ConnectorVaultCorruptError('decrypted connector record is not valid JSON', { cause })
  }
  if (!isRecord(parsed)) throw new ConnectorVaultCorruptError('decrypted connector record is not an object')
  const connectorId = parsed.connectorId
  const accountId = parsed.accountId
  if (typeof connectorId !== 'string' || typeof accountId !== 'string') {
    throw new ConnectorVaultCorruptError('decrypted connector record has no connector/account identity')
  }
  if (slotDigest(slotKey(connectorId, accountId)) !== digest) {
    throw new ConnectorVaultCorruptError('decrypted connector record does not belong to its slot')
  }
  if (!isTokenKind(parsed.kind)) throw new ConnectorVaultCorruptError('decrypted connector record has an unknown kind')
  if (typeof parsed.accessToken !== 'string' || parsed.accessToken.length === 0) {
    throw new ConnectorVaultCorruptError('decrypted connector record has no access token')
  }
  if (parsed.refreshToken !== undefined && typeof parsed.refreshToken !== 'string') {
    throw new ConnectorVaultCorruptError('decrypted connector record has a malformed refresh token')
  }
  if (typeof parsed.expiresAt !== 'number' || !Number.isFinite(parsed.expiresAt) || parsed.expiresAt < 0) {
    throw new ConnectorVaultCorruptError('decrypted connector record has a malformed expiry')
  }
  if (!Array.isArray(parsed.scopes) || parsed.scopes.some((scope) => typeof scope !== 'string')) {
    throw new ConnectorVaultCorruptError('decrypted connector record has malformed scopes')
  }
  if (typeof parsed.createdAt !== 'string' || typeof parsed.updatedAt !== 'string') {
    throw new ConnectorVaultCorruptError('decrypted connector record has malformed timestamps')
  }
  return Object.freeze({
    connectorId,
    accountId,
    kind: parsed.kind,
    accessToken: parsed.accessToken,
    ...(parsed.refreshToken !== undefined ? { refreshToken: parsed.refreshToken } : {}),
    expiresAt: parsed.expiresAt,
    scopes: Object.freeze([...(parsed.scopes as string[])]),
    createdAt: parsed.createdAt,
    updatedAt: parsed.updatedAt
  })
}

function toView(record: ConnectorTokenRecord): ConnectorTokenView {
  // Built field by field: ConnectorTokenView has no token fields at all.
  return Object.freeze({
    connectorId: record.connectorId,
    accountId: record.accountId,
    kind: record.kind,
    expiresAt: record.expiresAt,
    scopes: Object.freeze([...record.scopes]),
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    hasAccessToken: true as const,
    hasRefreshToken: record.refreshToken !== undefined && record.refreshToken.length > 0
  })
}

/* ── The vault ─────────────────────────────────────────────────────────── */

export interface ConnectorVaultOptions {
  readonly sealer: ConnectorVaultSealer
  /** Data root override (tests); production resolves getPaths().root lazily. */
  readonly rootDir?: string
  /** Full file path override; wins over rootDir. */
  readonly filePath?: string
  readonly now?: () => number
}

export type ConnectorRefreshFn = (
  record: ConnectorTokenRecord
) => Promise<ConnectorTokenInput | ConnectorTokenRecord>

export class ConnectorTokenVault {
  private readonly sealer: ConnectorVaultSealer
  private readonly rootDir?: string
  private readonly fileOverride?: string
  private readonly now: () => number
  private records = new Map<string, ConnectorTokenRecord>()
  private unlocked = false
  private generation = 0
  private mutations: Promise<unknown> = Promise.resolve()
  private readonly refreshInFlight = new Map<string, Promise<ConnectorTokenRecord>>()

  constructor(options: ConnectorVaultOptions) {
    if (!options?.sealer) throw new ConnectorConfigError('The connector vault needs a sealer')
    this.sealer = options.sealer
    if (options.rootDir !== undefined) this.rootDir = options.rootDir
    if (options.filePath !== undefined) this.fileOverride = options.filePath
    this.now = options.now ?? Date.now
  }

  private vaultPath(): string {
    if (this.fileOverride) return this.fileOverride
    return join(this.rootDir ?? getPaths().root, 'connector-vault', 'tokens.enc.json')
  }

  get isUnlocked(): boolean {
    return this.unlocked
  }

  status(): ConnectorVaultStatus {
    let initialized = false
    try {
      initialized = existsSync(this.vaultPath())
    } catch {
      initialized = false
    }
    return { initialized, unlocked: this.unlocked, records: this.records.size }
  }

  /**
   * Loads and authenticates every sealed record. Idempotent while unlocked.
   * A malformed or tampered file raises ConnectorVaultCorruptError and leaves
   * the file untouched; nothing is ever silently discarded or rewritten.
   */
  async unlock(): Promise<ConnectorVaultStatus> {
    if (this.unlocked) return this.status()
    const generation = this.generation
    const loaded = await this.load()
    // A lock() during the load wins: never repopulate a vault that was
    // locked while it was being opened.
    if (generation !== this.generation) {
      throw new ConnectorVaultLockedError('The connector vault was locked while it was being opened.')
    }
    this.records = loaded
    this.unlocked = true
    return this.status()
  }

  /**
   * Drops the in-memory records and cached key material. In-flight
   * mutations that finish after this cannot put records back.
   */
  lock(): ConnectorVaultStatus {
    this.generation += 1
    this.records.clear()
    this.refreshInFlight.clear()
    this.unlocked = false
    this.sealer.destroy?.()
    return this.status()
  }

  private requireUnlocked(): void {
    if (!this.unlocked) throw new ConnectorVaultLockedError()
  }

  /** Full record for outbound request construction. Never return this to a model or the UI. */
  get(connectorId: string, accountId = 'default'): ConnectorTokenRecord {
    this.requireUnlocked()
    assertIdentifier('connector', connectorId)
    assertIdentifier('account', accountId)
    const record = this.records.get(slotKey(connectorId, accountId))
    if (!record) {
      throw new ConnectorTokenMissingError(`no connector credential is stored for "${connectorId}" (account "${accountId}")`, {
        provider: connectorId,
        details: { accountId }
      })
    }
    return record
  }

  has(connectorId: string, accountId = 'default'): boolean {
    this.requireUnlocked()
    return this.records.has(slotKey(connectorId, accountId))
  }

  /** Metadata views, optionally filtered to one connector. Never token material. */
  listViews(connectorId?: string): ConnectorTokenView[] {
    this.requireUnlocked()
    const views: ConnectorTokenView[] = []
    for (const record of this.records.values()) {
      if (connectorId !== undefined && record.connectorId !== connectorId) continue
      views.push(toView(record))
    }
    return views
  }

  /** Stores or replaces one credential and persists immediately. */
  async put(input: ConnectorTokenInput): Promise<ConnectorTokenView> {
    this.requireUnlocked()
    const { connectorId } = input
    const accountId = input.accountId
    assertIdentifier('connector', connectorId)
    assertIdentifier('account', accountId)
    if (!isTokenKind(input.kind)) throw new ConnectorConfigError(`unknown connector token kind "${String(input.kind)}"`)
    if (typeof input.accessToken !== 'string' || input.accessToken.length === 0) {
      throw new ConnectorConfigError('a connector credential needs a non-empty access token')
    }
    if (typeof input.expiresAt !== 'number' || !Number.isFinite(input.expiresAt) || input.expiresAt < 0) {
      throw new ConnectorConfigError('a connector credential needs expiresAt as epoch ms (0 = never)')
    }
    if (!Array.isArray(input.scopes) || input.scopes.some((scope) => typeof scope !== 'string')) {
      throw new ConnectorConfigError('a connector credential needs scopes as an array of strings')
    }
    const slot = slotKey(connectorId, accountId)
    return this.mutate(async (records) => {
      const existing = records.get(slot)
      const stamp = new Date(this.now()).toISOString()
      const record: ConnectorTokenRecord = Object.freeze({
        connectorId,
        accountId,
        kind: input.kind,
        accessToken: input.accessToken,
        ...(input.refreshToken !== undefined ? { refreshToken: input.refreshToken } : {}),
        expiresAt: input.expiresAt,
        scopes: Object.freeze([...input.scopes]),
        createdAt: input.createdAt ?? existing?.createdAt ?? stamp,
        updatedAt: stamp
      })
      const next = new Map(records)
      next.set(slot, record)
      await this.persist(next)
      return { next, result: toView(record) }
    })
  }

  /** Removes one credential; true when something was deleted. */
  async delete(connectorId: string, accountId = 'default'): Promise<boolean> {
    this.requireUnlocked()
    assertIdentifier('connector', connectorId)
    assertIdentifier('account', accountId)
    const slot = slotKey(connectorId, accountId)
    return this.mutate(async (records) => {
      if (!records.has(slot)) return { result: false }
      const next = new Map(records)
      next.delete(slot)
      await this.persist(next)
      return { next, result: true }
    })
  }

  /** True when the access token is expired or expires within `graceMs`. */
  needsRefresh(record: Pick<ConnectorTokenRecord, 'expiresAt'>, graceMs = 60_000): boolean {
    if (record.expiresAt === 0) return false
    return record.expiresAt - this.now() < graceMs
  }

  /**
   * Single-flight refresh per slot: concurrent callers share one refresh
   * operation, and the refreshed record is persisted before it is returned.
   */
  async refresh(connectorId: string, accountId: string, refreshFn: ConnectorRefreshFn): Promise<ConnectorTokenRecord> {
    const slot = slotKey(connectorId, accountId)
    const inFlight = this.refreshInFlight.get(slot)
    if (inFlight) return inFlight
    const operation = (async (): Promise<ConnectorTokenRecord> => {
      const current = this.get(connectorId, accountId)
      const refreshed = await refreshFn(current)
      await this.put({ ...refreshed, connectorId, accountId })
      return this.get(connectorId, accountId)
    })()
    this.refreshInFlight.set(slot, operation)
    try {
      return await operation
    } finally {
      this.refreshInFlight.delete(slot)
    }
  }

  /**
   * Returns a usable access token, refreshing first when it is (nearly)
   * expired. Without a refresh hook an expired credential is a typed
   * ConnectorAuthError, never a stale token handed out silently.
   */
  async validAccessToken(connectorId: string, accountId = 'default', refreshFn?: ConnectorRefreshFn): Promise<string> {
    const record = this.get(connectorId, accountId)
    if (!this.needsRefresh(record)) return record.accessToken
    if (!refreshFn) {
      throw new ConnectorAuthError(`connector credential for "${connectorId}" expired and no refresh hook is available`, {
        provider: connectorId,
        details: { accountId }
      })
    }
    const refreshed = await this.refresh(connectorId, accountId, refreshFn)
    return refreshed.accessToken
  }

  /**
   * Hands the stored access token to the Credential Proxy under `ref`, so
   * outbound connector calls can carry only a `cred://` placeholder while the
   * proxy's host-bound fetch door enforces where the secret may go. The vault
   * reads the secret; the returned view never carries it.
   */
  registerWithCredentialProxy(
    proxy: CredentialProxy,
    slot: { connectorId: string; accountId?: string },
    input: {
      ref: string
      principalId: string
      label?: string
      headerName?: string
      scheme?: string
      allowedHosts?: readonly string[]
    }
  ): CredentialRefView {
    const record = this.get(slot.connectorId, slot.accountId ?? 'default')
    return proxy.register({
      ref: input.ref,
      label: input.label ?? `${slot.connectorId} ${record.kind}`,
      headerName: input.headerName ?? 'authorization',
      ...(input.scheme !== undefined ? { scheme: input.scheme } : {}),
      scopes: [input.principalId],
      allowedHosts: [...(input.allowedHosts ?? [])],
      secretValue: record.accessToken
    })
  }

  /* ── persistence ──────────────────────────────────────────────────────── */

  /**
   * Serializes one read-modify-write at a time and commits the new map only
   * after the sealed file was written. A lock that happens mid-write wins:
   * the caller gets ConnectorVaultLockedError and the in-memory vault stays
   * locked (the file may already hold the change; the next unlock sees it).
   */
  private mutate<T>(
    change: (records: ReadonlyMap<string, ConnectorTokenRecord>) => Promise<{
      /** Omitted when nothing changed and nothing needs persisting. */
      next?: Map<string, ConnectorTokenRecord>
      result: T
    }>
  ): Promise<T> {
    const generation = this.generation
    const run = this.mutations.then(async () => {
      if (generation !== this.generation || !this.unlocked) throw new ConnectorVaultLockedError()
      const { next, result } = await change(this.records)
      if (generation !== this.generation || !this.unlocked) {
        throw new ConnectorVaultLockedError('The connector vault locked while the change was being saved; it was not applied to the open vault.')
      }
      if (next) this.records = next
      return result
    })
    this.mutations = run.then(
      () => undefined,
      () => undefined
    )
    return run
  }

  private async persist(records: ReadonlyMap<string, ConnectorTokenRecord>): Promise<void> {
    const sealed: Record<string, string> = {}
    for (const [slot, record] of records) {
      const digest = slotDigest(slot)
      const plaintext = Buffer.from(JSON.stringify(record), 'utf8')
      try {
        const blob = await this.sealer.seal(new Uint8Array(plaintext), recordAad(digest))
        sealed[digest] = Buffer.from(blob).toString('base64')
      } finally {
        plaintext.fill(0)
      }
    }
    const file: ConnectorVaultFile = { version: VAULT_VERSION, sealer: this.sealer.id, records: sealed }
    await atomicWriteFile(this.vaultPath(), JSON.stringify(file, null, 2), { mode: 0o600 })
  }

  private async load(): Promise<Map<string, ConnectorTokenRecord>> {
    let raw: string
    try {
      raw = await fs.readFile(this.vaultPath(), 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return new Map()
      throw error
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch (cause) {
      throw new ConnectorVaultCorruptError('connector vault file is not valid JSON', { cause })
    }
    if (!isRecord(parsed) || parsed.version !== VAULT_VERSION || !isRecord(parsed.records)) {
      throw new ConnectorVaultCorruptError('connector vault file has an unexpected shape or version')
    }
    if (parsed.sealer !== this.sealer.id) {
      throw new ConnectorVaultCorruptError(
        `connector vault is sealed with "${String(parsed.sealer)}" but this vault uses "${this.sealer.id}"`
      )
    }
    const loaded = new Map<string, ConnectorTokenRecord>()
    for (const [digest, value] of Object.entries(parsed.records)) {
      if (typeof value !== 'string') throw new ConnectorVaultCorruptError('connector vault record is not a sealed string')
      if (!SLOT_DIGEST_RE.test(digest)) throw new ConnectorVaultCorruptError('connector vault contains a malformed record slot')
      let plaintext: Uint8Array
      try {
        plaintext = await this.sealer.unseal(Buffer.from(value, 'base64'), recordAad(digest))
      } catch (error) {
        if (error instanceof ConnectorVaultCorruptError) throw error
        throw new ConnectorVaultCorruptError('sealed connector record could not be opened', { cause: error })
      }
      let record: ConnectorTokenRecord
      try {
        record = parseRecord(digest, plaintext)
      } finally {
        plaintext.fill(0)
      }
      loaded.set(slotKey(record.connectorId, record.accountId), record)
    }
    return loaded
  }
}

/* ── Marketplace scheme bridge ─────────────────────────────────────────── */

/**
 * Classifies an auth scheme string from the connector marketplace into the
 * token kind this vault stores. Purely a classification helper: the
 * marketplace stays the source of truth for which schemes a connector offers.
 * Returns null for schemes that are not a single storable token.
 */
export function tokenKindForAuthScheme(scheme: string): ConnectorTokenKind | null {
  switch (String(scheme ?? '').trim().toUpperCase()) {
    case 'OAUTH2':
    case 'OAUTH1':
      return 'oauth-access'
    case 'API_KEY':
      return 'api-key'
    case 'BOT_TOKEN':
      return 'bot-token'
    case 'BASIC_AUTH':
      return 'basic'
    case 'ACCESS_TOKEN':
    case 'BEARER_TOKEN':
      return 'personal-access-token'
    default:
      return null
  }
}
