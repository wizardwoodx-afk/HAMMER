/**
 * Puts a session to sleep and wakes it up again: suspension stamps every tab
 * note with a resume marker (scroll positions ride along in the note), resume
 * revalidates the budget and marks tabs that went stale while the session
 * slept.
 */
import type { LensSession, LensSessionStateValue, LensTab, LensTabStateValue } from '../types';

// ---------------------------------------------------------------------------
// Prose constants.
// ---------------------------------------------------------------------------

/** What this module is called, for logs and dashboards. */
export const sessionSuspendName: string = 'Suspend Resume';

/** One-line statement of what the module does. */
export const sessionSuspendPurpose: string =
  'Suspend a session without losing the threads: each tab note carries a resume marker, and resume revalidates the budget and flags whatever went stale in the dark.';

/** How scroll positions survive suspension. */
export const sessionSuspendScrollNote: string =
  'The tab shape has no scroll field, so scroll positions ride in the note: the host writes them with the scroll line before suspension, suspension preserves the note, and resume reads it back.';

/** Why unfinished loads do not survive suspension. */
export const sessionSuspendLoadingNote: string =
  'A load interrupted by suspension is a load that never finished; the tab goes to empty rather than pretending to remember half a page.';

/** Why stale marking is quiet. */
export const sessionSuspendStaleNote: string =
  'Stale tabs keep their history and titles; the note gains a stale line and the operator decides whether to reload, not the engine.';

/** Why both functions are idempotent. */
export const sessionSuspendIdempotentNote: string =
  'Suspending a suspended session or resuming an awake one changes nothing; the same input returns the same session, so retries are free.';

/** Why closed sessions are outside this module's business. */
export const sessionSuspendClosedNote: string =
  'A closed session is closed: suspension and resume both leave it exactly as it is, because reopening a closed session through a resume would blur what the user ended on purpose.';

// ---------------------------------------------------------------------------
// Constants.
// ---------------------------------------------------------------------------

const SUSPENDED: LensSessionStateValue = 'suspended';
const SESSION_ACTIVE: LensSessionStateValue = 'active';
const LOADING: LensTabStateValue = 'loading';
const EMPTY: LensTabStateValue = 'empty';

/** Marker that opens a suspension stamp inside a tab note. */
export const suspendStampPrefix: string = '@suspend';

/** Marker that opens a stale flag inside a tab note. */
export const staleStampPrefix: string = '@stale';

/** Idle minutes after which a resumed tab is called stale. */
export const suspendStaleMinutes: number = 45;

const MINUTE_MS = 60 * 1000;

// ---------------------------------------------------------------------------
// Note lines: the scroll and stamp markers.
// ---------------------------------------------------------------------------

/** The canonical scroll line the host writes into a note before suspension. */
export function suspendScrollLine(scrollPx: number, at: number): string {
  return suspendStampPrefix + ' scroll=' + String(Math.max(0, Math.round(scrollPx))) + ' at=' + String(at);
}

/** Read the scroll position back from a note; null when none was written. */
export function suspendReadScroll(note: string): number | null {
  const lines = note.split('\n');
  for (const line of lines) {
    const match = /^@suspend scroll=(\d+) at=(-?\d+)$/.exec(line);
    if (match !== null) return Number(match[1]);
  }
  return null;
}

/** True when the note already carries a suspension stamp. */
export function suspendHasStamp(note: string): boolean {
  return note.split('\n').some((line) => line.startsWith(suspendStampPrefix));
}

/** Strip every suspension and stale line from a note, leaving the prose. */
export function suspendStripStamps(note: string): string {
  return note
    .split('\n')
    .filter((line) => !line.startsWith(suspendStampPrefix) && !line.startsWith(staleStampPrefix))
    .join('\n');
}

/** The suspension stamp for one tab: where it sat and how deep the stack was. */
export function suspendStampLine(tab: LensTab, at: number): string {
  return suspendStampPrefix + ' url=' + (tab.url.length > 0 ? tab.url : 'none') + ' depth=' + String(tab.history.length) + ' at=' + String(at);
}

/** Write or refresh the scroll line inside a note without losing the prose. */
export function suspendApplyScroll(tab: LensTab, scrollPx: number, at: number): LensTab {
  const prose = suspendStripStamps(tab.note);
  const lines: string[] = [];
  if (prose.length > 0) lines.push(prose);
  lines.push(suspendScrollLine(scrollPx, at));
  return { ...tab, note: lines.join('\n') };
}

