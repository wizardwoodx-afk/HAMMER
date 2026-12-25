/**
 * Multi-tab support for the in-app browser: one WebContentsView per tab under
 * a shared scope, with metadata tracked from webContents events. These tests
 * pin tab creation order and activation, bounds detachment for inactive tabs,
 * close fallback, the per-scope cap, and event-driven metadata updates.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'

const h = vi.hoisted(() => {
  interface FakeSession {
    partition: string
    handlers: Map<string, Array<(...args: unknown[]) => void>>
    setUserAgent: () => undefined
    setPermissionRequestHandler: () => undefined
    setPermissionCheckHandler: () => undefined
    on: (event: string, handler: (...args: unknown[]) => void) => undefined
    webRequest: { onBeforeRequest: () => undefined }
    clearStorageData: () => Promise<undefined>
    clearCache: () => Promise<undefined>
    clearAuthCache: () => Promise<undefined>
  }
  type Listener = (...args: unknown[]) => void
  interface ListenerEntry {
    listener: Listener
    once: boolean
  }

  const sessions = new Map<string, FakeSession>()
  const views: FakeView[] = []
  const windows: FakeWindow[] = []
  const revealed: string[] = []
  const channel = { value: 'search' as 'search' | 'credentials' }

  function fakeSession(partition: string): FakeSession {
    const existing = sessions.get(partition)
    if (existing) return existing
    const created: FakeSession = {
      partition,
      handlers: new Map(),
      setUserAgent: () => undefined,
      setPermissionRequestHandler: () => undefined,
      setPermissionCheckHandler: () => undefined,
      on: (event, handler) => {
        const entries = created.handlers.get(event) ?? []
        entries.push(handler)
        created.handlers.set(event, entries)
        return undefined
      },
      webRequest: { onBeforeRequest: () => undefined },
      clearStorageData: async () => undefined,
      clearCache: async () => undefined,
      clearAuthCache: async () => undefined
    }
    sessions.set(partition, created)
    return created
  }

  class FakeWebContents {
    readonly session: FakeSession
    private readonly listeners = new Map<string, ListenerEntry[]>()
    url = ''
    titleValue = ''
    destroyed = false
    loadingFlag = false
    historyBack = false
    historyForward = false
    goBackCalls = 0
    goForwardCalls = 0
    reloadCalls = 0
    stopCalls = 0
    loadError: Error | null = null
    hangLoad = false
    hangReject: ((error: Error) => void) | null = null
    windowOpenHandler: ((details: { url: string }) => unknown) | null = null
    readonly findCalls: Array<{ text: string; forward: boolean; findNext: boolean }> = []
    readonly stopFindCalls: string[] = []
    readonly zoomCalls: number[] = []
    readonly loadCalls: string[] = []
    readonly navigationHistory: {
      canGoBack: () => boolean
      canGoForward: () => boolean
      goBack: () => void
      goForward: () => void
    }
    constructor(session: FakeSession) {
      this.session = session
      this.navigationHistory = {
        canGoBack: () => this.historyBack,
        canGoForward: () => this.historyForward,
        goBack: () => {
          this.goBackCalls += 1
        },
        goForward: () => {
          this.goForwardCalls += 1
        }
      }
    }
    on(event: string, listener: Listener): this {
      const entries = this.listeners.get(event) ?? []
      entries.push({ listener, once: false })
      this.listeners.set(event, entries)
      return this
    }
    once(event: string, listener: Listener): this {
      const entries = this.listeners.get(event) ?? []
      entries.push({ listener, once: true })
      this.listeners.set(event, entries)
      return this
    }
    removeListener(event: string, listener: Listener): this {
      const entries = this.listeners.get(event)
      if (entries) this.listeners.set(event, entries.filter((entry) => entry.listener !== listener))
      return this
    }
    emit(event: string, ...args: unknown[]): boolean {
      const entries = [...(this.listeners.get(event) ?? [])]
      for (const entry of entries) {
        if (entry.once) this.removeListener(event, entry.listener)
        entry.listener(...args)
      }
      return entries.length > 0
    }
    clearListeners(): void {
      this.listeners.clear()
    }
    async loadURL(url: string): Promise<void> {
      this.loadCalls.push(url)
      this.url = url
      this.loadingFlag = false
      if (this.hangLoad) {
        return new Promise<void>((_resolve, reject) => {
          this.hangReject = reject
        })
      }
      if (this.loadError) {
        const error = this.loadError
        this.loadError = null
        this.url = 'chrome-error://chromewebdata'
        throw error
      }
    }
    getURL(): string {
      return this.url
    }
    getTitle(): string {
      return this.titleValue
    }
    isLoading(): boolean {
      return this.loadingFlag
    }
    isDestroyed(): boolean {
      return this.destroyed
    }
    executeJavaScript(): Promise<undefined> {
      return Promise.resolve(undefined)
    }
    setWindowOpenHandler(handler: (details: { url: string }) => unknown): undefined {
      this.windowOpenHandler = handler
      return undefined
    }
    findInPage(text: string, options?: { forward?: boolean; findNext?: boolean }): number {
      this.findCalls.push({
        text,
        forward: options?.forward ?? true,
        findNext: options?.findNext ?? false
      })
      return 1
    }
    stopFindInPage(action: string): undefined {
      this.stopFindCalls.push(action)
      return undefined
    }
    stop(): void {
      this.stopCalls += 1
      if (this.hangReject) {
        const reject = this.hangReject
        this.hangReject = null
        this.hangLoad = false
        reject(new Error('ERR_ABORTED'))
      }
    }
    setZoomLevel(level: number): undefined {
      this.zoomCalls.push(level)
      return undefined
    }
    sendInputEvent(): undefined {
      return undefined
    }
    reload(): void {
      this.reloadCalls += 1
    }
    goBack(): void {
      this.goBackCalls += 1
    }
    goForward(): void {
      this.goForwardCalls += 1
    }
    canGoBack(): boolean {
      return this.historyBack
    }
    canGoForward(): boolean {
      return this.historyForward
    }
    close(): void {
      this.destroyed = true
      this.emit('destroyed', {})
    }
    destroy(): void {
      this.close()
    }
    capturePage(): Promise<{ isEmpty: () => boolean; toPNG: () => Buffer }> {
      return Promise.resolve({ isEmpty: () => true, toPNG: () => Buffer.alloc(0) })
    }
    printToPDFCalls = 0
    async printToPDF(): Promise<Buffer> {
      this.printToPDFCalls += 1
      return Buffer.from('%PDF-fake-bytes')
    }
  }

  class FakeView {
    readonly webContents: FakeWebContents
    bounds: { x: number; y: number; width: number; height: number } | null = null
    attached = false
    constructor(options: { webPreferences?: { partition?: string } }) {
      this.webContents = new FakeWebContents(fakeSession(options.webPreferences?.partition ?? 'embedded'))
      views.push(this)
    }
    setBackgroundColor(): void {}
    setBounds(bounds: { x: number; y: number; width: number; height: number }): void {
      this.bounds = { ...bounds }
    }
  }

  class FakeContentView {
    children: FakeView[] = []
    addChildView(view: FakeView): void {
      if (!this.children.includes(view)) this.children.push(view)
      view.attached = true
    }
    removeChildView(view: FakeView): void {
      this.children = this.children.filter((child) => child !== view)
      view.attached = false
    }
  }

  class FakeMainWindow {
    readonly contentView = new FakeContentView()
    readonly webContents = new FakeWebContents(fakeSession('main-window'))
    isDestroyed(): boolean {
      return false
    }
    isMinimized(): boolean {
      return false
    }
    focus(): void {}
  }

  const mainWindow = new FakeMainWindow()

  class FakeWindow {
    destroyed = false
    readonly webContents: FakeWebContents
    constructor(options: { webPreferences: { partition: string } }) {
      this.webContents = new FakeWebContents(fakeSession(options.webPreferences.partition))
      windows.push(this)
    }
    isDestroyed(): boolean {
      return this.destroyed
    }
    destroy(): void {
      this.destroyed = true
      this.webContents.destroyed = true
    }
    isMinimized(): boolean {
      return false
    }
    restore(): void {}
    show(): void {}
    focus(): void {}
    on(): void {}
    async loadURL(url: string): Promise<void> {
      await this.webContents.loadURL(url)
    }
  }

  return { sessions, views, windows, revealed, channel, fakeSession, FakeView, FakeWindow, mainWindow }
})

vi.mock('electron', () => ({
  BrowserWindow: h.FakeWindow,
  WebContentsView: h.FakeView,
  session: {
    fromPartition: (partition: string) => h.fakeSession(partition),
    fromPath: (path: string) => h.fakeSession(path)
  },
  shell: {
    showItemInFolder: (path: string) => {
      h.revealed.push(path)
    }
  }
}))

vi.mock('../paths', () => ({
  getPaths: () => {
    const root = join(tmpdir(), 'si-browser-tabs-test')
    return { root, downloads: join(root, 'downloads'), browserHistoryFile: join(root, 'browser-history.json') }
  }
}))

vi.mock('../window', () => ({
  getMainWindow: () => h.mainWindow
}))

vi.mock('../egressGuard', () => ({
  assertPublicHttpTarget: async (url: string) => ({ url, address: '8.8.8.8' }),
  syncBlockedHostReason: (url: string) =>
    url.includes('127.0.0.1') || url.includes('localhost') ? 'loopback host is blocked' : null
}))

vi.mock('./browserChannels', () => ({
  assignChannel: async () => undefined,
  forgetScope: () => undefined,
  forgetTask: () => undefined,
  recordExistsOnDisk: () => false,
  recordFor: () => ({ channel: h.channel.value })
}))

vi.mock('./stealthBrowser/stealthEngine', () => ({
  stealthEngine: { getStealthInjectionScript: () => '' }
}))

import { browserService } from './browser'

let scopeSequence = 0
function nextScope(): string {
  scopeSequence += 1
  return `task-tabs-${scopeSequence}`
}

interface FakeDownloadItem {
  savePath: string
  receivedBytes: number
  totalBytes: number
  getURL: () => string
  getFilename: () => string
  getReceivedBytes: () => number
  getTotalBytes: () => number
  setSavePath: (path: string) => void
  on: (event: string, handler: (...args: unknown[]) => void) => void
  once: (event: string, handler: (...args: unknown[]) => void) => void
  emitUpdated: (state: string, received?: number, total?: number) => void
  emitDone: (state: string) => void
}

function fakeDownloadItem(filename: string, url: string): FakeDownloadItem {
  const updatedHandlers: Array<(...args: unknown[]) => void> = []
  const doneHandlers: Array<(...args: unknown[]) => void> = []
  const item: FakeDownloadItem = {
    savePath: '',
    receivedBytes: 0,
    totalBytes: 0,
    getURL: () => url,
    getFilename: () => filename,
    getReceivedBytes: () => item.receivedBytes,
    getTotalBytes: () => item.totalBytes,
    setSavePath: (path) => {
      item.savePath = path
    },
    on: (_event, handler) => {
      updatedHandlers.push(handler)
    },
    once: (_event, handler) => {
      doneHandlers.push(handler)
    },
    emitUpdated: (state, received = item.receivedBytes, total = item.totalBytes) => {
      item.receivedBytes = received
      item.totalBytes = total
      for (const handler of updatedHandlers) handler({}, state)
    },
    emitDone: (state) => {
      for (const handler of doneHandlers.splice(0)) handler({}, state)
    }
  }
  return item
}

const downloadsDir = join(tmpdir(), 'si-browser-tabs-test', 'downloads')

/** Fire the most recently registered session will-download handler. */
function triggerDownload(item: FakeDownloadItem): void {
  const handlers = [...h.sessions.values()].flatMap(
    (session) => session.handlers.get('will-download') ?? []
  )
  const handler = handlers[handlers.length - 1]
  if (!handler) throw new Error('no will-download handler registered')
  handler({}, item, h.mainWindow.webContents)
}

