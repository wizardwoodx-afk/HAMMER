/**
 * Read-only sign-in (cookie) import from a Chromium-family profile.
 *
 * What leaves this module is cookie material for the browser session only:
 * the orchestration in `browserImport.ts` hands it straight to
 * `browserService.importCookies`, and the IPC result carries counts and hosts,
 * never a name or value. Nothing here is logged or written outside the
 * browser's own session storage.
 *
 * Encryption, stated honestly: Chromium encrypts each cookie value with
 * AES-256-GCM under a random key kept in the profile's `Local State`, itself
 * sealed with Windows DPAPI for the current user. DPAPI is unsealed through a
 * fixed PowerShell call (no user input reaches the script) because Electron has
 * no byte-exact DPAPI door. Values sealed with the newer app-bound scheme
 * (`v20`) are refused and counted, never guessed at: that key is bound to the
 * source browser's own process identity, so opening it would mean going
 * through that browser's elevation service -- an elevation path this build
 * deliberately does not take.
 *
 * While the source browser runs it may hold the Cookies database with an
 * exclusive lock; the temp copy then fails and the caller gets a `locked`
 * reason up front (detection probes this), instead of a checkbox that errors.
 */
import { execFile } from 'node:child_process'
import { createDecipheriv } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { BrowserImportError, type SignInFailureReason } from './errors'
import { hostMatchesSites } from './sites'

/** Chromium timestamps are microseconds since 1601-01-01. */
const CHROME_EPOCH_OFFSET_SECONDS = 11_644_473_600

const MAX_COOKIE_NAME = 256
const MAX_COOKIE_VALUE = 4096
const MAX_COOKIE_PATH = 1024
const MAX_HOSTS = 100

/** One cookie decrypted from a source profile, shaped for Electron's cookie store. */
export interface ImportedCookie {
  /** Chromium host_key: a leading dot marks a domain cookie. */
  domain: string
  name: string
  value: string
  path: string
  secure: boolean
  httpOnly: boolean
  /** Unix seconds; null for a session cookie. */
  expiresAt: number | null
  sameSite: 'unspecified' | 'no_restriction' | 'lax' | 'strict'
}

export interface SignInReadResult {
  cookies: ImportedCookie[]
  /** Rows that could not be read (app-bound encryption, wrong key, bad row). */
  skipped: number
  /** Distinct hosts that produced at least one readable cookie. */
  hosts: string[]
  /** Whether the profile's OS-sealed cookie key was recovered. */
  keyAvailable: boolean
  /** The stage that left nothing readable; null when at least one cookie was. */
  reason: SignInFailureReason | null
}

/** One plain sentence per failed stage. Never carries a cookie name or value. */
const SIGN_IN_FAILURE_MESSAGES: Record<SignInFailureReason, string> = {
  'no-signins-file': 'That profile has no readable sign-ins file.',
  locked: 'The browser is running and keeps its sign-ins file locked. Close it and try again.',
  'copy-failed': "That profile's sign-ins file could not be copied.",
  'sqlite-unavailable':
    'Reading browser data needs the built-in SQLite reader, which is unavailable in this build.',
  'sqlite-open-failed': "That profile's sign-ins file could not be opened.",
  'query-failed': "That profile's sign-ins file could not be read.",
  'key-unseal-failed': 'The saved sign-ins could not be unsealed by the OS.',
  'app-bound': "Newer Chrome/Edge encrypt sign-ins in a way this build can't read yet.",
  'zero-decryptable': 'No saved sign-in could be decrypted with the key the OS holds.'
}

export function signInFailureMessage(reason: SignInFailureReason): string {
  return SIGN_IN_FAILURE_MESSAGES[reason]
}

function signInFailure(reason: SignInFailureReason): BrowserImportError {
  return new BrowserImportError(SIGN_IN_FAILURE_MESSAGES[reason], reason)
}

/**
 * A running browser holds its Cookies database exclusively; any other copy
 * error is a plain failure. Exported so the mapping is unit-tested without
 * needing a real lock.
 */
export function reasonForCopyError(code: string | undefined): SignInFailureReason {
  return code === 'EBUSY' || code === 'EPERM' || code === 'EACCES' ? 'locked' : 'copy-failed'
}

export type CookieDecryptOutcome =
  | { kind: 'value'; value: string }
  | { kind: 'app-bound' }
  | { kind: 'unreadable' }

export interface ChromiumCookieRow {
  host_key?: unknown
  name?: unknown
  value?: unknown
  encrypted_value?: unknown
  path?: unknown
  expires_utc?: unknown
  is_secure?: unknown
  is_httponly?: unknown
  samesite?: unknown
}

