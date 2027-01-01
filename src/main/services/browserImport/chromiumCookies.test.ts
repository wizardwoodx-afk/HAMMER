import { createCipheriv, randomBytes } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  chromeSeconds,
  decryptChromiumCookieValue,
  normalizeCookieDomain,
  parseChromiumCookieRows,
  probeSignInImport,
  readCookieHosts,
  readEncryptedKeyFromLocalState,
  readSignInsFromProfile,
  reasonForCopyError,
  type SqliteModule
} from './chromiumCookies'

/** Seal one value the way Chromium does: v10 ‖ nonce ‖ ciphertext ‖ tag. */
function seal(value: string, key: Buffer, version = 'v10'): Buffer {
  const nonce = Buffer.alloc(12, 7)
  const cipher = createCipheriv('aes-256-gcm', key, nonce)
  const ciphertext = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()])
  return Buffer.concat([Buffer.from(version, 'latin1'), nonce, ciphertext, cipher.getAuthTag()])
}

type TestDb = {
  exec: (sql: string) => void
  prepare: (sql: string) => { run: (...params: unknown[]) => void }
  close: () => void
}
type TestSqlite = { DatabaseSync: new (path: string) => TestDb }

let root: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'si-cookie-import-'))
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

async function openDb(path: string): Promise<TestDb> {
  const sqlite = ((await import('node:sqlite' as never)) ?? null) as TestSqlite
  return new sqlite.DatabaseSync(path)
}

const CHROME_ROOT = (): string => join(root, 'Google', 'Chrome', 'User Data')

interface SeedRow {
  host: string
  name?: string
  value?: string
  encrypted?: Buffer
  expires?: number
  lastAccess?: number
}

/** Create a real Cookies database for one profile with the seeded rows. */
async function writeCookieDb(profile: string, rows: SeedRow[]): Promise<void> {
  const network = join(CHROME_ROOT(), profile, 'Network')
  mkdirSync(network, { recursive: true })
  const db = await openDb(join(network, 'Cookies'))
  db.exec(
    'CREATE TABLE cookies (host_key TEXT, name TEXT, value TEXT, encrypted_value BLOB, path TEXT, expires_utc INTEGER, is_secure INTEGER, is_httponly INTEGER, samesite INTEGER, last_access_utc INTEGER)'
  )
  const insert = db.prepare(
    'INSERT INTO cookies (host_key, name, value, encrypted_value, path, expires_utc, is_secure, is_httponly, samesite, last_access_utc) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
  )
  for (const row of rows) {
    insert.run(
      row.host,
      row.name ?? 'sid',
      row.value ?? '',
      row.encrypted ?? Buffer.alloc(0),
      '/',
      row.expires ?? 0,
      1,
      1,
      1,
      row.lastAccess ?? 1
    )
  }
  db.close()
}

/** The profile's Local State with the OS-sealed cookie key. */
function writeLocalState(key: Buffer): void {
  const localState = {
    os_crypt: { encrypted_key: Buffer.concat([Buffer.from('DPAPI'), key]).toString('base64') }
  }
  writeFileSync(join(CHROME_ROOT(), 'Local State'), JSON.stringify(localState), 'utf8')
}

describe('decryptChromiumCookieValue', () => {
  const key = randomBytes(32)

  it('round-trips an AES-256-GCM sealed value', () => {
    expect(decryptChromiumCookieValue(seal('session-token', key), key)).toEqual({
      kind: 'value',
      value: 'session-token'
    })
  })

  it('refuses app-bound (v20) values instead of guessing', () => {
    expect(decryptChromiumCookieValue(seal('x', key, 'v20'), key)).toEqual({ kind: 'app-bound' })
  })

  it('reports a wrong key or malformed blob as unreadable', () => {
    expect(decryptChromiumCookieValue(seal('x', key), randomBytes(32))).toEqual({
      kind: 'unreadable'
    })
    expect(decryptChromiumCookieValue(Buffer.from('v10'), key)).toEqual({ kind: 'unreadable' })
    expect(decryptChromiumCookieValue(seal('x', key), randomBytes(16))).toEqual({
      kind: 'unreadable'
    })
  })
})

describe('chromeSeconds', () => {
  it('converts Chromium microseconds and treats zero as a session cookie', () => {
    // 2024-01-01T00:00:00Z in Chromium microseconds
    expect(chromeSeconds((1_704_067_200 + 11_644_473_600) * 1_000_000)).toBe(1_704_067_200)
    expect(chromeSeconds(0)).toBeNull()
    expect(chromeSeconds(Number.NaN)).toBeNull()
  })
})

