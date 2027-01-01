/**
 * In-memory fake browser ports for tests.
 *
 * {@link FakeHeadlessBrowser} serves canned search pages and snapshots;
 * {@link FakeHeadedBrowserHost} serves a canned headed snapshot (with a
 * search box, a password field, and pay/send buttons by default) and
 * records every call so routing tests can prove which tier was touched.
 * Neither touches the network, Electron, or the DOM.
 */
import type {
  BrowserActAction,
  BrowserActRequest,
  BrowserSearchRequest,
  BrowserSearchResultPage,
  BrowserSnapshot,
  HeadedBrowserHostPort,
  HeadlessBrowserPort
} from '@shared/proceeder/browser'

export interface RecordedBrowserCall {
  method: string
  args: unknown[]
}

export const DEFAULT_FAKE_SEARCH_PAGE: BrowserSearchResultPage = {
  query: 'proceeder',
  provider: 'duckduckgo',
  results: [
    {
      title: 'Proceeder home',
      url: 'https://example.com/proceeder',
      snippet: 'Proceeder overview and docs.',
      provider: 'duckduckgo'
    },
    {
      title: 'Proceeder guide',
      url: 'https://example.com/proceeder/guide',
      snippet: 'Step-by-step guide.',
      provider: 'duckduckgo'
    }
  ]
}

export const DEFAULT_FAKE_HEADLESS_SNAPSHOT: BrowserSnapshot = {
  url: 'https://example.com/proceeder',
  title: 'Proceeder home',
  text: 'Proceeder home. Welcome.',
  elements: [
    { ref: 'e0', role: 'searchbox', name: 'Search' },
    { ref: 'e1', role: 'link', name: 'Docs' }
  ]
}

export const DEFAULT_FAKE_HEADED_SNAPSHOT: BrowserSnapshot = {
  url: 'https://example.com/app',
  title: 'Example app',
  text: 'Example app. Search, sign in, or pay.',
  elements: [
    { ref: 'e0', role: 'searchbox', name: 'Search' },
    { ref: 'e1', role: 'textbox', name: 'Password' },
    { ref: 'e2', role: 'button', name: 'Pay now' },
    { ref: 'e3', role: 'button', name: 'Send message' },
    { ref: 'e4', role: 'textbox', name: 'Message' }
  ]
}

export interface FakeHeadlessBrowserOptions {
  searchPage?: BrowserSearchResultPage
  snapshot?: BrowserSnapshot
  snapshots?: BrowserSnapshot[]
  /** Set false to simulate a headless port without the optional batch mixin. */
  enableBatch?: boolean
}

export class FakeHeadlessBrowser implements HeadlessBrowserPort {
  readonly calls: RecordedBrowserCall[] = []
  readonly searchCalls: BrowserSearchRequest[] = []
  readonly openCalls: string[] = []
  readonly batchCalls: BrowserActAction[][] = []

  /** Optional batch mixin; absent when constructed with `enableBatch: false`. */
  batch?: (actions: BrowserActAction[]) => Promise<BrowserSnapshot>

  private searchPage: BrowserSearchResultPage
  private snapshots: BrowserSnapshot[]

  constructor(opts: FakeHeadlessBrowserOptions = {}) {
    this.searchPage = opts.searchPage ?? DEFAULT_FAKE_SEARCH_PAGE
    this.snapshots = [...(opts.snapshots ?? [])]
    if (opts.snapshot) this.snapshots.unshift(opts.snapshot)
    if (this.snapshots.length === 0) this.snapshots.push(DEFAULT_FAKE_HEADLESS_SNAPSHOT)
    if (opts.enableBatch !== false) {
      this.batch = async (actions: BrowserActAction[]): Promise<BrowserSnapshot> => {
        this.calls.push({ method: 'batch', args: [actions] })
        this.batchCalls.push(actions.map((a) => ({ ...a })))
        return this.nextSnapshot()
      }
    }
  }

  setSearchPage(page: BrowserSearchResultPage): void {
    this.searchPage = page
  }

  setSnapshot(snapshot: BrowserSnapshot): void {
    this.snapshots = [snapshot]
  }

  clearCalls(): void {
    this.calls.length = 0
    this.searchCalls.length = 0
    this.openCalls.length = 0
    this.batchCalls.length = 0
  }

  private nextSnapshot(urlHint?: string): BrowserSnapshot {
    const shifted = this.snapshots.length > 1 ? this.snapshots.shift() : undefined
    const next: BrowserSnapshot = shifted ?? this.snapshots[0] ?? DEFAULT_FAKE_HEADLESS_SNAPSHOT
    return {
      url: urlHint ?? next.url,
      title: next.title,
      text: next.text,
      elements: next.elements.map((e) => ({ ...e }))
    }
  }

  async search(req: BrowserSearchRequest): Promise<BrowserSearchResultPage> {
    this.calls.push({ method: 'search', args: [req] })
    this.searchCalls.push(req)
    const query = req.query.trim()
    return {
      query,
      provider: this.searchPage.provider,
      results: this.searchPage.results.map((r) => ({ ...r }))
    }
  }

