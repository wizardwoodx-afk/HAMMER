/**
 * Moves one tab from page to page: trims the forward stack the way a browser
 * does, records redirect chains hop by hop, and settles status and title when
 * the fetch lands.
 */
import type { LensHistoryEntry, LensNavigateResult, LensTab, LensTabStateValue } from '../types';

// ---------------------------------------------------------------------------
// Prose constants.
// ---------------------------------------------------------------------------

/** What this module is called, for logs and dashboards. */
export const navigateName: string = 'Navigate';

/** One-line statement of what the module does. */
export const navigatePurpose: string =
  'Record one navigation in a tab: cut the forward stack on a fresh move, carry redirect chains forward hop by hop, and keep status and title honest when the page settles.';

/** Operating note for hosts wiring this module. */
export const navigateNote: string =
  'Navigate never touches the network; it records intent and bookkeeping. The port fetch happens elsewhere, and navigateComplete files the outcome.';

/** Why the forward stack is trimmed instead of branched. */
export const navigateTrimNote: string =
  'A new navigation from the past erases the future, exactly as a browser does; branching histories made sense for editors and never for browsing.';

/** Why reload replaces the entry in place. */
export const navigateReloadNote: string =
  'A reload re-observes the same page: the entry keeps its position in the stack while its status and title are reset and re-recorded.';

// ---------------------------------------------------------------------------
// Constants.
// ---------------------------------------------------------------------------

const LOADING: LensTabStateValue = 'loading';
const READY: LensTabStateValue = 'ready';
const FAILED: LensTabStateValue = 'failed';

/** Entries a single tab may keep; the oldest fall off the front when exceeded. */
export const navigateHistoryCap: number = 200;

/** Redirect hops allowed in one chain before the navigation is refused. */
export const navigateMaxRedirectHops: number = 8;

/** Status at navigation time: recorded, observed, not yet known. */
export const navigatePendingStatus: number = 0;

// ---------------------------------------------------------------------------
// URL and entry helpers.
// ---------------------------------------------------------------------------

