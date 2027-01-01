/**
 * The in-built browser as one runtime object. Sessions and tabs, URL
 * screening, polite gathering, page watching, download gating, bookmarks,
 * and one port seam the host binds for real network access. Without a port
 * the browser stays honest: fetches fail with an offline reason, never a
 * fake page.
 */

import type { HealthReport } from './host-types';
import {
  emptyLensCounters,
  LensSessionState,
  type LensBookmarkRecord,
  type LensCounters,
  type LensFetchResult,
  type LensPort,
  type LensSession,
  type LensState,
  type LensTab,
  type LensWatchTarget,
  type PageDiff,
  type LensDownloadRecord,
} from './types';
import { openTab, navigate, goBack, goForward, suspendSession, resumeSession, sessionReport, sessionStats } from './session/registry';
import { checkUrl, normalizeUrl } from './pages/registry';
import { profileForHost, readableViewFrom } from './reader/registry';
import { createFetchLedger, classifyFailure } from './gather/registry';
import { FAILURE_KIND_VALUES } from './gather/failure-taxonomy';
import { createWatchBook } from './watch/registry';
import { screenUrl, ruleReasonById } from './safebrowse/registry';
import { gateForKind, DownloadLedger, quarantineRecord } from './downloads/registry';
import { BookmarkStore } from './bookmarks/registry';
import {
  bindLensPort,
  runFetch,
  scoutFetchFromLens,
  createBridgeLedger,
  bridgeReport,
  createMemoryBridgeCache,
  standardBridgePolicy,
  type BridgeCache,
} from './bridge/registry';
import { packForHost } from './expanded/registry';

/** Lens facade version. */
export const LENS_VERSION = '9.0.0';

/** Options the lens engine takes at construction. */
export interface LensEngineOptions {
  /** Deterministic clock. */
  readonly now?: () => number;
  /** The host network port. Absent means offline-honest. */
  readonly port?: LensPort;
}

type WatchBook = ReturnType<typeof createWatchBook>;
type FetchLedger = ReturnType<typeof createFetchLedger>;
type BridgeLedger = ReturnType<typeof createBridgeLedger>;
type DownloadLedgerStore = ReturnType<typeof DownloadLedger>;
type BookmarkStoreInstance = ReturnType<typeof BookmarkStore>;

/** The in-built browser engine. */
export class LensEngine {
  private readonly now: () => number;
  private port: LensPort;
  private counters = emptyLensCounters();
  private readonly sessions = new Map<string, LensSession>();
  private watchBook: WatchBook;
  private readonly cache: BridgeCache;
  private readonly fetchLedger: FetchLedger;
  private readonly bridgeLedger: BridgeLedger;
  private downloads: DownloadLedgerStore;
  private bookmarks: BookmarkStoreInstance;
  private watchSeq = 0;
  private bookmarkSeq = 0;
  private bootedAt: number | null = null;
  private stoppedAt: number | null = null;
  private bridgePolicy = standardBridgePolicy;

  constructor(options: LensEngineOptions = {}) {
    this.now = options.now ?? (() => Date.now());
    this.port = bindLensPort(options.port);
    this.watchBook = createWatchBook({ id: 'standard', name: 'standard watch', purpose: '', note: '', checkEveryMinutes: 60, quietHours: true, minChangeChars: 80, summarize: true, worthSurfacing: () => true });
    this.cache = createMemoryBridgeCache();
    this.fetchLedger = createFetchLedger();
    this.bridgeLedger = createBridgeLedger();
    this.downloads = DownloadLedger();
    this.bookmarks = BookmarkStore();
  }

  /** Bind the host network port after construction. */
  bindPort(port: LensPort | undefined): void {
    this.port = bindLensPort(port);
  }

  /** Boot the browser. */
  boot(now?: number): void {
    this.bootedAt = now ?? this.now();
    this.stoppedAt = null;
  }

  /** Stop the browser; suspends open sessions. */
  stop(): void {
    const at = this.now();
    for (const [id, session] of this.sessions) {
      if (session.state === LensSessionState.Open || session.state === LensSessionState.Active) {
        this.sessions.set(id, suspendSession(session, at));
      }
    }
    this.stoppedAt = at;
  }

