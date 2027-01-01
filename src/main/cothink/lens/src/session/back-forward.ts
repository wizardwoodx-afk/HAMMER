/**
 * Walks a tab's history stack: back and forward one entry at a time, no-ops at
 * the edges with a reason, and restores each entry's recorded title and status
 * on arrival.
 */
import type { LensHistoryEntry, LensNavigateResult, LensTab, LensTabStateValue } from '../types';

// ---------------------------------------------------------------------------
// Prose constants.
// ---------------------------------------------------------------------------

/** What this module is called, for logs and dashboards. */
export const backForwardName: string = 'Back Forward';

/** One-line statement of what the module does. */
export const backForwardPurpose: string =
  'Move a tab through its own history: back and forward one entry at a time, quiet no-ops at the edges, and cached titles and statuses restored on arrival.';

/** Operating note for hosts wiring this module. */
export const backForwardNote: string =
  'Traversal never refetches; the entry already carries the status and title observed when the page last settled, so the tab returns to ready straight away unless the entry was never settled.';

/** Why edge cases answer rather than throw. */
export const backForwardEdgeNote: string =
  'Going back at the first entry or forward at the last is a no-op with a reason, not an error; the tab keeps its state and the receipt explains the boundary.';

/** What state preservation means here. */
export const backForwardPreserveNote: string =
  'The stack is untouched by traversal: entries, notes, and positions survive, and only the current index moves.';

/** Why unsettled entries behave differently on arrival. */
export const backForwardPendingNote: string =
  'An entry whose status is still the pending marker never observed a settled page, so traversal onto it reports loading instead of claiming a cache hit it cannot back.';

// ---------------------------------------------------------------------------
// Constants.
// ---------------------------------------------------------------------------

const READY: LensTabStateValue = 'ready';
const LOADING: LensTabStateValue = 'loading';

// ---------------------------------------------------------------------------
// Edge checks and peeks.
// ---------------------------------------------------------------------------

/** True when the tab can move back one entry. */
export function backForwardCanGoBack(tab: LensTab): boolean {
  return tab.history.length > 0 && tab.historyIndex > 0;
}

/** True when the tab can move forward one entry. */
export function backForwardCanGoForward(tab: LensTab): boolean {
  return tab.history.length > 0 && tab.historyIndex < tab.history.length - 1;
}

/** The entry one step back, or undefined when at the edge. */
export function backForwardPeekBack(tab: LensTab): LensHistoryEntry | undefined {
  if (!backForwardCanGoBack(tab)) return undefined;
  return tab.history[tab.historyIndex - 1];
}

/** The entry one step forward, or undefined when at the edge. */
export function backForwardPeekForward(tab: LensTab): LensHistoryEntry | undefined {
  if (!backForwardCanGoForward(tab)) return undefined;
  return tab.history[tab.historyIndex + 1];
}

/** The current entry, or undefined when the tab has none. */
export function backForwardCurrent(tab: LensTab): LensHistoryEntry | undefined {
  if (tab.history.length === 0) return undefined;
  if (tab.historyIndex < 0 || tab.historyIndex >= tab.history.length) return undefined;
  return tab.history[tab.historyIndex];
}

/** The neighbors of the current position: back, current, forward. */
export function backForwardNeighbors(tab: LensTab): {
  readonly back: LensHistoryEntry | undefined;
  readonly current: LensHistoryEntry | undefined;
  readonly forward: LensHistoryEntry | undefined;
} {
  return {
    back: backForwardPeekBack(tab),
    current: backForwardCurrent(tab),
    forward: backForwardPeekForward(tab),
  };
}

/** Distance summary for dashboards: entries behind, ahead, and total. */
export function backForwardDistance(tab: LensTab): {
  readonly behind: number;
  readonly ahead: number;
  readonly total: number;
} {
  return {
    behind: Math.max(0, tab.historyIndex),
    ahead: Math.max(0, tab.history.length - 1 - tab.historyIndex),
    total: tab.history.length,
  };
}

/** How many entries were reached by traversal rather than a fresh navigation. */
export function backForwardTraversalCount(tab: LensTab): number {
  let count = 0;
  for (const entry of tab.history) {
    if (entry.via === 'back' || entry.via === 'forward') count += 1;
  }
  return count;
}

// ---------------------------------------------------------------------------
// The main entries.
// ---------------------------------------------------------------------------

/**
 * Go back one entry. Pure. At the earliest entry this is a no-op with a
 * reason; otherwise the current index moves and the arrival entry supplies
 * the tab's url, title, and state.
 */