/** Chromium's 1601-based microseconds → Unix seconds; 0/negative means session. */
export function chromeSeconds(micros: number | bigint): number | null {
  const value = typeof micros === 'bigint' ? Number(micros) : micros
  if (!Number.isFinite(value) || value <= 0) return null
  const seconds = Math.floor(value / 1_000_000 - CHROME_EPOCH_OFFSET_SECONDS)
  return seconds > 0 ? seconds : null
}

function sameSiteOf(raw: unknown): ImportedCookie['sameSite'] {
  switch (Number(raw)) {
    case 0:
      return 'no_restriction'
    case 1:
      return 'lax'
    case 2:
      return 'strict'
    default:
      return 'unspecified'
  }
}

/**
 * Decrypt one Chromium `encrypted_value`:
 *   v10/v11: 3-byte version ‖ 12-byte nonce ‖ ciphertext ‖ 16-byte tag (AES-256-GCM)
 *   v20:     app-bound, sealed to the source browser's own process identity.
 */
export function decryptChromiumCookieValue(
  encrypted: Buffer,
  key: Buffer
): CookieDecryptOutcome {
  if (!Buffer.isBuffer(encrypted) || encrypted.length < 3) return { kind: 'unreadable' }
  const version = encrypted.subarray(0, 3).toString('latin1')
  if (version === 'v20') return { kind: 'app-bound' }
  if (version !== 'v10' && version !== 'v11') return { kind: 'unreadable' }
  if (key.length !== 32) return { kind: 'unreadable' }
  const payload = encrypted.subarray(3)
  if (payload.length < 12 + 16) return { kind: 'unreadable' }
  const nonce = payload.subarray(0, 12)
  const tag = payload.subarray(payload.length - 16)
  const ciphertext = payload.subarray(12, payload.length - 16)
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, nonce)
    decipher.setAuthTag(tag)
    const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()])
    return { kind: 'value', value: plain.toString('utf8') }
  } catch {
    return { kind: 'unreadable' }
  }
}

/** Chromium host_key → a bounded hostname, keeping the domain-cookie dot. */
export function normalizeCookieDomain(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const value = raw.trim().toLowerCase()
  if (!value || value.length > 253) return null
  const bare = value.replace(/^\./, '')
  if (!bare || bare.includes('..')) return null
  if (!/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*$/.test(bare)) {
    return null
  }
  return value.startsWith('.') ? `.${bare}` : bare
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

/**
 * Pure row → cookie mapping. Plaintext `value` wins when present; otherwise the
 * encrypted column is decrypted with `key` (null key = OS key unavailable, so
 * encrypted rows are skipped, never treated as empty strings).
 */
export function parseChromiumCookieRows(
  rows: readonly ChromiumCookieRow[],
  key: Buffer | null
): SignInReadResult {
  const cookies: ImportedCookie[] = []
  let skipped = 0
  for (const row of rows) {
    const domain = normalizeCookieDomain(row.host_key)
    const name = typeof row.name === 'string' ? row.name : ''
    if (!domain || !name || name.length > MAX_COOKIE_NAME) {
      skipped += 1
      continue
    }
    let value: string | null = null
    if (typeof row.value === 'string' && row.value) {
      value = row.value
    } else if (row.encrypted_value instanceof Uint8Array && key) {
      // node:sqlite hands BLOBs back as Uint8Array; Buffer is the crypto input.
      const outcome = decryptChromiumCookieValue(Buffer.from(row.encrypted_value), key)
      if (outcome.kind === 'value') value = outcome.value
    }
    if (value === null || value.length > MAX_COOKIE_VALUE) {
      skipped += 1
      continue
    }
    const path =
      typeof row.path === 'string' && row.path.startsWith('/')
        ? row.path.slice(0, MAX_COOKIE_PATH)
        : '/'
    cookies.push({
      domain,
      name,
      value,
      path,
      secure: Number(row.is_secure) === 1,
      httpOnly: Number(row.is_httponly) === 1,
      expiresAt: chromeSeconds(Number(row.expires_utc)),
      sameSite: sameSiteOf(row.samesite)
    })
  }
  const hosts = [...new Set(cookies.map((cookie) => cookie.domain.replace(/^\./, '')))].sort()
  return {
    cookies,
    skipped,
    hosts: hosts.slice(0, MAX_HOSTS),
    keyAvailable: Boolean(key),
    reason: null
  }
}

/** The DPAPI-sealed key blob from `Local State`, with its `DPAPI` prefix stripped. */
export function readEncryptedKeyFromLocalState(localState: unknown): Buffer | null {
  if (!isPlainObject(localState)) return null
  const osCrypt = localState.os_crypt
  if (!isPlainObject(osCrypt)) return null
  const encoded = osCrypt.encrypted_key
  if (typeof encoded !== 'string' || !encoded) return null
  const blob = Buffer.from(encoded, 'base64')
  if (blob.length <= 5 || blob.subarray(0, 5).toString('latin1') !== 'DPAPI') return null
  return blob.subarray(5)
}

/**
 * Unseal one DPAPI blob for the current Windows user. The script is fixed and
 * the blob travels through an environment variable (base64), so no renderer or
 * profile content is ever interpolated into executed code. `System.Security`
 * is loaded explicitly: Windows PowerShell does not have
 * `ProtectedData` in scope by default.
 */
export function unprotectDpapi(blob: Buffer): Promise<Buffer> {
  if (process.platform !== 'win32') {
    return Promise.reject(
      new BrowserImportError('Sign-in import is wired for Windows only.', 'key-unseal-failed')
    )
  }
  const script = [
    '$b = [Convert]::FromBase64String($env:SI_DPAPI_BLOB)',
    'Add-Type -AssemblyName System.Security -ErrorAction SilentlyContinue',
    '$p = [System.Security.Cryptography.ProtectedData]::Unprotect($b, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)',
    '[Convert]::ToBase64String($p)'
  ].join('; ')
  return new Promise((resolve, reject) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', script],
      {
        timeout: 15000,
        windowsHide: true,
        maxBuffer: 1024 * 1024,
        env: { ...process.env, SI_DPAPI_BLOB: blob.toString('base64') }
      },
      (error, stdout) => {
        if (error) {
          reject(signInFailure('key-unseal-failed'))
          return
        }
        const decoded = Buffer.from(stdout.trim(), 'base64')
        if (decoded.length === 0) {
          reject(signInFailure('key-unseal-failed'))
          return
        }
        resolve(decoded)
      }
    )
  })
}

