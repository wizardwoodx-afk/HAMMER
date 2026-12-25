import { randomUUID, createDecipheriv, createHash, scryptSync } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { dialog, safeStorage } from 'electron'
import { getPaths } from '../../paths'
import { atomicWriteFile } from '../../atomic'

export interface VaultLoginEntry {
  id: string
  website: string
  username: string
  password: string
  notes?: string
  updatedAt: string
  addedBy?: string
}

export interface VaultCardEntry {
  id: string
  nameOnCard: string
  number: string
  expMonth: string
  expYear: string
  cvv: string
  billingZip?: string
  updatedAt: string
}

export interface VaultApiKeyEntry {
  id: string
  provider: string
  key: string
  label?: string
  updatedAt: string
}

export interface VaultLoginSummary {
  id: string
  website: string
  username: string
  notes?: string
  updatedAt: string
  hasPassword: true
}

export interface VaultCardSummary {
  id: string
  nameOnCard: string
  last4: string
  exp: string
  updatedAt: string
}

export interface VaultApiKeySummary {
  id: string
  provider: string
  label?: string
  keyPreview: string
  updatedAt: string
}

interface VaultPayload {
  logins: VaultLoginEntry[]
  cards: VaultCardEntry[]
  apiKeys: VaultApiKeyEntry[]
}

const ALGORITHM = 'aes-256-gcm'

/** Safe seal of a payload for storage. */
export function seal(plain: string): string {
  return safeStorage.encryptString(plain).toString('base64')
}

/** Unseal storage created by seal. */
export function unseal(text: string): string {
  return safeStorage.decryptString(Buffer.from(text, 'base64'))
}

/**
 * F-16 sunset gate. The pre-keychain builds derived a whole-file key from
 * USERNAME-COMPUTERNAME plus a fixed salt — a wheel-guessable key. Legacy
 * vaults fail closed on ordinary reads: nothing decrypts until the user
 * explicitly confirms migration through a native dialog, which snapshots the
 * file so it cannot be swapped between confirmation and migration.
 */
/** Only unversioned (pre-schema) files qualify as legacy. */
const LEGACY_MAX_SCHEMA_VERSION = 0

/**
 * The key material the pre-safeStorage builds derived for the whole file. It
 * only ever unsolicited reads the file a user already had, and is gone once
 * migration rewrites the vault under the OS keychain.
 */
function legacyDerivedKey(): Buffer {
  const machineSeed = `${process.env.USERNAME || 'user'}-${process.env.COMPUTERNAME || 'host'}-selfimpulse-vault-seed`
  return scryptSync(machineSeed, 'selfimpulse_local_salt_v1', 32)
}

interface StoredVault {
  v?: number
  scheme?: 'safeStorage-v1' | 'aes-gcm-v0'
  data?: string
  iv?: string
  tag?: string
}

function isLegacy(ciphertext: unknown): ciphertext is { iv: string; tag: string; data: string } {
  const record = ciphertext as StoredVault
  if (!record) return false
  return (
    (record.v ?? 0) <= LEGACY_MAX_SCHEMA_VERSION &&
    Boolean(record.iv && record.tag && record.data && !record.scheme)
  )
}

/**
 * F-02: reduce a saved site or a model-supplied URL to a bare hostname. Anything
 * that is not a well-formed host yields '' so origin matching fails closed —
 * there is deliberately no "treat it as a substring" fallback.
 */
