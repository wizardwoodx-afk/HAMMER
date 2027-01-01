/**
 * Browser profile import — detect the profiles of other Chromium browsers
 * on this computer (Edge, Chrome) and import their bookmarks, history and
 * saved sign-ins into the built-in browser.
 *
 * Data stays on the machine: profiles are read from the standard per-user
 * locations (%LOCALAPPDATA%\Microsoft\Edge\User Data and
 * %LOCALAPPDATA%\Google\Chrome\User Data), bookmarks are parsed from the
 * profile's Bookmarks JSON, and history is read from a temporary copy of
 * the profile's History SQLite file (the live file stays untouched and
 * locked-browser safe). Sign-ins are decrypted in this process only (see
 * `browserImport/chromiumCookies.ts`) and written straight into the browser
 * session's cookie store; their names and values never cross IPC, a log or a
 * file of ours. Nothing is uploaded anywhere; imported history merges into
 * the same capped, deduped store recorded browsing uses.
 */
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { BrowserSignInImportResult } from '@shared/ipc'
import { browserService } from './browser'
import {
  probeSignInImport,
  readCookieHosts,
  readSignInsFromProfile,
  signInFailureMessage
} from './browserImport/chromiumCookies'
import { BrowserImportError, type SignInFailureReason } from './browserImport/errors'
import { hostMatchesSites, hostOfUrl, parseSitesList } from './browserImport/sites'

export { BrowserImportError }

export type ImportableBrowserId = 'edge' | 'chrome'

export interface DetectedBrowserProfile {
  /** profile directory name, e.g. 'Default' or 'Profile 1' */
  dir: string
  label: string
  bookmarks: boolean
  history: boolean
  /** Saved sign-ins that can actually be imported. Absent when there are
   *  none, so older consumers of this shape keep their exact expectations. */
  signins?: boolean
  /** Why sign-ins are not offered, when the profile has a Cookies file that
   *  cannot be read (app-bound encryption, a lock held by the browser, ...). */
  signinsReason?: SignInFailureReason
}

export interface DetectedBrowser {
  id: ImportableBrowserId
  label: string
  profiles: DetectedBrowserProfile[]
}

export interface ImportedBookmark {
  name: string
  url: string
  /** slash-joined folder path inside the source profile, '' at the root */
  folder: string
}

const BROWSERS: { id: ImportableBrowserId; label: string; relParts: string[] }[] = [
  { id: 'edge', label: 'Microsoft Edge', relParts: ['Microsoft', 'Edge', 'User Data'] },
  { id: 'chrome', label: 'Google Chrome', relParts: ['Google', 'Chrome', 'User Data'] }
]

const MAX_BOOKMARKS = 500
const MAX_HISTORY_IMPORT = 500
/** Rows scanned at most when a site filter may skip most of the History DB. */
const MAX_HISTORY_SCAN = 5000
const MAX_SITE_OPTIONS = 100
/* Chromium timestamps are microseconds since 1601-01-01. */
const CHROME_EPOCH_OFFSET_MS = 11_644_473_600_000

function userDataRoot(browserId: ImportableBrowserId, localAppData: string): string {
  const def = BROWSERS.find((b) => b.id === browserId)
  if (!def) throw new BrowserImportError(`Unknown browser "${browserId}".`)
  return join(localAppData, ...def.relParts)
}

function assertProfileDirName(dir: string): string {
  const clean = dir.trim()
  if (!/^Default$/.test(clean) && !/^Profile \d+$/.test(clean)) {
    throw new BrowserImportError(`Invalid browser profile "${dir}".`)
  }
  return clean
}

async function fileExists(path: string): Promise<boolean> {
  try {
    await fs.stat(path)
    return true
  } catch {
    return false
  }
}

async function profileLabel(profileDirAbs: string, dirName: string): Promise<string> {
  try {
    const raw = await fs.readFile(join(profileDirAbs, 'Preferences'), 'utf8')
    const parsed = JSON.parse(raw) as { profile?: { name?: unknown } }
    const name = parsed.profile?.name
    if (typeof name === 'string' && name.trim()) return name.trim().slice(0, 80)
  } catch {
    /* label falls back to the directory name */
  }
  return dirName === 'Default' ? 'Default' : dirName
}

