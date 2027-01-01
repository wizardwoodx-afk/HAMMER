/**
 * Turns one session snapshot into house-voice lines and a small stats block:
 * what is open, what the budget looks like, and what belongs on the watch
 * list. Deterministic; the clock comes from the session itself.
 */
import type { LensSession, LensTab } from '../types';

// ---------------------------------------------------------------------------
// Prose constants.
// ---------------------------------------------------------------------------

/** What this module is called, for logs and dashboards. */
export const sessionReportName: string = 'Session Report';

/** One-line statement of what the module does. */
export const sessionReportPurpose: string =
  'Say how a session is doing in a handful of lines: tab count, budget burn, and a watch list that names only what actually needs a hand.';

/** Why the report leads with the numbers. */
export const sessionReportOrderNote: string =
  'The headline comes first, the per-tab lines next, the budget line after, and the watch list last; the most useful sentence always lands before the detail.';

/** Why the watch list is short by design. */
export const sessionReportWatchNote: string =
  'A watch list with nothing on it says none, in two words; a list grows only for crashed renderers, stuck loads, stale failures, and a spent budget, never for taste.';

/** Why the stats block has no clock parameter. */
export const sessionReportStatsNote: string =
  'sessionStats measures age to the session last action, so the call needs no clock; use sessionStatsFor when a live age against now is wanted.';

// ---------------------------------------------------------------------------
// Stats.
// ---------------------------------------------------------------------------

/** The stats block for one session, age measured to the last session action. */
export function sessionStats(session: LensSession): {
  readonly tabs: number;
  readonly fetchUsed: number;
  readonly fetchBudget: number;
  readonly ageMinutes: number;
} {
  return {
    tabs: session.tabs.length,
    fetchUsed: session.fetchUsed,
    fetchBudget: session.fetchBudget,
    ageMinutes: sessionStatsAgeMinutes(session, session.lastActedAt),
  };
}

/** The same stats with an explicit clock, for a live age against now. */
export function sessionStatsFor(session: LensSession, now: number): {
  readonly tabs: number;
  readonly fetchUsed: number;
  readonly fetchBudget: number;
  readonly ageMinutes: number;
} {
  return {
    tabs: session.tabs.length,
    fetchUsed: session.fetchUsed,
    fetchBudget: session.fetchBudget,
    ageMinutes: sessionStatsAgeMinutes(session, now),
  };
}

/** Age in whole minutes between the session opening and the given clock, clamped at zero. */
export function sessionStatsAgeMinutes(session: LensSession, now: number): number {
  return Math.max(0, Math.floor((now - session.openedAt) / 60_000));
}

/** Fetches remaining, clamped at zero; shared by the budget and watch lines. */
export function sessionStatsRemaining(session: LensSession): number {
  return Math.max(0, session.fetchBudget - session.fetchUsed);
}

// ---------------------------------------------------------------------------
// Watch list.
// ---------------------------------------------------------------------------

/** Milliseconds a load may sit before the report calls it stuck. */
export const sessionReportStuckLoadMs: number = 30_000;

/** One watch item: the line plus the kind, so hosts can filter. */
export interface SessionWatchItem {
  readonly kind: 'crashed' | 'stuck' | 'failed-stale' | 'budget-spent' | 'suspended';
  readonly line: string;
}

/** The watch items for a session, in the order the report prints them. Pure. */
export function sessionWatchList(session: LensSession, now: number): readonly SessionWatchItem[] {
  const items: SessionWatchItem[] = [];
  if (session.state === 'suspended') {
    items.push({ kind: 'suspended', line: 'the session is suspended and its tabs are asleep' });
  }
  for (const tab of session.tabs) {
    if (tab.state === 'crashed') {
      items.push({ kind: 'crashed', line: 'tab ' + tab.id + ' crashed; recover it or close it' });
      continue;
    }
    if (tab.state === 'loading' && now - tab.lastActedAt > sessionReportStuckLoadMs) {
      items.push({
        kind: 'stuck',
        line: 'tab ' + tab.id + ' has been loading for ' + String(Math.floor((now - tab.lastActedAt) / 1000)) + 's; fail it or reload it',
      });
      continue;
    }
    if (tab.state === 'failed' && now - tab.lastActedAt > 10 * 60_000) {
      items.push({ kind: 'failed-stale', line: 'tab ' + tab.id + ' failed ' + String(Math.floor((now - tab.lastActedAt) / 60_000)) + ' minutes ago and nobody looked' });
    }
  }
  if (session.fetchUsed >= session.fetchBudget) {
    items.push({ kind: 'budget-spent', line: 'the fetch budget is spent at ' + String(session.fetchUsed) + ' of ' + String(session.fetchBudget) });
  }
  return items;
}

/** The watch-list label for the headline: none, one item, or a count. */
export function sessionWatchLabel(count: number): string {
  if (count === 0) return 'none';
  if (count === 1) return '1 item';
  return String(count) + ' items';
}

// ---------------------------------------------------------------------------
// Report lines.
// ---------------------------------------------------------------------------

