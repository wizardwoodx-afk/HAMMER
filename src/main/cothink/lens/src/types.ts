/**
 * Lens is the in-built browser. It opens pages, keeps tabs and history,
 * extracts readable text, gathers politely, watches for changes, gates risky
 * destinations and downloads, and feeds the research desk a fetch transport.
 * Everything here is deterministic engine code; the host supplies the actual
 * network through one small port.
 */

// ---------------------------------------------------------------------------
// Sessions and tabs.
// ---------------------------------------------------------------------------

/** Lifecycle of one browser session. */
export const LensSessionState = {
  Open: 'open',
  Active: 'active',
  Suspended: 'suspended',
  Closed: 'closed',
} as const;
export type LensSessionStateValue = (typeof LensSessionState)[keyof typeof LensSessionState];

/** Lifecycle of one tab. */
export const LensTabState = {
  Empty: 'empty',
  Loading: 'loading',
  Ready: 'ready',
  Failed: 'failed',
  Crashed: 'crashed',
} as const;
export type LensTabStateValue = (typeof LensTabState)[keyof typeof LensTabState];

/** One navigation entry in a tab's history stack. */
export interface LensHistoryEntry {
  readonly url: string;
  readonly title: string;
  readonly at: number;
  readonly status: number;
  /** How this entry arrived: typed link, redirect, back, forward, reload. */
  readonly via: 'typed' | 'link' | 'redirect' | 'back' | 'forward' | 'reload' | 'bridge';
}

/** One tab. */
export interface LensTab {
  readonly id: string;
  readonly sessionId: string;
  readonly state: LensTabStateValue;
  readonly url: string;
  readonly title: string;
  readonly history: readonly LensHistoryEntry[];
  readonly historyIndex: number;
  readonly openedAt: number;
  readonly lastActedAt: number;
  /** Per-tab note the agent keeps for itself. */
  readonly note: string;
}

/** One browser session: tabs, policy, budget. */
export interface LensSession {
  readonly id: string;
  readonly state: LensSessionStateValue;
  readonly label: string;
  readonly tabs: readonly LensTab[];
  readonly activeTabId: string | null;
  readonly openedAt: number;
  readonly lastActedAt: number;
  /** Site budgets the session honors. */
  readonly fetchBudget: number;
  readonly fetchUsed: number;
}

/** Inputs for opening a tab. */
export interface LensOpenInput {
  readonly sessionId: string;
  readonly url: string;
  readonly via?: LensHistoryEntry['via'];
  readonly note?: string;
  readonly at: number;
}

/** Result of one navigation step. */
export interface LensNavigateResult {
  readonly ok: boolean;
  readonly tabId: string;
  readonly url: string;
  readonly blocked?: string;
  readonly redirectChain: readonly string[];
  readonly reason?: string;
}

/** Session policy spec — the family registry item. */
export interface LensSessionPolicy {
  readonly id: string;
  readonly name: string;
  readonly purpose: string;
  readonly note: string;
  /** Max tabs a session may hold. */
  readonly maxTabs: number;
  /** Idle minutes before a session suspends itself. */
  readonly suspendAfterMinutes: number;
  /** Fetches per session before the budget stops the gathering. */
  readonly fetchBudget: number;
  /** Whether history keeps full URLs or hosts only. */
  readonly historyDetail: 'full' | 'host-only';
  /** Evaluate the policy against a session snapshot. Pure. */
  readonly evaluate: (session: LensSession, at: number) => readonly string[];
}

// ---------------------------------------------------------------------------
// Pages and URLs.
// ---------------------------------------------------------------------------

/** One fetched page the engine keeps. */
export interface LensPage {
  readonly url: string;
  readonly finalUrl: string;
  readonly title: string;
  readonly status: number;
  readonly fetchedAt: number;
  readonly textLength: number;
  readonly links: readonly string[];
  /** Resource kinds the page pulled. */
  readonly resources: readonly string[];
}

/** One URL check verdict. */
export const UrlVerdict = {
  Allow: 'allow',
  Flag: 'flag',
  Deny: 'deny',
} as const;
export type UrlVerdictValue = (typeof UrlVerdict)[keyof typeof UrlVerdict];

/** One URL rule the pages family carries. */
export interface LensUrlRule {
  readonly id: string;
  readonly name: string;
  readonly threat: string;
  readonly purpose: string;
  readonly note: string;
  /** Scheme guards this rule enforces. */
  readonly schemes: readonly string[];
  /** Host patterns the rule inspects. */
  readonly hostPatterns: readonly string[];
  /** Path patterns worth a second look. */
  readonly pathPatterns: readonly string[];
  /** Verdict when the rule matches. */
  readonly verdict: UrlVerdictValue;
  /** Evaluate one URL. Pure. */
  readonly evaluate: (url: string) => UrlVerdictValue;
}