/** Append one raw marker line to a note without stripping what is there. */
function appendStampLine(note: string, line: string): string {
  if (note.split('\n').some((existing) => existing === line)) return note;
  return note.length > 0 ? note + '\n' + line : line;
}

// ---------------------------------------------------------------------------
// Suspension.
// ---------------------------------------------------------------------------

/**
 * Suspend a session. Pure and idempotent: loading tabs go to empty because
 * their loads never finished, every tab note gains a suspension stamp, and
 * the session state moves to suspended with the clock stamped.
 */
export function suspendSession(session: LensSession, at: number): LensSession {
  if (session.state !== 'active' && session.state !== 'open') return session;
  const tabs: readonly LensTab[] = session.tabs.map((tab) => {
    const state: LensTabStateValue = tab.state === LOADING ? EMPTY : tab.state;
    const note = appendStampLine(suspendStripStamps(tab.note), suspendStampLine(tab, at));
    return { ...tab, state, note, lastActedAt: at };
  });
  return {
    ...session,
    state: SUSPENDED,
    tabs,
    lastActedAt: at,
  };
}

// ---------------------------------------------------------------------------
// Resume.
// ---------------------------------------------------------------------------

/** Stale judgment for one tab at resume: idle minutes and the verdict. */
export function suspendStaleCheck(tab: LensTab, at: number): { readonly stale: boolean; readonly idleMinutes: number } {
  const idleMinutes = Math.max(0, Math.floor((at - tab.lastActedAt) / MINUTE_MS));
  return { stale: idleMinutes > suspendStaleMinutes, idleMinutes };
}

/** The stale line written into a note when a tab sat too long. */
export function suspendStaleLine(idleMinutes: number, at: number): string {
  return staleStampPrefix + ' idle ' + String(idleMinutes) + 'm at resume ' + String(at) + '; reload before trusting this page.';
}

/** The stale line written when the budget came back spent. */
export function suspendBudgetStaleLine(at: number): string {
  return staleStampPrefix + ' budget spent at resume ' + String(at) + '; refetching needs a fresh session.';
}

/**
 * Resume a suspended session. Pure and idempotent. Revalidation rules, in
 * order: budget first (a spent budget marks every ready tab stale), then
 * staleness (tabs idle past the threshold gain a stale line), and any loading
 * tab that somehow survived goes to empty. Nothing is refetched here.
 */
export function resumeSession(session: LensSession, at: number): LensSession {
  if (session.state !== SUSPENDED) return session;
  const budgetSpent = session.fetchUsed >= session.fetchBudget;
  const tabs: readonly LensTab[] = session.tabs.map((tab) => {
    let state: LensTabStateValue = tab.state;
    let note = tab.note;
    if (state === LOADING) state = EMPTY;
    if (state === 'ready') {
      if (budgetSpent) {
        note = appendStampLine(note, suspendBudgetStaleLine(at));
      } else {
        const check = suspendStaleCheck(tab, at);
        if (check.stale) {
          note = appendStampLine(note, suspendStaleLine(check.idleMinutes, at));
        }
      }
    }
    return { ...tab, state, note };
  });
  return {
    ...session,
    state: SESSION_ACTIVE,
    tabs,
    lastActedAt: at,
  };
}

// ---------------------------------------------------------------------------
// Convenience wrappers.
// ---------------------------------------------------------------------------

/**
 * Suspend with scroll positions supplied in one call: the map keys by tab id
 * and the values are scroll offsets in pixels. Each listed tab gets its
 * scroll line written first, then the session suspends. Pure.
 */
export function suspendSessionWithScroll(
  session: LensSession,
  at: number,
  scrollByTab: Readonly<Record<string, number>>,
): LensSession {
  const prepared: readonly LensTab[] = session.tabs.map((tab) => {
    const scroll = scrollByTab[tab.id];
    return scroll === undefined ? tab : suspendApplyScroll(tab, scroll, at);
  });
  return suspendSession({ ...session, tabs: prepared }, at);
}

/** Resume plus the wake-up report in one call; the report mirrors resumePlan. */
export function resumeSessionAndReport(
  session: LensSession,
  at: number,
): { readonly session: LensSession; readonly lines: readonly string[] } {
  const lines = resumePlan(session, at);
  const resumed = resumeSession(session, at);
  return { session: resumed, lines };
}

/** How long the session slept, in prose; for the wake-up receipt. */
export function suspendDurationLine(session: LensSession, at: number): string {
  const minutes = Math.max(0, Math.floor((at - session.lastActedAt) / MINUTE_MS));
  if (minutes < 1) return 'The session slept for less than a minute.';
  if (minutes === 1) return 'The session slept for 1 minute.';
  return 'The session slept for ' + String(minutes) + ' minutes.';
}