/** The headline: tab count and budget burn in one sentence. */
export function sessionReportHeadline(session: LensSession): string {
  const tabs = session.tabs.length;
  const tabWord = tabs === 1 ? '1 tab' : String(tabs) + ' tabs';
  return (
    'Open ' + tabWord + ', ' + String(session.fetchUsed) + ' of ' + String(session.fetchBudget) + ' fetches used.'
  );
}

/** One line per tab, numbered, with the state and the stack depth. */
export function sessionReportTabLine(tab: LensTab, index: number): string {
  const numberPart = String(index + 1) + '.';
  const urlPart = tab.url.length > 0 ? tab.url : 'no page yet';
  const depthPart = tab.history.length === 1 ? '1 entry' : String(tab.history.length) + ' entries';
  const notePart = tab.note.trim().length > 0 ? ', note set' : '';
  return numberPart + ' [' + tab.state + '] ' + urlPart + ' — ' + depthPart + notePart;
}

/** The budget line: used, remaining, and the band word. */
export function sessionReportBudgetLine(session: LensSession): string {
  const remaining = sessionStatsRemaining(session);
  const percent = session.fetchBudget <= 0 ? 100 : Math.round((session.fetchUsed / session.fetchBudget) * 100);
  const band = percent >= 100 ? 'spent' : percent >= 80 ? 'warn' : percent >= 50 ? 'warm' : 'calm';
  return (
    'Budget: ' + String(session.fetchUsed) + ' of ' + String(session.fetchBudget) + ' fetches used, ' + String(remaining) +
    ' remain (' + String(percent) + '%, band ' + band + ').'
  );
}

/** The age-and-label line under the headline. */
export function sessionReportIdentityLine(session: LensSession, now: number): string {
  const age = sessionStatsAgeMinutes(session, now);
  return 'Session ' + session.label + ' (' + session.id + '), state ' + session.state + ', ' + String(age) + 'm old.';
}

/** The bottom line: one sentence about whether anything needs a hand. */
export function sessionReportBottomLine(watchCount: number): string {
  if (watchCount === 0) return 'Nothing needs a hand; the session can keep running as it is.';
  if (watchCount === 1) return 'One thing on the watch list; handle it when you are ready.';
  return String(watchCount) + ' things on the watch list; the crashed ones matter most.';
}

/**
 * The full report for one session, in house voice. The clock is the
 * session's own last action, so the call needs no parameter; use
 * sessionReportFor when a live clock is wanted.
 */
export function sessionReport(session: LensSession): string[] {
  return sessionReportFor(session, session.lastActedAt);
}

/** The full report against an explicit clock. Pure. */
export function sessionReportFor(session: LensSession, now: number): string[] {
  const lines: string[] = [];
  lines.push(sessionReportIdentityLine(session, now));
  lines.push(sessionReportHeadline(session));
  for (let i = 0; i < session.tabs.length; i++) {
    lines.push(sessionReportTabLine(session.tabs[i], i));
  }
  lines.push(sessionReportBudgetLine(session));
  const watch = sessionWatchList(session, now);
  lines.push('Watch list: ' + sessionWatchLabel(watch.length) + '.');
  for (const item of watch) {
    lines.push('  - ' + item.line + '.');
  }
  lines.push(sessionReportBottomLine(watch.length));
  return lines;
}

/**
 * The one-line variant, exactly the shape the house uses in status pings:
 * "Open 3 tabs, 12 of 40 fetches used. Watch list: none."
 */
export function sessionReportOneLine(session: LensSession): string {
  const watch = sessionWatchList(session, session.lastActedAt);
  return sessionReportHeadline(session) + ' Watch list: ' + sessionWatchLabel(watch.length) + '.';
}

// ---------------------------------------------------------------------------
// Batch views.
// ---------------------------------------------------------------------------

/** One line per session in a set, for the sessions overview. */
export function sessionReportOverview(sessions: readonly LensSession[]): string[] {
  const lines: string[] = [];
  lines.push(String(sessions.length) + ' session(s) on record.');
  for (const session of sessions) {
    lines.push('  ' + session.label + ' (' + session.id + '): ' + sessionReportOneLine(session));
  }
  return lines;
}

/** Totals across sessions: tabs, fetches, spent sessions. */
export function sessionReportTotals(sessions: readonly LensSession[]): {
  readonly sessions: number;
  readonly tabs: number;
  readonly fetchUsed: number;
  readonly fetchBudget: number;
  readonly spentSessions: number;
} {
  let tabs = 0;
  let fetchUsed = 0;
  let fetchBudget = 0;
  let spentSessions = 0;
  for (const session of sessions) {
    tabs += session.tabs.length;
    fetchUsed += session.fetchUsed;
    fetchBudget += session.fetchBudget;
    if (session.fetchUsed >= session.fetchBudget) spentSessions += 1;
  }
  return { sessions: sessions.length, tabs, fetchUsed, fetchBudget, spentSessions };
}

/** The totals as one prose line. */
export function sessionReportTotalsLine(sessions: readonly LensSession[]): string {
  const totals = sessionReportTotals(sessions);
  return (
    'Across ' + String(totals.sessions) + ' session(s): ' + String(totals.tabs) + ' tab(s), ' + String(totals.fetchUsed) +
    ' of ' + String(totals.fetchBudget) + ' fetches used, ' + String(totals.spentSessions) + ' session(s) spent.'
  );
}

