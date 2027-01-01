/**
 * One session policy for tab states: loading that outlives its timeout, crashed
 * renderers waiting on recovery, failed pages nobody looked at, and empty tabs
 * ready to be reused before another one opens.
 */
import type { LensHistoryEntry, LensSession, LensSessionPolicy, LensTab, LensTabStateValue } from '../types';

// ---------------------------------------------------------------------------
// Prose constants.
// ---------------------------------------------------------------------------

/** What this policy is called, for logs and dashboards. */
export const tabLifecycleName: string = 'Tab Lifecycle';

/** One-line statement of the policy's job. */
export const tabLifecyclePurpose: string =
  'Keep tab states moving: loading must settle or fail on time, crashed renderers must get a recovery move or a close, and empty tabs should be reused rather than left to pile up.';

/** Operating note for hosts wiring this policy. */
export const tabLifecycleNote: string =
  'The policy judges a session snapshot and returns lines; the actual transitions live in the tab modules, and this policy only names what should happen next.';

/** Why stuck loading is treated as a failure candidate rather than a wait. */
export const tabLifecycleStuckNote: string =
  'A load that outlives its timeout has almost always stalled on the network; the honest transition is to fail it and let the operator reload, not to leave it spinning.';

/** Why empty tabs are flagged as a resource rather than a mess. */
export const tabLifecycleEmptyNote: string =
  'An empty tab is inventory: seeded with nothing, it can take any URL, so the audit points at it before a new tab is opened.';

/** Why the policy reports rather than mutates. */
export const tabLifecycleScopeNote: string =
  'This module does carry a few transitions of its own (mark crashed, recover, fail a stuck load), but the audit is the contract; hosts that want a different timeout can run the audit with their own numbers from the helpers.';

// ---------------------------------------------------------------------------
// The policy spec.
// ---------------------------------------------------------------------------

/** The tab-lifecycle policy as a session policy item. */
export const tabLifecyclePolicy: LensSessionPolicy = {
  id: 'tab-lifecycle',
  name: 'Tab Lifecycle',
  purpose: tabLifecyclePurpose,
  note: tabLifecycleNote,
  maxTabs: 12,
  suspendAfterMinutes: 20,
  fetchBudget: 40,
  historyDetail: 'full',
  evaluate: (session: LensSession, at: number): readonly string[] => tabLifecycleEvaluate(session, at),
};

// ---------------------------------------------------------------------------
// Thresholds.
// ---------------------------------------------------------------------------

/** Milliseconds a tab may sit in loading before the audit calls it stuck. */
export const tabLifecycleLoadingTimeoutMs: number = 30_000;

/** Minutes a failed tab may sit unexamined before the audit mentions it. */
export const tabLifecycleFailedIdleMinutes: number = 10;

/** Minutes a ready tab may sit untouched before the audit calls it idle. */
export const tabLifecycleIdleMinutes: number = 15;

const MINUTE_MS = 60 * 1000;

// ---------------------------------------------------------------------------
// Per-tab judgments.
// ---------------------------------------------------------------------------

/** True when the tab has been loading longer than the timeout allows. */
export function tabLifecycleIsStuck(tab: LensTab, at: number): boolean {
  if (tab.state !== 'loading') return false;
  return at - tab.lastActedAt > tabLifecycleLoadingTimeoutMs;
}

/** Idle minutes since the tab last acted, clamped at zero. */
export function tabLifecycleIdleMinutesFor(tab: LensTab, at: number): number {
  return Math.max(0, Math.floor((at - tab.lastActedAt) / MINUTE_MS));
}

/** True when the tab is ready and has sat untouched past the idle threshold. */
export function tabLifecycleIsIdle(tab: LensTab, at: number): boolean {
  if (tab.state !== 'ready') return false;
  return tabLifecycleIdleMinutesFor(tab, at) > tabLifecycleIdleMinutes;
}

/** True when a failed tab has sat past the failed-idle threshold. */
export function tabLifecycleIsFailedStale(tab: LensTab, at: number): boolean {
  if (tab.state !== 'failed') return false;
  return tabLifecycleIdleMinutesFor(tab, at) > tabLifecycleFailedIdleMinutes;
}

/** True when the tab is a genuine reuse candidate: empty state and nothing seeded. */
export function tabLifecycleIsReusable(tab: LensTab): boolean {
  return tab.state === 'empty' && tab.history.length === 0 && tab.url.length === 0;
}

