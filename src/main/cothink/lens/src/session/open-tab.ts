/**
 * Opens one tab inside a session: screen the URL first, then seed the history
 * stack and flip the tab into loading. The screening hook lives here so every
 * later module inherits the same door policy.
 */
import type { LensHistoryEntry, LensNavigateResult, LensOpenInput, LensSession, LensTab, LensTabStateValue, LensSessionStateValue } from '../types';

// ---------------------------------------------------------------------------
// Prose constants.
// ---------------------------------------------------------------------------

/** What this module is called, for logs and dashboards. */
export const openTabName: string = 'Open Tab';

/** One-line statement of what the module does. */
export const openTabPurpose: string =
  'Open one tab in a session behind a URL screen: denied destinations never reach the history stack, allowed ones start in the loading state with a seeded entry.';

/** Operating note for hosts wiring this module. */
export const openTabNote: string =
  'The screen is a hook point, not a wall: safe-browse rules in the safebrowse family may add verdicts later, but the scheme and host guards here always run first.';

/** Why denial is quiet and factual rather than dramatic. */
export const openTabDenialNote: string =
  'A denial returns the reason on the result and leaves the session untouched; nothing is charged to the budget for a navigation that never opened.';

/** Why the first page load counts against the session budget. */
export const openTabBudgetNote: string =
  'Opening a tab fetches a page, so the first load is charged one fetch; a session with no fetch left cannot open a tab that loads.';

// ---------------------------------------------------------------------------
// Local state literals, kept typed so typos fail the build.
// ---------------------------------------------------------------------------

const LOADING: LensTabStateValue = 'loading';
const SESSION_ACTIVE: LensSessionStateValue = 'active';

// ---------------------------------------------------------------------------
// Screening: schemes and hosts this door refuses.
// ---------------------------------------------------------------------------

/** Schemes the opener allows. Anything else is refused at the door. */
export const openTabAllowedSchemes: readonly string[] = ['http', 'https'];

/** Schemes named as refused, so the denial reason can say exactly why. */
export const openTabDeniedSchemes: readonly string[] = ['file', 'data', 'javascript', 'blob', 'vbscript', 'about', 'chrome', 'resource'];

/** Exact hosts the opener refuses regardless of scheme. */
export const openTabDeniedHosts: readonly string[] = [
  'localhost',
  '127.0.0.1',
  '0.0.0.0',
  '[::1]',
  '169.254.169.254',
  'metadata.google.internal',
  'metadata.azure.internal',
];

/** Host suffixes the opener refuses; cloud metadata and local discovery names. */
export const openTabDeniedHostSuffixes: readonly string[] = ['.internal', '.local', '.localhost', '.onion'];

/** Hard ceiling on tabs per session enforced by this opener until a policy says otherwise. */
export const openTabDefaultTabCap: number = 12;

/** One URL screening verdict: parsed shape plus the denial reason when refused. */
export interface OpenTabScreen {
  readonly ok: boolean;
  /** The URL after light normalization: missing scheme becomes https. */
  readonly normalized: string;
  readonly scheme: string;
  readonly host: string;
  /** Present only when ok is false; one calm sentence. */
  readonly reason?: string;
}

