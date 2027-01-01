import { createCipheriv, randomBytes } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  BrowserImportError,
  detectBrowserProfiles,
  importBrowserSignIns,
  listImportableSites,
  parseBookmarksJson,
  readBookmarks,
  readHistoryEntries
} from './browserImport'

let root: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'browser-import-'))
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

function writeProfile(browserRel: string, dir: string, files: Record<string, string>): void {
  const abs = join(root, ...browserRel.split('/'), dir)
  for (const [name, content] of Object.entries(files)) {
    const target = join(abs, name)
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, content, 'utf8')
  }
}

type TestDb = {
  exec: (sql: string) => void
  prepare: (sql: string) => { run: (...params: unknown[]) => void }
  close: () => void
}
type TestSqlite = { DatabaseSync: new (path: string) => TestDb }

async function openDb(path: string): Promise<TestDb> {
  const sqlite = ((await import('node:sqlite' as never)) ?? null) as TestSqlite
  return new sqlite.DatabaseSync(path)
}

/** Seal one value the way Chromium does: v10 ‖ nonce ‖ ciphertext ‖ tag. */
function seal(value: string, key: Buffer, version = 'v10'): Buffer {
  const nonce = Buffer.alloc(12, 7)
  const cipher = createCipheriv('aes-256-gcm', key, nonce)
  const ciphertext = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()])
  return Buffer.concat([Buffer.from(version, 'latin1'), nonce, ciphertext, cipher.getAuthTag()])
}

/** A real Cookies database for one profile of a browser root. */
async function writeCookieDb(
  browserRel: string,
  dir: string,
  rows: { host: string; encrypted: Buffer }[],
  network = true
): Promise<void> {
  const base = join(root, ...browserRel.split('/'), dir, ...(network ? ['Network'] : []))
  mkdirSync(base, { recursive: true })
  const db = await openDb(join(base, 'Cookies'))
  db.exec(
    'CREATE TABLE cookies (host_key TEXT, name TEXT, value TEXT, encrypted_value BLOB, path TEXT, expires_utc INTEGER, is_secure INTEGER, is_httponly INTEGER, samesite INTEGER, last_access_utc INTEGER)'
  )
  const insert = db.prepare(
    'INSERT INTO cookies (host_key, name, value, encrypted_value, path, expires_utc, is_secure, is_httponly, samesite, last_access_utc) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
  )
  for (const row of rows) {
    insert.run(row.host, 'sid', '', row.encrypted, '/', 0, 1, 1, 1, 1)
  }
  db.close()
}

/** The root's Local State carrying the OS-sealed cookie key. */
function writeLocalState(browserRel: string, key: Buffer): void {
  writeFileSync(
    join(root, ...browserRel.split('/'), 'Local State'),
    JSON.stringify({
      os_crypt: { encrypted_key: Buffer.concat([Buffer.from('DPAPI'), key]).toString('base64') }
    }),
    'utf8'
  )
}

const EDGE = 'Microsoft/Edge/User Data'
const CHROME = 'Google/Chrome/User Data'