/** Seams for the detection probe; production uses the real OS key unseal. */
export interface DetectProfilesOptions {
  unprotect?: (blob: Buffer) => Promise<Buffer>
}

/**
 * Every Edge/Chrome profile on this computer that carries bookmarks, history
 * or importable sign-ins. Sign-ins are offered only after a probe actually
 * opened the profile's key and decrypted one cookie; otherwise the profile
 * carries the reason so the UI can explain it instead of offering a dead
 * checkbox.
 */
export async function detectBrowserProfiles(
  localAppData: string = process.env.LOCALAPPDATA ?? '',
  options: DetectProfilesOptions = {}
): Promise<DetectedBrowser[]> {
  if (!localAppData.trim()) return []
  const out: DetectedBrowser[] = []
  for (const def of BROWSERS) {
    const root = join(localAppData, ...def.relParts)
    const names = await fs.readdir(root).catch(() => [] as string[])
    if (names.length === 0) continue
    const profiles: DetectedBrowserProfile[] = []
    for (const name of names) {
      if (!/^Default$/.test(name) && !/^Profile \d+$/.test(name)) continue
      const abs = join(root, name)
      const [bookmarks, history, hasCookies] = await Promise.all([
        fileExists(join(abs, 'Bookmarks')),
        fileExists(join(abs, 'History')),
        fileExists(join(abs, 'Network', 'Cookies')).then(
          async (found) => found || fileExists(join(abs, 'Cookies'))
        )
      ])
      let signins = false
      let signinsReason: SignInFailureReason | undefined
      if (hasCookies) {
        const probe = await probeSignInImport(root, name, options)
        signins = probe.supported
        if (!probe.supported && probe.reason) signinsReason = probe.reason
      }
      if (!bookmarks && !history && !signins) continue
      profiles.push({
        dir: name,
        label: await profileLabel(abs, name),
        bookmarks,
        history,
        ...(signins ? { signins: true } : {}),
        ...(signinsReason ? { signinsReason } : {})
      })
    }
    profiles.sort((a, b) => a.dir.localeCompare(b.dir))
    if (profiles.length > 0) out.push({ id: def.id, label: def.label, profiles })
  }
  return out
}

interface BookmarkNode {
  type?: unknown
  name?: unknown
  url?: unknown
  children?: unknown
}

/** Pure walk of a Chromium Bookmarks document into flat {name,url,folder} rows. */
export function parseBookmarksJson(raw: unknown): ImportedBookmark[] {
  const out: ImportedBookmark[] = []
  const roots = (raw as { roots?: Record<string, unknown> } | null)?.roots
  if (!roots || typeof roots !== 'object') return out
  // Iterative depth-first walk with a visited guard: a hostile document can
  // be arbitrarily deep or cyclic, and recursion would overflow the stack.
  const seen = new WeakSet<object>()
  const stack: Array<{ node: unknown; folder: string }> = []
  for (const rootNode of Object.values(roots).reverse()) stack.push({ node: rootNode, folder: '' })
  while (stack.length > 0 && out.length < MAX_BOOKMARKS) {
    const { node, folder } = stack.pop()!
    if (!node || typeof node !== 'object') continue
    if (seen.has(node)) continue
    seen.add(node)
    const n = node as BookmarkNode
    if (n.type === 'url' && typeof n.url === 'string' && /^https?:\/\//i.test(n.url)) {
      out.push({
        name: typeof n.name === 'string' && n.name.trim() ? n.name.trim().slice(0, 200) : n.url,
        url: n.url.slice(0, 2048),
        folder
      })
      continue
    }
    if (Array.isArray(n.children)) {
      const label = typeof n.name === 'string' && n.name.trim() ? n.name.trim() : ''
      const nextFolder = label ? (folder ? `${folder} / ${label}` : label) : folder
      for (let i = n.children.length - 1; i >= 0; i--) stack.push({ node: n.children[i], folder: nextFolder })
    }
  }
  return out
}