export function goBack(tab: LensTab, at: number): { readonly tab: LensTab; readonly result: LensNavigateResult } {
  return backForwardJump(tab, -1, at);
}

/**
 * Go forward one entry. Pure. At the latest entry this is a no-op with a
 * reason; otherwise the current index moves and the arrival entry supplies
 * the tab's url, title, and state.
 */
export function goForward(tab: LensTab, at: number): { readonly tab: LensTab; readonly result: LensNavigateResult } {
  return backForwardJump(tab, 1, at);
}

/**
 * Move an arbitrary offset through the stack, clamped to the edges. Offset
 * +1 is forward, -1 is back, -3 is three entries back. Pure.
 */
export function backForwardJump(
  tab: LensTab,
  offset: number,
  at: number,
): { readonly tab: LensTab; readonly result: LensNavigateResult } {
  if (tab.history.length === 0) {
    const result: LensNavigateResult = {
      ok: false,
      tabId: tab.id,
      url: tab.url,
      blocked: 'The tab has no history to traverse; it has never loaded a page.',
      redirectChain: [],
    };
    return { tab, result };
  }
  const target = tab.historyIndex + offset;
  if (target < 0 || target >= tab.history.length) {
    const boundary =
      target < 0
        ? 'already at the earliest entry in this tab; nothing to go back to.'
        : 'already at the latest entry in this tab; nothing to go forward to.';
    const result: LensNavigateResult = {
      ok: false,
      tabId: tab.id,
      url: tab.url,
      blocked: 'Traversal refused: ' + boundary,
      redirectChain: [],
    };
    return { tab, result };
  }
  const arrival = tab.history[target];
  const settled = arrival.status !== navigatePendingStatus;
  const direction = offset < 0 ? 'back' : 'forward';
  const nextTab: LensTab = {
    ...tab,
    state: settled ? READY : LOADING,
    url: arrival.url,
    title: arrival.title,
    historyIndex: target,
    lastActedAt: at,
  };
  const behind = Math.max(0, target);
  const ahead = Math.max(0, tab.history.length - 1 - target);
  const note = settled
    ? 'moved ' + direction + ' one entry to ' + arrival.url + '; ' + String(behind) + ' behind, ' + String(ahead) + ' ahead, title and status restored from the cache.'
    : 'moved ' + direction + ' one entry to ' + arrival.url + '; that entry was never settled, so the tab returns to loading.';
  const result: LensNavigateResult = {
    ok: true,
    tabId: tab.id,
    url: arrival.url,
    redirectChain: [arrival.url],
    reason: note,
  };
  return { tab: nextTab, result };
}

/** Status marker for an entry whose page never settled: recorded as pending. */
const navigatePendingStatus = 0;

// ---------------------------------------------------------------------------
// Crash recovery and targeted rewinds.
// ---------------------------------------------------------------------------

/**
 * Walk back through the stack looking for the first entry whose url starts
 * with the given prefix, then land there. Useful for "back to the search
 * results" style jumps. Pure; returns a no-op receipt when no entry matches.
 */
export function backForwardRewindTo(tab: LensTab, urlPrefix: string, at: number): { readonly tab: LensTab; readonly result: LensNavigateResult } {
  const prefix = urlPrefix.trim();
  for (let i = tab.historyIndex - 1; i >= 0; i--) {
    const entry = tab.history[i];
    if (entry !== undefined && entry.url.startsWith(prefix)) {
      const step = i - tab.historyIndex;
      return backForwardJump(tab, step, at);
    }
  }
  const result: LensNavigateResult = {
    ok: false,
    tabId: tab.id,
    url: tab.url,
    blocked: 'No earlier entry starts with ' + prefix + '; the stack does not reach that page.',
    redirectChain: [],
  };
  return { tab, result };
}

/**
 * One recovery move out of a crashed renderer: go back to the previous entry
 * and rebuild from the cache. When the tab is not crashed this refuses with
 * the honest reason. Pure.
 */