type SqliteDatabase = {
  prepare: (sql: string) => {
    all: (...params: unknown[]) => unknown[]
    /** Chromium timestamps exceed Number.MAX_SAFE_INTEGER; without this the
     *  driver throws instead of returning the row. */
    setReadBigInts?: (enabled: boolean) => void
  }
  close: () => void
}

export type SqliteModule = {
  DatabaseSync: new (path: string, options?: { readOnly?: boolean }) => SqliteDatabase
}

async function loadSqlite(): Promise<SqliteModule | null> {
  return ((await import('node:sqlite' as never).catch(() => null)) ?? null) as SqliteModule | null
}

async function fileExists(path: string): Promise<boolean> {
  try {
    await fs.stat(path)
    return true
  } catch {
    return false
  }
}

/**
 * Copy a live SQLite file (plus WAL sidecars) to a temp path, open it read-only
 * and remove the copy afterwards. The source browser keeps its locks; this
 * process only ever touches the copy. Every failure is mapped to the stage it
 * happened in, so callers can explain it instead of guessing.
 */
async function withCopiedDatabase<T>(
  sourcePath: string,
  run: (db: SqliteDatabase) => Promise<T> | T,
  sqliteOverride?: SqliteModule | null
): Promise<T> {
  const sqlite = sqliteOverride === undefined ? await loadSqlite() : sqliteOverride
  if (!sqlite?.DatabaseSync) throw signInFailure('sqlite-unavailable')
  const stamp = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  const tmp = join(tmpdir(), `selfimpulse-browser-import-${stamp}.db`)
  try {
    try {
      await fs.copyFile(sourcePath, tmp)
    } catch (error) {
      throw signInFailure(reasonForCopyError((error as NodeJS.ErrnoException).code))
    }
    for (const suffix of ['-wal', '-shm']) {
      try {
        await fs.copyFile(`${sourcePath}${suffix}`, `${tmp}${suffix}`)
      } catch {
        /* sidecars are optional */
      }
    }
    let db: SqliteDatabase
    try {
      db = new sqlite.DatabaseSync(tmp, { readOnly: true })
    } catch {
      throw signInFailure('sqlite-open-failed')
    }
    try {
      return await run(db)
    } catch (error) {
      if (error instanceof BrowserImportError) throw error
      throw signInFailure('query-failed')
    } finally {
      db.close()
    }
  } finally {
    for (const path of [tmp, `${tmp}-wal`, `${tmp}-shm`]) {
      try {
        await fs.rm(path, { force: true })
      } catch {
        /* temp copy cleanup is best-effort */
      }
    }
  }
}