  /** Health probe. */
  health(): HealthReport {
    const healthy = this.bootedAt !== null && this.stoppedAt === null;
    const offline = this.port === undefined;
    return {
      healthy,
      detail: healthy
        ? `lens ready: ${String(this.sessions.size)} sessions, watch list ${String(this.watchBook.dueTargets(this.now()).length)} due, port ${offline ? 'offline (honest fetches only)' : 'bound'}`
        : 'lens not booted',
    };
  }

  /** Serialize state. */
  snapshot(): LensState {
    return {
      counters: this.counters,
      sessions: [...this.sessions.values()],
      watchTargets: this.watchBook.targets(),
      downloads: this.downloads.all(),
      bookmarks: this.bookmarks.all(),
    };
  }

  /** Restore from a snapshot. */
  restore(state: LensState): void {
    if (typeof state !== 'object' || state === null) return;
    const candidate = state as Partial<LensState>;
    if (candidate.counters) this.counters = { ...emptyLensCounters(), ...candidate.counters };
    if (Array.isArray(candidate.sessions)) {
      this.sessions.clear();
      for (const session of candidate.sessions) this.sessions.set(session.id, session);
    }
    if (Array.isArray(candidate.watchTargets)) {
      this.watchBook = createWatchBook({ id: 'standard', name: 'standard watch', purpose: '', note: '', checkEveryMinutes: 60, quietHours: true, minChangeChars: 80, summarize: true, worthSurfacing: () => true });
      for (const target of candidate.watchTargets) {
        this.watchBook.add({
          id: target.id,
          url: target.url,
          label: target.label,
          everyMinutes: target.everyMinutes,
          at: target.lastCheckedAt,
          lastText: target.lastText,
        });
      }
      this.watchSeq = Math.max(this.watchSeq, candidate.watchTargets.length);
    }
    if (Array.isArray(candidate.downloads)) {
      this.downloads = DownloadLedger(candidate.downloads);
    }
    if (Array.isArray(candidate.bookmarks)) {
      this.bookmarks = BookmarkStore(candidate.bookmarks);
      this.bookmarkSeq = Math.max(this.bookmarkSeq, candidate.bookmarks.length);
    }
  }

  /** Open a session. */
  openSession(label: string, at?: number, fetchBudget = 40): LensSession {
    const stamp = at ?? this.now();
    const session: LensSession = {
      id: `lens-session-${String(this.sessions.size + 1)}`,
      state: LensSessionState.Active,
      label,
      tabs: [],
      activeTabId: null,
      openedAt: stamp,
      lastActedAt: stamp,
      fetchBudget,
      fetchUsed: 0,
    };
    this.sessions.set(session.id, session);
    this.counters = { ...this.counters, sessionsOpened: this.counters.sessionsOpened + 1 };
    return session;
  }

  /** Open a tab in a session. */
  openTabIn(sessionId: string, url: string, at?: number): { session: LensSession; result: ReturnType<typeof openTab>['result'] } {
    const session = this.sessions.get(sessionId);
    if (!session) {
      return {
        session: session as unknown as LensSession,
        result: { ok: false, tabId: '', url, redirectChain: [], blocked: 'no such session' },
      };
    }
    const screen = checkUrl(url);
    if (screen.verdict === 'deny') {
      this.counters = { ...this.counters, denials: this.counters.denials + 1 };
      const why = 'denied by url rule ' + screen.ruleIds[0];
      return { session, result: { ok: false, tabId: '', url, blocked: why, redirectChain: [] } };
    }
    const opened = openTab(session, { sessionId, url, at: at ?? this.now() });
    this.sessions.set(sessionId, opened.session);
    this.counters = { ...this.counters, navigations: this.counters.navigations + 1 };
    return opened;
  }