export function backForwardCrashRecovery(tab: LensTab, at: number): { readonly tab: LensTab; readonly result: LensNavigateResult } {
  if (tab.state !== 'crashed') {
    const result: LensNavigateResult = {
      ok: false,
      tabId: tab.id,
      url: tab.url,
      blocked: 'The tab has not crashed; recovery moves are for crashed renderers.',
      redirectChain: [],
    };
    return { tab, result };
  }
  if (!backForwardCanGoBack(tab)) {
    const result: LensNavigateResult = {
      ok: false,
      tabId: tab.id,
      url: tab.url,
      blocked: 'The renderer crashed and there is no earlier entry to rebuild from; close the tab or navigate somewhere fresh.',
      redirectChain: [],
    };
    return { tab, result };
  }
  const moved = goBack(tab, at);
  const result: LensNavigateResult = {
    ...moved.result,
    reason: 'Recovery from the crashed renderer: ' + (moved.result.reason ?? 'moved back one entry.'),
  };
  return { tab: moved.tab, result };
}

/** Distribution of arrival kinds across the stack, for hygiene lines. */
export function backForwardViaHistogram(tab: LensTab): readonly { readonly via: string; readonly count: number }[] {
  const counts = new Map<string, number>();
  for (const entry of tab.history) {
    counts.set(entry.via, (counts.get(entry.via) ?? 0) + 1);
  }
  const order: readonly string[] = ['typed', 'link', 'redirect', 'back', 'forward', 'reload', 'bridge'];
  const lines: { readonly via: string; readonly count: number }[] = [];
  for (const via of order) {
    const count = counts.get(via);
    if (count !== undefined) lines.push({ via, count });
  }
  return lines;
}

/** One prose line about how this tab's stack was built. */
export function backForwardBuildLine(tab: LensTab): string {
  const histogram = backForwardViaHistogram(tab);
  if (histogram.length === 0) return 'The stack is empty; nothing has loaded in this tab yet.';
  const parts = histogram.map((row) => String(row.count) + ' ' + row.via);
  return 'Stack of ' + String(tab.history.length) + ' built from ' + parts.join(', ') + '.';
}

/** Where the tab sits on its stack, in one word, for lines and dashboards. */
export function backForwardBoundaryLabel(tab: LensTab): 'empty' | 'earliest' | 'latest' | 'middle' {
  if (tab.history.length === 0) return 'empty';
  if (tab.historyIndex <= 0) return 'earliest';
  if (tab.historyIndex >= tab.history.length - 1) return 'latest';
  return 'middle';
}

/** A crashed-tab fixture for the recovery example below. */
export function backForwardExampleCrashedTab(): LensTab {
  const base = backForwardExampleTab();
  const entries = base.history;
  return {
    ...base,
    id: 'tab-ex-bf-crashed',
    state: 'crashed',
    url: entries[2].url,
    title: entries[2].title,
    historyIndex: 2,
  };
}

// ---------------------------------------------------------------------------
// Explanation helpers.
// ---------------------------------------------------------------------------

/** Turn a traversal receipt into operator-facing lines. */
export function backForwardExplain(result: LensNavigateResult): readonly string[] {
  if (!result.ok) return [result.blocked ?? 'The traversal did not happen; no reason was recorded.'];
  return [result.reason ?? 'The traversal happened without a note.'];
}

/** One-line receipt for logs. */
export function backForwardLine(result: LensNavigateResult): string {
  if (!result.ok) return 'held at ' + result.url + ': ' + (result.blocked ?? 'boundary');
  return 'traversed to ' + result.url + ' in ' + result.tabId;
}

/**
 * A dry-run plan for a traversal session: which moves are possible and what
 * each would land on. Pure; nothing changes.
 */
export function backForwardPlan(tab: LensTab): readonly string[] {
  const lines: string[] = [];
  const back = backForwardPeekBack(tab);
  const forward = backForwardPeekForward(tab);
  if (back !== undefined) {
    lines.push('back: ' + back.url + ' — ' + back.title + ', ' + String(back.via));
  } else {
    lines.push('back: none; the tab sits at its earliest entry.');
  }
  if (forward !== undefined) {
    lines.push('forward: ' + forward.url + ' — ' + forward.title + ', ' + String(forward.via));
  } else {
    lines.push('forward: none; the tab sits at its latest entry.');
  }
  const distance = backForwardDistance(tab);
  lines.push(
    'stack: ' + String(distance.behind) + ' behind, ' + String(distance.ahead) + ' ahead, ' + String(distance.total) + ' entries total.',
  );
  return lines;
}

// ---------------------------------------------------------------------------
// Worked examples. Each is deterministic; run the function on the input and
// compare with the expectation.
// ---------------------------------------------------------------------------