/** The Cookies database inside a profile, newer layout first. */
async function cookiesFileFor(userDataRoot: string, profileDir: string): Promise<string> {
  const profileAbs = join(userDataRoot, profileDir)
  for (const candidate of [join(profileAbs, 'Network', 'Cookies'), join(profileAbs, 'Cookies')]) {
    if (await fileExists(candidate)) return candidate
  }
  throw signInFailure('no-signins-file')
}

const COOKIE_COLUMNS =
  'host_key, name, value, encrypted_value, path, expires_utc, is_secure, is_httponly, samesite'
const BASIC_COOKIE_COLUMNS = 'host_key, name, value, encrypted_value, path, expires_utc, is_secure, is_httponly'

async function readCookieRows(
  userDataRoot: string,
  profileDir: string,
  limit = 5000,
  sqlite?: SqliteModule | null
): Promise<ChromiumCookieRow[]> {
  const source = await cookiesFileFor(userDataRoot, profileDir)
  return withCopiedDatabase(source, (db) => {
    const read = (columns: string): ChromiumCookieRow[] => {
      const statement = db.prepare(
        `SELECT ${columns} FROM cookies ORDER BY last_access_utc DESC LIMIT ?`
      )
      statement.setReadBigInts?.(true)
      return statement.all(limit) as ChromiumCookieRow[]
    }
    try {
      return read(COOKIE_COLUMNS)
    } catch (error) {
      if (error instanceof BrowserImportError) throw error
      // Older schema without the samesite column.
      return read(BASIC_COOKIE_COLUMNS)
    }
  }, sqlite)
}

/** Every host the profile holds cookies for, for the chooser. No values read. */
export async function readCookieHosts(userDataRoot: string, profileDir: string): Promise<string[]> {
  const rows = await readCookieRows(userDataRoot, profileDir)
  const hosts = new Set<string>()
  for (const row of rows) {
    const domain = normalizeCookieDomain(row.host_key)
    if (domain) hosts.add(domain.replace(/^\./, ''))
    if (hosts.size >= MAX_HOSTS) break
  }
  return [...hosts].sort()
}

export interface SignInReadOptions {
  /** undefined = every site; a list = only those hosts and their subdomains. */
  sites?: string[]
  /** Test seam for the OS key unseal; production uses DPAPI. */
  unprotect?: (blob: Buffer) => Promise<Buffer>
  /** Test seam for the SQLite reader; production loads the built-in one. */
  sqlite?: SqliteModule | null
}

/**
 * Recover the cookie key: read `Local State`, strip the DPAPI prefix, unseal.
 * Throws a typed `key-unseal-failed` instead of returning null so callers can
 * tell "the OS refused the key" apart from "the values are app-bound".
 */
async function readProfileCookieKey(
  userDataRoot: string,
  unprotect?: (blob: Buffer) => Promise<Buffer>
): Promise<Buffer> {
  let localState: unknown
  try {
    localState = JSON.parse(await fs.readFile(join(userDataRoot, 'Local State'), 'utf8')) as unknown
  } catch {
    throw signInFailure('key-unseal-failed')
  }
  const sealed = readEncryptedKeyFromLocalState(localState)
  if (!sealed) throw signInFailure('key-unseal-failed')
  let opened: Buffer
  try {
    opened = await (unprotect ?? unprotectDpapi)(sealed)
  } catch (error) {
    if (error instanceof BrowserImportError) throw error
    throw signInFailure('key-unseal-failed')
  }
  if (opened.length !== 32) throw signInFailure('key-unseal-failed')
  return opened
}

export interface SignInProbeResult {
  /** True only when an import could actually bring at least one sign-in over. */
  supported: boolean
  /** The stage that makes sign-ins unavailable; null when supported. */
  reason: SignInFailureReason | null
}

/** Rows sampled by the probe: enough to see every encryption scheme in use. */
const PROBE_ROW_LIMIT = 200

/** Which encryption schemes a row set carries, without touching any value. */
function encryptionMix(rows: readonly ChromiumCookieRow[]): {
  appBound: number
  legacy: number
  plaintext: number
} {
  let appBound = 0
  let legacy = 0
  let plaintext = 0
  for (const row of rows) {
    if (
      typeof row.value === 'string' &&
      row.value &&
      typeof row.name === 'string' &&
      row.name &&
      normalizeCookieDomain(row.host_key)
    ) {
      plaintext += 1
      continue
    }
    const encrypted = row.encrypted_value
    if (!(encrypted instanceof Uint8Array) || encrypted.length < 3) continue
    const version = Buffer.from(encrypted.subarray(0, 3)).toString('latin1')
    if (version === 'v20') appBound += 1
    else if (version === 'v10' || version === 'v11') legacy += 1
  }
  return { appBound, legacy, plaintext }
}

