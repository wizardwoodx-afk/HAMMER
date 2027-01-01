import { BrowserWindow, session, shell, WebContentsView } from 'electron'
import type { WebContents } from 'electron'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, promises as fs, readFileSync } from 'node:fs'
import { basename, extname, join, relative } from 'node:path'
import type { BrowserChannel } from '@shared/browserChannels'
import type {
  BrowserDownloadEntry,
  BrowserHistoryEntry,
  BrowserState,
  BrowserTabState,
  BrowserTabsState,
  BrowserViewBounds
} from '@shared/types'
import { getPaths } from '../paths'
import { atomicWriteFileSync } from '../atomic'
import { assertPublicHttpTarget, syncBlockedHostReason } from '../egressGuard'
import { taskIdForBrowserScope } from '../selfimpulse/coworker/scope'
import { persistentProfileDir, researchAndProfileStore } from '../agent/research/sourceLinkedResearch'
import { stealthEngine } from './stealthBrowser/stealthEngine'
import { sharedSignInDir, signInDir, spaceOfScope, type SignInSpace } from './keptSignIns'
import { assignChannel, forgetScope, forgetTask, recordExistsOnDisk, recordFor } from './browserChannels'

/**
 * One browsing surface. A scope is either a real BrowserWindow (the agent's
 * standalone browser) or a WebContentsView embedded in the app window (the
 * in-app Browser pane). Both expose the same webContents and lifecycle, so
 * every tool and guard in this service works against either without a second
 * browser implementation.
 */
interface BrowserHost {
  readonly embedded: boolean
  readonly webContents: WebContents
  loadURL(url: string): Promise<void>
  isDestroyed(): boolean
  destroy(): void
  show(): void
  focus(): void
  isMinimized(): boolean
  restore(): void
  onClosed(listener: () => void): void
  setEmbeddedBounds(bounds: BrowserViewBounds | null): void
  currentBounds(): BrowserViewBounds | null
}

class WindowHost implements BrowserHost {
  readonly embedded = false
  constructor(private readonly win: BrowserWindow) {}

  get webContents(): WebContents {
    return this.win.webContents
  }
  loadURL(url: string): Promise<void> {
    return this.win.loadURL(url)
  }
  isDestroyed(): boolean {
    return this.win.isDestroyed()
  }
  destroy(): void {
    if (!this.win.isDestroyed()) this.win.destroy()
  }
  show(): void {
    if (this.win.isDestroyed()) return
    if (this.win.isMinimized()) this.win.restore()
    this.win.show()
    this.win.focus()
  }
  focus(): void {
    if (!this.win.isDestroyed()) this.win.focus()
  }
  isMinimized(): boolean {
    return !this.win.isDestroyed() && this.win.isMinimized()
  }
  restore(): void {
    if (!this.win.isDestroyed()) this.win.restore()
  }
  onClosed(listener: () => void): void {
    this.win.on('closed', listener)
  }
  setEmbeddedBounds(): void {
    // A standalone window has no place inside the app frame.
  }
  currentBounds(): BrowserViewBounds | null {
    return null
  }
}

class ViewHost implements BrowserHost {
  readonly embedded = true
  private win: BrowserWindow | null = null
  private attached = false
  private bounds: BrowserViewBounds | null = null
  private attaching: Promise<void> | null = null
  private watched: WebContents | null = null
  private watchedListener: (() => void) | null = null
  private closed = false

  constructor(readonly view: WebContentsView) {
    try {
      view.setBackgroundColor?.('#ffffff')
    } catch {
      // A minimal view double may not paint; the surface still works without it.
    }
  }

  get webContents(): WebContents {
    return this.view.webContents
  }
  loadURL(url: string): Promise<void> {
    return this.view.webContents.loadURL(url)
  }
  isDestroyed(): boolean {
    try {
      return typeof this.view.webContents.isDestroyed === 'function'
        ? this.view.webContents.isDestroyed()
        : false
    } catch {
      return false
    }
  }
  destroy(): void {
    this.closed = true
    this.detach()
    if (this.watched && this.watchedListener && !this.watched.isDestroyed()) {
      try {
        this.watched.removeListener('did-navigate', this.watchedListener)
      } catch {
        // The renderer went away with the window; nothing left to unsubscribe.
      }
    }
    this.watched = null
    this.watchedListener = null
    if (!this.isDestroyed()) {
      const contents = this.view.webContents as WebContents & { destroy?: () => void }
      try {
        if (typeof contents.close === 'function') contents.close()
        else if (typeof contents.destroy === 'function') contents.destroy()
      } catch {
        // The contents are already going away; nothing left to close.
      }
    }
  }
  show(): void {
    this.attachInBackground()
    const win = this.win
    if (win && !win.isDestroyed()) win.focus()
  }
  focus(): void {
    const win = this.win
    if (win && !win.isDestroyed()) win.focus()
  }
  isMinimized(): boolean {
    const win = this.win
    return Boolean(win && !win.isDestroyed() && win.isMinimized())
  }
  restore(): void {
    const win = this.win
    if (win && !win.isDestroyed()) win.restore()
  }
  onClosed(listener: () => void): void {
    this.view.webContents.once('destroyed', listener)
  }
  setEmbeddedBounds(bounds: BrowserViewBounds | null): void {
    if (this.closed) return
    this.bounds =
      bounds && bounds.width > 0 && bounds.height > 0
        ? {
            x: Math.round(bounds.x),
            y: Math.round(bounds.y),
            width: Math.round(bounds.width),
            height: Math.round(bounds.height)
          }
        : null
    if (!this.bounds) {
      this.detach()
      return
    }
    this.attachInBackground()
  }
  currentBounds(): BrowserViewBounds | null {
    return this.bounds
  }
  /** Fire-and-forget attach for sync callers: an attach failure must not
   *  become an unhandled rejection in the main process. */
  private attachInBackground(): void {
    void this.attach().catch((error: unknown) => {
      console.warn(
        '[browser] could not attach the embedded view:',
        error instanceof Error ? error.message : String(error)
      )
    })
  }
  private attach(): Promise<void> {
    if (this.closed || !this.bounds || this.isDestroyed()) return Promise.resolve()
    if (this.attached && this.win && !this.win.isDestroyed()) {
      this.view.setBounds(this.bounds)
      return Promise.resolve()
    }
    this.attaching ??= (async () => {
      // Imported lazily so the browser service can be loaded (and tested)
      // without the whole window stack, and so there is exactly one main window.
      const { getMainWindow } = await import('../window')
      const win = getMainWindow()
      if (this.closed || !win || win.isDestroyed() || !this.bounds) return
      if (this.win && this.win !== win) this.detach()
      this.win = win
      this.watchRenderer(win)
      if (!this.attached) {
        win.contentView.addChildView(this.view)
        this.attached = true
      }
      if (this.bounds) this.view.setBounds(this.bounds)
    })().finally(() => {
      this.attaching = null
    })
    return this.attaching
  }
  /**
   * A renderer reload or crash re-creates the React tree but not this native
   * view; without this, a stale page would keep floating over the reloaded app
   * with bounds nobody owns any more. Any main-frame navigation of the app
   * renderer detaches it, and the remounted Browser module reattaches.
   */
  private watchRenderer(win: BrowserWindow): void {
    if (this.watched === win.webContents) return
    if (this.watched && this.watchedListener) {
      try {
        this.watched.removeListener('did-navigate', this.watchedListener)
      } catch {
        // The old contents are already gone; there is nothing left to detach.
      }
    }
    this.watched = win.webContents
    this.watchedListener = () => this.detach()
    win.webContents.on('did-navigate', this.watchedListener)
  }
  private detach(): void {
    if (this.attached && this.win && !this.win.isDestroyed()) {
      try {
        this.win.contentView.removeChildView(this.view)
      } catch {
        // The window is already tearing down; the view goes with it.
      }
    }
    this.attached = false
    this.win = null
  }
}

interface BrowserEntry {
  win: BrowserHost
  /** The channel whose partition this window was created with. Kept on the
   *  entry so a later channel decision cannot leave a window running in the
   *  wrong profile: a credentials page must never stay in a search partition,
   *  and an arbitrary page must never be loaded into a logins partition. */
  channel: BrowserChannel
  lastAction: string
  screenshotRelPath?: string
  /** One still for the in-app view, rewritten in place so polling cannot pile up files. */
  liveShotAt?: number
  liveShotUrl?: string
  /**
   * One page, one action at a time. A model can emit `browser_open` and several
   * reads in the same batch; without this, a read created its own view of the
   * window and answered from the blank document while the navigation was still
   * in flight — `body` matched, `h1` did not.
   */
  queue: Promise<unknown>
}

/** One embedded tab's display metadata, kept beside its view in the registry. */
interface TabMeta {
  tabId: string
  title: string
  url: string
  faviconUrl: string | null
  loading: boolean
  zoomLevel: number
  findText: string
  findMatches: number
  findActiveOrdinal: number
  /** False only for a session-restored tab that has not been opened yet:
   *  its view exists (so the strip is honest) but its page has not loaded
   *  until it becomes the active tab. Real browsers lazy-load the same way. */
  loaded: boolean
}

/** One scope's persisted tab strip (see saveTabSessions). Credentials never
 *  appear here: meta.url is already userinfo-stripped at every boundary. */
interface PersistedTabSession {
  activeTabId: string | null
  tabs: Array<{
    tabId: string
    title: string
    url: string
    faviconUrl: string | null
    zoomLevel: number
  }>
}

interface TabSessionsFile {
  version: 1
  scopes: Record<string, PersistedTabSession>
}

/**
 * One sign-in the import service hands the cookie store. Structurally the
 * same shape the Chromium reader produces; kept here so the browser service
 * does not depend on the import module that calls it.
 */