  /** Navigate a tab. */
  navigateTab(sessionId: string, tabId: string, url: string, at?: number): { tab: LensTab | null; result: ReturnType<typeof navigate>['result'] } {
    const session = this.sessions.get(sessionId);
    const tab = session?.tabs.find((candidate) => candidate.id === tabId);
    if (!session || !tab) {
      return {
        tab: tab ?? null,
        result: { ok: false, tabId, url, blocked: 'no such tab', redirectChain: [] },
      };
    }
    const screen = checkUrl(url);
    if (screen.verdict === 'deny') {
      this.counters = { ...this.counters, denials: this.counters.denials + 1 };
      const why = 'denied by url rule ' + screen.ruleIds[0];
      return { tab, result: { ok: false, tabId, url, blocked: why, redirectChain: [] } };
    }
    const navigated = navigate(tab, url, 'typed', at ?? this.now());
    const tabs = session.tabs.map((candidate) => (candidate.id === tabId ? navigated.tab : candidate));
    this.sessions.set(sessionId, { ...session, tabs, lastActedAt: at ?? this.now() });
    this.counters = { ...this.counters, navigations: this.counters.navigations + 1 };
    return navigated;
  }

  /** History traversal. */
  back(sessionId: string, tabId: string, at?: number) {
    return this.traverse(sessionId, tabId, 'back', at);
  }

  forward(sessionId: string, tabId: string, at?: number) {
    return this.traverse(sessionId, tabId, 'forward', at);
  }

  private traverse(sessionId: string, tabId: string, kind: 'back' | 'forward', at?: number) {
    const session = this.sessions.get(sessionId);
    const tab = session?.tabs.find((candidate) => candidate.id === tabId);
    if (!session || !tab) return { tab, result: { ok: false, tabId, url: '', blocked: 'no such tab', redirectChain: [] } };
    const moved = kind === 'back' ? goBack(tab, at ?? this.now()) : goForward(tab, at ?? this.now());
    const tabs = session.tabs.map((candidate) => (candidate.id === tabId ? moved.tab : candidate));
    this.sessions.set(sessionId, { ...session, tabs });
    return moved;
  }

  /** Fetch one URL through the bridge pipeline (screen, cache, port). */
  async fetch(url: string): Promise<LensFetchResult> {
    const screen = screenUrl(url, []);
    if (screen.verdict === 'deny') {
      this.counters = { ...this.counters, denials: this.counters.denials + 1 };
      const why = ruleReasonById(screen.denyRuleIds[0]) ?? 'denied by safe-browse';
      return { ok: false, status: 0, text: '', finalUrl: url, fetchedAt: this.now(), via: 'denied', reason: why };
    }
    const result = await runFetch(this.port, url, this.bridgePolicy, this.cache, this.now());
    this.counters = {
      ...this.counters,
      fetches: this.counters.fetches + 1,
      cacheHits: this.counters.cacheHits + (result.via === 'cache' ? 1 : 0),
    };
    return result;
  }

  /** Screen one URL without fetching. */
  screen(url: string, chain: readonly string[] = []) {
    return screenUrl(url, chain);
  }

  /** Normalize one URL. */
  normalize(input: string) {
    return normalizeUrl(input);
  }

  /** Extract a readable view from raw text. */
  read(raw: string, title: string, host = '') {
    const profile = profileForHost(host);
    if (profile) return profile.extract(raw);
    return readableViewFrom(raw, title);
  }

  /** Gate a proposed download. */
  proposeDownload(url: string, kind: string, sizeMb: number, at?: number): LensDownloadRecord {
    const gate = gateForKind(kind);
    const decision = gate
      ? gate.decide(kind, sizeMb)
      : { action: 'ask' as const, reason: 'unknown kind; ask before saving' };
    const stamp = at ?? this.now();
    const record = this.downloads.record({
      url,
      kind,
      sizeMb,
      action: decision.action,
      reason: decision.reason,
      at: stamp,
    });
    this.counters = { ...this.counters, downloadsGated: this.counters.downloadsGated + 1 };
    return decision.action === 'deny' ? quarantineRecord(record) : record;
  }