/**
 * Cheap truth check for detection: read a bounded sample of the profile's
 * cookies, recover the OS key and actually decrypt one legacy value. Only
 * whether an import can succeed is returned; no value leaves this function.
 */
export async function probeSignInImport(
  userDataRoot: string,
  profileDir: string,
  options: Pick<SignInReadOptions, 'unprotect' | 'sqlite'> = {}
): Promise<SignInProbeResult> {
  let rows: ChromiumCookieRow[]
  try {
    rows = await readCookieRows(userDataRoot, profileDir, PROBE_ROW_LIMIT, options.sqlite)
  } catch (error) {
    return {
      supported: false,
      reason:
        error instanceof BrowserImportError
          ? (error.reason ?? 'query-failed')
          : 'query-failed'
    }
  }
  if (rows.length === 0) return { supported: false, reason: 'zero-decryptable' }
  const mix = encryptionMix(rows)
  if (mix.plaintext > 0) return { supported: true, reason: null }
  if (mix.legacy === 0) {
    // Nothing the OS key could open: app-bound (v20) or unknown encryption.
    return { supported: false, reason: mix.appBound > 0 ? 'app-bound' : 'zero-decryptable' }
  }
  let key: Buffer
  try {
    key = await readProfileCookieKey(userDataRoot, options.unprotect)
  } catch (error) {
    return {
      supported: false,
      reason:
        error instanceof BrowserImportError
          ? (error.reason ?? 'key-unseal-failed')
          : 'key-unseal-failed'
    }
  }
  for (const row of rows) {
    const encrypted = row.encrypted_value
    if (!(encrypted instanceof Uint8Array) || encrypted.length < 3) continue
    const blob = Buffer.from(encrypted)
    const version = blob.subarray(0, 3).toString('latin1')
    if (version !== 'v10' && version !== 'v11') continue
    if (decryptChromiumCookieValue(blob, key).kind === 'value') {
      return { supported: true, reason: null }
    }
  }
  return { supported: false, reason: 'zero-decryptable' }
}

/** Why a read produced no cookie: app-bound values, a refused key, or bad rows. */
function unreadableReason(
  rows: readonly ChromiumCookieRow[],
  readable: number,
  keyFailed: boolean
): SignInFailureReason | null {
  if (readable > 0) return null
  const mix = encryptionMix(rows)
  if (mix.legacy > 0) return keyFailed ? 'key-unseal-failed' : 'zero-decryptable'
  if (mix.appBound > 0) return 'app-bound'
  return 'zero-decryptable'
}

/**
 * Decrypt a profile's cookies. The result is for the caller's session import
 * only; it is never serialized across IPC. A read that yields nothing carries
 * the stage that stopped it in `reason`.
 */
export async function readSignInsFromProfile(
  userDataRoot: string,
  profileDir: string,
  options: SignInReadOptions = {}
): Promise<SignInReadResult> {
  let rows: ChromiumCookieRow[]
  try {
    rows = await readCookieRows(userDataRoot, profileDir, 5000, options.sqlite)
  } catch (error) {
    if (error instanceof BrowserImportError) throw error
    throw signInFailure('query-failed')
  }
  let key: Buffer | null = null
  let keyFailed = false
  try {
    key = await readProfileCookieKey(userDataRoot, options.unprotect)
  } catch (error) {
    if (!(error instanceof BrowserImportError) || error.reason !== 'key-unseal-failed') throw error
    // No OS key: encrypted rows are counted as skipped, never treated as empty.
    keyFailed = true
  }
  const parsed = parseChromiumCookieRows(rows, key)
  const reason = unreadableReason(rows, parsed.cookies.length, keyFailed)
  const filter = options.sites
  if (!filter) return { ...parsed, reason }
  const kept = parsed.cookies.filter((cookie) => hostMatchesSites(cookie.domain, filter))
  const hosts = [...new Set(kept.map((cookie) => cookie.domain.replace(/^\./, '')))].sort()
  return {
    cookies: kept,
    skipped: parsed.skipped,
    hosts: hosts.slice(0, MAX_HOSTS),
    keyAvailable: parsed.keyAvailable,
    reason
  }
}