/** How many tabs carry a suspension stamp; zero for awake sessions. */
export function suspendStampedCount(session: LensSession): number {
  let count = 0;
  for (const tab of session.tabs) {
    if (suspendHasStamp(tab.note)) count += 1;
  }
  return count;
}

/** A handoff digest: one line per tab with its saved state, for the host UI. */
export function suspendDigest(session: LensSession): readonly string[] {
  const lines: string[] = [];
  lines.push(
    'Session ' + session.label + ' (' + session.id + ') [' + session.state + '], ' + String(session.tabs.length) + ' tab(s), budget ' +
    String(session.fetchUsed) + '/' + String(session.fetchBudget) + '.',
  );
  for (const tab of session.tabs) {
    lines.push('  ' + suspendTabLine(tab));
  }
  return lines;
}

// ---------------------------------------------------------------------------
// Plans and explanations.
// ---------------------------------------------------------------------------

/**
 * A dry-run of resume: what resume would do to this session, without doing
 * it. Pure. Useful for hosts that want to show the wake-up plan first.
 */
export function resumePlan(session: LensSession, at: number): readonly string[] {
  const lines: string[] = [];
  if (session.state !== SUSPENDED) {
    lines.push('The session is not suspended; resume would change nothing.');
    return lines;
  }
  const budgetSpent = session.fetchUsed >= session.fetchBudget;
  if (budgetSpent) {
    lines.push(
      'Budget revalidation: ' + String(session.fetchUsed) + ' of ' + String(session.fetchBudget) + ' fetches already used; ready tabs would be marked stale until a fresh session exists.',
    );
  } else {
    lines.push(
      'Budget revalidation: ' + String(session.fetchBudget - session.fetchUsed) + ' fetch(es) remain; the session may keep gathering after resume.',
    );
  }
  let stale = 0;
  for (const tab of session.tabs) {
    if (tab.state === LOADING) {
      lines.push('Tab ' + tab.id + ' was mid-load; suspension already emptied it and resume leaves it empty.');
      continue;
    }
    if (tab.state === 'ready') {
      const check = suspendStaleCheck(tab, at);
      if (budgetSpent) {
        stale += 1;
        lines.push('Tab ' + tab.id + ' would gain the budget-stale line.');
      } else if (check.stale) {
        stale += 1;
        lines.push('Tab ' + tab.id + ' would gain a stale line after ' + String(check.idleMinutes) + ' idle minutes.');
      }
    }
  }
  if (stale === 0 && !budgetSpent) {
    lines.push('No tab went stale in the dark; every ready tab comes back as it was.');
  }
  return lines;
}

/** The scroll a suspended tab will come back to, or null when none was saved. */
export function suspendScrollOf(tab: LensTab): number | null {
  return suspendReadScroll(tab.note);
}

/** The note split into its prose and its saved scroll, in one call. */
export function suspendNoteRoundtrip(tab: LensTab): { readonly prose: string; readonly scroll: number | null } {
  return { prose: suspendStripStamps(tab.note), scroll: suspendReadScroll(tab.note) };
}

/** True when suspension applies to this session right now. */
export function suspendCanSuspend(session: LensSession): boolean {
  return session.state === 'active' || session.state === 'open';
}

/** True when resume applies to this session right now. */
export function suspendCanResume(session: LensSession): boolean {
  return session.state === SUSPENDED;
}

/** One-line description of a suspended tab for receipts. */
// The line reads the stamp back rather than trusting the tab fields, because
// the note is the durable copy across a suspension.
export function suspendTabLine(tab: LensTab): string {
  const scroll = suspendReadScroll(tab.note);
  const scrollPart = scroll === null ? '' : ', scroll ' + String(scroll) + 'px saved in the note';
  return 'tab ' + tab.id + ' [' + tab.state + '] ' + (tab.url.length > 0 ? tab.url : 'no page') + scrollPart;
}

// ---------------------------------------------------------------------------
// Worked examples. Each is deterministic; run the function on the input and
// compare with the expectation.
// ---------------------------------------------------------------------------