describe('detectBrowserProfiles', () => {
  it('finds Edge and Chrome profiles with bookmarks/history presence', async () => {
    writeProfile(EDGE, 'Default', { Bookmarks: '{}', History: 'x' })
    writeProfile(EDGE, 'Profile 1', { Bookmarks: '{}' })
    writeProfile(CHROME, 'Default', { History: 'x' })
    writeProfile(CHROME, 'Profile 2', {}) // neither file -> skipped
    const found = await detectBrowserProfiles(root)
    expect(found.map((b) => b.id)).toEqual(['edge', 'chrome'])
    expect(found[0].profiles).toEqual([
      { dir: 'Default', label: 'Default', bookmarks: true, history: true },
      { dir: 'Profile 1', label: 'Profile 1', bookmarks: true, history: false }
    ])
    expect(found[1].profiles).toEqual([
      { dir: 'Default', label: 'Default', bookmarks: false, history: true }
    ])
  })

  it('uses the Preferences profile name as the label when present', async () => {
    writeProfile(CHROME, 'Profile 3', {
      Bookmarks: '{}',
      Preferences: JSON.stringify({ profile: { name: 'Work' } })
    })
    const found = await detectBrowserProfiles(root)
    expect(found[0].profiles[0].label).toBe('Work')
  })

  it('returns an empty list when no browser roots exist', async () => {
    expect(await detectBrowserProfiles(root)).toEqual([])
    expect(await detectBrowserProfiles('')).toEqual([])
  })

  it('offers sign-ins only when the probe actually decrypts one', async () => {
    const key = randomBytes(32)
    await writeCookieDb(CHROME, 'Default', [{ host: '.example.com', encrypted: seal('a', key) }])
    await writeCookieDb(
      EDGE,
      'Profile 1',
      [{ host: 'example.com', encrypted: seal('b', key) }],
      false
    )
    writeLocalState(CHROME, key)
    writeLocalState(EDGE, key)
    const found = await detectBrowserProfiles(root, { unprotect: async () => key })
    expect(found.map((b) => b.profiles)).toEqual([
      [{ dir: 'Profile 1', label: 'Profile 1', bookmarks: false, history: false, signins: true }],
      [{ dir: 'Default', label: 'Default', bookmarks: false, history: false, signins: true }]
    ])
  })

  it('withholds sign-ins with the reason when every value is app-bound', async () => {
    const key = randomBytes(32)
    writeProfile(CHROME, 'Default', { History: 'x' })
    await writeCookieDb(CHROME, 'Default', [
      { host: 'example.com', encrypted: seal('x', key, 'v20') }
    ])
    const found = await detectBrowserProfiles(root, { unprotect: async () => key })
    expect(found).toEqual([
      {
        id: 'chrome',
        label: 'Google Chrome',
        profiles: [
          {
            dir: 'Default',
            label: 'Default',
            bookmarks: false,
            history: true,
            signinsReason: 'app-bound'
          }
        ]
      }
    ])
  })
})

describe('importBrowserSignIns', () => {
  it('raises the typed stage instead of a silent no-op when nothing is readable', async () => {
    const key = randomBytes(32)
    await writeCookieDb(CHROME, 'Default', [
      { host: 'example.com', encrypted: seal('x', key, 'v20') }
    ])
    await expect(
      importBrowserSignIns('chrome', 'Default', 'task-example', undefined, root)
    ).rejects.toMatchObject({ name: 'BrowserImportError', reason: 'app-bound' })
  })
})

describe('parseBookmarksJson', () => {
  it('walks nested folders into flat rows with folder paths', () => {
    const parsed = parseBookmarksJson({
      roots: {
        bookmark_bar: {
          type: 'folder',
          name: 'Bookmarks bar',
          children: [
            { type: 'url', name: 'Example', url: 'https://example.com/' },
            {
              type: 'folder',
              name: 'Docs',
              children: [
                { type: 'url', name: 'Specs', url: 'https://specs.example.com/a' },
                { type: 'url', name: 'Skip me', url: 'ftp://nope.example.com/' }
              ]
            }
          ]
        },
        other: {
          type: 'folder',
          name: 'Other bookmarks',
          children: [{ type: 'url', name: 'Blog', url: 'http://blog.example.com/' }]
        }
      }
    })
    expect(parsed).toEqual([
      { name: 'Example', url: 'https://example.com/', folder: 'Bookmarks bar' },
      { name: 'Specs', url: 'https://specs.example.com/a', folder: 'Bookmarks bar / Docs' },
      { name: 'Blog', url: 'http://blog.example.com/', folder: 'Other bookmarks' }
    ])
  })

  it('tolerates malformed documents', () => {
    expect(parseBookmarksJson(null)).toEqual([])
    expect(parseBookmarksJson({})).toEqual([])
    expect(parseBookmarksJson({ roots: { x: { type: 'url', url: 42 } } })).toEqual([])
  })
})

describe('readBookmarks', () => {
  it('reads and parses a profile bookmarks file', async () => {
    writeProfile(CHROME, 'Default', {
      Bookmarks: JSON.stringify({
        roots: {
          bookmark_bar: {
            type: 'folder',
            name: 'Bookmarks bar',
            children: [{ type: 'url', name: 'Home', url: 'https://home.example.com/' }]
          }
        }
      })
    })
    await expect(readBookmarks('chrome', 'Default', root)).resolves.toEqual([
      { name: 'Home', url: 'https://home.example.com/', folder: 'Bookmarks bar' }
    ])
  })

  it('rejects path traversal in the profile directory', async () => {
    await expect(readBookmarks('chrome', '../secret', root)).rejects.toBeInstanceOf(
      BrowserImportError
    )
    await expect(readBookmarks('chrome', 'Default/../../etc', root)).rejects.toBeInstanceOf(
      BrowserImportError
    )
  })

  it('throws a typed error when the file is missing', async () => {
    await expect(readBookmarks('edge', 'Default', root)).rejects.toBeInstanceOf(BrowserImportError)
  })
})