/** One-word phase for dashboards: fresh, settling, stuck, idle, stale, crashed, failed. */
export function tabLifecyclePhase(tab: LensTab, at: number): string {
  if (tab.state === 'crashed') return 'crashed';
  if (tab.state === 'failed') return tabLifecycleIsFailedStale(tab, at) ? 'failed-stale' : 'failed';
  if (tab.state === 'loading') return tabLifecycleIsStuck(tab, at) ? 'stuck' : 'settling';
  if (tab.state === 'empty') return 'empty';
  return tabLifecycleIsIdle(tab, at) ? 'idle' : 'ready';
}

// ---------------------------------------------------------------------------
// Transitions the policy calls for.
// ---------------------------------------------------------------------------

/** Mark one tab crashed, as the host would after a renderer death. Pure. */
export function tabLifecycleMarkCrashed(tab: LensTab, at: number): LensTab {
  const CRASHED: LensTabStateValue = 'crashed';
  return { ...tab, state: CRASHED, lastActedAt: at };
}

/**
 * Recover a crashed tab by re-issuing the current page: the current entry is
 * reset to pending and the tab returns to loading. Pure.
 */
export function tabLifecycleRecover(tab: LensTab, at: number): LensTab {
  if (tab.state !== 'crashed') return tab;
  const LOADING: LensTabStateValue = 'loading';
  const current = tab.history.length > 0 ? tab.history[tab.historyIndex] : undefined;
  const history = current !== undefined
    ? tab.history.map((entry, i) =>
        i === tab.historyIndex ? { ...entry, status: 0, title: '', at } : entry,
      )
    : tab.history;
  return {
    ...tab,
    state: LOADING,
    title: current !== undefined ? current.title : tab.title,
    history,
    lastActedAt: at,
  };
}

/**
 * Give up on a stuck load: record the timeout as a failed observation with
 * status 408. Pure; a tab that is not stuck comes back unchanged.
 */
export function tabLifecycleFailStuck(tab: LensTab, at: number): LensTab {
  if (!tabLifecycleIsStuck(tab, at)) return tab;
  const FAILED: LensTabStateValue = 'failed';
  const current = tab.history.length > 0 ? tab.history[tab.historyIndex] : undefined;
  const history = current !== undefined
    ? tab.history.map((entry, i) =>
        i === tab.historyIndex ? { ...entry, status: 408, title: entry.title.length > 0 ? entry.title : 'Load timed out' } : entry,
      )
    : tab.history;
  return { ...tab, state: FAILED, history, lastActedAt: at };
}

/**
 * Mark a crashed tab for the user's call rather than recovering silently:
 * the note gains one line naming the crash and the recovery options. Pure.
 */
export function tabLifecycleFlagForUser(tab: LensTab, at: number): LensTab {
  if (tab.state !== 'crashed') return tab;
  const line = '@crashed at ' + String(at) + '; recover from the previous entry or close the tab.';
  if (tab.note.includes(line)) return tab;
  return { ...tab, note: tab.note.length > 0 ? tab.note + '\n' + line : line };
}

// ---------------------------------------------------------------------------
// Counts and transitions.
// ---------------------------------------------------------------------------

/** Distribution of tab states in a session, ordered for dashboards. */
export function tabLifecycleStateCounts(session: LensSession): readonly { readonly state: string; readonly count: number }[] {
  const counts = new Map<string, number>();
  for (const tab of session.tabs) {
    counts.set(tab.state, (counts.get(tab.state) ?? 0) + 1);
  }
  const order: readonly string[] = ['empty', 'loading', 'ready', 'failed', 'crashed'];
  const rows: { readonly state: string; readonly count: number }[] = [];
  for (const state of order) {
    const count = counts.get(state);
    if (count !== undefined) rows.push({ state, count });
  }
  return rows;
}

/** One prose line summarizing the state mix of a session. */
export function tabLifecycleMixLine(session: LensSession): string {
  const rows = tabLifecycleStateCounts(session);
  if (rows.length === 0) return 'No tabs yet; the session starts from nothing.';
  const parts = rows.map((row) => String(row.count) + ' ' + row.state);
  return 'Tab mix: ' + parts.join(', ') + '.';
}

/** The house line for a state transition, used by receipts and reports. */
export function tabLifecycleTransitionLine(from: LensTabStateValue, to: LensTabStateValue): string {
  return 'tab moved ' + from + ' to ' + to + '.';
}

// ---------------------------------------------------------------------------
// The audit.
// ---------------------------------------------------------------------------