  /** Watch a page for changes. Returns null when the watch book refused the target. */
  watch(url: string, label: string, everyMinutes = 60, at?: number): LensWatchTarget | null {
    this.watchSeq += 1;
    const seed = { id: `watch-${String(this.watchSeq)}`, url, label, everyMinutes, at: at ?? this.now() };
    const added = this.watchBook.add(seed);
    if (added) return added;
    this.watchSeq -= 1;
    return this.watchBook.find(seed.id) ?? null;
  }

  /** Record one watch check; returns the surfaced diff when the page changed. */
  recordWatchCheck(watchId: string, text: string, at?: number): PageDiff | null {
    const diff = this.watchBook.recordCheck(watchId, text, at ?? this.now());
    this.counters = { ...this.counters, watchChecks: this.counters.watchChecks + 1 };
    if (diff) this.counters = { ...this.counters, changesSurfaced: this.counters.changesSurfaced + 1 };
    return diff;
  }

  /** Watch targets due for a check. */
  watchDue(at?: number): readonly LensWatchTarget[] {
    return this.watchBook.dueTargets(at ?? this.now());
  }

  /** Bookmarks. */
  get bookmarkStore(): BookmarkStoreInstance {
    return this.bookmarks;
  }

  addBookmark(url: string, title: string, tags: readonly string[] = [], at?: number): LensBookmarkRecord {
    const stamp = at ?? this.now();
    this.bookmarkSeq += 1;
    return this.bookmarks.add({
      id: `bookmark-${String(this.bookmarkSeq)}`,
      url,
      title,
      tags,
      addedAt: stamp,
      lastVisitedAt: 0,
      visitCount: 0,
    });
  }

  /** The fetch transport the scout research desk binds when no host bridge exists. */
  scoutFetch(): (url: string) => Promise<{ status: number; text: string }> {
    return scoutFetchFromLens(this.port, this.bridgePolicy, this.cache);
  }

  /** One heartbeat tick: sweep watch targets the host has text for is host-driven; here, hygiene only. */
  tick(now: number, _budget: number): readonly string[] {
    const lines: string[] = [];
    const due = this.watchBook.dueTargets(now);
    if (due.length > 0) lines.push(`lens: ${String(due.length)} watch target${due.length === 1 ? '' : 's'} due; the host runs the fetches`);
    const staleSessions = [...this.sessions.values()].filter((session) => now - session.lastActedAt > 30 * 60 * 1000);
    for (const session of staleSessions) {
      this.sessions.set(session.id, suspendSession(session, now));
      lines.push(`lens: suspended idle session ${session.label}`);
    }
    return lines;
  }

  /** Counters. */
  getCounterValues(): LensCounters {
    return this.counters;
  }

  /** Session report lines. */
  reportSession(sessionId: string): string[] {
    const session = this.sessions.get(sessionId);
    return session ? sessionReport(session) : ['no such session'];
  }

  /** Failure classification for one fetch outcome. */
  failure(status: number, kind: string) {
    const known = FAILURE_KIND_VALUES.find((candidate) => candidate === kind);
    return classifyFailure(status, known);
  }

  /** Site pack for one host. */
  pack(host: string) {
    return packForHost(host);
  }

  /** Download ledger lines. */
  downloadLines(): readonly string[] {
    return this.downloads.lines();
  }

  /** Bridge report lines. */
  bridgeLines(): readonly string[] {
    return bridgeReport(this.bridgeLedger);
  }

  /** Fetch ledger lines. */
  fetchLines(): readonly string[] {
    return this.fetchLedger.report();
  }

  /** Session stats. */
  stats(sessionId: string) {
    const session = this.sessions.get(sessionId);
    return session ? sessionStats(session) : null;
  }

  /** All sessions. */
  allSessions(): readonly LensSession[] {
    return [...this.sessions.values()];
  }

  /** Resume a suspended session. */
  resume(sessionId: string, at?: number): LensSession | null {
    const session = this.sessions.get(sessionId);
    if (!session) return null;
    const resumed = resumeSession(session, at ?? this.now());
    this.sessions.set(sessionId, resumed);
    return resumed;
  }
}