describe('readHistoryEntries', () => {
  /* Chromium microseconds since 1601: a real timestamp, so ordering and the
     ISO conversion are exercised for real. */
  const chromeMicros = (unixSeconds: number): number =>
    (unixSeconds + 11_644_473_600) * 1_000_000

  async function writeHistory(rows: [string, string, number][]): Promise<void> {
    const dir = join(root, ...CHROME.split('/'), 'Default')
    mkdirSync(dir, { recursive: true })
    const db = await openDb(join(dir, 'History'))
    db.exec('CREATE TABLE urls (url TEXT, title TEXT, last_visit_time INTEGER)')
    const insert = db.prepare('INSERT INTO urls (url, title, last_visit_time) VALUES (?, ?, ?)')
    for (const row of rows) insert.run(...row)
    db.close()
  }

  it('reads recent rows newest first and honors the limit', async () => {
    await writeHistory([
      ['https://old.example/a', 'Old', chromeMicros(1_600_000_000)],
      ['https://new.example/b', 'New', chromeMicros(1_700_000_000)],
      ['https://mid.example/c', 'Mid', chromeMicros(1_650_000_000)]
    ])
    const entries = await readHistoryEntries('chrome', 'Default', 2, root)
    expect(entries.map((entry) => entry.url)).toEqual([
      'https://new.example/b',
      'https://mid.example/c'
    ])
    expect(entries[0].visitedAt).toBe(new Date(1_700_000_000_000).toISOString())
  })

  it('filters to chosen sites and their subdomains only', async () => {
    await writeHistory([
      ['https://github.com/a', 'GH', chromeMicros(4)],
      ['https://notgithub.com/b', 'Look-alike', chromeMicros(3)],
      ['https://api.github.com/c', 'API', chromeMicros(2)],
      ['https://bank.example/d', 'Bank', chromeMicros(1)]
    ])
    const only = await readHistoryEntries('chrome', 'Default', 10, root, ['github.com'])
    expect(only.map((entry) => entry.url)).toEqual([
      'https://github.com/a',
      'https://api.github.com/c'
    ])
    // "only sites I choose" with nothing chosen imports nothing
    expect(await readHistoryEntries('chrome', 'Default', 10, root, [])).toEqual([])
    // omitted filter keeps the old read-everything behavior
    expect(await readHistoryEntries('chrome', 'Default', 10, root)).toHaveLength(4)
  })

  it('refuses a missing History file with a typed error', async () => {
    await expect(readHistoryEntries('edge', 'Default', 10, root)).rejects.toBeInstanceOf(
      BrowserImportError
    )
  })
})

describe('listImportableSites', () => {
  it('merges cookie hosts and visited history hosts, sorted and deduped', async () => {
    const dir = join(root, ...CHROME.split('/'), 'Default')
    mkdirSync(join(dir, 'Network'), { recursive: true })
    const cookies = await openDb(join(dir, 'Network', 'Cookies'))
    cookies.exec(
      'CREATE TABLE cookies (host_key TEXT, name TEXT, value TEXT, encrypted_value BLOB, path TEXT, expires_utc INTEGER, is_secure INTEGER, is_httponly INTEGER, samesite INTEGER, last_access_utc INTEGER)'
    )
    cookies
      .prepare(
        'INSERT INTO cookies (host_key, name, value, path, expires_utc, is_secure, is_httponly, samesite, last_access_utc) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
      )
      .run('.github.com', 'sid', 'x', '/', 0, 1, 1, 1, 2)
    cookies
      .prepare(
        'INSERT INTO cookies (host_key, name, value, path, expires_utc, is_secure, is_httponly, samesite, last_access_utc) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
      )
      .run('shop.example', 'sid', 'x', '/', 0, 1, 1, 1, 1)
    cookies.close()
    const history = await openDb(join(dir, 'History'))
    history.exec('CREATE TABLE urls (url TEXT, title TEXT, last_visit_time INTEGER)')
    history
      .prepare('INSERT INTO urls (url, title, last_visit_time) VALUES (?, ?, ?)')
      .run('https://news.example/x', 'News', 1)
    history.close()
    expect(await listImportableSites('chrome', 'Default', root)).toEqual([
      'github.com',
      'news.example',
      'shop.example'
    ])
  })

  it('still answers from whichever database is readable', async () => {
    writeProfile(CHROME, 'Default', {
      History: 'not-a-database'
    })
    await expect(listImportableSites('chrome', 'Default', root)).resolves.toEqual([])
  })
})