/** Read one profile's bookmarks (directory operators only — never a raw path). */
export async function readBookmarks(
  browserId: ImportableBrowserId,
  profileDir: string,
  localAppData: string = process.env.LOCALAPPDATA ?? ''
): Promise<ImportedBookmark[]> {
  const dirName = assertProfileDirName(profileDir)
  const abs = join(userDataRoot(browserId, localAppData), dirName, 'Bookmarks')
  let raw: string
  try {
    raw = await fs.readFile(abs, 'utf8')
  } catch {
    throw new BrowserImportError('That profile has no readable bookmarks file.')
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new BrowserImportError('That bookmarks file could not be read.')
  }
  return parseBookmarksJson(parsed)
}

type SqliteModule = {
  DatabaseSync: new (
    path: string,
    options?: { readOnly?: boolean }
  ) => {
    prepare: (sql: string) => {
      all: (...params: unknown[]) => unknown[]
      get: (...params: unknown[]) => unknown
      /** Chromium timestamps exceed Number.MAX_SAFE_INTEGER; without this the
       *  driver throws instead of returning the row. */
      setReadBigInts?: (enabled: boolean) => void
    }
    close: () => void
  }
}

/**
 * Read recent history rows from a profile's History database. The live
 * file is copied to a temp location first (browsers lock it while
 * running), read readonly, and the copy removed afterwards. `sites` limits
 * the rows to the chosen hosts (and their subdomains); the scan is bounded
 * so a narrow filter cannot walk an unbounded database.
 */