/** FNV-1a 32-bit hash as hex. Deterministic id material without randomness. */
export function openTabHash(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

/** Lowercase scheme of a URL string, or an empty string when none is present. */
export function openTabSchemeOf(url: string): string {
  const match = /^[a-z][a-z0-9+.-]*:\/\//i.exec(url.trim());
  if (match === null) return '';
  return match[0].slice(0, -3).toLowerCase();
}

/** Host of a URL string, lowercased, without userinfo or port. Empty when unparseable. */
export function openTabHostOf(url: string): string {
  const afterScheme = url.includes('://') ? url.slice(url.indexOf('://') + 3) : url;
  const beforePath = afterScheme.split(/[/?#]/)[0];
  const withoutUser = beforePath.includes('@') ? beforePath.slice(beforePath.lastIndexOf('@') + 1) : beforePath;
  const withoutPort = /:\d+$/.test(withoutUser) ? withoutUser.slice(0, withoutUser.lastIndexOf(':')) : withoutUser;
  return withoutPort.trim().toLowerCase();
}

/** True when the host sits on the refused list or carries a refused suffix. */
export function openTabHostDenied(host: string): boolean {
  if (openTabDeniedHosts.includes(host)) return true;
  for (const suffix of openTabDeniedHostSuffixes) {
    if (host.endsWith(suffix)) return true;
  }
  return false;
}

/** The screening hook point: parse, normalize, and judge one URL. Pure. */
export function openTabScreen(url: string): OpenTabScreen {
  const trimmed = url.trim();
  if (trimmed.length === 0) {
    return { ok: false, normalized: '', scheme: '', host: '', reason: 'The URL is empty; there is nothing to open.' };
  }
  const given = openTabSchemeOf(trimmed);
  const candidate = given.length === 0 ? 'https://' + trimmed : trimmed;
  const scheme = given.length === 0 ? 'https' : given;
  if (!openTabAllowedSchemes.includes(scheme)) {
    const known = openTabDeniedSchemes.includes(scheme);
    const reason = known
      ? 'The ' + scheme + ' scheme is refused at the door; Lens opens web pages, not local or inline content.'
      : 'The ' + scheme + ' scheme is not on the allow list; only http and https open tabs here.';
    return { ok: false, normalized: candidate, scheme, host: openTabHostOf(candidate), reason };
  }
  const host = openTabHostOf(candidate);
  if (host.length === 0) {
    return { ok: false, normalized: candidate, scheme, host: '', reason: 'The URL carries no host to connect to.' };
  }
  if (openTabHostDenied(host)) {
    const reason =
      'The host ' + host + ' is on the refused list; it is a local or metadata name, and Lens does not fetch those.';
    return { ok: false, normalized: candidate, scheme, host, reason };
  }
  return { ok: true, normalized: candidate, scheme, host };
}

/** Screen a batch of URLs in order; useful for previews before a gather run. */
export function openTabScreenMany(urls: readonly string[]): readonly OpenTabScreen[] {
  return urls.map((url) => openTabScreen(url));
}

// ---------------------------------------------------------------------------
// Tab and session construction helpers.
// ---------------------------------------------------------------------------

/** Placeholder title for a page whose real title has not arrived yet. */
export function openTabTitleFor(url: string): string {
  const host = openTabHostOf(url);
  if (host.length === 0) return url;
  const path = url.includes('://') ? url.slice(url.indexOf('://') + 3) : url;
  const segments = path.split('/').filter((segment) => segment.length > 0 && segment !== host);
  if (segments.length === 0) return host;
  const last = segments[segments.length - 1].replace(/[-_]+/g, ' ').replace(/\.\w{1,5}$/, '');
  return host + ' — ' + last.slice(0, 60);
}

/** Deterministic tab id from session, URL, and timestamp. Same inputs, same id. */
export function openTabIdFor(sessionId: string, url: string, at: number): string {
  return 'tab-' + openTabHash(sessionId + '|' + url + '|' + String(at));
}

/** Dry-run gate: everything openTab checks before it touches the session. Pure. */
export function openTabAllows(
  session: LensSession,
  input: Pick<LensOpenInput, 'url'>,
): { readonly allowed: boolean; readonly screen: OpenTabScreen; readonly reason: string } {
  const screen = openTabScreen(input.url);
  if (!screen.ok) {
    return { allowed: false, screen, reason: screen.reason ?? 'The URL was refused at the door.' };
  }
  if (session.state === 'closed') {
    return { allowed: false, screen, reason: 'The session is closed; open a new session before opening tabs.' };
  }
  if (session.state === 'suspended') {
    return { allowed: false, screen, reason: 'The session is suspended; resume it before opening tabs.' };
  }
  if (session.tabs.length >= openTabDefaultTabCap) {
    return {
      allowed: false,
      screen,
      reason:
        'The tab cap of ' + String(openTabDefaultTabCap) + ' is reached; reuse an empty tab or close one before opening another.',
    };
  }
  if (session.fetchUsed >= session.fetchBudget) {
    return {
      allowed: false,
      screen,
      reason:
        'Fetch budget spent: ' + String(session.fetchUsed) + ' of ' + String(session.fetchBudget) +
        ' used; there is no fetch left for the first page load.',
    };
  }
  return { allowed: true, screen, reason: 'The URL clears the screen and the session has room for one more tab.' };
}

// ---------------------------------------------------------------------------
// The main entry.
// ---------------------------------------------------------------------------

/**
 * Open one tab in a session. Pure: the input session is never mutated; the
 * caller gets the next session and the navigation receipt back.
 */
export function openTab(
  session: LensSession,
  input: LensOpenInput,
): { readonly session: LensSession; readonly result: LensNavigateResult } {
  const gate = openTabAllows(session, input);
  const wouldBeId = openTabIdFor(session.id, gate.screen.normalized, input.at);
  if (!gate.allowed) {
    const result: LensNavigateResult = {
      ok: false,
      tabId: wouldBeId,
      url: input.url,
      blocked: gate.reason,
      redirectChain: [],
    };
    return { session, result };
  }
  const via: LensHistoryEntry['via'] = input.via ?? 'typed';
  const seed: LensHistoryEntry = {
    url: gate.screen.normalized,
    title: openTabTitleFor(gate.screen.normalized),
    at: input.at,
    status: 0,
    via,
  };
  const tab: LensTab = {
    id: wouldBeId,
    sessionId: session.id,
    state: LOADING,
    url: seed.url,
    title: seed.title,
    history: [seed],
    historyIndex: 0,
    openedAt: input.at,
    lastActedAt: input.at,
    note: input.note ?? '',
  };
  const nextSession: LensSession = {
    ...session,
    state: session.state === 'open' ? SESSION_ACTIVE : session.state,
    tabs: [...session.tabs, tab],
    activeTabId: tab.id,
    lastActedAt: input.at,
    fetchUsed: session.fetchUsed + 1,
  };
  const result: LensNavigateResult = {
    ok: true,
    tabId: tab.id,
    url: tab.url,
    redirectChain: [tab.url],
    reason:
      'Tab ' + tab.id + ' opened in the loading state with a seeded history entry; one fetch charged to the session budget.',
  };
  return { session: nextSession, result };
}

// ---------------------------------------------------------------------------
// Reuse and planning helpers.
// ---------------------------------------------------------------------------

/** True when a tab is a genuine reuse candidate: empty state, no history, nothing seeded. */
export function openTabIsReusable(tab: LensTab): boolean {
  return tab.state === 'empty' && tab.history.length === 0 && tab.url.length === 0;
}

/** The oldest reusable tab in the session, or null when none qualifies. */
export function openTabFindReusable(session: LensSession): LensTab | null {
  for (const tab of session.tabs) {
    if (openTabIsReusable(tab)) return tab;
  }
  return null;
}

/**
 * Open inside an existing reusable tab when one is free, otherwise create a
 * fresh tab. The receipt shape is identical to openTab; the only difference
 * is which tab id the session ends up with.
 */
export function openTabInReusable(
  session: LensSession,
  input: LensOpenInput,
): { readonly session: LensSession; readonly result: LensNavigateResult; readonly reusedTab: boolean } {
  const candidate = openTabFindReusable(session);
  if (candidate === null) {
    const opened = openTab(session, input);
    return { session: opened.session, result: opened.result, reusedTab: false };
  }
  const gate = openTabAllows(session, input);
  if (!gate.allowed) {
    const result: LensNavigateResult = {
      ok: false,
      tabId: candidate.id,
      url: input.url,
      blocked: gate.reason,
      redirectChain: [],
    };
    return { session, result, reusedTab: false };
  }
  const via: LensHistoryEntry['via'] = input.via ?? 'typed';
  const seed: LensHistoryEntry = {
    url: gate.screen.normalized,
    title: openTabTitleFor(gate.screen.normalized),
    at: input.at,
    status: 0,
    via,
  };
  const revived: LensTab = {
    ...candidate,
    state: LOADING,
    url: seed.url,
    title: seed.title,
    history: [seed],
    historyIndex: 0,
    lastActedAt: input.at,
    note: input.note ?? candidate.note,
  };
  const nextSession: LensSession = {
    ...session,
    state: session.state === 'open' ? SESSION_ACTIVE : session.state,
    tabs: session.tabs.map((tab) => (tab.id === candidate.id ? revived : tab)),
    activeTabId: candidate.id,
    lastActedAt: input.at,
    fetchUsed: session.fetchUsed + 1,
  };
  const result: LensNavigateResult = {
    ok: true,
    tabId: revived.id,
    url: revived.url,
    redirectChain: [revived.url],
    reason:
      'Reused empty tab ' + revived.id + ' for ' + revived.url + '; it is loading with one seeded history entry and one fetch charged.',
  };
  return { session: nextSession, result, reusedTab: true };
}

/** Human label for the via field on receipts and lines. */
export function openTabViaLabel(via: LensHistoryEntry['via']): string {
  switch (via) {
    case 'typed':
      return 'typed by the user';
    case 'link':
      return 'followed from a link';
    case 'redirect':
      return 'arrived through a redirect';
    case 'back':
      return 'reached by going back';
    case 'forward':
      return 'reached by going forward';
    case 'reload':
      return 'reload of the current page';
    case 'bridge':
      return 'served through the bridge';
    default:
      return 'arrived by an unrecorded path';
  }
}

/** What the session will look like after the open, before anything mutates. */
export function openTabPreview(session: LensSession, url: string, at: number): readonly string[] {
  const gate = openTabAllows(session, { url });
  const lines: string[] = [];
  lines.push('Screen verdict: ' + (gate.screen.ok ? 'allowed' : 'refused') + ' for ' + (gate.screen.host.length > 0 ? gate.screen.host : url) + '.');
  if (!gate.allowed) {
    lines.push('Open would be refused: ' + gate.reason);
    return lines;
  }
  const reusable = openTabFindReusable(session);
  const tabCount = reusable === null ? session.tabs.length + 1 : session.tabs.length;
  lines.push('Open would put the session at ' + String(tabCount) + ' of ' + String(openTabDefaultTabCap) + ' tabs.');
  lines.push(
    'Open would charge one fetch: ' + String(session.fetchUsed + 1) + ' of ' + String(session.fetchBudget) + ' used after the first page load at ' + String(at) + '.',
  );
  lines.push('The new tab starts loading; its history stack seeds with one entry for ' + gate.screen.normalized + '.');
  return lines;
}

/** Group a run of receipts into opened and denied counts with the denial lines. */
export function openTabRunSummary(results: readonly LensNavigateResult[]): readonly string[] {
  const lines: string[] = [];
  let opened = 0;
  let denied = 0;
  for (const result of results) {
    if (result.ok) opened += 1;
    else denied += 1;
  }
  lines.push('Open run: ' + String(opened) + ' tab(s) opened, ' + String(denied) + ' destination(s) refused.');
  for (const result of results) {
    if (!result.ok) lines.push('  refused ' + result.url + ': ' + (result.blocked ?? 'no reason recorded'));
  }
  return lines;
}

// ---------------------------------------------------------------------------
// Explanation helpers.
// ---------------------------------------------------------------------------

/** Turn a navigation result into one or two operator-facing lines. */
export function openTabExplain(result: LensNavigateResult): readonly string[] {
  if (!result.ok) {
    return [result.blocked ?? 'The tab did not open; no reason was recorded.'];
  }
  return [result.reason ?? 'The tab opened without a note.'];
}

/** One-line verdict for dashboards: allowed or denied, plus the host. */
export function openTabLine(result: LensNavigateResult): string {
  const host = openTabHostOf(result.url);
  if (!result.ok) return 'denied ' + (host.length > 0 ? host : result.url) + ': ' + (result.blocked ?? 'refused');
  return 'opened ' + host + ' as ' + result.tabId + ' (loading)';
}

// ---------------------------------------------------------------------------
// Worked examples. Each is deterministic; run the function on the input and
// compare with the expectation.
// ---------------------------------------------------------------------------

/** Base session fixture used by the examples below. */
export function openTabExampleSession(): LensSession {
  return {
    id: 'session-ex-open',
    state: 'open',
    label: 'morning research',
    tabs: [],
    activeTabId: null,
    openedAt: 1_737_679_200_000,
    lastActedAt: 1_737_679_200_000,
    fetchBudget: 40,
    fetchUsed: 0,
  };
}

/** The worked examples, each annotated with what the call should produce. */
export const openTabExamples: readonly {
  readonly label: string;
  readonly input: LensOpenInput;
  readonly expect: string;
}[] = [
  {
    label: 'plain open with a note',
    input: {
      sessionId: 'session-ex-open',
      url: 'https://example.com/articles/tide-tables',
      note: 'comparing tide tables for the harbor plan',
      at: 1_737_679_200_000,
    },
    expect:
      'The tab opens in the loading state with one seeded entry, the session flips from open to active, and fetchUsed moves to 1.',
  },
  {
    label: 'scheme refused',
    input: { sessionId: 'session-ex-open', url: 'file:///home/user/notes.txt', at: 1_737_679_260_000 },
    expect:
      'The session is returned untouched, the result carries the scheme refusal, and no fetch is charged because no page was opened.',
  },
  {
    label: 'metadata host refused',
    input: { sessionId: 'session-ex-open', url: 'http://169.254.169.254/latest/meta-data/', at: 1_737_679_320_000 },
    expect:
      'The host guard refuses the cloud metadata address with a one-line reason; the refusal is the whole receipt.',
  },
  {
    label: 'schemeless URL normalizes to https',
    input: { sessionId: 'session-ex-open', url: 'example.com/guides/harbor-rules', at: 1_737_679_380_000 },
    expect:
      'The URL opens as https://example.com/guides/harbor-rules; the seed entry and the tab url both carry the normalized form.',
  },
  {
    label: 'budget already spent',
    input: { sessionId: 'session-ex-open', url: 'https://example.com/one-more', at: 1_737_679_440_000 },
    expect:
      'When fetchUsed equals fetchBudget the opener refuses with the spent-budget line and the session stays as it was.',
  },
];

/** A pre-spent session fixture for the budget example above. */
export function openTabExampleSpentSession(): LensSession {
  const base = openTabExampleSession();
  return { ...base, fetchBudget: 40, fetchUsed: 40, state: 'active' };
}