/** Normalization result for one URL. */
export interface UrlNormalForm {
  readonly ok: boolean;
  readonly scheme: string;
  readonly host: string;
  readonly port: string;
  readonly path: string;
  readonly query: string;
  readonly fragment: string;
  readonly normalized: string;
  readonly issues: readonly string[];
}

// ---------------------------------------------------------------------------
// Reader.
// ---------------------------------------------------------------------------

/** One reader profile for a class of pages. */
export interface LensReaderProfile {
  readonly id: string;
  readonly name: string;
  readonly purpose: string;
  /** Host hints that select this profile. */
  readonly hostHints: readonly string[];
  /** Text density threshold, chars per block. */
  readonly densityThreshold: number;
  /** Blocks treated as boilerplate. */
  readonly boilerplateHints: readonly string[];
  /** Extract a readable view from raw text. Pure. */
  readonly extract: (raw: string) => ReadableView;
}

/** A readable view of one page. */
export interface ReadableView {
  readonly title: string;
  readonly blocks: readonly string[];
  readonly outline: readonly string[];
  readonly wordCount: number;
  readonly readingMinutes: number;
  readonly density: number;
  readonly boilerplateRemoved: number;
}

// ---------------------------------------------------------------------------
// Gather.
// ---------------------------------------------------------------------------

/** One gather policy: how politely and how far the browser collects. */
export interface LensGatherPolicy {
  readonly id: string;
  readonly name: string;
  readonly purpose: string;
  readonly note: string;
  /** Requests per minute ceiling. */
  readonly pacePerMinute: number;
  /** Minimum ms between same-host fetches. */
  readonly sameHostGapMs: number;
  /** Breadth: how many distinct links per page. */
  readonly breadth: number;
  /** Depth: how many hops from the entry page. */
  readonly depth: number;
  /** Cache TTL in ms for re-fetch decisions. */
  readonly cacheTtlMs: number;
  /** Freshness scope the policy honors. */
  readonly freshness: 'any' | 'day' | 'week' | 'month' | 'year';
  /** What happens when a fetch fails. */
  readonly onFailure: 'skip' | 'retry-once' | 'stop-host' | 'stop-all';
  /** Plan the next fetch for a queue. Pure. */
  readonly planNext: (queue: readonly string[], lastHost: string, now: number) => string | null;
}

/** One fetch record the ledger keeps. */
export interface LensFetchRecord {
  readonly url: string;
  readonly at: number;
  readonly ok: boolean;
  readonly status: number;
  readonly bytes: number;
  readonly fromCache: boolean;
  readonly elapsedMs: number;
  readonly via: 'port' | 'cache' | 'bridge';
}

// ---------------------------------------------------------------------------
// Watch.
// ---------------------------------------------------------------------------

/** One watch policy. */
export interface LensWatchPolicy {
  readonly id: string;
  readonly name: string;
  readonly purpose: string;
  readonly note: string;
  /** Default minutes between checks. */
  readonly checkEveryMinutes: number;
  /** Respect quiet hours when true. */
  readonly quietHours: boolean;
  /** Minimum changed characters worth reporting. */
  readonly minChangeChars: number;
  /** Summarize a change in one line when true. */
  readonly summarize: boolean;
  /** Decide whether a change is worth surfacing. Pure. */
  readonly worthSurfacing: (diff: PageDiff) => boolean;
}

/** A computed diff between two snapshots of one page. */
export interface PageDiff {
  readonly url: string;
  readonly addedChars: number;
  readonly removedChars: number;
  readonly addedLines: readonly string[];
  readonly removedLines: readonly string[];
  readonly at: number;
  /** One-line summary of the change. */
  readonly summary: string;
}

/** One page the watcher tracks. */
export interface LensWatchTarget {
  readonly id: string;
  readonly url: string;
  readonly label: string;
  readonly everyMinutes: number;
  readonly lastCheckedAt: number;
  readonly lastText: string;
  readonly lastDiff?: PageDiff;
  readonly changeCount: number;
}

// ---------------------------------------------------------------------------
// Safe browse.
// ---------------------------------------------------------------------------

/** One safe-browse rule. */
export interface LensSafeRule {
  readonly id: string;
  readonly name: string;
  readonly threat: string;
  readonly purpose: string;
  readonly note: string;
  /** Signals the rule inspects: scheme, host shape, path, query, redirect. */
  readonly inspects: readonly string[];
  /** Verdict when the rule matches. */
  readonly verdict: UrlVerdictValue;
  /** Why the verdict lands, in operator prose. */
  readonly reason: string;
  /** Evaluate a URL plus its redirect chain. Pure. */
  readonly evaluate: (url: string, chain: readonly string[]) => UrlVerdictValue;
}

// ---------------------------------------------------------------------------
// Downloads.
// ---------------------------------------------------------------------------