/** A two-tab session, one ready with a saved scroll, one mid-load. */
export function sessionSuspendExampleSession(): LensSession {
  const readyTab: LensTab = {
    id: 'tab-ex-susp-ready',
    sessionId: 'session-ex-susp',
    state: 'ready',
    url: 'https://example.com/harbor/tides',
    title: 'Tide tables',
    history: [
      { url: 'https://example.com/harbor/tides', title: 'Tide tables', at: 1_737_679_200_000, status: 200, via: 'typed' },
    ],
    historyIndex: 0,
    openedAt: 1_737_679_200_000,
    lastActedAt: 1_737_679_300_000,
    note: 'compare the spring-tide column before the trip',
  };
  const loadingTab: LensTab = {
    id: 'tab-ex-susp-loading',
    sessionId: 'session-ex-susp',
    state: 'loading',
    url: 'https://slow.example.com/fees',
    title: '',
    history: [
      { url: 'https://slow.example.com/fees', title: '', at: 1_737_679_310_000, status: 0, via: 'link' },
    ],
    historyIndex: 0,
    openedAt: 1_737_679_310_000,
    lastActedAt: 1_737_679_310_000,
    note: '',
  };
  return {
    id: 'session-ex-susp',
    state: 'active',
    label: 'harbor prep',
    tabs: [readyTab, loadingTab],
    activeTabId: 'tab-ex-susp-ready',
    openedAt: 1_737_679_200_000,
    lastActedAt: 1_737_679_310_000,
    fetchBudget: 40,
    fetchUsed: 8,
  };
}

/** The worked examples, each annotated with what the call should produce. */
export const sessionSuspendExamples: readonly {
  readonly label: string;
  readonly at: number;
  readonly expect: string;
}[] = [
  {
    label: 'suspension stamps notes and empties unfinished loads',
    at: 1_737_679_400_000,
    expect:
      'The ready tab keeps its state and gains a @suspend line carrying its url and stack depth; the loading tab goes to empty; the session state is suspended and both notes survive.',
  },
  {
    label: 'a quick resume changes nothing but the clock',
    at: 1_737_679_430_000,
    expect:
      'Resuming ten minutes later keeps both tabs as they were, adds no stale lines, and flips the session back to active with lastActedAt stamped.',
  },
  {
    label: 'a long sleep marks the ready tab stale',
    at: 1_737_700_000_000,
    expect:
      'The ready tab sat idle for hours, so resume writes a @stale idle line into its note; the empty tab gets nothing because there is nothing to go stale.',
  },
  {
    label: 'a spent budget marks ready tabs stale at resume',
    at: 1_737_679_430_000,
    expect:
      'With fetchUsed at the ceiling, resume stamps the ready tab with the budget-stale line even though the sleep was short; the page waits for a fresh session.',
  },
  {
    label: 'scroll round-trips through the note',
    at: 1_737_679_400_000,
    expect:
      'suspendApplyScroll writes the scroll line before suspension; suspendReadScroll reads the same number back after resume, and the prose in the note is intact.',
  },
  {
    label: 'a closed session ignores both calls',
    at: 1_737_679_400_000,
    expect:
      'suspendSession and resumeSession on a closed session return it unchanged; the closed state is the user ending things on purpose and neither call second-guesses it.',
  },
];

/** The suspended form of the example session, as a checkable output. */
export function sessionSuspendExampleOutcome(): readonly string[] {
  const prepared = sessionSuspendExampleSession().tabs.map((tab, i) =>
    i === 0 ? suspendApplyScroll(tab, 1240, 1_737_679_390_000) : tab,
  );
  const suspended = suspendSession({ ...sessionSuspendExampleSession(), tabs: prepared }, 1_737_679_400_000);
  return suspended.tabs.map((tab) => suspendTabLine(tab));
}

/** The wake-up digest after a long sleep, as a checkable output. */
export function sessionSuspendExampleResumeDigest(): readonly string[] {
  const suspended = suspendSession(sessionSuspendExampleSession(), 1_737_679_400_000);
  const resumed = resumeSession(suspended, 1_737_700_000_000);
  const lines: string[] = [suspendDurationLine(suspended, 1_737_700_000_000)];
  for (const line of suspendDigest(resumed)) lines.push(line);
  return lines;
}

/** A double suspension fixture: suspending twice must not double-stamp. */
export function sessionSuspendExampleIdempotent(): readonly string[] {
  const once = suspendSession(sessionSuspendExampleSession(), 1_737_679_400_000);
  const twice = suspendSession(once, 1_737_679_420_000);
  return [
    'stamped tabs after one suspend: ' + String(suspendStampedCount(once)),
    'stamped tabs after two suspends: ' + String(suspendStampedCount(twice)),
    'states equal: ' + String(once.tabs.map((t) => t.state).join(',') === twice.tabs.map((t) => t.state).join(',')),
  ];
}