// ---------------------------------------------------------------------------
// Worked examples. Each is deterministic; run the function on the input and
// compare with the expectation.
// ---------------------------------------------------------------------------

/** A three-tab session with a healthy budget and no watch items. */
export function sessionReportExampleHealthy(): LensSession {
  const open = 1_737_679_200_000;
  const last = open + 18 * 60_000;
  const tabs: readonly LensTab[] = [
    {
      id: 'tab-ex-rep-1',
      sessionId: 'session-ex-rep',
      state: 'ready',
      url: 'https://example.com/harbor/tides',
      title: 'Tide tables',
      history: [
        { url: 'https://example.com/harbor/tides', title: 'Tide tables', at: open, status: 200, via: 'typed' },
        { url: 'https://example.com/harbor/tides/spring', title: 'Spring tides', at: open + 4 * 60_000, status: 200, via: 'link' },
        { url: 'https://example.com/harbor/tides/moon', title: 'Moon tables', at: open + 8 * 60_000, status: 200, via: 'link' },
      ],
      historyIndex: 2,
      openedAt: open,
      lastActedAt: last - 2 * 60_000,
      note: 'spring-tide column is the one that matters',
    },
    {
      id: 'tab-ex-rep-2',
      sessionId: 'session-ex-rep',
      state: 'ready',
      url: 'https://example.com/harbor/moorings',
      title: 'Mooring fees',
      history: [{ url: 'https://example.com/harbor/moorings', title: 'Mooring fees', at: open + 6 * 60_000, status: 200, via: 'typed' }],
      historyIndex: 0,
      openedAt: open + 6 * 60_000,
      lastActedAt: last - 5 * 60_000,
      note: '',
    },
    {
      id: 'tab-ex-rep-3',
      sessionId: 'session-ex-rep',
      state: 'empty',
      url: '',
      title: '',
      history: [],
      historyIndex: 0,
      openedAt: open + 10 * 60_000,
      lastActedAt: open + 10 * 60_000,
      note: '',
    },
  ];
  return {
    id: 'session-ex-rep',
    state: 'active',
    label: 'morning research',
    tabs,
    activeTabId: 'tab-ex-rep-1',
    openedAt: open,
    lastActedAt: last,
    fetchBudget: 40,
    fetchUsed: 12,
  };
}

/** A session with a crashed tab and a spent budget; the busy watch list. */
export function sessionReportExampleTroubled(): LensSession {
  const open = 1_737_679_200_000;
  const last = open + 26 * 60_000;
  const crashedTab: LensTab = {
    id: 'tab-ex-rep-crashed',
    sessionId: 'session-ex-rep-trouble',
    state: 'crashed',
    url: 'https://example.com/harbor/registry',
    title: 'Registry',
    history: [{ url: 'https://example.com/harbor/registry', title: 'Registry', at: open + 2 * 60_000, status: 200, via: 'typed' }],
    historyIndex: 0,
    openedAt: open + 2 * 60_000,
    lastActedAt: last - 1 * 60_000,
    note: 'the renderer died mid-search',
  };
  return {
    id: 'session-ex-rep-trouble',
    state: 'active',
    label: 'registry sweep',
    tabs: [crashedTab],
    activeTabId: 'tab-ex-rep-crashed',
    openedAt: open,
    lastActedAt: last,
    fetchBudget: 40,
    fetchUsed: 40,
  };
}

/** The worked examples, each annotated with what the call should produce. */
export const sessionReportExamples: readonly {
  readonly label: string;
  readonly session: LensSession;
  readonly expect: string;
}[] = [
  {
    label: 'a healthy session reports three tabs and no watch items',
    session: sessionReportExampleHealthy(),
    expect:
      'The headline reads "Open 3 tabs, 12 of 40 fetches used." and the watch list reads "Watch list: none."; three tab lines and the budget line sit between them.',
  },
  {
    label: 'a troubled session names the crash and the spent budget',
    session: sessionReportExampleTroubled(),
    expect:
      'The watch list carries two items, the crashed renderer first and the spent budget second; the bottom line says the crashed one matters most.',
  },
  {
    label: 'the one-line variant matches the house status ping',
    session: sessionReportExampleHealthy(),
    expect:
      'sessionReportOneLine returns exactly "Open 3 tabs, 12 of 40 fetches used. Watch list: none." with no extra words around it.',
  },
  {
    label: 'stats need no clock',
    session: sessionReportExampleHealthy(),
    expect:
      'sessionStats returns 3 tabs, 12 used, 40 budget, and 18 age minutes measured to the last action; sessionStatsFor with a later clock ages the number.',
  },
];

/** The report for the healthy example, as a checkable output. */
export function sessionReportExampleLines(): readonly string[] {
  return sessionReport(sessionReportExampleHealthy());
}

/** The totals line across both example sessions, as a checkable output. */
export function sessionReportExampleTotals(): string {
  return sessionReportTotalsLine([sessionReportExampleHealthy(), sessionReportExampleTroubled()]);
}