describe('normalizeCookieDomain', () => {
  it('keeps the domain-cookie dot and refuses non-hosts', () => {
    expect(normalizeCookieDomain('.Example.com')).toBe('.example.com')
    expect(normalizeCookieDomain('example.com')).toBe('example.com')
    expect(normalizeCookieDomain('')).toBeNull()
    expect(normalizeCookieDomain('bad host')).toBeNull()
    expect(normalizeCookieDomain('a..b')).toBeNull()
    expect(normalizeCookieDomain(42)).toBeNull()
  })
})

describe('parseChromiumCookieRows', () => {
  const key = randomBytes(32)

  it('maps readable rows and counts the rest as skipped', () => {
    const result = parseChromiumCookieRows(
      [
        {
          host_key: '.example.com',
          name: 'sid',
          value: '',
          encrypted_value: seal('abc', key),
          path: '/app',
          expires_utc: (1_704_067_200 + 11_644_473_600) * 1_000_000,
          is_secure: 1,
          is_httponly: 1,
          samesite: 1
        },
        { host_key: 'plain.example', name: 'theme', value: 'dark', encrypted_value: Buffer.alloc(0) },
        { host_key: 'appbound.example', name: 'sid', encrypted_value: seal('x', key, 'v20') },
        { host_key: 'bad host', name: 'sid', value: 'x' },
        { host_key: 'noname.example', name: '', value: 'x' }
      ],
      key
    )
    expect(result.cookies).toEqual([
      {
        domain: '.example.com',
        name: 'sid',
        value: 'abc',
        path: '/app',
        secure: true,
        httpOnly: true,
        expiresAt: 1_704_067_200,
        sameSite: 'lax'
      },
      {
        domain: 'plain.example',
        name: 'theme',
        value: 'dark',
        path: '/',
        secure: false,
        httpOnly: false,
        expiresAt: null,
        sameSite: 'unspecified'
      }
    ])
    expect(result.skipped).toBe(3)
    expect(result.hosts).toEqual(['example.com', 'plain.example'])
    expect(result.keyAvailable).toBe(true)
  })

  it('skips every encrypted row when no key is available', () => {
    const result = parseChromiumCookieRows(
      [{ host_key: 'example.com', name: 'sid', encrypted_value: seal('abc', key) }],
      null
    )
    expect(result.cookies).toEqual([])
    expect(result.skipped).toBe(1)
    expect(result.keyAvailable).toBe(false)
  })
})

describe('readEncryptedKeyFromLocalState', () => {
  it('strips the DPAPI prefix from the base64 key', () => {
    const key = randomBytes(32)
    const blob = Buffer.concat([Buffer.from('DPAPI', 'latin1'), key])
    expect(
      readEncryptedKeyFromLocalState({ os_crypt: { encrypted_key: blob.toString('base64') } })
    ).toEqual(key)
  })

  it('returns null for anything that is not a DPAPI-sealed key', () => {
    expect(readEncryptedKeyFromLocalState(null)).toBeNull()
    expect(readEncryptedKeyFromLocalState({})).toBeNull()
    expect(readEncryptedKeyFromLocalState({ os_crypt: { encrypted_key: 42 } })).toBeNull()
    expect(
      readEncryptedKeyFromLocalState({ os_crypt: { encrypted_key: Buffer.from('v10abc').toString('base64') } })
    ).toBeNull()
  })
})

describe('profile reads over a real SQLite copy', () => {
  const key = randomBytes(32)

  beforeEach(async () => {
    await writeCookieDb('Default', [
      {
        host: '.example.com',
        encrypted: seal('secret-one', key),
        expires: (1_704_067_200 + 11_644_473_600) * 1_000_000,
        lastAccess: 10
      },
      { host: 'other.example', encrypted: seal('secret-two', key), lastAccess: 9 },
      { host: 'appbound.example', encrypted: seal('x', key, 'v20'), lastAccess: 8 }
    ])
    writeLocalState(key)
  })

  it('lists cookie hosts without touching any value', async () => {
    const hosts = await readCookieHosts(join(root, 'Google', 'Chrome', 'User Data'), 'Default')
    expect(hosts).toEqual(['appbound.example', 'example.com', 'other.example'])
  })

  it('decrypts through an injected OS-key unseal and filters by chosen sites', async () => {
    const all = await readSignInsFromProfile(join(root, 'Google', 'Chrome', 'User Data'), 'Default', {
      unprotect: async () => key
    })
    expect(all.cookies.map((c) => c.domain)).toEqual(['.example.com', 'other.example'])
    expect(all.cookies[0].expiresAt).toBe(1_704_067_200)
    expect(all.skipped).toBe(1)
    expect(all.keyAvailable).toBe(true)

    const only = await readSignInsFromProfile(join(root, 'Google', 'Chrome', 'User Data'), 'Default', {
      sites: ['example.com'],
      unprotect: async () => key
    })
    expect(only.cookies.map((c) => c.domain)).toEqual(['.example.com'])
    expect(only.hosts).toEqual(['example.com'])
  })

  it('keeps plaintext rows and counts encrypted ones when the OS key fails', async () => {
    const result = await readSignInsFromProfile(join(root, 'Google', 'Chrome', 'User Data'), 'Default', {
      unprotect: async () => {
        throw new Error('no dpapi in this test')
      }
    })
    expect(result.cookies).toEqual([])
    expect(result.skipped).toBe(3)
    expect(result.keyAvailable).toBe(false)
  })

  it('refuses a profile without a Cookies database', async () => {
    await expect(
      readSignInsFromProfile(join(root, 'Google', 'Chrome', 'User Data'), 'Profile 9')
    ).rejects.toThrow(/sign-ins file/)
  })
})