/** Host of a URL string, lowercased, without userinfo or port. Empty when unparseable. */
export function navigateHostOf(url: string): string {
  const afterScheme = url.includes('://') ? url.slice(url.indexOf('://') + 3) : url;
  const beforePath = afterScheme.split(/[/?#]/)[0];
  const withoutUser = beforePath.includes('@') ? beforePath.slice(beforePath.lastIndexOf('@') + 1) : beforePath;
  const withoutPort = /:\d+$/.test(withoutUser) ? withoutUser.slice(0, withoutUser.lastIndexOf(':')) : withoutUser;
  return withoutPort.trim().toLowerCase();
}

/** True when the URL uses a scheme Lens can navigate: http or https. */
export function navigateSchemeOk(url: string): boolean {
  const match = /^([a-z][a-z0-9+.-]*):\/\//i.exec(url.trim());
  if (match === null) return true; // schemeless URLs normalize to https upstream.
  const scheme = match[1].toLowerCase();
  return scheme === 'http' || scheme === 'https';
}

/** The current history entry, or undefined when the tab has none. */
export function navigateCurrentEntry(tab: LensTab): LensHistoryEntry | undefined {
  if (tab.history.length === 0) return undefined;
  if (tab.historyIndex < 0 || tab.historyIndex >= tab.history.length) return undefined;
  return tab.history[tab.historyIndex];
}

/** True when navigating to url would be a reload of the current entry. */
export function navigateIsReload(tab: LensTab, url: string): boolean {
  const current = navigateCurrentEntry(tab);
  return current !== undefined && current.url === url;
}

/** How many entries sit behind the current position. */
export function navigateBackCount(tab: LensTab): number {
  return Math.max(0, tab.historyIndex);
}

/** How many entries sit ahead of the current position; the forward stack. */
export function navigateForwardCount(tab: LensTab): number {
  return Math.max(0, tab.history.length - 1 - tab.historyIndex);
}

/** Depth summary for dashboards: position, total, back, forward, cap. */
export function navigateProgress(tab: LensTab): {
  readonly position: number;
  readonly total: number;
  readonly back: number;
  readonly forward: number;
  readonly cap: number;
} {
  return {
    position: tab.historyIndex + 1,
    total: tab.history.length,
    back: navigateBackCount(tab),
    forward: navigateForwardCount(tab),
    cap: navigateHistoryCap,
  };
}

/** Length of the redirect run currently ending at the tab's position. */
export function navigateRedirectRun(tab: LensTab): number {
  let run = 0;
  for (let i = tab.historyIndex; i >= 0; i--) {
    const entry = tab.history[i];
    if (entry === undefined) break;
    if (entry.via === 'redirect') run += 1;
    else break;
  }
  return run;
}

/**
 * The redirect chain the result should carry. A plain navigation is a
 * single-hop chain of the destination alone; a redirect navigation collects
 * the run of consecutive redirect entries behind the current position, then
 * appends the destination.
 */
export function navigateChainFor(tab: LensTab, via: LensHistoryEntry['via'], toUrl: string): readonly string[] {
  if (via !== 'redirect') return [toUrl];
  const chain: string[] = [];
  let idx = tab.historyIndex;
  const current = tab.history[idx];
  if (current !== undefined) chain.unshift(current.url);
  let hops = 1;
  while (hops < navigateMaxRedirectHops) {
    const entry = tab.history[idx];
    if (entry === undefined || entry.via !== 'redirect') break;
    const prev = tab.history[idx - 1];
    if (prev === undefined) break;
    chain.unshift(prev.url);
    idx -= 1;
    hops += 1;
  }
  chain.push(toUrl);
  return chain;
}

// ---------------------------------------------------------------------------
// The main entry.
// ---------------------------------------------------------------------------

/**
 * Record one navigation in a tab. Pure: the input tab is never mutated.
 *
 * Browser-faithful behavior:
 * - a fresh navigation truncates the forward stack;
 * - a redirect keeps the chain alive across consecutive hops;
 * - a reload replaces the current entry in place;
 * - the oldest entries fall off when the per-tab cap overflows.
 */
export function navigate(
  tab: LensTab,
  url: string,
  via: LensHistoryEntry['via'],
  at: number,
): { readonly tab: LensTab; readonly result: LensNavigateResult } {
  const trimmedUrl = url.trim();
  if (!navigateSchemeOk(trimmedUrl)) {
    const result: LensNavigateResult = {
      ok: false,
      tabId: tab.id,
      url: trimmedUrl,
      blocked: 'The ' + navigateHostSchemeOf(trimmedUrl) + ' scheme is not navigable; Lens moves over http and https only.',
      redirectChain: [],
    };
    return { tab, result };
  }
  if (trimmedUrl.length === 0) {
    const result: LensNavigateResult = {
      ok: false,
      tabId: tab.id,
      url: '',
      blocked: 'The URL is empty; there is nowhere to navigate.',
      redirectChain: [],
    };
    return { tab, result };
  }
  const beforeForward = navigateForwardCount(tab);
  const reload = navigateIsReload(tab, trimmedUrl);
  const chain = navigateChainFor(tab, via, trimmedUrl);
  if (via === 'redirect' && chain.length - 1 > navigateMaxRedirectHops) {
    const result: LensNavigateResult = {
      ok: false,
      tabId: tab.id,
      url: trimmedUrl,
      blocked:
        'The redirect chain would pass ' + String(chain.length - 1) + ' hops; the cap is ' + String(navigateMaxRedirectHops) +
        ' and the navigation is refused rather than looped.',
      redirectChain: chain,
    };
    return { tab, result };
  }
  if (reload) {
    const current = navigateCurrentEntry(tab);
    const replaced: LensHistoryEntry = {
      url: trimmedUrl,
      title: '',
      at,
      status: navigatePendingStatus,
      via,
    };
    const history = tab.history.map((entry, i) => (i === tab.historyIndex ? replaced : entry));
    const nextTab: LensTab = {
      ...tab,
      state: LOADING,
      url: trimmedUrl,
      title: current !== undefined && current.title.length > 0 ? current.title : tab.title,
      history,
      lastActedAt: at,
    };
    const result: LensNavigateResult = {
      ok: true,
      tabId: tab.id,
      url: trimmedUrl,
      redirectChain: [trimmedUrl],
      reason: 'Reload of the current page; the entry is replaced in place at position ' + String(tab.historyIndex + 1) + ' and the stack keeps its shape.',
    };
    return { tab: nextTab, result };
  }
  const entry: LensHistoryEntry = { url: trimmedUrl, title: '', at, status: navigatePendingStatus, via };
  let history = tab.history.slice(0, tab.historyIndex + 1);
  history = [...history, entry];
  let index = history.length - 1;
  let dropped = 0;
  if (history.length > navigateHistoryCap) {
    dropped = history.length - navigateHistoryCap;
    history = history.slice(dropped);
    index -= dropped;
  }
  const nextTab: LensTab = {
    ...tab,
    state: LOADING,
    url: trimmedUrl,
    title: '',
    history,
    historyIndex: index,
    lastActedAt: at,
  };
  const hopNote =
    via === 'redirect'
      ? 'redirect hop ' + String(Math.max(1, chain.length - 1)) + ' of the current chain; '
      : '';
  const trimNote =
    beforeForward > 0
      ? 'forward stack trimmed of ' + String(beforeForward) + ' entr' + (beforeForward === 1 ? 'y' : 'ies') + '.'
      : 'nothing ahead of it to trim.';
  const capNote = dropped > 0 ? ' ' + String(dropped) + ' oldest entries fell off the ' + String(navigateHistoryCap) + '-entry cap.' : '';
  const result: LensNavigateResult = {
    ok: true,
    tabId: tab.id,
    url: trimmedUrl,
    redirectChain: chain,
    reason:
      'Navigation to ' + trimmedUrl + ' recorded at position ' + String(index + 1) + ' of ' + String(history.length) + '; ' +
      hopNote + trimNote + capNote,
  };
  return { tab: nextTab, result };
}

/** Scheme word for a refusal line; 'unknown' when the URL has no scheme at all. */
function navigateHostSchemeOf(url: string): string {
  const match = /^([a-z][a-z0-9+.-]*):\/\//i.exec(url.trim());
  return match === null ? 'unknown' : match[1].toLowerCase();
}

// ---------------------------------------------------------------------------
// Settling: status and title recording.
// ---------------------------------------------------------------------------

/**
 * File the outcome of the in-flight load: record status and title on the
 * current entry and move the tab to ready, or to failed on a hard status.
 * Pure; the tab comes back unchanged when it has no current entry.
 */
export function navigateComplete(
  tab: LensTab,
  status: number,
  title: string,
  at: number,
): LensTab {
  const current = navigateCurrentEntry(tab);
  if (current === undefined) return tab;
  const settled: LensHistoryEntry = {
    ...current,
    status,
    title: title.length > 0 ? title : current.title,
  };
  const history = tab.history.map((entry, i) => (i === tab.historyIndex ? settled : entry));
  const state: LensTabStateValue = status >= 400 ? FAILED : READY;
  return {
    ...tab,
    state,
    title: settled.title,
    history,
    lastActedAt: at,
  };
}

/** Prose for a settled status, used by receipts and reports. */
export function navigateStatusLine(status: number): string {
  if (status === navigatePendingStatus) return 'status pending; the page has not settled yet';
  if (status >= 200 && status < 300) return 'status ' + String(status) + '; the page landed';
  if (status >= 300 && status < 400) return 'status ' + String(status) + '; the server redirected';
  if (status === 404) return 'status 404; the page is gone';
  if (status >= 400 && status < 500) return 'status ' + String(status) + '; the request was refused';
  if (status >= 500) return 'status ' + String(status) + '; the server stumbled';
  return 'status ' + String(status) + '; outside the usual bands';
}

// ---------------------------------------------------------------------------
// View helpers for reports and the bridge.
// ---------------------------------------------------------------------------

/** True when navigating to url would jump to a different host than the current page. */
export function navigateCrossesHost(tab: LensTab, url: string): boolean {
  const current = navigateCurrentEntry(tab);
  if (current === undefined) return true;
  return navigateHostOf(current.url) !== navigateHostOf(url);
}

/** The most recent entries, oldest first, each as one printable line. */
export function navigateHistoryTail(tab: LensTab, count: number): readonly string[] {
  const take = Math.max(0, count);
  const start = Math.max(0, tab.history.length - take);
  const lines: string[] = [];
  for (let i = start; i < tab.history.length; i++) {
    const entry = tab.history[i];
    const marker = i === tab.historyIndex ? ' ->' : '   ';
    lines.push(
      marker + ' ' + entry.url + ' — ' + navigateStatusLine(entry.status) + ', ' + String(entry.via) + ', at ' + String(entry.at),
    );
  }
  return lines;
}

/** Entries fit to hand across the bridge: url, status, title, and a plain via label. */
export function navigateEntriesForBridge(tab: LensTab): readonly {
  readonly url: string;
  readonly title: string;
  readonly status: number;
  readonly at: number;
  readonly via: string;
}[] {
  return tab.history.map((entry) => ({
    url: entry.url,
    title: entry.title,
    status: entry.status,
    at: entry.at,
    via: entry.via,
  }));
}

/** Batch receipt for a run of navigations, refusals spelled out. */
export function navigateRunSummary(results: readonly LensNavigateResult[]): readonly string[] {
  const lines: string[] = [];
  let recorded = 0;
  let refused = 0;
  for (const result of results) {
    if (result.ok) recorded += 1;
    else refused += 1;
  }
  lines.push('Navigate run: ' + String(recorded) + ' recorded, ' + String(refused) + ' refused.');
  for (const result of results) {
    if (!result.ok) lines.push('  refused ' + result.url + ': ' + (result.blocked ?? 'no reason recorded'));
  }
  return lines;
}

// ---------------------------------------------------------------------------
// Explanation helpers.
// ---------------------------------------------------------------------------

/** Turn a navigation receipt into operator-facing lines. */
export function navigateExplain(result: LensNavigateResult): readonly string[] {
  if (!result.ok) return [result.blocked ?? 'The navigation was refused without a recorded reason.'];
  const lines: string[] = [result.reason ?? 'The navigation was recorded without a note.'];
  if (result.redirectChain.length > 1) {
    lines.push('Redirect chain, oldest first: ' + result.redirectChain.join(' -> ') + '.');
  }
  return lines;
}

/** One-line receipt for logs: destination, kind, and outcome. */
export function navigateLine(result: LensNavigateResult): string {
  if (!result.ok) return 'refused ' + result.url + ': ' + (result.blocked ?? 'no reason');
  const kind = result.redirectChain.length > 1 ? 'redirected' : 'recorded';
  return kind + ' ' + result.url + ' in ' + result.tabId;
}

// ---------------------------------------------------------------------------
// Worked examples. Each is deterministic; run the function on the input and
// compare with the expectation.
// ---------------------------------------------------------------------------

/** A tab fixture with three entries and the middle one current. */
export function navigateExampleTab(): LensTab {
  const entries: readonly LensHistoryEntry[] = [
    { url: 'https://example.com/harbor', title: 'Harbor rules', at: 1_737_679_200_000, status: 200, via: 'typed' },
    { url: 'https://example.com/harbor/tides', title: 'Tide tables', at: 1_737_679_260_000, status: 200, via: 'link' },
    { url: 'https://example.com/harbor/dinghies', title: 'Dinghy registry', at: 1_737_679_320_000, status: 200, via: 'link' },
  ];
  return {
    id: 'tab-ex-nav',
    sessionId: 'session-ex-nav',
    state: 'ready',
    url: entries[2].url,
    title: entries[2].title,
    history: entries,
    historyIndex: 1,
    openedAt: 1_737_679_200_000,
    lastActedAt: 1_737_679_320_000,
    note: 'checking mooring fees before the trip',
  };
}

/** The worked examples, each annotated with what the call should produce. */
export const navigateExamples: readonly {
  readonly label: string;
  readonly url: string;
  readonly via: LensHistoryEntry['via'];
  readonly at: number;
  readonly expect: string;
}[] = [
  {
    label: 'fresh navigation from the past trims the forward stack',
    url: 'https://example.com/harbor/moorings',
    via: 'link',
    at: 1_737_679_380_000,
    expect:
      'The dinghy-registry entry ahead of the current position is gone; the stack ends at the new moorings entry and the tab is loading with a pending status.',
  },
  {
    label: 'redirect hop extends the chain',
    url: 'https://example.com/harbor/moorings/fees',
    via: 'redirect',
    at: 1_737_679_440_000,
    expect:
      'The result chain runs from the tide-tables entry through moorings to fees; each hop records one redirect entry in the stack.',
  },
  {
    label: 'reload replaces the current entry in place',
    url: 'https://example.com/harbor/tides',
    via: 'reload',
    at: 1_737_679_500_000,
    expect:
      'The stack keeps three entries; the current one is reset to pending status and the receipt says the shape was preserved.',
  },
  {
    label: 'non-web scheme is refused',
    url: 'data:text/html,hello',
    via: 'link',
    at: 1_737_679_560_000,
    expect:
      'The tab comes back untouched and the result carries the scheme refusal; nothing enters the history stack.',
  },
];

/** What the example tab looks like after example 1, as a checkable summary. */
export function navigateExampleOutcome(): readonly string[] {
  const tab = navigateExampleTab();
  const moved = navigate(tab, 'https://example.com/harbor/moorings', 'link', 1_737_679_380_000);
  const progress = navigateProgress(moved.tab);
  return [
    'position ' + String(progress.position) + ' of ' + String(progress.total),
    'forward ' + String(progress.forward),
    'state ' + moved.tab.state,
    'status ' + String(moved.tab.history[progress.position - 1].status),
  ];
}