export interface BrowserCookieImportEntry {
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

const MAX_CLOSED_TAB_STACK = 20

const MAX_HISTORY_ENTRIES = 200
const MAX_DOWNLOAD_ENTRIES = 50
const MAX_FIND_TEXT_LENGTH = 200

interface TabScopeState {
  activeTabId: string | null
  meta: Map<string, TabMeta>
}

const MAX_EMBEDDED_TABS_PER_SCOPE = 12
const MAX_TAB_URL_LENGTH = 4096
const MAX_TAB_TITLE_LENGTH = 1024
const MAX_TAB_FAVICON_URL_LENGTH = 2048

interface ScopeRegistry {
  version: 1
  scopes: Record<string, string[]>
}

const NETWORK_URLS = ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*']

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function jsString(value: string): string {
  return JSON.stringify(value)
}

/**
 * Credentials embedded in a URL (`https://user:pass@host/`) are never display
 * or persistence material: the pane renders `meta.url` in the address bar and
 * history writes it to disk, so userinfo is stripped at every boundary that
 * produces one of those strings. Non-credential URLs pass through unchanged
 * (no re-serialization, so no surprise trailing-slash canonicalization).
 */
function stripUrlCredentials(url: string): string {
  try {
    const parsed = new URL(url)
    if (
      (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
      (parsed.username || parsed.password)
    ) {
      parsed.username = ''
      parsed.password = ''
      return parsed.href
    }
  } catch {
    // Not a parseable URL; callers validate separately.
  }
  return url
}

/**
 * The egress guard only speaks http(s). WebSocket requests share the same host
 * policy, so they are checked through the equivalent http(s) origin.
 */
function guardUrl(value: string): string | null {
  try {
    const parsed = new URL(value)
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') return parsed.href
    if (parsed.protocol === 'ws:') {
      parsed.protocol = 'http:'
      return parsed.href
    }
    if (parsed.protocol === 'wss:') {
      parsed.protocol = 'https:'
      return parsed.href
    }
    return null
  } catch {
    return null
  }
}

/** Native per-actor Chromium browser; no helper service or remote runtime. */
class BrowserService {
  private readonly entries = new Map<string, BrowserEntry>()
  /** Embedded tabs by `${scope}::${tabId}`; the legacy single view stays in `entries`. */
  private readonly tabEntries = new Map<string, BrowserEntry>()
  private readonly tabScopes = new Map<string, TabScopeState>()
  /** Recently closed tabs per scope, newest last — what Ctrl+Shift+T walks back. */
  private readonly closedTabs = new Map<string, Array<{ url: string; title: string }>>()
  /** Scopes whose strip was emptied this run; their persisted session must not
   *  be resurrected by the next save's merge with the file on disk. */
  private readonly emptiedTabScopes = new Set<string>()
  private readonly knownScopes = new Map<string, Set<string>>()
  private readonly configuredSessions = new WeakSet<Electron.Session>()
  private registryLoaded = false
  private legacyClear: Promise<void> | null = null
  /** Visited-page history, newest first; persisted under the profile root. */
  private historyEntries: BrowserHistoryEntry[] | null = null
  /** Downloads captured by the browser sessions this run, newest first. */
  private readonly downloads = new Map<string, BrowserDownloadEntry>()

  private registryFile(): string {
    return join(getPaths().root, 'browser-scopes.json')
  }

  private loadRegistry(): void {
    if (this.registryLoaded) return
    this.registryLoaded = true
    try {
      const parsed = JSON.parse(readFileSync(this.registryFile(), 'utf8')) as Partial<ScopeRegistry>
      if (parsed.version !== 1 || !parsed.scopes || typeof parsed.scopes !== 'object') return
      for (const [taskId, values] of Object.entries(parsed.scopes)) {
        if (!Array.isArray(values)) continue
        const valid = values.filter(
          (value): value is string => typeof value === 'string' && taskIdForBrowserScope(value) === taskId
        )
        if (valid.length) this.knownScopes.set(taskId, new Set(valid))
      }
    } catch {
      // Missing registry is normal; active windows are registered as used.
    }
  }

  private saveRegistry(): void {
    const scopes: Record<string, string[]> = {}
    for (const [taskId, values] of this.knownScopes) {
      if (values.size) scopes[taskId] = [...values].sort()
    }
    atomicWriteFileSync(this.registryFile(), JSON.stringify({ version: 1, scopes } satisfies ScopeRegistry))
  }

  private rememberScope(scope: string): void {
    this.loadRegistry()
    const taskId = taskIdForBrowserScope(scope)
    if (!taskId) throw new Error('Invalid browser scope.')
    const scopes = this.knownScopes.get(taskId) ?? new Set<string>()
    if (scopes.has(scope)) return
    scopes.add(scope)
    this.knownScopes.set(taskId, scopes)
    this.saveRegistry()
  }

  /**
   * The channel a scope is on. `open()` decides it from the address and the task's
   * words; everything after that reads the same record, so a page cannot drift from
   * one profile into the other mid-task. No record means nothing has been assigned:
   * the anonymous search profile is the safe default, never the credentials one.
   */
  private channelFor(scope: string): BrowserChannel {
    return recordFor(scope)?.channel ?? 'search'
  }

  /**
   * One partition per channel *and* per scope. The hash material carries the
   * channel on purpose: two scopes that somehow collide on an id still cannot
   * share a profile, and a search session can never be stored where the person's
   * logins live.
   */
  private partition(scope: string, channel: BrowserChannel): string {
    const digest = createHash('sha256').update(`${channel}::${scope}`).digest('hex').slice(0, 32)
    return `persist:selfimpulse-browser-${channel}-${digest}`
  }

  /**
   * The Electron session a browser surface runs on. A configured persistent
   * profile (see the research/profile registry) replaces the per-scope
   * partition with its own directory; the channel stays a path segment, so
   * the anonymous search session and the person's logins never share storage.
   * No active profile, or one whose id vanished from the registry, falls back
   * to today's per-scope partition. Guards, permissions and egress policy are
   * applied to the returned session exactly as before.
   */
  private storageFor(
    scope: string,
    channel: BrowserChannel
  ): { partition: string; browserSession: Electron.Session } {
    const profile = researchAndProfileStore.getActiveProfileSync()
    if (profile) {
      const userDataDir = persistentProfileDir(profile, channel)
      return { partition: '', browserSession: session.fromPath(userDataDir) }
    }
    const kept = sharedSignInDir(scope, channel)
    if (kept) return { partition: '', browserSession: session.fromPath(kept) }
    const partition = this.partition(scope, channel)
    return { partition, browserSession: session.fromPartition(partition) }
  }

  private configureSession(browserSession: Electron.Session, channel: BrowserChannel): void {
    if (this.configuredSessions.has(browserSession)) return
    this.configuredSessions.add(browserSession)
    // The search profile reads as an ordinary Firefox visitor. The credentials
    // profile is deliberately NOT dressed up: a person's own sessions must look
    // like their own browser, or a site sees a Firefox user agent on a Chrome
    // cookie jar and flags the account.
    if (channel === 'search') {
      browserSession.setUserAgent(
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:132.0) Gecko/20100101 Firefox/132.0'
      )
    }
    browserSession.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false))
    browserSession.setPermissionCheckHandler(() => false)
    /* Sites localize from Accept-Language (which otherwise follows the OS
       locale). The in-built browser answers in English by default so a
       search homepage or storefront doesn't greet the person in a language
       that was never chosen; a site the person deliberately visits in
       another language still renders its content as-is. */
    if (typeof browserSession.webRequest?.onBeforeSendHeaders === 'function') {
      browserSession.webRequest.onBeforeSendHeaders({ urls: NETWORK_URLS }, (details, callback) => {
        callback({
          requestHeaders: { ...details.requestHeaders, 'Accept-Language': 'en-US,en;q=0.9' }
        })
      })
    }
    browserSession.on('will-download', (_event, item, webContents) => {
      this.trackDownload(item, webContents)
    })
    // Redirects and subresources go through the same egress policy as the
    // initial navigation, so a public page cannot turn the browser into a
    // proxy for loopback, private, link-local or metadata addresses.
    browserSession.webRequest.onBeforeRequest({ urls: NETWORK_URLS }, (details, callback) => {
      const checked = guardUrl(details.url)
      if (!checked) {
        callback({ cancel: true })
        return
      }
      if (syncBlockedHostReason(checked)) {
        callback({ cancel: true })
        return
      }
      void assertPublicHttpTarget(checked).then(
        () => callback({}),
        () => callback({ cancel: true })
      )
    })
  }

  private guardNavigation(contents: WebContents, scope: string, key?: string): void {
    const entryFor = (): BrowserEntry | undefined =>
      key && key !== scope ? this.tabEntries.get(key) : this.entries.get(scope)
    const check = (event: Electron.Event, url: string): void => {
      const reason = syncBlockedHostReason(url)
      if (!reason) return
      event.preventDefault()
      const current = entryFor()
      if (current) current.lastAction = `Blocked navigation: ${reason}`
    }
    contents.on('will-navigate', check)
    contents.on('will-redirect', check)
    if (typeof contents.setWindowOpenHandler !== 'function') return
    contents.setWindowOpenHandler(({ url }) => {
      // Popups go through the same guarded navigation as `browser_open`, so a
      // page cannot escape the egress guard by calling window.open.
      const reason = syncBlockedHostReason(url)
      if (reason) {
        const current = entryFor()
        if (current) current.lastAction = `Blocked popup: ${reason}`
        return { action: 'deny' }
      }
      void assertPublicHttpTarget(url).then(
        (target) => {
          if (contents.isDestroyed()) return
          void contents.loadURL(target.url).catch((error: unknown) => {
            const current = entryFor()
            if (current) {
              current.lastAction = `Popup failed to open: ${error instanceof Error ? error.message : String(error)}`
            }
          })
        },
        (error: unknown) => {
          const current = entryFor()
          if (current) {
            current.lastAction = `Blocked popup: ${error instanceof Error ? error.message : 'blocked host'}`
          }
        }
      )
      return { action: 'deny' }
    })
  }

  private ensureWindow(scope: string): BrowserEntry {
    this.rememberScope(scope)
    const channel = this.channelFor(scope)
    const existing = this.entries.get(scope)
    if (existing && !existing.win.isDestroyed()) {
      if (existing.channel === channel) return existing
      /*
       * The channel decision changed after the window was created. Closing the
       * old window is the only safe move: it releases the profile it was using,
       * and the next lines open a fresh one on the partition that now matches
       * the record. Keeping it would silently run a page in the wrong profile.
       * The surface kind is kept: an in-app pane must not turn into a hidden
       * window (or the reverse) just because the page changed profile.
       */
      const embedded = existing.win.embedded
      const bounds = embedded ? existing.win.currentBounds() : null
      existing.win.destroy()
      this.entries.delete(scope)
      if (!embedded) return this.createWindowEntry(scope, channel)
      const entry = this.createViewEntry(scope, channel)
      /* the pane never re-measures just because the profile changed under it */
      if (bounds) entry.win.setEmbeddedBounds(bounds)
      return entry
    }
    return this.createWindowEntry(scope, channel)
  }

  private createWindowEntry(scope: string, channel: BrowserChannel): BrowserEntry {
    const { partition, browserSession } = this.storageFor(scope, channel)
    this.configureSession(browserSession, channel)

    const win = new WindowHost(
      new BrowserWindow({
        width: 1280,
        height: 900,
        show: false,
        autoHideMenuBar: true,
        title: channel === 'credentials' ? 'SelfImpulse Browser — your logins' : 'SelfImpulse Browser — search',
        backgroundColor: '#f7f4ee',
        webPreferences: {
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
          ...(partition ? { partition } : { session: browserSession }),
          backgroundThrottling: false,
          spellcheck: false,
          webSecurity: true,
          allowRunningInsecureContent: false
        }
      })
    )
    this.wireHost(win, scope)
    const entry: BrowserEntry = { win, channel, lastAction: 'Opened browser', queue: Promise.resolve() }
    this.entries.set(scope, entry)
    return entry
  }

  /**
   * The in-app Browser pane's surface: a WebContentsView on the same
   * partition, guards and channel record as the standalone window. An existing
   * window for the scope is adapted into the view instead of opening a second
   * page in the same profile.
   */
  async ensureEmbedded(scope: string): Promise<BrowserEntry> {
    this.rememberScope(scope)
    const channel = this.channelFor(scope)
    const existing = this.entries.get(scope)
    if (existing && !existing.win.isDestroyed()) {
      if (existing.channel === channel) {
        if (existing.win.embedded) return existing
        // Adapt the standalone window: same profile, same page, now in-app.
        const url = stripUrlCredentials(existing.win.webContents.getURL())
        await existing.queue.catch(() => undefined)
        existing.win.destroy()
        this.entries.delete(scope)
        const entry = this.createViewEntry(scope, channel)
        if (url && url !== 'about:blank' && !url.startsWith('chrome-error://')) {
          await entry.win.loadURL(url).catch(() => undefined)
        }
        return entry
      }
      existing.win.destroy()
      this.entries.delete(scope)
    }
    return this.createViewEntry(scope, channel)
  }

  private createViewEntry(scope: string, channel: BrowserChannel, key?: string): BrowserEntry {
    const { partition, browserSession } = this.storageFor(scope, channel)
    this.configureSession(browserSession, channel)
    const view = new WebContentsView({
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        ...(partition ? { partition } : { session: browserSession }),
        backgroundThrottling: false,
        spellcheck: false,
        webSecurity: true,
        allowRunningInsecureContent: false
      }
    })
    const host = new ViewHost(view)
    this.wireHost(host, scope, key)
    const entry: BrowserEntry = {
      win: host,
      channel,
      lastAction: 'Opened in-app browser',
      queue: Promise.resolve()
    }
    if (key && key !== scope) this.tabEntries.set(key, entry)
    else this.entries.set(scope, entry)
    return entry
  }

  private wireHost(host: BrowserHost, scope: string, key?: string): void {
    this.guardNavigation(host.webContents, scope, key)
    host.webContents.on('did-finish-load', () => {
      try {
        host.webContents.executeJavaScript(stealthEngine.getStealthInjectionScript()).catch(() => undefined)
      } catch {
        // The page went away before the injection could run.
      }
    })
    host.onClosed(() => {
      if (key && key !== scope) {
        this.handleTabHostClosed(scope, key.slice(scope.length + 2), host)
        return
      }
      const entry = this.entries.get(scope)
      if (entry?.win === host) this.entries.delete(scope)
    })
  }

  /** Close the in-app surface for a scope; a standalone window is left alone. */
  closeEmbedded(scope: string): void {
    if (taskIdForBrowserScope(scope) !== scope) throw new Error('Invalid task browser scope.')
    const entry = this.entries.get(scope)
    if (!entry || !entry.win.embedded) return
    entry.win.destroy()
    this.entries.delete(scope)
  }

  /** Place (or detach) the native view inside the app window. */
  setEmbeddedBounds(scope: string, bounds: BrowserViewBounds | null): void {
    if (taskIdForBrowserScope(scope) !== scope) throw new Error('Invalid task browser scope.')
    const entry = this.entries.get(scope)
    if (!entry || !entry.win.embedded) return
    entry.win.setEmbeddedBounds(bounds)
  }

  private assertTabScope(scope: string): void {
    if (taskIdForBrowserScope(scope) !== scope) throw new Error('Invalid task browser scope.')
  }

  private tabKey(scope: string, tabId: string): string {
    return `${scope}::${tabId}`
  }

  private nextActiveAfterRemoval(remaining: string[], removedIndex: number): string | null {
    if (remaining.length === 0) return null
    return removedIndex > 0 ? remaining[removedIndex - 1] : remaining[0]
  }

  private handleTabHostClosed(scope: string, tabId: string, host: BrowserHost): void {
    const state = this.tabScopes.get(scope)
    if (!state) return
    const key = this.tabKey(scope, tabId)
    const entry = this.tabEntries.get(key)
    if (entry && entry.win !== host) return
    if (entry) this.tabEntries.delete(key)
    if (!state.meta.has(tabId)) return
    const order = [...state.meta.keys()]
    const removedIndex = order.indexOf(tabId)
    const wasActive = state.activeTabId === tabId
    state.meta.delete(tabId)
    if (wasActive) {
      state.activeTabId = this.nextActiveAfterRemoval(
        order.filter((id) => id !== tabId),
        removedIndex
      )
    }
    if (state.meta.size === 0) {
      // Contents dying on their own (crash, force-quit, window teardown) is
      // NOT the person emptying the strip: the persisted session keeps its
      // last saved state so the next launch restores it, exactly like a
      // real browser after a crash. Only an explicit close (closeEmbeddedTab)
      // or clearBrowsingData marks the scope emptied.
      this.tabScopes.delete(scope)
    }
  }

  private detachOtherTabs(scope: string, activeTabId: string | null): void {
    const state = this.tabScopes.get(scope)
    if (!state) return
    for (const tabId of state.meta.keys()) {
      if (tabId === activeTabId) continue
      const entry = this.tabEntries.get(this.tabKey(scope, tabId))
      if (!entry) continue
      try {
        entry.win.setEmbeddedBounds(null)
      } catch {
        // A view already tearing down detaches itself on destroy.
      }
    }
  }

  private navigationHistoryFor(
    contents: WebContents
  ): {
    canGoBack?: () => boolean
    canGoForward?: () => boolean
    goBack?: () => void
    goForward?: () => void
  } | null {
    try {
      return (
        (
          contents as unknown as {
            navigationHistory?: {
              canGoBack?: () => boolean
              canGoForward?: () => boolean
              goBack?: () => void
              goForward?: () => void
            }
          }
        ).navigationHistory ?? null
      )
    } catch {
      return null
    }
  }

  private tabCanGoBack(contents: WebContents): boolean {
    try {
      const history = this.navigationHistoryFor(contents)
      if (history && typeof history.canGoBack === 'function') return history.canGoBack() === true
      return typeof contents.canGoBack === 'function' ? contents.canGoBack() === true : false
    } catch {
      return false
    }
  }

  private tabCanGoForward(contents: WebContents): boolean {
    try {
      const history = this.navigationHistoryFor(contents)
      if (history && typeof history.canGoForward === 'function') return history.canGoForward() === true
      return typeof contents.canGoForward === 'function' ? contents.canGoForward() === true : false
    } catch {
      return false
    }
  }

  private goBackTab(contents: WebContents): void {
    try {
      const history = this.navigationHistoryFor(contents)
      if (history && typeof history.goBack === 'function') {
        history.goBack()
        return
      }
      if (typeof contents.goBack === 'function') contents.goBack()
    } catch {
      // The contents are already going away; there is nowhere to go back to.
    }
  }

  private goForwardTab(contents: WebContents): void {
    try {
      const history = this.navigationHistoryFor(contents)
      if (history && typeof history.goForward === 'function') {
        history.goForward()
        return
      }
      if (typeof contents.goForward === 'function') contents.goForward()
    } catch {
      // The contents are already going away; there is nowhere to go forward to.
    }
  }

  private tabIsLoading(contents: WebContents): boolean {
    try {
      return typeof contents.isLoading === 'function' ? contents.isLoading() === true : false
    } catch {
      return false
    }
  }

  private tabEntryDestroyed(entry: BrowserEntry): boolean {
    try {
      return entry.win.isDestroyed()
    } catch {
      return false
    }
  }

  private syncTabMetaAfterLoad(meta: TabMeta, entry: BrowserEntry): void {
    if (this.tabEntryDestroyed(entry)) {
      meta.loading = false
      return
    }
    const contents = entry.win.webContents
    let currentUrl = ''
    try {
      currentUrl = contents.getURL()
      // A failed load leaves Chromium on its internal error page. That string
      // is not a page the person asked for, so the address bar keeps the
      // attempted URL instead of rendering `chrome-error://…`.
      if (
        typeof currentUrl === 'string' &&
        currentUrl &&
        currentUrl !== 'about:blank' &&
        !currentUrl.startsWith('chrome-error://')
      ) {
        meta.url = stripUrlCredentials(currentUrl).slice(0, MAX_TAB_URL_LENGTH)
      }
    } catch {
      // Keep the URL the navigation was asked for.
    }
    try {
      const title = contents.getTitle()
      if (typeof title === 'string' && title.trim()) meta.title = title.slice(0, MAX_TAB_TITLE_LENGTH)
    } catch {
      // Keep the title the page-title event last reported.
    }
    meta.loading = currentUrl.startsWith('chrome-error://') ? false : this.tabIsLoading(contents)
  }

  private async waitForTabLoad(entry: BrowserEntry, timeoutMs = 15000): Promise<void> {
    const contents = entry.win.webContents
    if (this.tabEntryDestroyed(entry)) return
    if (typeof contents.on !== 'function' || typeof contents.removeListener !== 'function') return
    let finished = false
    const done = (): void => {
      finished = true
    }
    contents.on('did-finish-load', done)
    contents.on('did-fail-load', done)
    try {
      // `goBack()`/`reload()` can return before Chromium flips its loading
      // flag, so a single up-front `isLoading()` check races the navigation
      // it is meant to wait for. Poll instead: a load that starts and stops
      // (including same-document traversals, which never fire did-finish-load)
      // completes the wait; a navigation that never starts settles after a
      // short grace window instead of hanging until the timeout.
      const graceMs = 250
      const graceDeadline = Date.now() + graceMs
      const deadline = Date.now() + timeoutMs
      let sawLoading = false
      while (Date.now() < deadline) {
        if (finished || this.tabEntryDestroyed(entry)) return
        if (this.tabIsLoading(contents)) {
          sawLoading = true
        } else if (sawLoading) {
          return
        } else if (Date.now() >= graceDeadline) {
          return
        }
        await sleep(15)
      }
    } finally {
      // A wait that times out must not leave its listeners behind to pile up
      // on the contents across repeated back/reload calls.
      try {
        contents.removeListener('did-finish-load', done)
        contents.removeListener('did-fail-load', done)
      } catch {
        // The contents are gone; the listeners went with them.
      }
    }
  }

  private validateTabUrl(url: string): string {
    const trimmed = url.trim()
    if (!/^https?:\/\//i.test(trimmed)) {
      throw new Error('Blocked: only http:// and https:// URLs are allowed')
    }
    const reason = syncBlockedHostReason(trimmed)
    if (reason) throw new Error(`Blocked navigation: ${reason}`)
    return stripUrlCredentials(trimmed)
  }

  private wireTabMeta(scope: string, tabId: string, host: BrowserHost): void {
    const contents = host.webContents
    if (typeof contents.on !== 'function') return
    const metaFor = (): TabMeta | undefined => this.tabScopes.get(scope)?.meta.get(tabId)
    contents.on('did-navigate', (_event, url) => {
      const meta = metaFor()
      if (meta && typeof url === 'string' && url) {
        meta.url = stripUrlCredentials(url).slice(0, MAX_TAB_URL_LENGTH)
        meta.loaded = true
        meta.findText = ''
        meta.findMatches = 0
        meta.findActiveOrdinal = 0
        this.recordHistory(meta.url, meta.title)
        this.saveTabSessionsFor(scope)
      }
    })
    contents.on('found-in-page', (_event, result) => {
      const meta = metaFor()
      if (!meta || !meta.findText) return
      const matches = Number((result as { matches?: unknown })?.matches)
      const ordinal = Number((result as { activeMatchOrdinal?: unknown })?.activeMatchOrdinal)
      meta.findMatches = Number.isFinite(matches) ? Math.max(0, Math.floor(matches)) : 0
      meta.findActiveOrdinal = Number.isFinite(ordinal) ? Math.max(0, Math.floor(ordinal)) : 0
    })
    contents.on('did-navigate-in-page', (_event, url) => {
      const meta = metaFor()
      if (!meta || typeof url !== 'string' || !url) return
      const clean = stripUrlCredentials(url).slice(0, MAX_TAB_URL_LENGTH)
      const previous = meta.url
      meta.url = clean
      if (clean === previous) return
      // The document (or its routing state) changed under the same contents:
      // match counts from the previous page are stale. A pure fragment jump
      // updates the address without a new history visit; a path/query change
      // (SPA routing) is a real visit.
      meta.findText = ''
      meta.findMatches = 0
      meta.findActiveOrdinal = 0
      const withoutHash = (value: string): string => {
        const hashIndex = value.indexOf('#')
        return hashIndex >= 0 ? value.slice(0, hashIndex) : value
      }
      if (withoutHash(clean) !== withoutHash(previous)) {
        this.recordHistory(clean, meta.title)
      }
      this.saveTabSessionsFor(scope)
    })
    contents.on('page-title-updated', (_event, title) => {
      const meta = metaFor()
      if (meta && typeof title === 'string' && title) {
        meta.title = title.slice(0, MAX_TAB_TITLE_LENGTH)
        // did-navigate fires before the new title, so the history row it just
        // wrote carries the previous page's title; patch it now the real one
        // is known.
        this.updateHistoryTitle(meta.url, meta.title)
        this.saveTabSessionsFor(scope)
      }
    })
    contents.on('did-start-loading', () => {
      const meta = metaFor()
      if (meta) meta.loading = true
    })
    contents.on('did-stop-loading', () => {
      const meta = metaFor()
      if (meta) meta.loading = false
    })
    contents.on('did-fail-load', () => {
      const meta = metaFor()
      if (meta) meta.loading = false
    })
    contents.on('page-favicon-updated', (_event, favicons) => {
      const meta = metaFor()
      const first = Array.isArray(favicons)
        ? favicons.find((value) => typeof value === 'string' && value.length > 0)
        : undefined
      if (meta && first) meta.faviconUrl = first.slice(0, MAX_TAB_FAVICON_URL_LENGTH)
    })
  }

  private tabLookup(
    scope: string,
    tabId: string
  ): { state: TabScopeState; meta: TabMeta; key: string; entry: BrowserEntry | undefined } {
    this.assertTabScope(scope)
    if (typeof tabId !== 'string' || !tabId || tabId.length > 200) {
      throw new Error('Invalid browser tab id.')
    }
    const state = this.tabScopes.get(scope)
    const meta = state?.meta.get(tabId)
    if (!state || !meta) throw new Error(`Unknown browser tab "${tabId}" for this browser scope.`)
    const key = this.tabKey(scope, tabId)
    return { state, meta, key, entry: this.tabEntries.get(key) }
  }

  private requireTabEntry(
    scope: string,
    tabId: string
  ): { state: TabScopeState; meta: TabMeta; key: string; entry: BrowserEntry } {
    const found = this.tabLookup(scope, tabId)
    const entry = found.entry
    if (!entry || this.tabEntryDestroyed(entry)) {
      throw new Error(`Unknown browser tab "${tabId}" for this browser scope.`)
    }
    return { state: found.state, meta: found.meta, key: found.key, entry }
  }

  /**
   * Drop tabs whose contents died without the close path running (the
   * destroyed-event handler is the primary path; this is the backstop so a
   * dead tab cannot linger in the strip or hold a slot against the cap).
   */
  private pruneDestroyedTabs(scope: string, state: TabScopeState): void {
    for (const tabId of [...state.meta.keys()]) {
      const key = this.tabKey(scope, tabId)
      const entry = this.tabEntries.get(key)
      if (!entry || !this.tabEntryDestroyed(entry)) continue
      const order = [...state.meta.keys()]
      const removedIndex = order.indexOf(tabId)
      const wasActive = state.activeTabId === tabId
      state.meta.delete(tabId)
      this.tabEntries.delete(key)
      if (wasActive) {
        state.activeTabId = this.nextActiveAfterRemoval(
          order.filter((id) => id !== tabId),
          removedIndex
        )
      }
    }
    if (state.meta.size === 0) {
      // Same law as handleTabHostClosed: dead contents are dropped from
      // memory only — the persisted strip survives for crash-restore.
      this.tabScopes.delete(scope)
    }
  }

  private readEmbeddedTabsState(scope: string): BrowserTabsState {
    this.assertTabScope(scope)
    const state = this.tabScopes.get(scope)
    if (!state) return { tabs: [], activeTabId: null }
    this.pruneDestroyedTabs(scope, state)
    const tabs: BrowserTabState[] = []
    for (const meta of state.meta.values()) {
      const entry = this.tabEntries.get(this.tabKey(scope, meta.tabId))
      const alive = entry && !this.tabEntryDestroyed(entry) ? entry : undefined
      const contents = alive ? alive.win.webContents : null
      tabs.push({
        tabId: meta.tabId,
        title: meta.title,
        url: meta.url,
        faviconUrl: meta.faviconUrl,
        loading: meta.loading,
        canGoBack: contents ? this.tabCanGoBack(contents) : false,
        canGoForward: contents ? this.tabCanGoForward(contents) : false,
        isActive: meta.tabId === state.activeTabId,
        zoomLevel: meta.zoomLevel,
        findMatches: meta.findText ? meta.findMatches : 0,
        findActiveOrdinal: meta.findText ? meta.findActiveOrdinal : 0
      })
    }
    const activeTabId =
      state.activeTabId && state.meta.has(state.activeTabId) ? state.activeTabId : null
    return { tabs, activeTabId }
  }

  private async loadTabUrl(entry: BrowserEntry, meta: TabMeta, url: string): Promise<void> {
    meta.loading = true
    meta.url = url
    entry.lastAction = `Navigated to ${url}`
    try {
      await entry.win.loadURL(url)
    } catch (error) {
      // A failed load (DNS, TLS, aborted) is a page outcome, not a service
      // failure: Chromium shows its own error page in the tab, so the caller
      // gets tab state instead of an error the pane mislabels as a dead
      // bridge. Egress-blocked addresses never reach here — validation
      // throws before the load starts.
      this.syncTabMetaAfterLoad(meta, entry)
      meta.loaded = true
      entry.lastAction = `Navigation failed: ${error instanceof Error ? error.message : String(error)}`
      this.saveTabSessions()
      return
    }
    this.syncTabMetaAfterLoad(meta, entry)
    meta.loaded = true
    this.saveTabSessions()
  }

  async createEmbeddedTab(scope: string, url?: string): Promise<BrowserTabsState> {
    this.assertTabScope(scope)
    const trimmed = typeof url === 'string' ? url.trim() : ''
    const target = trimmed ? this.validateTabUrl(trimmed) : ''
    this.rememberScope(scope)
    let state = this.tabScopes.get(scope)
    if (!state) {
      state = { activeTabId: null, meta: new Map<string, TabMeta>() }
      this.tabScopes.set(scope, state)
    }
    if (state.meta.size >= MAX_EMBEDDED_TABS_PER_SCOPE) {
      throw new Error(
        `Too many browser tabs in this browser scope (maximum ${MAX_EMBEDDED_TABS_PER_SCOPE} tabs per scope). Close a tab before opening another.`
      )
    }
    const channel = this.channelFor(scope)
    const tabId = randomUUID()
    const key = this.tabKey(scope, tabId)
    const meta: TabMeta = {
      tabId,
      title: target ? '' : 'New tab',
      url: target,
      faviconUrl: null,
      loading: false,
      zoomLevel: 0,
      findText: '',
      findMatches: 0,
      findActiveOrdinal: 0,
      loaded: false
    }
    state.meta.set(tabId, meta)
    this.emptiedTabScopes.delete(scope)
    let entry: BrowserEntry
    try {
      entry = this.createViewEntry(scope, channel, key)
    } catch (error) {
      state.meta.delete(tabId)
      if (state.meta.size === 0) this.tabScopes.delete(scope)
      throw error
    }
    this.wireTabMeta(scope, tabId, entry.win)
    state.activeTabId = tabId
    this.detachOtherTabs(scope, tabId)
    if (target) {
      await this.enqueue(entry, async () => {
        await this.loadTabUrl(entry, meta, target)
      })
    } else {
      meta.loaded = true
    }
    this.saveTabSessions()
    return this.readEmbeddedTabsState(scope)
  }

  listEmbeddedTabs(scope: string): BrowserTabsState {
    return this.readEmbeddedTabsState(scope)
  }

  async closeEmbeddedTab(scope: string, tabId: string): Promise<BrowserTabsState> {
    const { state, meta, key, entry } = this.tabLookup(scope, tabId)
    const order = [...state.meta.keys()]
    const removedIndex = order.indexOf(tabId)
    const wasActive = state.activeTabId === tabId
    // Remember the page for Ctrl+Shift+T before the meta goes away. Blank
    // tabs have nothing to reopen, so they never enter the stack.
    if (meta.url) {
      const stack = this.closedTabs.get(scope) ?? []
      stack.push({ url: meta.url, title: meta.title })
      while (stack.length > MAX_CLOSED_TAB_STACK) stack.shift()
      this.closedTabs.set(scope, stack)
    }
    state.meta.delete(tabId)
    this.tabEntries.delete(key)
    if (wasActive) {
      state.activeTabId = this.nextActiveAfterRemoval(
        order.filter((id) => id !== tabId),
        removedIndex
      )
    }
    if (entry && !this.tabEntryDestroyed(entry)) {
      try {
        entry.win.destroy()
      } catch {
        // The view is already tearing down; the registry entry is gone either way.
      }
    }
    this.detachOtherTabs(scope, state.activeTabId)
    if (state.meta.size === 0) {
      this.tabScopes.delete(scope)
      this.emptiedTabScopes.add(scope)
    }
    this.saveTabSessions()
    return this.readEmbeddedTabsState(scope)
  }

  activateEmbeddedTab(scope: string, tabId: string): BrowserTabsState {
    const { state, meta, entry } = this.requireTabEntry(scope, tabId)
    state.activeTabId = tabId
    this.detachOtherTabs(scope, tabId)
    // A session-restored tab loads its saved page on first activation; the
    // load runs behind the tab's queue and the pane's poll shows it landing.
    if (!meta.loaded && meta.url) {
      meta.loading = true
      void this.enqueue(entry, async () => {
        await this.loadTabUrl(entry, meta, meta.url)
      }).catch(() => undefined)
    }
    this.saveTabSessions()
    return this.readEmbeddedTabsState(scope)
  }

  setEmbeddedTabBounds(scope: string, tabId: string, bounds: BrowserViewBounds | null): void {
    const { state, entry } = this.requireTabEntry(scope, tabId)
    if (state.activeTabId !== tabId) {
      entry.win.setEmbeddedBounds(null)
      return
    }
    entry.win.setEmbeddedBounds(bounds)
  }

  async navigateEmbeddedTab(scope: string, tabId: string, url: string): Promise<BrowserTabsState> {
    const { entry, meta } = this.requireTabEntry(scope, tabId)
    const target = this.validateTabUrl(typeof url === 'string' ? url : '')
    await this.enqueue(entry, async () => {
      await this.loadTabUrl(entry, meta, target)
    })
    return this.readEmbeddedTabsState(scope)
  }

  async embeddedTabBack(scope: string, tabId: string): Promise<BrowserTabsState> {
    const { entry, meta } = this.requireTabEntry(scope, tabId)
    await this.enqueue(entry, async () => {
      const contents = entry.win.webContents
      if (this.tabCanGoBack(contents)) {
        this.goBackTab(contents)
        await this.waitForTabLoad(entry, 15000)
        entry.lastAction = 'Went back'
        this.syncTabMetaAfterLoad(meta, entry)
      }
    })
    return this.readEmbeddedTabsState(scope)
  }

  async embeddedTabForward(scope: string, tabId: string): Promise<BrowserTabsState> {
    const { entry, meta } = this.requireTabEntry(scope, tabId)
    await this.enqueue(entry, async () => {
      const contents = entry.win.webContents
      if (this.tabCanGoForward(contents)) {
        this.goForwardTab(contents)
        await this.waitForTabLoad(entry, 15000)
        entry.lastAction = 'Went forward'
        this.syncTabMetaAfterLoad(meta, entry)
      }
    })
    return this.readEmbeddedTabsState(scope)
  }

  async embeddedTabReload(scope: string, tabId: string): Promise<BrowserTabsState> {
    const { entry, meta } = this.requireTabEntry(scope, tabId)
    await this.enqueue(entry, async () => {
      const contents = entry.win.webContents
      try {
        if (typeof contents.reload === 'function') contents.reload()
      } catch {
        // The contents are already going away; there is nothing to reload.
      }
      await this.waitForTabLoad(entry, 20000)
      entry.lastAction = 'Reloaded page'
      this.syncTabMetaAfterLoad(meta, entry)
    })
    return this.readEmbeddedTabsState(scope)
  }

  async stopEmbeddedTab(scope: string, tabId: string): Promise<BrowserTabsState> {
    const { entry, meta } = this.requireTabEntry(scope, tabId)
    // Stop must preempt the queue: a navigation ahead of it may be hanging on
    // a slow server, and waiting behind it would make Stop do nothing until
    // the load finishes by itself. Stopping now aborts that load; the queued
    // bookkeeping below then runs behind its (failed) navigation.
    try {
      if (typeof entry.win.webContents.stop === 'function') entry.win.webContents.stop()
    } catch {
      // The contents are already going away; there is nothing to stop.
    }
    meta.loading = false
    await this.enqueue(entry, async () => {
      const contents = entry.win.webContents
      try {
        if (typeof contents.stop === 'function') contents.stop()
      } catch {
        // The contents are already going away; there is nothing to stop.
      }
      meta.loading = false
      entry.lastAction = 'Stopped loading'
    })
    return this.readEmbeddedTabsState(scope)
  }

  /**
   * Find-in-page for one tab. An empty search clears the highlight
   * (`stopFindInPage`). Match counts arrive asynchronously on the
   * `found-in-page` event wired in `wireTabMeta`, so the pane polls tab
   * state (it already does for loading/favicons) to display them.
   */
  async findInEmbeddedTab(
    scope: string,
    tabId: string,
    text: string,
    forward = true
  ): Promise<BrowserTabsState> {
    const { entry, meta } = this.requireTabEntry(scope, tabId)
    const query = typeof text === 'string' ? text.slice(0, MAX_FIND_TEXT_LENGTH) : ''
    await this.enqueue(entry, async () => {
      const contents = entry.win.webContents
      if (!query) {
        try {
          if (typeof contents.stopFindInPage === 'function') contents.stopFindInPage('clearSelection')
        } catch {
          // Nothing was being found.
        }
        meta.findText = ''
        meta.findMatches = 0
        meta.findActiveOrdinal = 0
        return
      }
      // A changed query is a fresh search: clear the previous selection
      // first, then search with findNext so Chromium starts at the first
      // match (a changed query issued with findNext:false reports no
      // matches on this engine — verified live: 0/0 until Enter re-issues).
      // An unchanged query (Enter / next / prev) simply advances.
      const changedQuery = meta.findText !== query
      meta.findText = query
      if (changedQuery) {
        try {
          if (typeof contents.stopFindInPage === 'function') contents.stopFindInPage('clearSelection')
        } catch {
          // No prior highlight to clear.
        }
      }
      try {
        contents.findInPage(query, { forward: forward !== false, findNext: true })
      } catch {
        meta.findMatches = 0
        meta.findActiveOrdinal = 0
      }
    })
    return this.readEmbeddedTabsState(scope)
  }

  /** Zoom one tab; level is Electron's zoom scale (0 = 100%), clamped. */
  async setEmbeddedTabZoom(scope: string, tabId: string, level: number): Promise<BrowserTabsState> {
    const { entry, meta } = this.requireTabEntry(scope, tabId)
    const clamped = Math.min(4, Math.max(-4, Math.round((Number(level) || 0) * 4) / 4))
    await this.enqueue(entry, async () => {
      try {
        entry.win.webContents.setZoomLevel(clamped)
      } catch {
        // Keep the requested level in meta; the page applies it next load.
      }
      meta.zoomLevel = clamped
      this.saveTabSessionsFor(scope)
    })
    return this.readEmbeddedTabsState(scope)
  }

  /* ── Visited-page history (pane-level, persisted under the profile) ── */

  private loadHistory(): BrowserHistoryEntry[] {
    if (this.historyEntries) return this.historyEntries
    const entries: BrowserHistoryEntry[] = []
    try {
      const parsed = JSON.parse(readFileSync(getPaths().browserHistoryFile, 'utf8')) as unknown
      if (Array.isArray(parsed)) {
        for (const raw of parsed) {
          if (!raw || typeof raw !== 'object') continue
          const record = raw as Record<string, unknown>
          if (typeof record.url !== 'string' || !/^https?:\/\//i.test(record.url)) continue
          entries.push({
            url: stripUrlCredentials(record.url).slice(0, MAX_TAB_URL_LENGTH),
            title: typeof record.title === 'string' ? record.title.slice(0, MAX_TAB_TITLE_LENGTH) : '',
            visitedAt: typeof record.visitedAt === 'string' ? record.visitedAt : new Date(0).toISOString()
          })
          if (entries.length >= MAX_HISTORY_ENTRIES) break
        }
      }
    } catch {
      // No history file yet is the normal first-run state.
    }
    this.historyEntries = entries
    return entries
  }

  private saveHistory(): void {
    try {
      atomicWriteFileSync(
        getPaths().browserHistoryFile,
        JSON.stringify(this.loadHistory().slice(0, MAX_HISTORY_ENTRIES))
      )
    } catch {
      // History is a convenience surface; a failed write must not break browsing.
    }
  }

  private recordHistory(url: string, title: string): void {
    const clean = stripUrlCredentials(url).slice(0, MAX_TAB_URL_LENGTH)
    if (!/^https?:\/\//i.test(clean)) return
    const entries = this.loadHistory()
    // One row per URL, moved to the top on a revisit: a reload, a back-step,
    // or a re-clicked link must not stack duplicate rows for the same page.
    const existingIndex = entries.findIndex((entry) => entry.url === clean)
    const entry =
      existingIndex >= 0
        ? (entries.splice(existingIndex, 1)[0] as BrowserHistoryEntry)
        : {
            url: clean.slice(0, MAX_TAB_URL_LENGTH),
            title: '',
            visitedAt: new Date().toISOString()
          }
    if (title.trim()) entry.title = title.trim().slice(0, MAX_TAB_TITLE_LENGTH)
    entry.visitedAt = new Date().toISOString()
    entries.unshift(entry)
    if (entries.length > MAX_HISTORY_ENTRIES) entries.length = MAX_HISTORY_ENTRIES
    this.saveHistory()
  }

  /** Patch the title of the row a navigation just wrote (see wireTabMeta). */
  private updateHistoryTitle(url: string, title: string): void {
    const clean = stripUrlCredentials(url).slice(0, MAX_TAB_URL_LENGTH)
    if (!/^https?:\/\//i.test(clean) || !title.trim()) return
    const hit = this.loadHistory().find((entry) => entry.url === clean)
    if (!hit) return
    hit.title = title.trim().slice(0, MAX_TAB_TITLE_LENGTH)
    this.saveHistory()
  }

  listBrowserHistory(): BrowserHistoryEntry[] {
    return this.loadHistory().map((entry) => ({ ...entry }))
  }

  /**
   * Merge imported history rows (browser-profile import): dedupe by URL
   * against what is already recorded, newest first, capped like recorded
   * history. Returns how many rows were actually added.
   */
  importHistoryEntries(imported: { url: string; title: string; visitedAt: string }[]): number {
    const entries = this.loadHistory()
    const seen = new Set(entries.map((entry) => entry.url))
    let added = 0
    for (const raw of imported) {
      const clean = stripUrlCredentials(raw.url).slice(0, MAX_TAB_URL_LENGTH)
      if (!/^https?:\/\//i.test(clean) || seen.has(clean)) continue
      seen.add(clean)
      added += 1
      entries.push({
        url: clean,
        title: (raw.title ?? '').trim().slice(0, MAX_TAB_TITLE_LENGTH),
        visitedAt: raw.visitedAt || new Date(0).toISOString()
      })
    }
    if (added > 0) {
      entries.sort((a, b) => b.visitedAt.localeCompare(a.visitedAt))
      if (entries.length > MAX_HISTORY_ENTRIES) entries.length = MAX_HISTORY_ENTRIES
      this.historyEntries = entries
      this.saveHistory()
    }
    return added
  }

  clearBrowserHistory(): void {
    this.historyEntries = []
    this.saveHistory()
  }

  /**
   * Write imported sign-ins into the scope's logins profile (never the
   * anonymous search profile). Entries come from the main-process import
   * service; nothing here returns a cookie name or value. One failed cookie
   * does not abort the run: the caller gets honest counts.
   */
  async importCookies(
    scope: string,
    cookies: BrowserCookieImportEntry[]
  ): Promise<{ imported: number; failed: number }> {
    if (taskIdForBrowserScope(scope) !== scope) throw new Error('Invalid task browser scope.')
    if (!Array.isArray(cookies) || cookies.length === 0) return { imported: 0, failed: 0 }
    const { browserSession } = this.storageFor(scope, 'credentials')
    const store = browserSession.cookies as Electron.Cookies | undefined
    if (!store || typeof store.set !== 'function') {
      throw new Error('The browser session has no cookie store.')
    }
    let imported = 0
    let failed = 0
    for (const cookie of cookies) {
      const host = cookie.domain.replace(/^\./, '')
      try {
        await store.set({
          url: `${cookie.secure ? 'https' : 'http'}://${host}${cookie.path || '/'}`,
          name: cookie.name,
          value: cookie.value,
          ...(cookie.domain.startsWith('.') ? { domain: cookie.domain } : {}),
          path: cookie.path || '/',
          secure: cookie.secure,
          httpOnly: cookie.httpOnly,
          ...(cookie.expiresAt ? { expirationDate: cookie.expiresAt } : {}),
          sameSite: cookie.sameSite
        })
        imported += 1
      } catch {
        // A refused cookie is counted, never echoed: its name and value are
        // credentials and must not reach an error string or a log.
        failed += 1
      }
    }
    return { imported, failed }
  }

  /* ── Tab sessions: the strip survives a restart (lazy-restored) ── */

  private tabSessionsFile(): string {
    const paths = getPaths() as { root: string; browserTabsFile?: string }
    return paths.browserTabsFile ?? join(paths.root, 'browser-tabs.json')
  }

  private readTabSessionsFile(): TabSessionsFile {
    try {
      const parsed = JSON.parse(readFileSync(this.tabSessionsFile(), 'utf8')) as Partial<TabSessionsFile>
      if (parsed.version === 1 && parsed.scopes && typeof parsed.scopes === 'object') {
        return { version: 1, scopes: parsed.scopes }
      }
    } catch {
      // No session file yet is the normal first-run state.
    }
    return { version: 1, scopes: {} }
  }

  /**
   * Persist every in-memory strip, merging over the file so scopes this
   * process never opened keep their saved strips. A convenience surface
   * like history: a failed write must not break browsing.
   */
  private saveTabSessions(): void {
    try {
      const file = this.readTabSessionsFile()
      for (const scope of this.emptiedTabScopes) delete file.scopes[scope]
      for (const [scope, state] of this.tabScopes) {
        file.scopes[scope] = {
          activeTabId: state.activeTabId,
          tabs: [...state.meta.values()].map((meta) => ({
            tabId: meta.tabId,
            title: meta.title,
            url: meta.url,
            faviconUrl: meta.faviconUrl,
            zoomLevel: meta.zoomLevel
          }))
        }
      }
      this.emptiedTabScopes.clear()
      atomicWriteFileSync(this.tabSessionsFile(), JSON.stringify(file))
    } catch {
      // Tab-session persistence is a convenience surface; browsing continues.
    }
  }

  private saveTabSessionsFor(scope: string): void {
    if (this.tabScopes.has(scope)) this.saveTabSessions()
    else if (this.emptiedTabScopes.has(scope)) this.saveTabSessions()
  }

  /**
   * Bring back a scope's saved strip after a restart. Views are recreated
   * for every saved tab, but only the active tab's page actually loads;
   * the rest load lazily on first activation (see TabMeta.loaded). A scope
   * that is already alive in memory is returned untouched.
   */
  async restoreEmbeddedTabs(scope: string): Promise<BrowserTabsState> {
    this.assertTabScope(scope)
    if (this.tabScopes.has(scope)) return this.readEmbeddedTabsState(scope)
    const saved = this.readTabSessionsFile().scopes[scope]
    if (!saved || !Array.isArray(saved.tabs) || saved.tabs.length === 0) {
      return { tabs: [], activeTabId: null }
    }
    const state: TabScopeState = { activeTabId: null, meta: new Map<string, TabMeta>() }
    this.tabScopes.set(scope, state)
    this.rememberScope(scope)
    const channel = this.channelFor(scope)
    const seenIds = new Set<string>()
    for (const savedTab of saved.tabs.slice(0, MAX_EMBEDDED_TABS_PER_SCOPE)) {
      if (!savedTab || typeof savedTab !== 'object') continue
      const rawId = typeof savedTab.tabId === 'string' ? savedTab.tabId : ''
      const tabId = rawId && rawId.length <= 200 && !seenIds.has(rawId) ? rawId : randomUUID()
      seenIds.add(tabId)
      const rawUrl = typeof savedTab.url === 'string' ? stripUrlCredentials(savedTab.url) : ''
      let url: string
      try {
        url = rawUrl ? this.validateTabUrl(rawUrl) : ''
      } catch {
        url = ''
      }
      const meta: TabMeta = {
        tabId,
        title:
          typeof savedTab.title === 'string'
            ? savedTab.title.slice(0, MAX_TAB_TITLE_LENGTH)
            : url
              ? ''
              : 'New tab',
        url,
        faviconUrl:
          typeof savedTab.faviconUrl === 'string'
            ? savedTab.faviconUrl.slice(0, MAX_TAB_FAVICON_URL_LENGTH)
            : null,
        loading: false,
        zoomLevel:
          typeof savedTab.zoomLevel === 'number' && Number.isFinite(savedTab.zoomLevel)
            ? Math.min(4, Math.max(-4, savedTab.zoomLevel))
            : 0,
        findText: '',
        findMatches: 0,
        findActiveOrdinal: 0,
        loaded: false
      }
      state.meta.set(tabId, meta)
      let entry: BrowserEntry
      try {
        entry = this.createViewEntry(scope, channel, this.tabKey(scope, tabId))
      } catch {
        state.meta.delete(tabId)
        continue
      }
      if (meta.zoomLevel !== 0) {
        try {
          entry.win.webContents.setZoomLevel(meta.zoomLevel)
        } catch {
          // Applied on load instead; the saved level stays in meta.
        }
      }
      this.wireTabMeta(scope, tabId, entry.win)
    }
    if (state.meta.size === 0) {
      this.tabScopes.delete(scope)
      return { tabs: [], activeTabId: null }
    }
    const wantedActive =
      saved.activeTabId && state.meta.has(saved.activeTabId) ? saved.activeTabId : null
    state.activeTabId = wantedActive ?? [...state.meta.keys()][0] ?? null
    this.detachOtherTabs(scope, state.activeTabId)
    const activeMeta = state.activeTabId ? state.meta.get(state.activeTabId) : undefined
    const activeEntry = state.activeTabId
      ? this.tabEntries.get(this.tabKey(scope, state.activeTabId))
      : undefined
    if (activeMeta && activeEntry) {
      if (activeMeta.url) {
        await this.enqueue(activeEntry, async () => {
          await this.loadTabUrl(activeEntry, activeMeta, activeMeta.url)
        })
      } else {
        activeMeta.loaded = true
      }
    }
    return this.readEmbeddedTabsState(scope)
  }

  /** Duplicate one tab: a fresh tab on the same page (blank when the source
   *  tab has no page yet). The duplicate becomes the active tab. */
  async duplicateEmbeddedTab(scope: string, tabId: string): Promise<BrowserTabsState> {
    const { meta } = this.tabLookup(scope, tabId)
    return this.createEmbeddedTab(scope, meta.url || undefined)
  }

  /** Reopen the most recently closed tab with a page, newest first — the
   *  walk-back behind Ctrl+Shift+T. With nothing closed, state is unchanged. */
  async reopenClosedTab(scope: string): Promise<BrowserTabsState> {
    this.assertTabScope(scope)
    const stack = this.closedTabs.get(scope)
    const entry = stack?.pop()
    if (!entry) return this.readEmbeddedTabsState(scope)
    if (stack && stack.length === 0) this.closedTabs.delete(scope)
    try {
      return await this.createEmbeddedTab(scope, entry.url)
    } catch (error) {
      // The tab could not come back (cap reached, bad URL): put it back so
      // the gesture is not silently lost.
      const restored = this.closedTabs.get(scope) ?? []
      restored.push(entry)
      this.closedTabs.set(scope, restored)
      throw error
    }
  }

  /** Save one tab's page as a PDF in the downloads folder; the result takes
   *  its place in the downloads list like any finished download. */
  async printEmbeddedTab(scope: string, tabId: string): Promise<{ path: string; filename: string }> {
    const { entry, meta } = this.requireTabEntry(scope, tabId)
    return this.enqueue(entry, async () => {
      const contents = entry.win.webContents as WebContents & {
        printToPDF?: (options?: unknown) => Promise<Buffer>
      }
      if (typeof contents.printToPDF !== 'function') {
        throw new Error('Printing is not available for this page.')
      }
      const pdf = await contents.printToPDF({ printBackground: true })
      let host: string
      try {
        host = new URL(meta.url).hostname || 'page'
      } catch {
        host = 'page'
      }
      const stamp = new Date().toISOString().replace(/[:.]/g, '-')
      const filename = this.sanitizeDownloadName(`page-${host}-${stamp}.pdf`)
      const savePath = this.uniqueDownloadPath(filename)
      await fs.writeFile(savePath, pdf)
      const id = randomUUID()
      this.downloads.set(id, {
        id,
        filename: basename(savePath),
        url: meta.url,
        host,
        state: 'completed',
        receivedBytes: pdf.length,
        totalBytes: pdf.length,
        savePath,
        startedAt: new Date().toISOString()
      })
      entry.lastAction = `Saved page as PDF (${basename(savePath)})`
      return { path: savePath, filename: basename(savePath) }
    })
  }

  /** Clear browsing data: visited history, the downloads list, every
   *  closed-tab remnant, and — when a scope is given — that scope's stored
   *  site data (cookies/cache/logins) and saved tab strip. Open tabs stay
   *  open, the way clearing data in a real browser leaves pages loaded. */
  async clearBrowsingData(scope?: string): Promise<void> {
    this.clearBrowserHistory()
    this.downloads.clear()
    this.closedTabs.clear()
    if (scope) {
      this.assertTabScope(scope)
      const state = this.tabScopes.get(scope)
      if (state) {
        const order = [...state.meta.keys()]
        for (const tabId of order) {
          const key = this.tabKey(scope, tabId)
          const entry = this.tabEntries.get(key)
          this.tabEntries.delete(key)
          if (entry && !this.tabEntryDestroyed(entry)) {
            try {
              entry.win.destroy()
            } catch {
              // Already tearing down; the registry entry is gone either way.
            }
          }
        }
        state.meta.clear()
        state.activeTabId = null
        this.tabScopes.delete(scope)
      }
      this.emptiedTabScopes.add(scope)
      this.saveTabSessions()
      await this.clearScope(scope)
      const space = spaceOfScope(scope)
      if (space) await this.forgetSignIns(space)
    }
  }

  /** Signs every chat of one space out of every site. */
  async forgetSignIns(space: SignInSpace): Promise<void> {
    for (const channel of ['search', 'credentials'] as const) {
      const kept = session.fromPath(signInDir(space, channel))
      await Promise.all([kept.clearStorageData(), kept.clearCache(), kept.clearAuthCache()])
    }
  }

  /* ── Downloads ── */

  /** A file name a download may safely carry: no separators, no traversal. */
  private sanitizeDownloadName(raw: string): string {
    const base = raw
      .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
      .replace(/\.{2,}/g, '.')
      .trim()
    // Truncation can expose a trailing dot/space, which Windows rejects or
    // silently rewrites; strip those after slicing, not before.
    const cleaned = base.replace(/^\.+/, '').slice(0, 180).replace(/[. ]+$/, '')
    if (!cleaned) return 'download'
    // Windows device names (CON, NUL, COM1, …) cannot be created as files.
    const stem = cleaned.split('.')[0].toUpperCase()
    if (/^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/.test(stem)) return `_${cleaned}`
    return cleaned
  }

  private uniqueDownloadPath(filename: string): string {
    const dir = getPaths().downloads
    // A path is taken if it exists on disk OR another tracked download is
    // already headed there: two simultaneous same-name downloads would
    // otherwise be handed the identical save path before either file lands.
    const taken = (candidate: string): boolean =>
      existsSync(candidate) ||
      [...this.downloads.values()].some(
        (entry) => entry.savePath.toLowerCase() === candidate.toLowerCase()
      )
    let candidate = join(dir, filename)
    if (!taken(candidate)) return candidate
    const ext = extname(filename)
    const stem = ext ? filename.slice(0, -ext.length) : filename
    for (let n = 1; n <= 100; n += 1) {
      candidate = join(dir, `${stem} (${n})${ext}`)
      if (!taken(candidate)) return candidate
    }
    return join(dir, `${stem} (${Date.now()})${ext}`)
  }

  private trackDownload(
    item: Electron.DownloadItem,
    webContents: Electron.WebContents
  ): void {
    const url = stripUrlCredentials(typeof item.getURL === 'function' ? item.getURL() : '')
    const host = ((): string => {
      try {
        const parsed = new URL(url)
        // A blob: download's origin is the page that minted the blob.
        if (parsed.protocol === 'blob:') {
          try {
            return new URL(parsed.pathname).hostname
          } catch {
            return ''
          }
        }
        return parsed.hostname
      } catch {
        return ''
      }
    })()
    const savePath = this.uniqueDownloadPath(this.sanitizeDownloadName(item.getFilename()))
    try {
      item.setSavePath(savePath)
    } catch {
      return
    }
    const id = randomUUID()
    const entry: BrowserDownloadEntry = {
      id,
      // The display name is the file actually being written (with any ` (n)`
      // collision suffix), never the pre-uniquification name.
      filename: basename(savePath),
      url,
      host,
      state: 'progressing',
      receivedBytes: 0,
      totalBytes: 0,
      savePath,
      startedAt: new Date().toISOString()
    }
    this.downloads.set(id, entry)
    while (this.downloads.size > MAX_DOWNLOAD_ENTRIES) {
      // Evict the oldest finished entry. Evicting a progressing download
      // would orphan it from the list while its bytes are still landing.
      const victim = [...this.downloads.entries()].find(
        ([candidateId, candidate]) => candidateId !== id && candidate.state !== 'progressing'
      )?.[0]
      if (!victim) break
      this.downloads.delete(victim)
    }
    const readBytes = (): void => {
      try {
        entry.receivedBytes = item.getReceivedBytes()
      } catch {
        // The item is gone; keep the last known counts.
      }
      try {
        entry.totalBytes = item.getTotalBytes()
      } catch {
        // Same as above.
      }
    }
    item.on('updated', (_event, state) => {
      readBytes()
      // An interruption can resume; a later progressing update un-fails it.
      entry.state = state === 'interrupted' ? 'failed' : 'progressing'
    })
    item.once('done', (_event, state) => {
      readBytes()
      entry.state = state === 'completed' ? 'completed' : state === 'cancelled' ? 'cancelled' : 'failed'
    })
    void webContents
  }

  listDownloads(): BrowserDownloadEntry[] {
    // Newest first, matching the history list's ordering.
    return [...this.downloads.values()].reverse().map((entry) => ({ ...entry }))
  }

  revealDownload(id: string): boolean {
    const entry = this.downloads.get(id)
    if (!entry || entry.state === 'progressing') return false
    if (!existsSync(entry.savePath)) return false
    try {
      shell.showItemInFolder(entry.savePath)
      return true
    } catch {
      return false
    }
  }

  /** Run page work in call order, so a parallel batch cannot read a page mid-flight. */
  private enqueue<T>(entry: BrowserEntry, run: () => Promise<T>): Promise<T> {
    const next = entry.queue.then(run, run)
    entry.queue = next.catch(() => undefined)
    return next
  }

  private pageIsLive(entry: BrowserEntry): boolean {
    if (entry.win.isDestroyed()) return false
    const wc = entry.win.webContents
    const url = wc.getURL()
    return Boolean(url && url !== 'about:blank' && !url.startsWith('chrome-error://') && !wc.isLoading())
  }

  /**
   * Wait for the navigation the batch is about to need. A read queued behind
   * `browser_open` used to execute against about:blank and report a missing
   * element for a page that had simply not arrived yet.
   */
  private async waitForLivePage(entry: BrowserEntry, timeoutMs = 20000): Promise<void> {
    const started = Date.now()
    while (Date.now() - started < timeoutMs) {
      if (entry.win.isDestroyed()) throw new Error('The task browser was closed. Call browser_open to start it again.')
      if (this.pageIsLive(entry)) return
      await sleep(120)
    }
    const url = entry.win.isDestroyed() ? '' : entry.win.webContents.getURL()
    if (url && url !== 'about:blank') {
      throw new Error(`The task browser is still loading ${url}. Wait with browser_wait, then try again.`)
    }
    throw new Error('The task browser has no page open. Call browser_open with a URL first.')
  }

  /**
   * Give asynchronous pages a moment to render what the model is asking for.
   * Returns 'invalid' when the selector itself is not CSS.
   */
  private async waitForSelector(
    entry: BrowserEntry,
    selector: string,
    timeoutMs: number
  ): Promise<boolean | 'invalid'> {
    return (await entry.win.webContents.executeJavaScript(
      `new Promise((resolve) => {
        const started = Date.now();
        const tick = () => {
          let el = null;
          try { el = document.querySelector(${jsString(selector)}); } catch { return resolve('invalid'); }
          if (el) return resolve(true);
          if (Date.now() - started > ${timeoutMs}) return resolve(false);
          setTimeout(tick, 120);
        };
        tick();
      })`,
      true
    )) as boolean | 'invalid'
  }

  private async requireSelector(entry: BrowserEntry, selector: string, timeoutMs: number): Promise<void> {
    const found = await this.waitForSelector(entry, selector, timeoutMs)
    if (found === 'invalid') throw new Error(`"${selector}" is not a valid CSS selector.`)
    if (found) return
    const url = entry.win.isDestroyed() ? '' : entry.win.webContents.getURL()
    const title = entry.win.isDestroyed() ? '' : entry.win.webContents.getTitle()
    const where = url ? ` on ${url}${title ? ` ("${title}")` : ''}` : ''
    throw new Error(
      `No element matches "${selector}"${where} after ${Math.round(timeoutMs / 1000)}s. The page is loaded; try another selector, wait with browser_wait, or read the whole page with browser_extract and no selector.`
    )
  }

  private async waitForLoad(win: BrowserHost, timeoutMs = 30000): Promise<void> {
    if (!win.webContents.isLoading() && win.webContents.getURL()) return
    let finished = false
    const done = (): void => {
      finished = true
    }
    win.webContents.on('did-finish-load', done)
    win.webContents.on('did-fail-load', done)
    try {
      const deadline = Date.now() + timeoutMs
      while (!finished && Date.now() < deadline) {
        await sleep(15)
      }
    } finally {
      // Remove the listeners even on timeout, or they accumulate on the
      // contents across every timed-out wait.
      try {
        win.webContents.removeListener('did-finish-load', done)
        win.webContents.removeListener('did-fail-load', done)
      } catch {
        // The contents are gone; the listeners went with them.
      }
    }
  }

  private async clearLegacySharedProfile(): Promise<void> {
    if (!this.legacyClear) {
      this.legacyClear = (async () => {
        const legacy = session.fromPartition('persist:knight-browser')
        await Promise.all([
          legacy.clearStorageData().catch(() => undefined),
          legacy.clearCache().catch(() => undefined)
        ])
      })().catch(() => undefined)
    }
    await this.legacyClear
  }

  /**
   * Erases a scope's profile. Both partition spellings are cleared: the one the
   * channel layer uses now, and the scope-only hash that held sessions before the
   * channels existed. Leaving the old one behind would keep real logins on disk
   * under a name nothing is guarding any more.
   */
  private async clearScope(scope: string): Promise<void> {
    const partitions = [
      this.partition(scope, 'search'),
      this.partition(scope, 'credentials'),
      `persist:selfimpulse-browser-${createHash('sha256').update(scope).digest('hex').slice(0, 32)}`
    ]
    for (const partition of partitions) {
      const browserSession = session.fromPartition(partition)
      await Promise.all([
        browserSession.clearStorageData().catch(() => undefined),
        browserSession.clearCache().catch(() => undefined),
        browserSession.clearAuthCache().catch(() => undefined)
      ])
    }
  }

  /**
   * Re-check the URL the window actually ended up on, after Chromium has
   * followed any redirects. `webRequest` already refuses every request to a
   * non-public host; this is the final content boundary if a Chromium path
   * bypasses that listener.
   */
  private async assertLoadedUrlIsPublic(entry: BrowserEntry): Promise<void> {
    if (entry.win.isDestroyed()) return
    const finalUrl = entry.win.webContents.getURL()
    if (!finalUrl || finalUrl === 'about:blank' || finalUrl.startsWith('chrome-error://')) return
    try {
      await assertPublicHttpTarget(finalUrl)
    } catch (error) {
      entry.lastAction = `Blocked: ${error instanceof Error ? error.message : String(error)}`
      await entry.win.loadURL('about:blank')
      throw error
    }
  }

  async open(scope: string, url: string, taskText?: string): Promise<BrowserState> {
    await this.clearLegacySharedProfile()
    const trimmedUrl = url.trim()
    if (!/^https?:\/\//i.test(trimmedUrl)) {
      throw new Error('Blocked: only http:// and https:// URLs are allowed')
    }
    // The egress guard runs here, at the service boundary, not in the tool, so
    // `browser_open`, popups, the panel and any future caller are covered by
    // construction. Throws `EgressBlockedError`; tools turn it into a tool error.
    const target = await assertPublicHttpTarget(trimmedUrl)
    // The channel is decided before the window exists, because the window's
    // profile *is* the channel: account hosts and account-shaped tasks land on the
    // credentials browser, everything else stays in the anonymous search profile.
    await assignChannel({ scope, url: target.url, taskText }).catch(() => null)
    const entry = this.ensureWindow(scope)
    return this.enqueue(entry, async () => {
      entry.lastAction = `Navigated to ${target.url}`
      await entry.win.loadURL(target.url)
      await this.waitForLoad(entry.win)
      await this.assertLoadedUrlIsPublic(entry)
      return this.state(scope)
    })
  }

  async back(scope: string): Promise<BrowserState> {
    const entry = this.ensureWindow(scope)
    return this.enqueue(entry, async () => {
      if (entry.win.webContents.canGoBack()) {
        entry.win.webContents.goBack()
        await this.waitForLoad(entry.win, 15000)
        entry.lastAction = 'Went back'
        await this.assertLoadedUrlIsPublic(entry)
      }
      return this.state(scope)
    })
  }

  async forward(scope: string): Promise<BrowserState> {
    const entry = this.ensureWindow(scope)
    return this.enqueue(entry, async () => {
      if (entry.win.webContents.canGoForward()) {
        entry.win.webContents.goForward()
        await this.waitForLoad(entry.win, 15000)
        entry.lastAction = 'Went forward'
        await this.assertLoadedUrlIsPublic(entry)
      }
      return this.state(scope)
    })
  }

  async reload(scope: string): Promise<BrowserState> {
    const entry = this.ensureWindow(scope)
    return this.enqueue(entry, async () => {
      if (!entry.win.webContents.getURL()) return this.state(scope)
      entry.win.webContents.reload()
      await this.waitForLoad(entry.win, 20000)
      entry.lastAction = 'Reloaded page'
      await this.assertLoadedUrlIsPublic(entry)
      return this.state(scope)
    })
  }

  async click(scope: string, selector: string): Promise<BrowserState> {
    const entry = this.ensureWindow(scope)
    return this.enqueue(entry, async () => {
      await this.waitForLivePage(entry)
      await this.requireSelector(entry, selector, 6000)
      const result = (await entry.win.webContents.executeJavaScript(
        `(() => {
        const el = document.querySelector(${jsString(selector)});
        if (!el) return { ok: false, error: 'Element not found' };
        el.scrollIntoView({ block: 'center' });
        el.click();
        return { ok: true };
      })()`,
        true
      )) as { ok: boolean; error?: string }
      if (!result.ok) throw new Error(result.error ?? 'Click failed')
      entry.lastAction = `Clicked ${selector}`
      await sleep(250)
      return this.state(scope)
    })
  }

  async type(
    scope: string,
    selector: string,
    text: string,
    submit = false
  ): Promise<BrowserState> {
    const entry = this.ensureWindow(scope)
    return this.enqueue(entry, async () => {
      await this.waitForLivePage(entry)
      await this.requireSelector(entry, selector, 6000)
      const result = (await entry.win.webContents.executeJavaScript(
        `(() => {
        const el = document.querySelector(${jsString(selector)});
        if (!el) return { ok: false, error: 'Element not found' };
        el.scrollIntoView({ block: 'center' });
        if (el.focus) el.focus();
        const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
        if (setter) setter.call(el, ${jsString(text)});
        else if (el.isContentEditable) el.innerText = ${jsString(text)};
        else el.value = ${jsString(text)};
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
        if (${submit ? 'true' : 'false'}) {
          const form = el.form;
          if (form && form.requestSubmit) form.requestSubmit();
          else el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true }));
        }
        return { ok: true };
      })()`,
        true
      )) as { ok: boolean; error?: string }
      if (!result.ok) throw new Error(result.error ?? 'Typing failed')
      entry.lastAction = `Typed into ${selector}`
      await sleep(250)
      return this.state(scope)
    })
  }

  async select(scope: string, selector: string, value: string): Promise<BrowserState> {
    const entry = this.ensureWindow(scope)
    return this.enqueue(entry, async () => {
      await this.waitForLivePage(entry)
      await this.requireSelector(entry, selector, 6000)
      const result = (await entry.win.webContents.executeJavaScript(
        `(() => {
        const el = document.querySelector(${jsString(selector)});
        if (!el) return { ok: false, error: 'Element not found' };
        el.value = ${jsString(value)};
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
        return { ok: true };
      })()`,
        true
      )) as { ok: boolean; error?: string }
      if (!result.ok) throw new Error(result.error ?? 'Select failed')
      entry.lastAction = `Selected ${value} in ${selector}`
      await sleep(200)
      return this.state(scope)
    })
  }

  async press(scope: string, key: string): Promise<BrowserState> {
    const entry = this.ensureWindow(scope)
    return this.enqueue(entry, async () => {
      await this.waitForLivePage(entry)
      entry.win.webContents.sendInputEvent({ type: 'keyDown', keyCode: key })
      if (key.length === 1) {
        entry.win.webContents.sendInputEvent({ type: 'char', keyCode: key })
      } else {
        entry.win.webContents.sendInputEvent({ type: 'keyUp', keyCode: key })
      }
      entry.lastAction = `Pressed ${key}`
      await sleep(200)
      return this.state(scope)
    })
  }

  async scroll(scope: string, direction: 'up' | 'down' = 'down', amount = 700): Promise<BrowserState> {
    const entry = this.ensureWindow(scope)
    return this.enqueue(entry, async () => {
      await this.waitForLivePage(entry)
      await entry.win.webContents.executeJavaScript(
        `window.scrollBy({ top: ${direction === 'down' ? amount : -amount}, behavior: 'smooth' }); true`,
        true
      )
      entry.lastAction = `Scrolled ${direction}`
      await sleep(350)
      return this.state(scope)
    })
  }

  async extract(
    scope: string,
    selector?: string
  ): Promise<{ text: string; state: BrowserState; matched?: boolean }> {
    const entry = this.ensureWindow(scope)
    return this.enqueue(entry, async () => {
      // Reading is guarded too, because a page can arrive here without going
      // through `open()`: a link click the synchronous navigation pass could not
      // decide (a name that needs resolution) still loads. Refusing to hand back
      // text from a private host closes that path.
      await this.assertLoadedUrlIsPublic(entry)
      await this.waitForLivePage(entry)
      const read = async (expression: string): Promise<{ text?: string; title?: string; url?: string; error?: string }> =>
        (await entry.win.webContents.executeJavaScript(expression, true)) as {
          text?: string
          title?: string
          url?: string
          error?: string
        }
      const bodyRead = `(() => ({
        url: location.href,
        title: document.title,
        text: ((document.body && (document.body.innerText || document.body.textContent)) || '').trim().slice(0, 30000)
      }))()`
      let matched = true
      if (selector) {
        const found = await this.waitForSelector(entry, selector, 6000)
        if (found === 'invalid') throw new Error(`"${selector}" is not a valid CSS selector.`)
        // A guessed selector that matches nothing is not a failed read: the page
        // itself is still the answer, and the caller needs to see it. Actions
        // (click/type/select) stay strict — a click that did not happen must fail.
        matched = found === true
      }
      const result = matched && selector ? await read(`(() => {
        const el = document.querySelector(${jsString(selector as string)});
        if (!el) return { error: 'Element not found' };
        return {
          url: location.href,
          title: document.title,
          text: (el.innerText || el.textContent || '').trim().slice(0, 30000)
        };
      })()`) : await read(bodyRead)
      if (result.error) {
        const fallback = await read(bodyRead)
        entry.lastAction = selector ? `Read page (no match for ${selector})` : 'Read page'
        return { text: fallback.text || '(no readable text)', state: await this.state(scope), matched: false }
      }
      entry.lastAction = selector && matched ? `Read ${selector}` : 'Read page'
      return {
        text: result.text || '(no readable text)',
        state: await this.state(scope),
        matched
      }
    })
  }

  async wait(scope: string, selector?: string, timeoutMs = 10000): Promise<BrowserState> {
    const entry = this.ensureWindow(scope)
    return this.enqueue(entry, async () => {
      await this.waitForLivePage(entry)
      if (selector) {
        await this.waitForSelector(entry, selector, timeoutMs)
        entry.lastAction = `Waited for ${selector}`
      } else {
        await sleep(timeoutMs)
        entry.lastAction = `Waited ${timeoutMs}ms`
      }
      return this.state(scope)
    })
  }

  async evaluate<T>(scope: string, script: string): Promise<T> {
    const entry = this.ensureWindow(scope)
    return this.enqueue(entry, async () => {
      await this.waitForLivePage(entry)
      return (await entry.win.webContents.executeJavaScript(script, true)) as T
    })
  }

  async screenshot(
    scope: string,
    workspace: string
  ): Promise<BrowserState & { screenshotPath: string }> {
    const entry = this.ensureWindow(scope)
    return this.enqueue(entry, async () => {
      /* A window that was never navigated paints nothing, and capturePage then
       * hands back an empty image. Writing it would let a model describe a page
       * that does not exist, so fail with the actual next step instead. */
      if (!entry.win.webContents.getURL()) {
        throw new Error('The task browser has no page open. Call browser_open with a URL first, then screenshot it.')
      }
      await this.waitForLoad(entry.win)
      const image = await entry.win.webContents.capturePage()
      if (image.isEmpty()) {
        throw new Error('The browser page painted nothing — it may still be loading. Try the screenshot again.')
      }
      const dir = join(workspace, 'browser')
      await fs.mkdir(dir, { recursive: true })
      const file = join(dir, `screenshot-${Date.now()}.png`)
      await fs.writeFile(file, image.toPNG())
      entry.screenshotRelPath = relative(workspace, file)
      return { ...(await this.state(scope)), screenshotPath: file }
    })
  }

  async state(scope: string): Promise<BrowserState> {
    const entry = this.ensureWindow(scope)
    let url = ''
    let title = ''
    if (!entry.win.isDestroyed()) {
      url = entry.win.webContents.getURL()
      title = entry.win.webContents.getTitle()
    }
    return {
      open: !entry.win.isDestroyed(),
      url,
      title,
      screenshotRelPath: entry.screenshotRelPath,
      lastAction: entry.lastAction,
      updatedAt: new Date().toISOString(),
      scope
    }
  }

  /** Read the current page without opening a window the person never asked for. */
  async peek(
    scope: string,
    workspace: string,
    options: { capture?: boolean } = {}
  ): Promise<(BrowserState & { screenshotPath?: string }) | null> {
    const entry = this.entries.get(scope)
    if (!entry || entry.win.isDestroyed()) return null
    const url = entry.win.webContents.getURL()
    // A window the engine opened without going through `open()` — a restored
    // session, a link click — still owes the pane a channel record. Backfilled once
    // from the address it is actually showing, then never again.
    if (!recordExistsOnDisk(scope)) {
      await assignChannel({ scope, url }).catch(() => null)
    }
    /* The embedded page is already on screen, and a metadata poll does not need
       a still at all; capturing one every second would write a file nobody
       looks at. Only callers that asked for it get a capture. */
    const due =
      options.capture !== false &&
      !entry.win.embedded &&
      (Date.now() - (entry.liveShotAt ?? 0) > 900 || entry.liveShotUrl !== url)
    if (due) {
      const image = await entry.win.webContents.capturePage()
      if (!image.isEmpty()) {
        const dir = join(workspace, 'browser')
        await fs.mkdir(dir, { recursive: true })
        const file = join(dir, 'live.png')
        await fs.writeFile(file, image.toPNG())
        entry.screenshotRelPath = relative(workspace, file)
      }
      entry.liveShotAt = Date.now()
      entry.liveShotUrl = url
    }
    return {
      open: true,
      url,
      title: entry.win.webContents.getTitle(),
      loading: entry.win.webContents.isLoading(),
      canGoBack: entry.win.webContents.canGoBack(),
      canGoForward: entry.win.webContents.canGoForward(),
      embedded: entry.win.embedded,
      screenshotRelPath: entry.screenshotRelPath,
      screenshotPath: entry.screenshotRelPath ? join(workspace, entry.screenshotRelPath) : undefined,
      lastAction: entry.lastAction,
      updatedAt: new Date().toISOString(),
      scope
    }
  }

  show(scope: string): void {
    const entry = this.ensureWindow(scope)
    if (entry.win.isMinimized()) entry.win.restore()
    entry.win.show()
    entry.win.focus()
  }

  dispose(scope: string): void {
    const tabState = this.tabScopes.get(scope)
    if (tabState) {
      for (const tabId of [...tabState.meta.keys()]) {
        const tabEntry = this.tabEntries.get(this.tabKey(scope, tabId))
        this.tabEntries.delete(this.tabKey(scope, tabId))
        if (tabEntry && !tabEntry.win.isDestroyed()) tabEntry.win.destroy()
      }
      this.tabScopes.delete(scope)
    }
    const entry = this.entries.get(scope)
    if (!entry) {
      if (tabState) forgetScope(scope)
      return
    }
    this.entries.delete(scope)
    if (!entry.win.isDestroyed()) entry.win.destroy()
    forgetScope(scope)
  }

  /** Close and erase every browser profile belonging to a task. */
  async disposeTask(taskId: string): Promise<void> {
    this.loadRegistry()
    const scopes = new Set<string>([taskId, ...(this.knownScopes.get(taskId) ?? [])])
    for (const scope of this.entries.keys()) {
      if (taskIdForBrowserScope(scope) === taskId) scopes.add(scope)
    }
    for (const scope of this.tabScopes.keys()) {
      if (taskIdForBrowserScope(scope) === taskId) scopes.add(scope)
    }
    for (const scope of scopes) {
      const tabState = this.tabScopes.get(scope)
      if (tabState) {
        for (const tabId of [...tabState.meta.keys()]) {
          const tabEntry = this.tabEntries.get(this.tabKey(scope, tabId))
          this.tabEntries.delete(this.tabKey(scope, tabId))
          if (tabEntry && !tabEntry.win.isDestroyed()) tabEntry.win.destroy()
        }
        this.tabScopes.delete(scope)
      }
      const entry = this.entries.get(scope)
      if (entry && !entry.win.isDestroyed()) entry.win.destroy()
      this.entries.delete(scope)
      await this.clearScope(scope)
    }
    this.knownScopes.delete(taskId)
    this.saveRegistry()
    forgetTask(taskId)
  }

  disposeAll(): void {
    for (const entry of [...this.tabEntries.values()]) {
      if (!entry.win.isDestroyed()) entry.win.destroy()
    }
    this.tabEntries.clear()
    this.tabScopes.clear()
    for (const entry of this.entries.values()) {
      if (!entry.win.isDestroyed()) entry.win.destroy()
    }
    this.entries.clear()
  }

  getBrowserDataDir(): string {
    return getPaths().root
  }
}

export const browserService = new BrowserService()