export function normalizeHost(value: string): string {
  const trimmed = String(value ?? '').trim().toLowerCase()
  if (!trimmed) return ''
  const candidate = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`
  try {
    const url = new URL(candidate)
    const host = url.hostname.toLowerCase()
    // URL keeps IPv6 literals bracketed; normalize them for comparison.
    return host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host
  } catch {
    return ''
  }
}

/**
 * Exact-host or dot-boundary subdomain matching only. A saved `example.com`
 * matches `example.com` and `app.example.com`, never `notexample.com` or
 * `example.com.attacker.tld`. Both sides must be normalized hostnames.
 *
 * The saved site must name a registrable-enough host: at least two labels
 * (`example.com`), or `localhost`. A bare TLD or single label (`com`, `app`)
 * would satisfy EVERY host under it, so it matches nothing here — and
 * saveLogin refuses to record such a site in the first place.
 */
export function hostSatisfiesSite(targetHost: string, siteHost: string): boolean {
  if (!targetHost || !siteHost) return false
  if (siteHost !== 'localhost' && siteHost.split('.').filter(Boolean).length < 2) return false
  return targetHost === siteHost || targetHost.endsWith(`.${siteHost}`)
}

function isLoopbackHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '')
  return host === 'localhost' || host === '127.0.0.1' || host === '::1'
}

export class VaultService {
  /**
   * Serializes read-modify-write cycles now that the plaintext vault is no
   * longer cached for the session: two saves cannot read the same base and let
   * one silently overwrite the other.
   */
  private writeChain: Promise<unknown> = Promise.resolve()

  /** SHA-256 of the legacy file the user natively confirmed for migration. */
  private pendingLegacyMigration: string | null = null

  private getVaultFilePath(): string {
    return join(getPaths().root, 'vault.enc.json')
  }

  private canEncrypt(): boolean {
    try {
      return safeStorage.isEncryptionAvailable()
    } catch {
      return false
    }
  }

  private decryptLegacy(record: { iv: string; tag: string; data: string }): VaultPayload {
    const key = legacyDerivedKey()
    let plain: Buffer | undefined
    try {
      const decipher = createDecipheriv(ALGORITHM, key, Buffer.from(record.iv, 'hex'))
      decipher.setAuthTag(Buffer.from(record.tag, 'hex'))
      plain = Buffer.concat([
        decipher.update(Buffer.from(record.data, 'hex')),
        decipher.final()
      ])
      return JSON.parse(plain.toString('utf8')) as VaultPayload
    } finally {
      // F-02: do not leave the derived key or the plaintext bytes resident.
      key.fill(0)
      plain?.fill(0)
    }
  }

  private serialize(payload: VaultPayload): string {
    const sealed = seal(JSON.stringify(payload))
    return JSON.stringify({ v: 2, scheme: 'safeStorage-v1', data: sealed })
  }

  private parse(raw: string): VaultPayload | null {
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      return null
    }
    if (isLegacy(parsed)) {
      // Fail closed: a derived-key vault never decrypts on an ordinary read.
      // It moves to the OS keychain only through the explicit, natively
      // confirmed migration flow below.
      throw new Error(
        'This vault was sealed by a legacy build. Recovery requires native confirmation — run vault migration to restore access.'
      )
    }
    const record = parsed as StoredVault
    if (record?.scheme === 'safeStorage-v1' && record.data) {
      try {
        return JSON.parse(unseal(record.data)) as VaultPayload
      } catch {
        return null
      }
    }
    return null
  }

  /** Decrypt on demand instead of caching the whole plaintext vault in memory. */
  private async readPayload(): Promise<VaultPayload> {
    let raw: string
    try {
      raw = await fs.readFile(this.getVaultFilePath(), 'utf8')
    } catch (err) {
      /* ONLY a missing vault is an empty vault. Any other read failure
       * (EACCES/EBUSY/EPERM, locked by AV) must fail closed: returning an
       * empty payload here would let the next save persist "empty + new
       * entry", permanently wiping every stored credential. */
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
        return { logins: [], cards: [], apiKeys: [] }
      }
      throw err
    }
    const payload = this.parse(raw)
    if (!payload) throw new Error('vault ciphertext unreadable for this device')
    return {
      logins: payload.logins || [],
      cards: payload.cards || [],
      apiKeys: payload.apiKeys || []
    }
  }

  private async readRawVault(): Promise<string | null> {
    try {
      return await fs.readFile(this.getVaultFilePath(), 'utf8')
    } catch {
      return null
    }
  }

  private legacyRecord(raw: string): { iv: string; tag: string; data: string } | null {
    try {
      const parsed: unknown = JSON.parse(raw)
      return isLegacy(parsed) ? parsed : null
    } catch {
      return null
    }
  }

  /**
   * Native confirmation for migrating a legacy (derived-key) vault. Arms a
   * snapshot of the file so migrateLegacyVault can prove the bytes it decrypts
   * are the bytes the user approved.
   */
  async requestLegacyMigration(): Promise<boolean> {
    const raw = await this.readRawVault()
    if (raw === null || !this.legacyRecord(raw)) return false
    const { response } = await dialog.showMessageBox({
      type: 'warning',
      buttons: ['Migrate vault', 'Cancel'],
      defaultId: 0,
      cancelId: 1,
      title: 'Legacy vault migration',
      message: 'Migrate your legacy credential vault?',
      detail:
        'This vault was written by an older build with a machine-derived key. Migration re-seals it under the OS keychain and keeps a backup of the original file. Only migrate from this device.'
    })
    if (response !== 0) return false
    this.pendingLegacyMigration = createHash('sha256').update(raw, 'utf8').digest('hex')
    return true
  }

  /**
   * Explicit migration of a confirmed legacy vault: verifies the file still
   * matches the confirmed snapshot, backs up the original bytes, then re-seals
   * the payload under the OS keychain. The confirmation is single-use.
   */
  async migrateLegacyVault(): Promise<void> {
    if (!this.pendingLegacyMigration) {
      throw new Error(
        'Legacy vault migration requires fresh native confirmation — call requestLegacyMigration first.'
      )
    }
    const raw = await this.readRawVault()
    const record = raw !== null ? this.legacyRecord(raw) : null
    if (raw === null || !record) {
      throw new Error(
        'No legacy vault is awaiting migration confirmation — request confirmation again to recover.'
      )
    }
    const fingerprint = createHash('sha256').update(raw, 'utf8').digest('hex')
    if (fingerprint !== this.pendingLegacyMigration) {
      throw new Error(
        'The legacy vault file changed after confirmation; migration cancelled for safety. Confirm again to migrate the current file.'
      )
    }
    const payload = this.decryptLegacy(record)
    const backupPath = `${this.getVaultFilePath()}.vault-backup-${new Date().toISOString().replace(/[:.]/g, '-')}`
    await fs.writeFile(backupPath, raw, { mode: 0o600 })
    await this.persist(payload)
    this.pendingLegacyMigration = null
  }

  private async persist(payload: VaultPayload): Promise<void> {
    if (!this.canEncrypt()) {
      throw new Error(
        'Secure storage is unavailable, so the entry was not saved. Unlock the OS keychain and try again.'
      )
    }
    const ciphertext = this.serialize(payload)
    /* A torn vault file is a locked vault: the ciphertext would decrypt to
     * nothing and every saved credential would appear lost. Replace it whole. */
    await atomicWriteFile(this.getVaultFilePath(), ciphertext, { mode: 0o600 })
  }

  /** Run a read-modify-write mutation atomically with respect to other writers. */
  private mutate<T>(fn: (payload: VaultPayload) => Promise<T>): Promise<T> {
    const run = this.writeChain.then(() => this.readPayload().then(fn))
    this.writeChain = run.then(() => undefined, () => undefined)
    return run
  }

  /* ──────────────── Logins (Zero Raw Password Exposure) ──────────────── */

  async listLogins(): Promise<VaultLoginSummary[]> {
    const data = await this.readPayload()
    return data.logins.map((item) => ({
      id: item.id,
      website: item.website,
      username: item.username,
      notes: item.notes,
      updatedAt: item.updatedAt,
      hasPassword: true
    }))
  }

  async saveLogin(input: {
    id?: string
    website: string
    username: string
    password?: string
    notes?: string
    addedBy?: string
  }): Promise<VaultLoginSummary> {
    const legacy = input as unknown as { service?: string; domain?: string; url?: string; user?: string; email?: string }
    const rawSite = input.website || legacy.service || legacy.domain || legacy.url || ''
    const normalizedWebsite = rawSite.trim()
    const rawUsername = input.username || legacy.user || legacy.email || ''
    const normalizedUsername = rawUsername.trim()
    const id = input.id || `login_${randomUUID()}`
    const now = new Date().toISOString()

    if (!normalizedWebsite) {
      throw new Error('Vault login requires a valid website, domain, or service name.')
    }
    /* The site must name a real host (two+ labels, or localhost). A bare
     * TLD/single label would match every host under it at autofill time. */
    const siteHost = normalizeHost(normalizedWebsite)
    if (!siteHost || (siteHost !== 'localhost' && siteHost.split('.').filter(Boolean).length < 2)) {
      throw new Error(
        'Vault login website must be a host like example.com (not a bare TLD or single word).'
      )
    }

    return this.mutate(async (data) => {
      const existingIndex = input.id ? data.logins.findIndex((l) => l.id === input.id) : -1
      let resultId = id
      if (existingIndex >= 0) {
        const existing = data.logins[existingIndex]
        const updated: VaultLoginEntry = {
          ...existing,
          website: normalizedWebsite,
          username: normalizedUsername || existing.username,
          password: input.password !== undefined ? input.password : existing.password,
          notes: input.notes !== undefined ? input.notes : existing.notes,
          updatedAt: now
        }
        data.logins[existingIndex] = updated
        try {
          await this.persist(data)
        } catch (error) {
          data.logins[existingIndex] = existing
          throw error
        }
        resultId = existing.id
      } else {
        if (!input.password) {
          throw new Error('Password is required for a new vault login.')
        }
        const newEntry: VaultLoginEntry = {
          id,
          website: normalizedWebsite,
          username: normalizedUsername,
          password: input.password,
          notes: input.notes,
          updatedAt: now,
          addedBy: input.addedBy
        }
        data.logins.push(newEntry)
        try {
          await this.persist(data)
        } catch (error) {
          // Keep the payload truthful: a retried save must not append twice.
          data.logins = data.logins.filter((l) => l !== newEntry)
          throw error
        }
      }

      return {
        id: resultId,
        website: normalizedWebsite,
        username: normalizedUsername,
        notes: input.notes,
        updatedAt: now,
        hasPassword: true as const
      }
    })
  }

  async deleteLogin(id: string): Promise<boolean> {
    return this.mutate(async (data) => {
      const initLen = data.logins.length
      data.logins = data.logins.filter((l) => l.id !== id)
      if (data.logins.length !== initLen) {
        await this.persist(data)
        return true
      }
      return false
    })
  }

  /**
   * Internal Safe Autofill Lookup:
   * Returns matching credentials strictly for programmatic browser filling.
   * Model responses should NEVER receive this raw output.
   *
   * F-02: the URL is model-supplied (a prompt-injection surface), so matching is
   * restricted to exact hosts and dot-boundary subdomains. The old
   * `site.includes(host) || host.includes(site)` fallback let a short or crafted
   * string match an unrelated saved site and hand its secret to the page.
   */
  async getCredentialsForOrigin(urlOrDomain: string): Promise<{ username: string; password: string } | null> {
    /* Scheme gate: credentials are never handed to a cleartext page.
     * A bare domain (no scheme) is treated as https, matching how the
     * caller got it; an explicit http: URL only matches loopback hosts. */
    try {
      /* Only an explicit scheme (`scheme://…`) is gated here. A bare
       * `host:port/path` parses with the host as its "protocol", so it must
       * fall through to normalizeHost, which treats it as https. */
      if (/^[a-z][a-z0-9+.-]*:\/\//i.test(urlOrDomain.trim())) {
        const parsed = new URL(urlOrDomain)
        if (parsed.protocol === 'http:') {
          if (!isLoopbackHost(parsed.hostname)) return null
        } else if (parsed.protocol !== 'https:') {
          return null
        }
      }
    } catch {
      /* Not a URL — a bare host/domain. normalizeHost below treats it as https. */
    }
    const data = await this.readPayload()
    const targetHost = normalizeHost(urlOrDomain)
    if (!targetHost) return null

    const match = data.logins.find((l) => hostSatisfiesSite(targetHost, normalizeHost(l.website)))
    if (!match) return null
    return {
      username: match.username,
      password: match.password
    }
  }

  /* ──────────────── API Keys ──────────────── */

  async listApiKeys(): Promise<VaultApiKeySummary[]> {
    const data = await this.readPayload()
    return data.apiKeys.map((item) => ({
      id: item.id,
      provider: item.provider,
      label: item.label,
      keyPreview: item.key ? `…${item.key.slice(-4)}` : '',
      updatedAt: item.updatedAt
    }))
  }

  async saveApiKey(input: {
    id?: string
    provider: string
    key: string
    label?: string
  }): Promise<VaultApiKeySummary> {
    return this.mutate(async (data) => {
      const id = input.id || `key_${randomUUID()}`
      const now = new Date().toISOString()
      const existingIndex = input.id ? data.apiKeys.findIndex((k) => k.id === input.id) : -1

      if (existingIndex >= 0) {
        const previous = data.apiKeys[existingIndex]
        data.apiKeys[existingIndex] = {
          ...previous,
          provider: input.provider.trim(),
          key: input.key,
          label: input.label,
          updatedAt: now
        }
        try {
          await this.persist(data)
        } catch (error) {
          data.apiKeys[existingIndex] = previous
          throw error
        }
      } else {
        const newEntry: VaultApiKeyEntry = {
          id,
          provider: input.provider.trim(),
          key: input.key,
          label: input.label,
          updatedAt: now
        }
        data.apiKeys.push(newEntry)
        try {
          await this.persist(data)
        } catch (error) {
          // Same rule as logins: a failed persist leaves the payload unchanged,
          // so a rerun after the keychain returns does not duplicate the key.
          data.apiKeys = data.apiKeys.filter((k) => k !== newEntry)
          throw error
        }
      }

      return {
        id,
        provider: input.provider.trim(),
        label: input.label,
        keyPreview: `…${input.key.slice(-4)}`,
        updatedAt: now
      }
    })
  }

  async deleteApiKey(id: string): Promise<boolean> {
    return this.mutate(async (data) => {
      const initLen = data.apiKeys.length
      data.apiKeys = data.apiKeys.filter((k) => k.id !== id)
      if (data.apiKeys.length !== initLen) {
        await this.persist(data)
        return true
      }
      return false
    })
  }

  /**
   * Returns all raw secrets exclusively for registering with in-app Egress Redaction Gateway.
   */
  async getAllSecretsForRedaction(): Promise<string[]> {
    const data = await this.readPayload()
    const secrets: string[] = []
    for (const l of data.logins) {
      if (l.password && l.password.length >= 4) secrets.push(l.password)
    }
    for (const k of data.apiKeys) {
      if (k.key && k.key.length >= 6) secrets.push(k.key)
    }
    return Array.from(new Set(secrets))
  }
}

export const vaultService = new VaultService()