/** One tab's audit lines, shared by the session audit and by per-tab views. */
export function tabLifecycleAuditTab(tab: LensTab, at: number): readonly string[] {
  const lines: string[] = [];
  if (tabLifecycleIsStuck(tab, at)) {
    lines.push(
      'Tab ' + tab.id + ' has been loading for ' + String(Math.floor((at - tab.lastActedAt) / 1000)) +
      's, past the ' + String(Math.round(tabLifecycleLoadingTimeoutMs / 1000)) + 's timeout; fail it or reload it.',
    );
  }
  if (tab.state === 'crashed') {
    lines.push('Tab ' + tab.id + ' crashed; recover it from the previous entry or close it.');
  }
  if (tabLifecycleIsFailedStale(tab, at)) {
    lines.push(
      'Tab ' + tab.id + ' failed ' + String(tabLifecycleIdleMinutesFor(tab, at)) + ' minutes ago and nobody looked; retry it or close it.',
    );
  }
  if (tabLifecycleIsIdle(tab, at)) {
    lines.push(
      'Tab ' + tab.id + ' has sat ready for ' + String(tabLifecycleIdleMinutesFor(tab, at)) + ' minutes; it may be done, your call.',
    );
  }
  return lines;
}

/**
 * Evaluate the policy against one session snapshot: stuck loads, crashed
 * renderers, stale failures, and empty tabs worth reusing. Pure; the clock
 * arrives as a parameter.
 */
export function tabLifecycleEvaluate(session: LensSession, at: number): readonly string[] {
  const lines: string[] = [];
  let issues = 0;
  let reusable = 0;
  for (const tab of session.tabs) {
    const tabLines = tabLifecycleAuditTab(tab, at);
    if (tabLines.length > 0) issues += tabLines.length;
    if (tabLifecycleIsReusable(tab)) reusable += 1;
    for (const line of tabLines) lines.push(line);
  }
  if (reusable > 0 && session.tabs.length > 1) {
    lines.push(
      String(reusable) + ' empty tab(s) ready for reuse; prefer one before opening another tab.',
    );
  }
  if (issues === 0) {
    lines.push(
      'Tab lifecycle is quiet across ' + String(session.tabs.length) + ' tab(s); every tab is doing its job or waiting patiently.',
    );
  } else {
    lines.push('Tab lifecycle found ' + String(issues) + ' issue(s) across ' + String(session.tabs.length) + ' tab(s).');
  }
  return lines;
}

/** The per-tab action plan the policy implies, one line per tab. Pure. */
export function tabLifecyclePlan(session: LensSession, at: number): readonly string[] {
  return session.tabs.map((tab) => {
    const phase = tabLifecyclePhase(tab, at);
    const action =
      phase === 'stuck'
        ? 'fail or reload'
        : phase === 'crashed'
          ? 'recover or close'
          : phase === 'failed-stale'
            ? 'retry or close'
            : phase === 'failed'
              ? 'leave; the failure is fresh'
              : phase === 'empty'
                ? 'reuse before opening another tab'
                : phase === 'idle'
                  ? 'keep; it may still be wanted'
                  : 'keep';
    return 'tab ' + tab.id + ' [' + phase + '] — ' + action + '.';
  });
}

// ---------------------------------------------------------------------------
// Worked examples. Each is deterministic; run the function on the input and
// compare with the expectation.
// ---------------------------------------------------------------------------

/** A seed entry used by the fixtures below. */
function lifecycleEntry(url: string, title: string, at: number, status: number, via: LensHistoryEntry['via']): LensHistoryEntry {
  return { url, title, at, status, via };
}

/** A session with one stuck load, one crashed renderer, and one stale failure. */
export function tabLifecycleExampleSession(): LensSession {
  const auditAt = 1_737_679_400_000;
  const stuckTab: LensTab = {
    id: 'tab-ex-life-stuck',
    sessionId: 'session-ex-life',
    state: 'loading',
    url: 'https://slow.example.com/tide-feed',
    title: '',
    history: [lifecycleEntry('https://slow.example.com/tide-feed', '', auditAt - 45_000, 0, 'link')],
    historyIndex: 0,
    openedAt: auditAt - 45_000,
    lastActedAt: auditAt - 45_000,
    note: '',
  };
  const crashedTab: LensTab = {
    id: 'tab-ex-life-crashed',
    sessionId: 'session-ex-life',
    state: 'crashed',
    url: 'https://example.com/harbor/registry',
    title: 'Registry',
    history: [
      lifecycleEntry('https://example.com/harbor', 'Harbor', auditAt - 90_000, 200, 'typed'),
      lifecycleEntry('https://example.com/harbor/registry', 'Registry', auditAt - 60_000, 200, 'link'),
    ],
    historyIndex: 1,
    openedAt: auditAt - 90_000,
    lastActedAt: auditAt - 60_000,
    note: 'the registry search was mid-keystroke',
  };
  const failedTab: LensTab = {
    id: 'tab-ex-life-failed',
    sessionId: 'session-ex-life',
    state: 'failed',
    url: 'https://example.com/harbor/fees',
    title: 'Fees',
    history: [lifecycleEntry('https://example.com/harbor/fees', 'Fees', auditAt - 16 * MINUTE_MS, 404, 'typed')],
    historyIndex: 0,
    openedAt: auditAt - 16 * MINUTE_MS,
    lastActedAt: auditAt - 16 * MINUTE_MS,
    note: 'fee schedule 404s; the page may have moved',
  };
  const emptyTab: LensTab = {
    id: 'tab-ex-life-empty',
    sessionId: 'session-ex-life',
    state: 'empty',
    url: '',
    title: '',
    history: [],
    historyIndex: 0,
    openedAt: auditAt - 5 * MINUTE_MS,
    lastActedAt: auditAt - 5 * MINUTE_MS,
    note: '',
  };
  return {
    id: 'session-ex-life',
    state: 'active',
    label: 'harbor errands',
    tabs: [stuckTab, crashedTab, failedTab, emptyTab],
    activeTabId: 'tab-ex-life-stuck',
    openedAt: auditAt - 20 * MINUTE_MS,
    lastActedAt: auditAt - 1 * MINUTE_MS,
    fetchBudget: 40,
    fetchUsed: 9,
  };
}