export async function readHistoryEntries(
  browserId: ImportableBrowserId,
  profileDir: string,
  limit = 200,
  localAppData: string = process.env.LOCALAPPDATA ?? '',
  sites?: string[]
): Promise<{ url: string; title: string; visitedAt: string }[]> {
  const dirName = assertProfileDirName(profileDir)
  const cap = Math.min(MAX_HISTORY_IMPORT, Math.max(1, Math.floor(limit) || 200))
  const filter = sites === undefined ? undefined : parseSitesList(sites)
  const scanCap = filter ? Math.min(MAX_HISTORY_SCAN, cap * 25) : cap
  const src = join(userDataRoot(browserId, localAppData), dirName, 'History')
  if (!(await fileExists(src))) {
    throw new BrowserImportError('That profile has no readable history file.')
  }
  const sqlite = ((await import('node:sqlite' as never).catch(() => null)) ??
    null) as SqliteModule | null
  if (!sqlite?.DatabaseSync) {
    throw new BrowserImportError(
      'History import needs the built-in SQLite reader, which is unavailable in this build.'
    )
  }
  const tmpBase = join(tmpdir(), `selfimpulse-history-${process.pid}-${Date.now()}`)
  const tmp = `${tmpBase}.db`
  const sidecars = [`${tmpBase}.db-wal`, `${tmpBase}.db-shm`]
  try {
    await fs.copyFile(src, tmp)
    for (const suffix of ['-wal', '-shm']) {
      try {
        await fs.copyFile(`${src}${suffix}`, `${tmp}${suffix}`)
      } catch {
        /* sidecars are optional */
      }
    }
    const db = new sqlite.DatabaseSync(tmp, { readOnly: true })
    try {
      const statement = db.prepare(
        'SELECT url, title, last_visit_time FROM urls WHERE url LIKE \'http%\' ORDER BY last_visit_time DESC LIMIT ?'
      )
      // last_visit_time is a 1601-based microsecond count (~1.3e16): bigger
      // than a JS safe integer, so the driver must hand it back as a BigInt.
      statement.setReadBigInts?.(true)
      const rows = statement.all(scanCap) as {
        url?: unknown
        title?: unknown
        last_visit_time?: unknown
      }[]
      const out: { url: string; title: string; visitedAt: string }[] = []
      for (const row of rows) {
        if (typeof row.url !== 'string' || !/^https?:\/\//i.test(row.url)) continue
        if (filter && !hostMatchesSites(hostOfUrl(row.url), filter)) continue
        const chromeMicros =
          typeof row.last_visit_time === 'bigint'
            ? Number(row.last_visit_time)
            : typeof row.last_visit_time === 'number'
              ? row.last_visit_time
              : 0
        const ms = chromeMicros > 0 ? chromeMicros / 1000 - CHROME_EPOCH_OFFSET_MS : 0
        out.push({
          url: row.url.slice(0, 2048),
          title: typeof row.title === 'string' ? row.title.slice(0, 300) : '',
          visitedAt: ms > 0 ? new Date(ms).toISOString() : new Date(0).toISOString()
        })
        if (out.length >= cap) break
      }
      return out
    } finally {
      db.close()
    }
  } catch (error) {
    if (error instanceof BrowserImportError) throw error
    throw new BrowserImportError('That history file could not be read.')
  } finally {
    for (const p of [tmp, ...sidecars]) {
      try {
        await fs.rm(p, { force: true })
      } catch {
        /* temp copy cleanup is best-effort */
      }
    }
  }
}

/** Import one profile's history into the built-in browser. Returns rows added. */
export async function importBrowserHistory(
  browserId: ImportableBrowserId,
  profileDir: string,
  limit = 200,
  localAppData?: string,
  sites?: string[]
): Promise<number> {
  const entries = await readHistoryEntries(browserId, profileDir, limit, localAppData, sites)
  return browserService.importHistoryEntries(entries)
}

/**
 * Import one profile's saved sign-ins into the logins profile of `scope`.
 * The decrypted cookies go straight to the browser session; the summary is
 * counts and hosts only, so nothing secret can leak through the IPC reply.
 * A profile whose sign-ins cannot be read (app-bound encryption, a refused
 * OS key, a locked file) raises the typed stage instead of pretending a
 * no-op succeeded; detection already withholds the option in those cases.
 */
export async function importBrowserSignIns(
  browserId: ImportableBrowserId,
  profileDir: string,
  scope: string,
  sites?: string[],
  localAppData: string = process.env.LOCALAPPDATA ?? ''
): Promise<BrowserSignInImportResult> {
  const dirName = assertProfileDirName(profileDir)
  const filter = sites === undefined ? undefined : parseSitesList(sites)
  const read = await readSignInsFromProfile(userDataRoot(browserId, localAppData), dirName, {
    sites: filter
  })
  if (read.cookies.length === 0 && read.reason) {
    throw new BrowserImportError(signInFailureMessage(read.reason), read.reason)
  }
  const outcome = await browserService.importCookies(scope, read.cookies)
  return {
    imported: outcome.imported,
    failed: outcome.failed,
    skipped: read.skipped,
    hosts: read.hosts,
    keyAvailable: read.keyAvailable
  }
}

/**
 * The sites a profile knows about, for the "Only sites I choose" chooser:
 * cookie hosts plus visited history hosts. No cookie value is read, and a
 * database that is missing or locked just contributes nothing.
 */
export async function listImportableSites(
  browserId: ImportableBrowserId,
  profileDir: string,
  localAppData: string = process.env.LOCALAPPDATA ?? ''
): Promise<string[]> {
  const dirName = assertProfileDirName(profileDir)
  const root = userDataRoot(browserId, localAppData)
  const hosts = new Set<string>()
  try {
    for (const host of await readCookieHosts(root, dirName)) hosts.add(host)
  } catch {
    // No readable sign-ins file; history may still offer sites.
  }
  try {
    for (const row of await readHistoryEntries(browserId, dirName, 500, localAppData)) {
      const host = hostOfUrl(row.url)
      if (host) hosts.add(host)
    }
  } catch {
    // No readable history file; cookie hosts may still be listed.
  }
  return [...hosts].sort().slice(0, MAX_SITE_OPTIONS)
}

export const browserImportService = {
  detectBrowserProfiles,
  readBookmarks,
  readHistoryEntries,
  importBrowserHistory,
  importBrowserSignIns,
  listImportableSites
}