async function flushAttach(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0))
  await new Promise((resolve) => setTimeout(resolve, 0))
}

beforeEach(() => {
  h.channel.value = 'search'
  h.views.length = 0
  h.windows.length = 0
  h.sessions.clear()
  h.mainWindow.contentView.children.length = 0
  h.mainWindow.webContents.clearListeners()
  h.revealed.length = 0
  vi.clearAllMocks()
})

describe('embedded browser tabs', () => {
  it('creates two tabs in order with the newest active; a blank tab loads nothing', async () => {
    const scope = nextScope()
    const first = await browserService.createEmbeddedTab(scope, 'https://one.example')
    expect(first.tabs).toHaveLength(1)
    expect(first.activeTabId).toBe(first.tabs[0].tabId)
    expect(first.tabs[0].url).toBe('https://one.example')
    expect(first.tabs[0].isActive).toBe(true)

    const second = await browserService.createEmbeddedTab(scope)
    expect(second.tabs).toHaveLength(2)
    expect(second.tabs.map((tab) => tab.tabId)).toEqual([first.tabs[0].tabId, second.tabs[1].tabId])
    expect(second.activeTabId).toBe(second.tabs[1].tabId)
    expect(second.tabs[0].isActive).toBe(false)
    expect(second.tabs[1].isActive).toBe(true)
    expect(second.tabs[1].title).toBe('New tab')
    expect(second.tabs[1].url).toBe('')
    expect(second.tabs[1].faviconUrl).toBeNull()
    expect(second.tabs[1].loading).toBe(false)
    expect(second.tabs[1].canGoBack).toBe(false)
    expect(second.tabs[1].canGoForward).toBe(false)
    expect(h.views[1].webContents.loadCalls).toEqual([])

    expect(browserService.listEmbeddedTabs(scope)).toEqual(second)
  })

  it('navigate updates the tab meta and in-page navigation events follow', async () => {
    const scope = nextScope()
    const created = await browserService.createEmbeddedTab(scope)
    const tabId = created.tabs[0].tabId

    const navigated = await browserService.navigateEmbeddedTab(scope, tabId, 'https://two.example/path')
    expect(navigated.tabs[0].url).toBe('https://two.example/path')
    expect(navigated.tabs[0].loading).toBe(false)
    expect(h.views[0].webContents.loadCalls).toEqual(['https://two.example/path'])

    h.views[0].webContents.emit('did-navigate-in-page', {}, 'https://two.example/other')
    expect(browserService.listEmbeddedTabs(scope).tabs[0].url).toBe('https://two.example/other')
  })

  it('activate switches the active tab and forces inactive bounds to detach', async () => {
    const scope = nextScope()
    const bounds = { x: 10, y: 20, width: 800, height: 600 }
    const first = await browserService.createEmbeddedTab(scope, 'https://one.example')
    const tab1 = first.tabs[0].tabId

    browserService.setEmbeddedTabBounds(scope, tab1, bounds)
    await flushAttach()
    expect(h.mainWindow.contentView.children).toContain(h.views[0])
    expect(h.views[0].bounds).toEqual(bounds)

    const second = await browserService.createEmbeddedTab(scope, 'https://two.example')
    const tab2 = second.tabs[1].tabId
    await flushAttach()
    expect(h.views[0].attached).toBe(false)
    expect(h.mainWindow.contentView.children).not.toContain(h.views[0])

    browserService.setEmbeddedTabBounds(scope, tab1, bounds)
    await flushAttach()
    expect(h.views[0].attached).toBe(false)

    const activated = browserService.activateEmbeddedTab(scope, tab1)
    expect(activated.activeTabId).toBe(tab1)
    expect(activated.tabs[0].isActive).toBe(true)
    expect(activated.tabs[1].isActive).toBe(false)
    expect(h.views[1].attached).toBe(false)

    browserService.setEmbeddedTabBounds(scope, tab2, bounds)
    await flushAttach()
    expect(h.views[1].attached).toBe(false)
    expect(h.views[1].bounds).toBeNull()

    browserService.setEmbeddedTabBounds(scope, tab1, bounds)
    await flushAttach()
    expect(h.views[0].attached).toBe(true)
    expect(h.views[0].bounds).toEqual(bounds)
  })

  it('closing the active tab falls back to the previous tab and destroys its view', async () => {
    const scope = nextScope()
    const first = await browserService.createEmbeddedTab(scope, 'https://one.example')
    const tab1 = first.tabs[0].tabId
    const second = await browserService.createEmbeddedTab(scope, 'https://two.example')
    const tab2 = second.tabs[1].tabId

    const closed = await browserService.closeEmbeddedTab(scope, tab2)
    expect(closed.tabs.map((tab) => tab.tabId)).toEqual([tab1])
    expect(closed.activeTabId).toBe(tab1)
    expect(closed.tabs[0].isActive).toBe(true)
    expect(h.views[1].webContents.isDestroyed()).toBe(true)
  })

  it('closing the last tab leaves no active tab', async () => {
    const scope = nextScope()
    const created = await browserService.createEmbeddedTab(scope)
    const closed = await browserService.closeEmbeddedTab(scope, created.tabs[0].tabId)
    expect(closed.tabs).toEqual([])
    expect(closed.activeTabId).toBeNull()
    expect(browserService.listEmbeddedTabs(scope)).toEqual({ tabs: [], activeTabId: null })
  })

  it('caps a scope at 12 tabs', async () => {
    const scope = nextScope()
    let lastTabId = ''
    for (let index = 0; index < 12; index += 1) {
      const created = await browserService.createEmbeddedTab(scope)
      lastTabId = created.tabs[created.tabs.length - 1].tabId
      expect(created.tabs).toHaveLength(index + 1)
    }
    expect(browserService.listEmbeddedTabs(scope).activeTabId).toBe(lastTabId)
    await expect(browserService.createEmbeddedTab(scope)).rejects.toThrow(/12 tabs|maximum 12/i)
    expect(browserService.listEmbeddedTabs(scope).tabs).toHaveLength(12)
  })

  it('throws for an unknown tab and for an invalid scope', async () => {
    const scope = nextScope()
    await browserService.createEmbeddedTab(scope)
    expect(() => browserService.activateEmbeddedTab(scope, 'no-such-tab')).toThrow(/Unknown browser tab/)
    await expect(browserService.navigateEmbeddedTab(scope, 'no-such-tab', 'https://x.example')).rejects.toThrow(
      /Unknown browser tab/
    )
    await expect(browserService.embeddedTabBack(scope, 'no-such-tab')).rejects.toThrow(/Unknown browser tab/)
    await expect(browserService.closeEmbeddedTab(scope, 'no-such-tab')).rejects.toThrow(/Unknown browser tab/)
    expect(() => browserService.listEmbeddedTabs('not a scope!')).toThrow(/Invalid task browser scope/)
    expect(() => browserService.activateEmbeddedTab('not a scope!', 'whatever')).toThrow(
      /Invalid task browser scope/
    )
  })

  it('back, forward and reload delegate to the tab contents', async () => {
    const scope = nextScope()
    const created = await browserService.createEmbeddedTab(scope, 'https://one.example')
    const tabId = created.tabs[0].tabId
    const contents = h.views[0].webContents
    contents.historyBack = true
    contents.historyForward = true

    const listed = browserService.listEmbeddedTabs(scope)
    expect(listed.tabs[0].canGoBack).toBe(true)
    expect(listed.tabs[0].canGoForward).toBe(true)

    await browserService.embeddedTabBack(scope, tabId)
    expect(contents.goBackCalls).toBe(1)
    await browserService.embeddedTabForward(scope, tabId)
    expect(contents.goForwardCalls).toBe(1)
    await browserService.embeddedTabReload(scope, tabId)
    expect(contents.reloadCalls).toBe(1)
  })

  it('title, favicon, navigation and loading events update the tab meta', async () => {
    const scope = nextScope()
    await browserService.createEmbeddedTab(scope, 'https://one.example')
    const contents = h.views[0].webContents

    contents.emit('page-title-updated', {}, 'Example Title')
    contents.emit('page-favicon-updated', {}, [
      'https://cdn.example/favicon.ico',
      'https://cdn.example/other.ico'
    ])
    contents.emit('did-navigate', {}, 'https://one.example/landed')

    let listed = browserService.listEmbeddedTabs(scope)
    expect(listed.tabs[0].title).toBe('Example Title')
    expect(listed.tabs[0].faviconUrl).toBe('https://cdn.example/favicon.ico')
    expect(listed.tabs[0].url).toBe('https://one.example/landed')

    contents.emit('did-start-loading', {})
    expect(browserService.listEmbeddedTabs(scope).tabs[0].loading).toBe(true)
    contents.emit('did-stop-loading', {})
    expect(browserService.listEmbeddedTabs(scope).tabs[0].loading).toBe(false)

    contents.emit('page-favicon-updated', {}, [`https://cdn.example/${'a'.repeat(3000)}`])
    listed = browserService.listEmbeddedTabs(scope)
    expect(listed.tabs[0].faviconUrl).toHaveLength(2048)
  })

  it('blocks a loopback navigation target for a tab', async () => {
    const scope = nextScope()
    const created = await browserService.createEmbeddedTab(scope)
    await expect(
      browserService.navigateEmbeddedTab(scope, created.tabs[0].tabId, 'http://127.0.0.1/admin')
    ).rejects.toThrow(/Blocked/)
  })

  it('strips credentials from tab URLs so they never render or persist', async () => {
    const scope = nextScope()
    const created = await browserService.createEmbeddedTab(scope)
    const tabId = created.tabs[0].tabId
    const contents = h.views[0].webContents

    const navigated = await browserService.navigateEmbeddedTab(
      scope,
      tabId,
      'https://user:secretpass@credstrip.example/path'
    )
    expect(navigated.tabs[0].url).toBe('https://credstrip.example/path')
    expect(navigated.tabs[0].url).not.toContain('secretpass')
    expect(contents.loadCalls).toEqual(['https://credstrip.example/path'])

    contents.emit('did-navigate', {}, 'https://user:secretpass@credstrip.example/landed')
    const listed = browserService.listEmbeddedTabs(scope)
    expect(listed.tabs[0].url).toBe('https://credstrip.example/landed')
    const hist = browserService
      .listBrowserHistory()
      .filter((entry) => entry.url.includes('credstrip.example'))
    expect(hist.map((entry) => entry.url)).toContain('https://credstrip.example/landed')
    expect(hist.every((entry) => !entry.url.includes('secretpass'))).toBe(true)
  })

  it('a failed load returns tab state with the attempted URL instead of throwing', async () => {
    const scope = nextScope()
    const created = await browserService.createEmbeddedTab(scope)
    const tabId = created.tabs[0].tabId
    const contents = h.views[0].webContents
    contents.loadError = new Error('ERR_NAME_NOT_RESOLVED')

    const navigated = await browserService.navigateEmbeddedTab(scope, tabId, 'https://down.example/missing')
    expect(navigated.tabs).toHaveLength(1)
    expect(navigated.tabs[0].url).toBe('https://down.example/missing')
    expect(navigated.tabs[0].url).not.toContain('chrome-error')
    expect(navigated.tabs[0].loading).toBe(false)
  })

  it('creating a tab whose first load fails still returns the tab', async () => {
    const scope = nextScope()
    const pending = browserService.createEmbeddedTab(scope, 'https://downcreate.example/')
    // the load is queued behind a microtask; arm the failure before it runs
    h.views[0].webContents.loadError = new Error('ERR_INTERNET_DISCONNECTED')
    const created = await pending
    expect(created.tabs).toHaveLength(1)
    expect(created.tabs[0].url).toBe('https://downcreate.example/')
    expect(created.tabs[0].loading).toBe(false)
  })

  it('find uses a fresh search for a changed query and advances for an unchanged one', async () => {
    const scope = nextScope()
    const created = await browserService.createEmbeddedTab(scope, 'https://find.example/')
    const tabId = created.tabs[0].tabId
    const contents = h.views[0].webContents

    await browserService.findInEmbeddedTab(scope, tabId, 'cat', true)
    // Fresh searches clear the old selection, then search with findNext —
    // a changed query issued with findNext:false reports no matches on
    // this engine (verified live in the installed app).
    expect(contents.findCalls.at(-1)).toEqual({ text: 'cat', forward: true, findNext: true })
    expect(contents.stopFindCalls).toContain('clearSelection')

    contents.emit('found-in-page', {}, { matches: 3, activeMatchOrdinal: 1 })
    let listed = browserService.listEmbeddedTabs(scope)
    expect(listed.tabs[0].findMatches).toBe(3)
    expect(listed.tabs[0].findActiveOrdinal).toBe(1)

    await browserService.findInEmbeddedTab(scope, tabId, 'cat', true)
    expect(contents.findCalls.at(-1)).toEqual({ text: 'cat', forward: true, findNext: true })
    await browserService.findInEmbeddedTab(scope, tabId, 'cat', false)
    expect(contents.findCalls.at(-1)).toEqual({ text: 'cat', forward: false, findNext: true })
    await browserService.findInEmbeddedTab(scope, tabId, 'cats', true)
    expect(contents.findCalls.at(-1)).toEqual({ text: 'cats', forward: true, findNext: true })

    await browserService.findInEmbeddedTab(scope, tabId, '', true)
    expect(contents.stopFindCalls).toContain('clearSelection')
    listed = browserService.listEmbeddedTabs(scope)
    expect(listed.tabs[0].findMatches).toBe(0)
    expect(listed.tabs[0].findActiveOrdinal).toBe(0)
  })

  it('in-page navigation resets find, records path changes, and ignores fragment-only jumps', async () => {
    const scope = nextScope()
    const created = await browserService.createEmbeddedTab(scope, 'https://spa1.example/home')
    const tabId = created.tabs[0].tabId
    const contents = h.views[0].webContents

    contents.emit('did-navigate', {}, 'https://spa1.example/home')
    await browserService.findInEmbeddedTab(scope, tabId, 'hello', true)
    contents.emit('found-in-page', {}, { matches: 2, activeMatchOrdinal: 1 })
    expect(browserService.listEmbeddedTabs(scope).tabs[0].findMatches).toBe(2)

    contents.emit('did-navigate-in-page', {}, 'https://spa1.example/other')
    let listed = browserService.listEmbeddedTabs(scope)
    expect(listed.tabs[0].url).toBe('https://spa1.example/other')
    expect(listed.tabs[0].findMatches).toBe(0)

    await browserService.findInEmbeddedTab(scope, tabId, 'hello', true)
    contents.emit('found-in-page', {}, { matches: 1, activeMatchOrdinal: 1 })
    contents.emit('did-navigate-in-page', {}, 'https://spa1.example/other#section')
    listed = browserService.listEmbeddedTabs(scope)
    expect(listed.tabs[0].url).toBe('https://spa1.example/other#section')
    expect(listed.tabs[0].findMatches).toBe(0)

    const urls = browserService
      .listBrowserHistory()
      .filter((entry) => entry.url.includes('spa1.example'))
      .map((entry) => entry.url)
    expect(urls).toContain('https://spa1.example/home')
    expect(urls).toContain('https://spa1.example/other')
    expect(urls.some((url) => url.includes('#section'))).toBe(false)
  })

  it('history dedupes by URL and patches the title that arrives after navigation', async () => {
    const scope = nextScope()
    await browserService.createEmbeddedTab(scope, 'https://histdup.example/a')
    const contents = h.views[0].webContents

    contents.emit('did-navigate', {}, 'https://histdup.example/a')
    contents.emit('page-title-updated', {}, 'Alpha')
    contents.emit('did-navigate', {}, 'https://histdup.example/b')
    contents.emit('page-title-updated', {}, 'Beta')
    // a reload / back-step to /a must move the existing row, not stack a copy
    contents.emit('did-navigate', {}, 'https://histdup.example/a')
    contents.emit('page-title-updated', {}, 'Alpha')
    contents.emit('did-navigate', {}, 'https://histdup.example/a')

    const rows = browserService
      .listBrowserHistory()
      .filter((entry) => entry.url.includes('histdup.example'))
    expect(rows.map((entry) => entry.url)).toEqual(['https://histdup.example/a', 'https://histdup.example/b'])
    expect(rows[0].title).toBe('Alpha')
    expect(rows[1].title).toBe('Beta')
  })

  it('back waits for a navigation that starts after goBack returns', async () => {
    const scope = nextScope()
    const created = await browserService.createEmbeddedTab(scope, 'https://one.example')
    const tabId = created.tabs[0].tabId
    const contents = h.views[0].webContents
    contents.historyBack = true
    contents.navigationHistory.goBack = (): void => {
      contents.goBackCalls += 1
      setTimeout(() => {
        contents.loadingFlag = true
        setTimeout(() => {
          contents.loadingFlag = false
          contents.emit('did-finish-load', {})
        }, 30)
      }, 30)
    }

    const started = Date.now()
    await browserService.embeddedTabBack(scope, tabId)
    expect(contents.goBackCalls).toBe(1)
    expect(Date.now() - started).toBeGreaterThanOrEqual(50)
    expect(browserService.listEmbeddedTabs(scope).tabs[0].loading).toBe(false)
  })

  it('stop preempts a hanging navigation instead of queueing behind it', async () => {
    const scope = nextScope()
    const created = await browserService.createEmbeddedTab(scope)
    const tabId = created.tabs[0].tabId
    const contents = h.views[0].webContents
    contents.hangLoad = true

    const navPromise = browserService.navigateEmbeddedTab(scope, tabId, 'https://slow.example/')
    await new Promise((resolve) => setTimeout(resolve, 0))
    const stopPromise = browserService.stopEmbeddedTab(scope, tabId)
    const [navigated, stopped] = await Promise.all([navPromise, stopPromise])

    expect(contents.stopCalls).toBeGreaterThanOrEqual(1)
    expect(navigated.tabs[0].url).toBe('https://slow.example/')
    expect(stopped.tabs[0].loading).toBe(false)
  })

  it('prunes a tab whose contents died without a close', async () => {
    const scope = nextScope()
    const first = await browserService.createEmbeddedTab(scope, 'https://one.example')
    const second = await browserService.createEmbeddedTab(scope, 'https://two.example')
    expect(second.tabs).toHaveLength(2)
    h.views[1].webContents.destroyed = true

    const listed = browserService.listEmbeddedTabs(scope)
    expect(listed.tabs.map((tab) => tab.tabId)).toEqual([first.tabs[0].tabId])
    expect(listed.activeTabId).toBe(first.tabs[0].tabId)
  })

  it('contents dying without an explicit close keeps the persisted strip for restore', async () => {
    const scope = nextScope()
    const created = await browserService.createEmbeddedTab(scope, 'https://crashsave.example/')
    const tabId = created.tabs[0].tabId

    // The contents die on their own (crash / force-quit): pruned from memory,
    // but the persisted strip must survive so the next launch restores it.
    h.views[0].webContents.destroyed = true
    expect(browserService.listEmbeddedTabs(scope).tabs).toEqual([])

    const tabsFile = join(tmpdir(), 'si-browser-tabs-test', 'browser-tabs.json')
    const saved = JSON.parse(readFileSync(tabsFile, 'utf8')) as {
      scopes: Record<string, { tabs: Array<{ url: string }> }>
    }
    expect(saved.scopes[scope].tabs.map((t) => t.url)).toEqual(['https://crashsave.example/'])

    const restored = await browserService.restoreEmbeddedTabs(scope)
    expect(restored.tabs.map((t) => t.url)).toEqual(['https://crashsave.example/'])
    expect(restored.activeTabId).toBe(tabId)
  })

  it('window.open popups are denied when blocked and routed in-page when public', async () => {
    const scope = nextScope()
    await browserService.createEmbeddedTab(scope, 'https://one.example')
    const contents = h.views[0].webContents
    const handler = contents.windowOpenHandler
    if (!handler) throw new Error('window open handler not wired')

    expect(handler({ url: 'http://127.0.0.1/admin' })).toEqual({ action: 'deny' })
    expect(contents.loadCalls).toEqual(['https://one.example'])

    expect(handler({ url: 'https://popup.example/landing' })).toEqual({ action: 'deny' })
    await new Promise((resolve) => setTimeout(resolve, 0))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(contents.loadCalls).toContain('https://popup.example/landing')
  })

  it('download names are sanitized against traversal and device names', async () => {
    const scope = nextScope()
    await browserService.createEmbeddedTab(scope)
    const bySavePath = (item: FakeDownloadItem) =>
      browserService.listDownloads().find((entry) => entry.savePath === item.savePath)

    const traversal = fakeDownloadItem('../../evil.scr', 'https://files.example/x')
    triggerDownload(traversal)
    const traversalEntry = bySavePath(traversal)
    expect(traversalEntry).toBeTruthy()
    expect(traversalEntry?.filename).not.toContain('/')
    expect(traversalEntry?.filename).not.toContain('\\')
    expect(traversalEntry?.filename.startsWith('.')).toBe(false)
    expect(traversalEntry?.savePath.endsWith(traversalEntry?.filename ?? '')).toBe(true)

    const device = fakeDownloadItem('CON.txt', 'https://files.example/con')
    triggerDownload(device)
    expect(bySavePath(device)?.filename).toBe('_CON.txt')

    const blank = fakeDownloadItem('   ', 'https://files.example/blank')
    triggerDownload(blank)
    expect(bySavePath(blank)?.filename).toBe('download')

    const longName = fakeDownloadItem(`${'a'.repeat(250)}.txt`, 'https://files.example/long')
    triggerDownload(longName)
    const longEntry = bySavePath(longName)
    expect((longEntry?.filename.length ?? 999) <= 180).toBe(true)
    expect(longEntry?.filename.endsWith('.')).toBe(false)
  })

  it('simultaneous same-name downloads reserve distinct save paths', async () => {
    const scope = nextScope()
    await browserService.createEmbeddedTab(scope)
    mkdirSync(downloadsDir, { recursive: true })
    writeFileSync(join(downloadsDir, 'report-unique.txt'), 'x')

    const first = fakeDownloadItem('report-unique.txt', 'https://files.example/r')
    triggerDownload(first)
    expect(first.savePath.endsWith('report-unique (1).txt')).toBe(true)
    const firstEntry = browserService.listDownloads().find((entry) => entry.savePath === first.savePath)
    expect(firstEntry?.filename).toBe('report-unique (1).txt')

    const second = fakeDownloadItem('report-unique.txt', 'https://files.example/r')
    triggerDownload(second)
    expect(second.savePath.endsWith('report-unique (2).txt')).toBe(true)
    expect(existsSync(second.savePath)).toBe(false)
  })

  it('download state follows interrupted, resumed, and cancelled transitions', async () => {
    const scope = nextScope()
    await browserService.createEmbeddedTab(scope)
    const item = fakeDownloadItem('statefile.bin', 'https://files.example/state')
    triggerDownload(item)
    const entryOf = () => browserService.listDownloads().find((entry) => entry.savePath === item.savePath)

    expect(entryOf()?.state).toBe('progressing')
    item.emitUpdated('interrupted', 10, 100)
    expect(entryOf()?.state).toBe('failed')
    expect(entryOf()?.receivedBytes).toBe(10)
    item.emitUpdated('progressing', 40, 100)
    expect(entryOf()?.state).toBe('progressing')
    item.emitDone('cancelled')
    expect(entryOf()?.state).toBe('cancelled')
    expect(entryOf()?.receivedBytes).toBe(40)
  })

  it('blob downloads report the minting page as host', async () => {
    const scope = nextScope()
    await browserService.createEmbeddedTab(scope)
    const item = fakeDownloadItem('blobfile.bin', 'blob:https://bloborigin.example/1234-abcd')
    triggerDownload(item)
    const entry = browserService.listDownloads().find((e) => e.savePath === item.savePath)
    expect(entry?.host).toBe('bloborigin.example')
  })

  it('downloads list is newest first', async () => {
    const scope = nextScope()
    await browserService.createEmbeddedTab(scope)
    const first = fakeDownloadItem('order-first.bin', 'https://files.example/1')
    triggerDownload(first)
    const second = fakeDownloadItem('order-second.bin', 'https://files.example/2')
    triggerDownload(second)
    const list = browserService.listDownloads()
    const firstIndex = list.findIndex((entry) => entry.savePath === first.savePath)
    const secondIndex = list.findIndex((entry) => entry.savePath === second.savePath)
    expect(secondIndex).toBeGreaterThanOrEqual(0)
    expect(secondIndex).toBeLessThan(firstIndex)
  })

  it('reveal refuses progressing and missing files, and reveals completed ones', async () => {
    const scope = nextScope()
    await browserService.createEmbeddedTab(scope)
    const item = fakeDownloadItem(`revealme-${Date.now()}.bin`, 'https://files.example/reveal')
    triggerDownload(item)
    const entry = browserService.listDownloads().find((e) => e.savePath === item.savePath)
    expect(entry).toBeTruthy()
    if (!entry) return

    expect(browserService.revealDownload(entry.id)).toBe(false)
    item.emitDone('completed')
    expect(browserService.revealDownload(entry.id)).toBe(false)
    mkdirSync(downloadsDir, { recursive: true })
    writeFileSync(entry.savePath, 'x')
    expect(browserService.revealDownload(entry.id)).toBe(true)
    expect(h.revealed).toContain(entry.savePath)
  })

  it('persists the tab strip and restores it lazily after a restart', async () => {
    const scope = nextScope()
    await browserService.createEmbeddedTab(scope, 'https://persisted.example/one')
    await browserService.createEmbeddedTab(scope, 'https://persisted.example/two')

    const tabsFile = join(tmpdir(), 'si-browser-tabs-test', 'browser-tabs.json')
    expect(existsSync(tabsFile)).toBe(true)
    const saved = JSON.parse(readFileSync(tabsFile, 'utf8')) as {
      scopes: Record<string, { tabs: Array<{ url: string }> }>
    }
    expect(saved.scopes[scope].tabs.map((t) => t.url)).toEqual([
      'https://persisted.example/one',
      'https://persisted.example/two'
    ])

    // Simulate the next launch: a saved strip for a scope this process has
    // never opened. Only the active tab's page loads; the other waits.
    const restoredScope = 'task-tabs-9001'
    saved.scopes[restoredScope] = {
      activeTabId: 'restore-tab-b',
      tabs: [
        { tabId: 'restore-tab-a', title: 'A', url: 'https://restored-a.example/', faviconUrl: null, zoomLevel: 0 },
        { tabId: 'restore-tab-b', title: 'B', url: 'https://restored-b.example/page', faviconUrl: null, zoomLevel: 0 }
      ]
    } as never
    writeFileSync(tabsFile, JSON.stringify(saved))

    const restored = await browserService.restoreEmbeddedTabs(restoredScope)
    expect(restored.tabs.map((t) => t.tabId)).toEqual(['restore-tab-a', 'restore-tab-b'])
    expect(restored.activeTabId).toBe('restore-tab-b')
    const viewA = h.views.find((v) => v.webContents.loadCalls.length === 0 && v.webContents.url === '')!
    const viewB = h.views[h.views.length - 1]
    expect(viewB.webContents.loadCalls).toEqual(['https://restored-b.example/page'])
    expect(viewA).toBeTruthy()

    // First activation loads the lazy tab's saved page.
    browserService.activateEmbeddedTab(restoredScope, 'restore-tab-a')
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(viewA.webContents.loadCalls).toEqual(['https://restored-a.example/'])
  })

  it('reopens the most recently closed tab with a page, once per close', async () => {
    const scope = nextScope()
    const created = await browserService.createEmbeddedTab(scope, 'https://reopen.example/back')
    await browserService.closeEmbeddedTab(scope, created.tabs[0].tabId)
    expect(browserService.listEmbeddedTabs(scope).tabs).toHaveLength(0)

    const reopened = await browserService.reopenClosedTab(scope)
    expect(reopened.tabs).toHaveLength(1)
    expect(reopened.tabs[0].url).toBe('https://reopen.example/back')
    expect(reopened.activeTabId).toBe(reopened.tabs[0].tabId)

    const again = await browserService.reopenClosedTab(scope)
    expect(again.tabs).toHaveLength(1)
  })

  it('duplicates a tab onto the same page as the new active tab', async () => {
    const scope = nextScope()
    const created = await browserService.createEmbeddedTab(scope, 'https://dup.example/page')
    const duplicated = await browserService.duplicateEmbeddedTab(scope, created.tabs[0].tabId)
    expect(duplicated.tabs).toHaveLength(2)
    expect(duplicated.tabs.map((t) => t.url)).toEqual([
      'https://dup.example/page',
      'https://dup.example/page'
    ])
    expect(duplicated.activeTabId).toBe(duplicated.tabs[1].tabId)
  })

  it('prints a tab to a PDF in downloads and lists it as completed', async () => {
    const scope = nextScope()
    const created = await browserService.createEmbeddedTab(scope, 'https://print.example/report')
    mkdirSync(downloadsDir, { recursive: true })
    const printed = await browserService.printEmbeddedTab(scope, created.tabs[0].tabId)
    expect(printed.filename).toMatch(/^page-print\.example-.*\.pdf$/)
    expect(existsSync(printed.path)).toBe(true)
    expect(readFileSync(printed.path, 'utf8')).toContain('%PDF-fake-bytes')
    const entry = browserService.listDownloads().find((d) => d.savePath === printed.path)
    expect(entry?.state).toBe('completed')
    expect(entry?.host).toBe('print.example')
  })

  it('clearBrowsingData empties tabs, history, downloads and the saved strip', async () => {
    const scope = nextScope()
    await browserService.createEmbeddedTab(scope, 'https://clearme.example/x')
    h.views[0].webContents.emit('did-navigate', {}, 'https://clearme.example/x')
    expect(
      browserService.listBrowserHistory().some((e) => e.url.includes('clearme.example'))
    ).toBe(true)

    await browserService.clearBrowsingData(scope)
    expect(browserService.listEmbeddedTabs(scope)).toEqual({ tabs: [], activeTabId: null })
    expect(
      browserService.listBrowserHistory().some((e) => e.url.includes('clearme.example'))
    ).toBe(false)
    expect(browserService.listDownloads()).toEqual([])
    const tabsFile = join(tmpdir(), 'si-browser-tabs-test', 'browser-tabs.json')
    const saved = JSON.parse(readFileSync(tabsFile, 'utf8')) as { scopes: Record<string, unknown> }
    expect(saved.scopes[scope]).toBeUndefined()
  })

  it('download cap evicts the oldest finished entry, never a progressing one', async () => {
    const scope = nextScope()
    await browserService.createEmbeddedTab(scope)
    const keep = fakeDownloadItem('cap-keep-progressing.bin', 'https://files.example/keep')
    triggerDownload(keep)
    for (let index = 0; index < 50; index += 1) {
      const item = fakeDownloadItem(`cap-${index}.bin`, 'https://files.example/cap')
      triggerDownload(item)
      item.emitDone('completed')
    }
    const list = browserService.listDownloads()
    expect(list).toHaveLength(50)
    expect(list.some((entry) => entry.savePath === keep.savePath)).toBe(true)
  })
})