/** A tab fixture mid-stack: three entries, the middle one current. */
export function backForwardExampleTab(): LensTab {
  const entries: readonly LensHistoryEntry[] = [
    { url: 'https://example.com/harbor', title: 'Harbor rules', at: 1_737_679_200_000, status: 200, via: 'typed' },
    { url: 'https://example.com/harbor/tides', title: 'Tide tables', at: 1_737_679_260_000, status: 200, via: 'link' },
    { url: 'https://example.com/harbor/dinghies', title: 'Dinghy registry', at: 1_737_679_320_000, status: 200, via: 'link' },
  ];
  return {
    id: 'tab-ex-bf',
    sessionId: 'session-ex-bf',
    state: 'ready',
    url: entries[1].url,
    title: entries[1].title,
    history: entries,
    historyIndex: 1,
    openedAt: 1_737_679_200_000,
    lastActedAt: 1_737_679_320_000,
    note: 'the mooring-fee question is still open',
  };
}

/** A tab whose middle entry never settled: status stays at the pending marker. */
export function backForwardExampleUnsettledTab(): LensTab {
  const entries: readonly LensHistoryEntry[] = [
    { url: 'https://example.com/one', title: 'One', at: 1_737_679_200_000, status: 200, via: 'typed' },
    { url: 'https://example.com/two', title: '', at: 1_737_679_260_000, status: 0, via: 'link' },
    { url: 'https://example.com/three', title: 'Three', at: 1_737_679_320_000, status: 200, via: 'link' },
  ];
  return {
    id: 'tab-ex-bf-unsettled',
    sessionId: 'session-ex-bf',
    state: 'ready',
    url: entries[2].url,
    title: entries[2].title,
    history: entries,
    historyIndex: 2,
    openedAt: 1_737_679_200_000,
    lastActedAt: 1_737_679_320_000,
    note: '',
  };
}

/** The worked examples, each annotated with what the call should produce. */
export const backForwardExamples: readonly {
  readonly label: string;
  readonly move: 'back' | 'forward';
  readonly useUnsettled: boolean;
  readonly at: number;
  readonly expect: string;
}[] = [
  {
    label: 'back from the middle lands on the harbor rules entry',
    move: 'back',
    useUnsettled: false,
    at: 1_737_679_380_000,
    expect:
      'The tab moves to the first entry, keeps three entries in the stack, restores the Harbor rules title and its 200 status, and the receipt counts zero behind and two ahead.',
  },
  {
    label: 'back at the earliest entry is a quiet no-op',
    move: 'back',
    useUnsettled: false,
    at: 1_737_679_440_000,
    expect:
      'After one back move, another back move refuses with the earliest-entry line; the tab and its stack are returned exactly as they were.',
  },
  {
    label: 'forward through the stack restores the later entries',
    move: 'forward',
    useUnsettled: false,
    at: 1_737_679_500_000,
    expect:
      'From the earliest entry, forward lands on tide tables and a second forward lands on the dinghy registry; titles and statuses carry over each time.',
  },
  {
    label: 'forward at the latest entry is a quiet no-op',
    move: 'forward',
    useUnsettled: false,
    at: 1_737_679_560_000,
    expect:
      'The receipt explains the boundary and the tab stays put; no fetch is implied and no entry changes.',
  },
  {
    label: 'back onto an unsettled entry returns the tab to loading',
    move: 'back',
    useUnsettled: true,
    at: 1_737_679_620_000,
    expect:
      'The arrival entry has a pending status, so the tab moves to loading and the receipt says the page was never settled rather than claiming a cache hit.',
  },
  {
    label: 'recovery from a crashed renderer rebuilds the previous page',
    move: 'back',
    useUnsettled: false,
    at: 1_737_679_680_000,
    expect:
      'On the crashed fixture the recovery move goes back one entry from the dinghy registry, restores the tide-tables title and status, and the receipt opens with the recovery note.',
  },
];

/** Walk the example stack and print where each move lands, for eyeballing. */
export function backForwardExampleWalk(): readonly string[] {
  const lines: string[] = [];
  let tab = backForwardExampleTab();
  const first = goBack(tab, 1_737_679_380_000);
  tab = first.tab;
  lines.push('back 1: ' + tab.url + ' — ' + (first.result.ok ? 'moved' : 'held'));
  const second = goBack(tab, 1_737_679_440_000);
  tab = second.tab;
  lines.push('back 2: ' + tab.url + ' — ' + (second.result.ok ? 'moved' : 'held') + (second.result.ok ? '' : ' (edge)'));
  const third = goForward(tab, 1_737_679_500_000);
  tab = third.tab;
  lines.push('forward 1: ' + tab.url + ' — ' + (third.result.ok ? 'moved' : 'held'));
  return lines;
}