/** One download gate. */
export interface LensDownloadGate {
  readonly id: string;
  readonly name: string;
  readonly purpose: string;
  /** File kinds the gate covers. */
  readonly kinds: readonly string[];
  /** Action the gate takes. */
  readonly action: 'allow' | 'ask' | 'deny';
  /** Size cap in MB before the gate escalates. */
  readonly maxSizeMb: number;
  readonly note: string;
  /** Decide for one proposed download. Pure. */
  readonly decide: (kind: string, sizeMb: number) => { readonly action: 'allow' | 'ask' | 'deny'; readonly reason: string };
}

/** One download ledger record. */
export interface LensDownloadRecord {
  readonly id: string;
  readonly url: string;
  readonly kind: string;
  readonly sizeMb: number;
  readonly at: number;
  readonly action: 'allow' | 'ask' | 'deny';
  readonly quarantined: boolean;
  readonly reason: string;
}

// ---------------------------------------------------------------------------
// Bookmarks.
// ---------------------------------------------------------------------------

/** One bookmark policy. */
export interface LensBookmarkPolicy {
  readonly id: string;
  readonly name: string;
  readonly purpose: string;
  readonly note: string;
  /** Whether stale-link sweeps run on this store. */
  readonly sweepStale: boolean;
  /** Days unused before a link counts as stale. */
  readonly staleAfterDays: number;
  /** Tag rules the store applies. */
  readonly tagRules: readonly string[];
  /** Judge whether one bookmark still earns its place. Pure. */
  readonly earnsPlace: (record: LensBookmarkRecord, now: number) => boolean;
}

/** One bookmark record. */
export interface LensBookmarkRecord {
  readonly id: string;
  readonly url: string;
  readonly title: string;
  readonly tags: readonly string[];
  readonly addedAt: number;
  readonly lastVisitedAt: number;
  readonly visitCount: number;
}

// ---------------------------------------------------------------------------
// Bridge: the port seams.
// ---------------------------------------------------------------------------

/** The host port that moves bytes. The engine never opens sockets itself. */
export interface LensPort {
  /** Fetch one URL, return status and text. */
  fetch(url: string): Promise<{ readonly status: number; readonly text: string; readonly finalUrl: string }>;
  /** Optional: report bytes downloaded for one URL. */
  size?(url: string): Promise<number>;
}

/** Result wrapper the bridge hands back. */
export interface LensFetchResult {
  readonly ok: boolean;
  readonly status: number;
  readonly text: string;
  readonly finalUrl: string;
  readonly fetchedAt: number;
  readonly via: 'port' | 'cache' | 'denied';
  readonly reason?: string;
}

/** One bridge policy: how lens serves other systems. */
export interface LensBridgePolicy {
  readonly id: string;
  readonly name: string;
  readonly purpose: string;
  readonly note: string;
  /** Whether this policy allows serving cached text without re-fetch. */
  readonly serveFromCache: boolean;
  /** Max text bytes handed across the bridge. */
  readonly maxTextBytes: number;
  /** Whether the bridge screens destinations through safe-browse first. */
  readonly screenFirst: boolean;
  /** Decide whether to serve one bridge request. Pure. */
  readonly serve: (url: string, cached: LensPage | undefined, now: number) => { readonly allow: boolean; readonly reason: string };
}

// ---------------------------------------------------------------------------
// Expanded site packs.
// ---------------------------------------------------------------------------

/** One site pack: per-site tuning for reader, pacing, and screening. */
export interface LensSitePack {
  readonly id: string;
  readonly name: string;
  readonly siteClass: string;
  readonly hostHints: readonly string[];
  readonly purpose: string;
  readonly readerProfileId: string;
  readonly pacePerMinute: number;
  readonly breadth: number;
  readonly depth: number;
  /** Extra screening this site class needs. */
  readonly screening: readonly string[];
  readonly notes: readonly string[];
}

// ---------------------------------------------------------------------------
// Counters and state.
// ---------------------------------------------------------------------------

/** Lens engine counters. */
export interface LensCounters {
  readonly sessionsOpened: number;
  readonly navigations: number;
  readonly fetches: number;
  readonly cacheHits: number;
  readonly denials: number;
  readonly downloadsGated: number;
  readonly watchChecks: number;
  readonly changesSurfaced: number;
  readonly bridgeServes: number;
}

export const emptyLensCounters = (): LensCounters => ({
  sessionsOpened: 0,
  navigations: 0,
  fetches: 0,
  cacheHits: 0,
  denials: 0,
  downloadsGated: 0,
  watchChecks: 0,
  changesSurfaced: 0,
  bridgeServes: 0,
});

/** Serializable lens state. */
export interface LensState {
  readonly counters: LensCounters;
  readonly sessions: readonly LensSession[];
  readonly watchTargets: readonly LensWatchTarget[];
  readonly downloads: readonly LensDownloadRecord[];
  readonly bookmarks: readonly LensBookmarkRecord[];
}