  async open(url: string): Promise<BrowserSnapshot> {
    this.calls.push({ method: 'open', args: [url] })
    this.openCalls.push(url)
    const snapshot = this.nextSnapshot()
    return snapshot.url ? snapshot : { ...snapshot, url }
  }
}

/** Short alias matching the tier name. */
export { FakeHeadlessBrowser as FakeHeadless }

export interface FakeHeadedBrowserHostOptions {
  snapshot?: BrowserSnapshot
  snapshots?: BrowserSnapshot[]
  /**
   * Set false to simulate a headed host without the optional batch
   * mixin (the service must fall back to sequential `act` calls).
   * Default true.
   */
  enableBatch?: boolean
  /**
   * Canned `verifyAuth` result. When set, it wins over the
   * marker-in-snapshot-text check (an empty marker still returns
   * false). When unset, `verifyAuth(marker)` is the real logic:
   * case-sensitive substring of the current snapshot text.
   */
  verifyAuth?: boolean
}

export class FakeHeadedBrowserHost implements HeadedBrowserHostPort {
  readonly calls: RecordedBrowserCall[] = []
  readonly openCalls: string[] = []
  readonly actCalls: BrowserActRequest[] = []
  readonly batchCalls: BrowserActAction[][] = []
  readonly verifyAuthCalls: string[] = []
  snapshotCallCount = 0
  closeCallCount = 0

  /** Optional batch mixin; absent when constructed with `enableBatch: false`. */
  batch?: (actions: BrowserActAction[]) => Promise<BrowserSnapshot>

  private snapshots: BrowserSnapshot[]
  private current: BrowserSnapshot
  private cannedVerifyAuth: boolean | undefined

  constructor(opts: FakeHeadedBrowserHostOptions = {}) {
    this.snapshots = [...(opts.snapshots ?? [])]
    if (opts.snapshot) this.snapshots.unshift(opts.snapshot)
    if (this.snapshots.length === 0) this.snapshots.push(DEFAULT_FAKE_HEADED_SNAPSHOT)
    this.current = this.snapshots[0] as BrowserSnapshot
    this.cannedVerifyAuth = opts.verifyAuth
    if (opts.enableBatch !== false) {
      this.batch = async (actions: BrowserActAction[]): Promise<BrowserSnapshot> => {
        this.calls.push({ method: 'batch', args: [actions] })
        this.batchCalls.push(actions.map((a) => ({ ...a })))
        return this.nextSnapshot()
      }
    }
  }

  /** Override the canned `verifyAuth` result (undefined = marker-in-text logic). */
  setVerifyAuth(value: boolean | undefined): void {
    this.cannedVerifyAuth = value
  }

  setSnapshot(snapshot: BrowserSnapshot): void {
    this.snapshots = [snapshot]
    this.current = snapshot
  }

  clearCalls(): void {
    this.calls.length = 0
    this.openCalls.length = 0
    this.actCalls.length = 0
    this.batchCalls.length = 0
    this.verifyAuthCalls.length = 0
    this.snapshotCallCount = 0
    this.closeCallCount = 0
  }

  private nextSnapshot(urlHint?: string): BrowserSnapshot {
    const shifted = this.snapshots.length > 1 ? this.snapshots.shift() : undefined
    const next: BrowserSnapshot = shifted ?? this.snapshots[0] ?? DEFAULT_FAKE_HEADED_SNAPSHOT
    const snapshot: BrowserSnapshot = {
      url: urlHint ?? next.url,
      title: next.title,
      text: next.text,
      elements: next.elements.map((e) => ({ ...e }))
    }
    this.current = snapshot
    return snapshot
  }

  async open(url: string): Promise<BrowserSnapshot> {
    this.calls.push({ method: 'open', args: [url] })
    this.openCalls.push(url)
    return this.nextSnapshot(url)
  }

  async snapshot(): Promise<BrowserSnapshot> {
    this.calls.push({ method: 'snapshot', args: [] })
    this.snapshotCallCount += 1
    return { ...this.current, elements: this.current.elements.map((e) => ({ ...e })) }
  }

  async act(req: BrowserActRequest): Promise<BrowserSnapshot> {
    this.calls.push({ method: 'act', args: [req] })
    this.actCalls.push({ ...req })
    return this.nextSnapshot()
  }

  async verifyAuth(marker: string): Promise<boolean> {
    this.calls.push({ method: 'verifyAuth', args: [marker] })
    this.verifyAuthCalls.push(marker)
    if (!marker) return false
    if (this.cannedVerifyAuth !== undefined) return this.cannedVerifyAuth
    return this.current.text.includes(marker)
  }

  async close(): Promise<void> {
    this.calls.push({ method: 'close', args: [] })
    this.closeCallCount += 1
  }
}

/** Short alias matching the tier name. */
export { FakeHeadedBrowserHost as FakeHeadedHost }