/** A healthy session for the clean-audit example. */
export function tabLifecycleExampleHealthySession(): LensSession {
  const auditAt = 1_737_679_400_000;
  const readyTab: LensTab = {
    id: 'tab-ex-life-ready',
    sessionId: 'session-ex-life-calm',
    state: 'ready',
    url: 'https://example.com/harbor/news',
    title: 'Harbor news',
    history: [lifecycleEntry('https://example.com/harbor/news', 'Harbor news', auditAt - 3 * MINUTE_MS, 200, 'typed')],
    historyIndex: 0,
    openedAt: auditAt - 3 * MINUTE_MS,
    lastActedAt: auditAt - 2 * MINUTE_MS,
    note: 'reading the dredging update',
  };
  return {
    id: 'session-ex-life-calm',
    state: 'active',
    label: 'harbor reading',
    tabs: [readyTab],
    activeTabId: 'tab-ex-life-ready',
    openedAt: auditAt - 3 * MINUTE_MS,
    lastActedAt: auditAt - 2 * MINUTE_MS,
    fetchBudget: 40,
    fetchUsed: 2,
  };
}

/** The worked examples, each annotated with what the call should produce. */
export const tabLifecycleExamples: readonly {
  readonly label: string;
  readonly session: LensSession;
  readonly at: number;
  readonly expect: string;
}[] = [
  {
    label: 'stuck, crashed, failed, and empty tabs each draw a line',
    session: tabLifecycleExampleSession(),
    at: 1_737_679_400_000,
    expect:
      'The audit names the 45-second load past the 30-second timeout, the crashed renderer awaiting recovery or close, the 404 sitting unexamined for sixteen minutes, and the empty tab ready for reuse.',
  },
  {
    label: 'the plan turns each phase into one action',
    session: tabLifecycleExampleSession(),
    at: 1_737_679_400_000,
    expect:
      'tabLifecyclePlan returns four lines: fail or reload for the stuck tab, recover or close for the crashed one, retry or close for the stale failure, reuse for the empty one.',
  },
  {
    label: 'a healthy session gets one quiet line',
    session: tabLifecycleExampleHealthySession(),
    at: 1_737_679_400_000,
    expect:
      'No issues; the audit reports that lifecycle is quiet across one tab with nothing needing a hand.',
  },
  {
    label: 'failing a stuck tab records the timeout honestly',
    session: tabLifecycleExampleSession(),
    at: 1_737_679_400_000,
    expect:
      'tabLifecycleFailStuck on the stuck tab records status 408 with a timeout title and moves the tab to failed; the crashed tab is untouched by that call.',
  },
  {
    label: 'recovering a crashed tab re-issues the current page',
    session: tabLifecycleExampleSession(),
    at: 1_737_679_400_000,
    expect:
      'tabLifecycleRecover on the crashed tab resets the registry entry to pending and returns the tab to loading; the note keeps the mid-keystroke remark.',
  },
];

/** Run the plan on the example session; useful as a checkable output. */
export function tabLifecycleExampleOutcome(): readonly string[] {
  return tabLifecyclePlan(tabLifecycleExampleSession(), 1_737_679_400_000);
}

/** Seconds the current load has been in flight, for receipts and dashboards. */
export function tabLifecycleLoadingSeconds(tab: LensTab, at: number): number {
  if (tab.state !== 'loading') return 0;
  return Math.max(0, Math.floor((at - tab.lastActedAt) / 1000));
}

/** The mix line for the example session, as a checkable output. */
export function tabLifecycleExampleMix(): string {
  return tabLifecycleMixLine(tabLifecycleExampleSession());
}