describe('sign-in probing and typed stage reasons', () => {
  const key = randomBytes(32)

  beforeEach(async () => {
    await writeCookieDb('Default', [
      { host: '.example.com', encrypted: seal('secret', key), lastAccess: 2 },
      { host: 'appbound.example', encrypted: seal('x', key, 'v20'), lastAccess: 1 }
    ])
    writeLocalState(key)
  })

  it('reports supported only when the key opens and one cookie decrypts', async () => {
    await expect(
      probeSignInImport(CHROME_ROOT(), 'Default', { unprotect: async () => key })
    ).resolves.toEqual({ supported: true, reason: null })
  })

  it('reports app-bound (v20) values without asking the OS for a key', async () => {
    await writeCookieDb('Profile 5', [
      { host: 'sealed.example', encrypted: seal('x', key, 'v20') }
    ])
    let calls = 0
    const probe = await probeSignInImport(CHROME_ROOT(), 'Profile 5', {
      unprotect: async () => {
        calls += 1
        return key
      }
    })
    expect(probe).toEqual({ supported: false, reason: 'app-bound' })
    expect(calls).toBe(0)
  })

  it('distinguishes a refused OS key from a wrong key', async () => {
    await expect(
      probeSignInImport(CHROME_ROOT(), 'Default', {
        unprotect: async () => {
          throw new Error('refused')
        }
      })
    ).resolves.toEqual({ supported: false, reason: 'key-unseal-failed' })
    await expect(
      probeSignInImport(CHROME_ROOT(), 'Default', { unprotect: async () => randomBytes(32) })
    ).resolves.toEqual({ supported: false, reason: 'zero-decryptable' })
  })

  it('reports a missing cookies file and a database that cannot be read', async () => {
    await expect(probeSignInImport(CHROME_ROOT(), 'Profile 8')).resolves.toEqual({
      supported: false,
      reason: 'no-signins-file'
    })
    const network = join(CHROME_ROOT(), 'Profile 7', 'Network')
    mkdirSync(network, { recursive: true })
    writeFileSync(join(network, 'Cookies'), 'not a database', 'utf8')
    await expect(probeSignInImport(CHROME_ROOT(), 'Profile 7')).resolves.toEqual({
      supported: false,
      reason: 'query-failed'
    })
  })

  it('reports the reader and open stages through the SQLite seam', async () => {
    await expect(
      probeSignInImport(CHROME_ROOT(), 'Default', { sqlite: null })
    ).resolves.toEqual({ supported: false, reason: 'sqlite-unavailable' })
    const refusingSqlite = {
      DatabaseSync: function refusingDatabase(): never {
        throw new Error('cannot open')
      }
    } as unknown as SqliteModule
    await expect(
      probeSignInImport(CHROME_ROOT(), 'Default', { sqlite: refusingSqlite })
    ).resolves.toEqual({ supported: false, reason: 'sqlite-open-failed' })
  })

  it('maps a held file lock to locked and other copy failures to copy-failed', () => {
    expect(reasonForCopyError('EBUSY')).toBe('locked')
    expect(reasonForCopyError('EPERM')).toBe('locked')
    expect(reasonForCopyError('EACCES')).toBe('locked')
    expect(reasonForCopyError('ENOENT')).toBe('copy-failed')
    expect(reasonForCopyError(undefined)).toBe('copy-failed')
  })

  it('marks a read with only app-bound values with its reason', async () => {
    await writeCookieDb('Profile 6', [
      { host: 'sealed.example', encrypted: seal('x', key, 'v20') }
    ])
    const result = await readSignInsFromProfile(CHROME_ROOT(), 'Profile 6', {
      unprotect: async () => key
    })
    expect(result.cookies).toEqual([])
    expect(result.reason).toBe('app-bound')
  })
})
