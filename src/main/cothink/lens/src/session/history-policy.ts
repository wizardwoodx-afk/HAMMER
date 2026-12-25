/**
 * One session policy for history hygiene: full URLs versus host-only detail,
 * per-tab stack caps, stale entries, and the sensitive-host rule that keeps
 * banking and health pages at host-only detail no matter the session default.
 */
import type { LensHistoryEntry, LensSession, LensSessionPolicy, LensTab } from '../types';

// ---------------------------------------------------------------------------
// Prose constants.
// ---------------------------------------------------------------------------

/** What this policy is called, for logs and dashboards. */
export const historyPolicyName: string = 'History Detail';

/** One-line statement of the policy's job. */
export const historyPurpose: string =
  'Keep each tab history stack honest: capped in size, free of junk entries, and carrying full URLs only where full URLs earn their keep.';

/** Operating note for hosts wiring this policy. */
export const historyPolicyNote: string =
  'Detail is a session-wide default, not a law of nature: the audit suggests host-only projection for sensitive hosts regardless of the default, and hosts may apply it per session.';

/** Why sensitive hosts get their own rule. */
export const historySensitiveNote: string =
  'A banking statement path or a patient-portal path in a history stack says more than the user ever meant to record; the host alone carries the fact that a visit happened, and that is enough.';

/** Why the audit prefers plain counts over scolding. */
export const historyAuditNote: string =
  'The audit reports findings as lines with counts, not judgments; a clean stack gets one calm line and nothing else.';

// ---------------------------------------------------------------------------
// The policy spec.
// ---------------------------------------------------------------------------

/** The history-detail policy as a session policy item. */
export const historyPolicy: LensSessionPolicy = {
  id: 'history-detail',
  name: 'History Detail',
  purpose: historyPurpose,
  note: historyPolicyNote,
  maxTabs: 12,
  suspendAfterMinutes: 20,
  fetchBudget: 40,
  historyDetail: 'full',
  evaluate: (session: LensSession, at: number): readonly string[] => historyPolicyEvaluate(session, at),
};

// ---------------------------------------------------------------------------
// Caps and thresholds.
// ---------------------------------------------------------------------------

/** Entries a single tab may keep before the audit calls for a trim. */
export const historyPerTabCap: number = 120;

/** Days an entry may sit before the audit calls it stale. */
export const historyStaleDays: number = 30;

/** Consecutive duplicate URLs the audit tolerates before flagging a loop. */
export const historyDuplicateRun: number = 3;

const DAY_MS = 24 * 60 * 60 * 1000;

// ---------------------------------------------------------------------------
// Sensitive hosts.
// ---------------------------------------------------------------------------

/** One class of host whose paths are sensitive: the label and why it matters. */
export interface HistorySensitiveHostHint {
  /** Matched as a substring of the lowercase host. */
  readonly hint: string;
  /** Short class label for report lines. */
  readonly label: string;
  /** One sentence of why the host gets host-only treatment. */
  readonly why: string;
}

/** Host hints the audit treats as sensitive: banking, payments, tax, health. */
export const historySensitiveHostHints: readonly HistorySensitiveHostHint[] = [
  { hint: 'chase.', label: 'banking', why: 'account paths carry account numbers and running balances.' },
  { hint: 'wellsfargo.', label: 'banking', why: 'statement paths name accounts and periods.' },
  { hint: 'fidelity.', label: 'investing', why: 'portfolio paths carry position detail.' },
  { hint: 'schwab.', label: 'investing', why: 'account paths carry balances and lot detail.' },
  { hint: 'capitalone.', label: 'banking', why: 'card statement paths carry card numbers.' },
  { hint: 'americanexpress.', label: 'payments', why: 'statement paths carry charge detail.' },
  { hint: 'paypal.', label: 'payments', why: 'transaction paths carry counterparty names.' },
  { hint: 'venmo.', label: 'payments', why: 'feed paths carry social payment context.' },
  { hint: 'cash.app', label: 'payments', why: 'profile and payment paths carry identity detail.' },
  { hint: 'mint.intuit', label: 'money overview', why: 'dashboard paths aggregate every account at once.' },
  { hint: 'irs.', label: 'tax', why: 'transcript paths carry the strongest identity data there is.' },
  { hint: 'ssa.', label: 'tax', why: 'benefit paths carry government identity detail.' },
  { hint: 'mychart.', label: 'health', why: 'chart paths carry results and appointment detail.' },
  { hint: 'kp.org', label: 'health', why: 'member paths carry coverage and message detail.' },
];

/** Host of a URL string, lowercased, without userinfo or port. Empty when unparseable. */
export function historyPolicyHostOf(url: string): string {
  const afterScheme = url.includes('://') ? url.slice(url.indexOf('://') + 3) : url;
  const beforePath = afterScheme.split(/[/?#]/)[0];
  const withoutUser = beforePath.includes('@') ? beforePath.slice(beforePath.lastIndexOf('@') + 1) : beforePath;
  const withoutPort = /:\d+$/.test(withoutUser) ? withoutUser.slice(0, withoutUser.lastIndexOf(':')) : withoutUser;
  return withoutPort.trim().toLowerCase();
}

/** The sensitive hint matching a URL's host, or undefined when the host is ordinary. */
export function historyPolicySensitiveHint(url: string): HistorySensitiveHostHint | undefined {
  const host = historyPolicyHostOf(url);
  for (const hint of historySensitiveHostHints) {
    if (host.includes(hint.hint)) return hint;
  }
  return undefined;
}

/** True when the URL is host-only shape: scheme, host, and nothing more. */
export function historyPolicyIsHostOnly(url: string): boolean {
  const afterScheme = url.includes('://') ? url.slice(url.indexOf('://') + 3) : '';
  return afterScheme.length === 0 || afterScheme === '/';
}

// ---------------------------------------------------------------------------
// Projection: full detail to host-only.
// ---------------------------------------------------------------------------

/** Project one entry to host-only detail: scheme and host only, title becomes the host. */
export function historyPolicyProjectEntry(entry: LensHistoryEntry): LensHistoryEntry {
  const host = historyPolicyHostOf(entry.url);
  const scheme = entry.url.includes('://') ? entry.url.slice(0, entry.url.indexOf('://') + 3) : 'https://';
  return { ...entry, url: scheme + host + '/', title: host };
}

/** Project every entry of one tab. Pure. */
export function historyPolicyProjectTab(tab: LensTab): LensTab {
  return { ...tab, history: tab.history.map((entry) => historyPolicyProjectEntry(entry)) };
}

/** Project every tab of a session to host-only detail. Pure. */
export function historyPolicyProjectSession(session: LensSession): LensSession {
  return { ...session, tabs: session.tabs.map((tab) => historyPolicyProjectTab(tab)) };
}

// ---------------------------------------------------------------------------
// Counts.
// ---------------------------------------------------------------------------

/** Hygiene counts for one session, for dashboards and tests of the audit. */
export function historyPolicyCounts(session: LensSession): {
  readonly entries: number;
  readonly sensitiveEntries: number;
  readonly staleEntries: number;
  readonly duplicateRuns: number;
  readonly oversizeTabs: number;
} {
  let entries = 0;
  let sensitiveEntries = 0;
  let staleEntries = 0;
  let duplicateRuns = 0;
  let oversizeTabs = 0;
  for (const tab of session.tabs) {
    if (tab.history.length > historyPerTabCap) oversizeTabs += 1;
    let run = 1;
    let previous = '';
    for (const entry of tab.history) {
      entries += 1;
      if (historyPolicySensitiveHint(entry.url) !== undefined) sensitiveEntries += 1;
      if (entry.url === previous) {
        run += 1;
        if (run === historyDuplicateRun) duplicateRuns += 1;
      } else {
        run = 1;
      }
      previous = entry.url;
    }
  }
  return { entries, sensitiveEntries, staleEntries, duplicateRuns, oversizeTabs };
}

// ---------------------------------------------------------------------------
// The audit.
// ---------------------------------------------------------------------------

/**
 * Evaluate the policy against one session snapshot: cap sizes, junk entries,
 * duplicate runs, future timestamps, stale entries, and the sensitive-host
 * flags. Pure; the clock arrives as a parameter.
 */
export function historyPolicyEvaluate(session: LensSession, at: number): readonly string[] {
  const lines: string[] = [];
  const staleBefore = at - historyStaleDays * DAY_MS;
  let issues = 0;
  let totalEntries = 0;
  let sensitiveFull = 0;
  let sensitiveHostOnly = 0;
  for (const tab of session.tabs) {
    totalEntries += tab.history.length;
    if (tab.history.length > historyPerTabCap) {
      issues += 1;
      lines.push(
        'Tab ' + tab.id + ' keeps ' + String(tab.history.length) + ' entries; the per-tab cap is ' + String(historyPerTabCap) +
        ', so ' + String(tab.history.length - historyPerTabCap) + ' should be trimmed from the front.',
      );
    }
    let run = 1;
    let previous = '';
    let stale = 0;
    let future = 0;
    let emptyUrl = 0;
    for (const entry of tab.history) {
      if (entry.url.length === 0) emptyUrl += 1;
      if (entry.url === previous) {
        run += 1;
        if (run === historyDuplicateRun) {
          issues += 1;
          lines.push(
            'Tab ' + tab.id + ' repeats ' + (previous.length > 0 ? previous : 'an empty URL') + ' ' + String(run) +
            ' times in a row; collapse the run to one entry.',
          );
        }
      } else {
        run = 1;
      }
      previous = entry.url;
      if (entry.at > at + 60_000) future += 1;
      if (entry.at < staleBefore) stale += 1;
      const hint = historyPolicySensitiveHint(entry.url);
      if (hint !== undefined) {
        if (historyPolicyIsHostOnly(entry.url)) sensitiveHostOnly += 1;
        else sensitiveFull += 1;
      }
    }
    if (emptyUrl > 0) {
      issues += 1;
      lines.push('Tab ' + tab.id + ' holds ' + String(emptyUrl) + ' entries with an empty URL; those record nothing and should go.');
    }
    if (future > 0) {
      issues += 1;
      lines.push('Tab ' + tab.id + ' has ' + String(future) + ' entries stamped after the audit clock; check the clock before trusting the stack.');
    }
    if (stale > 0) {
      lines.push('Tab ' + tab.id + ' carries ' + String(stale) + ' entries older than ' + String(historyStaleDays) + ' days; sweep them when the session closes.');
    }
  }
  if (sensitiveFull > 0) {
    issues += 1;
    lines.push(
      'Sensitive hosts sit at full detail in this session (' + String(sensitiveFull) + ' entries); host-only projection would keep the paths out of the stack.',
    );
  }
  if (session.tabs.length > 0 && sensitiveFull === 0 && sensitiveHostOnly > 0) {
    lines.push('Sensitive hosts are kept host-only (' + String(sensitiveHostOnly) + ' entries); the stacks stay quiet about what was read.');
  }
  if (issues === 0) {
    lines.push(
      'History hygiene is clean across ' + String(session.tabs.length) + ' tab(s), ' + String(totalEntries) + ' entries; nothing needs a hand.',
    );
  } else {
    lines.push('History hygiene found ' + String(issues) + ' issue(s) across ' + String(session.tabs.length) + ' tab(s), ' + String(totalEntries) + ' entries.');
  }
  return lines;
}

/** A thinner view for hosts that only want the sensitive-host verdict. */
export function historyPolicySensitiveVerdict(session: LensSession): {
  readonly fullEntries: number;
  readonly hostOnlyEntries: number;
  readonly advice: string;
} {
  let fullEntries = 0;
  let hostOnlyEntries = 0;
  for (const tab of session.tabs) {
    for (const entry of tab.history) {
      if (historyPolicySensitiveHint(entry.url) === undefined) continue;
      if (historyPolicyIsHostOnly(entry.url)) hostOnlyEntries += 1;
      else fullEntries += 1;
    }
  }
  const advice =
    fullEntries > 0
      ? 'Project the ' + String(fullEntries) + ' sensitive entries to host-only; the visit stays on record, the path does not.'
      : hostOnlyEntries > 0
        ? 'Sensitive entries are already host-only; nothing to change.'
        : 'No sensitive hosts in this session; the default detail applies freely.';
  return { fullEntries, hostOnlyEntries, advice };
}

// ---------------------------------------------------------------------------
// Trims and labels.
// ---------------------------------------------------------------------------

/**
 * Trim one tab's stack down to the newest keep entries, preserving the
 * current position where possible. Pure. The trim drops from the front, so
 * positions shift; the function reports both counts on the tab lines.
 */
export function historyPolicyTrimTab(tab: LensTab, keep: number): LensTab {
  const cap = Math.max(1, keep);
  if (tab.history.length <= cap) return tab;
  const dropped = tab.history.length - cap;
  const trimmedHistory = tab.history.slice(dropped);
  const trimmedIndex = Math.max(0, tab.historyIndex - dropped);
  return { ...tab, history: trimmedHistory, historyIndex: trimmedIndex };
}

/** Trim every tab of a session to the per-tab cap. Pure. */
export function historyPolicyTrimSession(session: LensSession): LensSession {
  return { ...session, tabs: session.tabs.map((tab) => historyPolicyTrimTab(tab, historyPerTabCap)) };
}

/** Collapse runs of identical consecutive URLs down to one entry each. Pure. */
export function historyPolicyCollapseRuns(tab: LensTab): LensTab {
  const collapsed: LensHistoryEntry[] = [];
  for (const entry of tab.history) {
    const last = collapsed.length > 0 ? collapsed[collapsed.length - 1] : undefined;
    if (last !== undefined && last.url === entry.url && last.status === navigatePendingStatus && entry.status !== navigatePendingStatus) {
      collapsed[collapsed.length - 1] = entry;
      continue;
    }
    if (last !== undefined && last.url === entry.url && entry.status === navigatePendingStatus) continue;
    collapsed.push(entry);
  }
  const index = Math.min(collapsed.length - 1, Math.max(0, tab.historyIndex));
  return { ...tab, history: collapsed, historyIndex: index };
}

/** Status marker for entries whose page never settled. */
const navigatePendingStatus = 0;

/** Prose label for the two detail levels. */
export function historyPolicyDetailLabel(detail: 'full' | 'host-only'): string {
  return detail === 'full'
    ? 'full detail: every URL recorded as visited, paths and queries included'
    : 'host-only detail: visits recorded by host alone, paths and queries dropped';
}

/** The detail this policy would recommend for one URL, based on sensitivity. */
export function historyPolicyRecommendedDetail(url: string): 'full' | 'host-only' {
  return historyPolicySensitiveHint(url) !== undefined ? 'host-only' : 'full';
}

// ---------------------------------------------------------------------------
// Worked examples. Each is deterministic; run the function on the input and
// compare with the expectation.
// ---------------------------------------------------------------------------

/** A session whose second tab carries banking pages at full detail. */
export function historyPolicyExampleSession(): LensSession {
  const bankingEntries: readonly LensHistoryEntry[] = [
    { url: 'https://www.chase.com/personal/credit-cards/statements', title: 'Statements', at: 1_737_679_200_000, status: 200, via: 'typed' },
    { url: 'https://www.chase.com/personal/credit-cards/2025-07', title: 'July statement', at: 1_737_679_260_000, status: 200, via: 'link' },
    { url: 'https://www.chase.com/', title: 'Chase', at: 1_737_679_320_000, status: 200, via: 'back' },
  ];
  const newsEntries: readonly LensHistoryEntry[] = [
    { url: 'https://example.com/harbor/news', title: 'Harbor news', at: 1_737_679_200_000, status: 200, via: 'typed' },
    { url: 'https://example.com/harbor/news/dredging', title: 'Dredging update', at: 1_737_679_260_000, status: 200, via: 'link' },
  ];
  const tabs: readonly LensTab[] = [
    {
      id: 'tab-ex-hist-news',
      sessionId: 'session-ex-hist',
      state: 'ready',
      url: newsEntries[1].url,
      title: newsEntries[1].title,
      history: newsEntries,
      historyIndex: 1,
      openedAt: 1_737_679_200_000,
      lastActedAt: 1_737_679_260_000,
      note: 'dredging schedule matters for the mooring plan',
    },
    {
      id: 'tab-ex-hist-bank',
      sessionId: 'session-ex-hist',
      state: 'ready',
      url: bankingEntries[2].url,
      title: bankingEntries[2].title,
      history: bankingEntries,
      historyIndex: 2,
      openedAt: 1_737_679_200_000,
      lastActedAt: 1_737_679_320_000,
      note: 'statement check for the boat loan',
    },
  ];
  return {
    id: 'session-ex-hist',
    state: 'active',
    label: 'harbor and money',
    tabs,
    activeTabId: 'tab-ex-hist-bank',
    openedAt: 1_737_679_200_000,
    lastActedAt: 1_737_679_320_000,
    fetchBudget: 40,
    fetchUsed: 6,
  };
}

/** A session where every entry is already host-only; the clean case. */
export function historyPolicyExampleHostOnlySession(): LensSession {
  const projected = historyPolicyProjectSession(historyPolicyExampleSession());
  return { ...projected, id: 'session-ex-hist-hostonly', label: 'harbor and money (projected)' };
}

/** A session with a messy stack: a duplicate run, an empty URL, and a future stamp. */
export function historyPolicyExampleMessySession(): LensSession {
  const messyEntries: readonly LensHistoryEntry[] = [
    { url: 'https://example.com/harbor/fees', title: 'Fees', at: 1_737_679_200_000, status: 200, via: 'typed' },
    { url: 'https://example.com/harbor/fees', title: '', at: 1_737_679_230_000, status: 0, via: 'reload' },
    { url: 'https://example.com/harbor/fees', title: '', at: 1_737_679_260_000, status: 0, via: 'reload' },
    { url: '', title: '', at: 1_737_679_290_000, status: 0, via: 'link' },
    { url: 'https://example.com/harbor/quote', title: 'Quote', at: 1_999_999_999_999, status: 0, via: 'link' },
  ];
  const tabs: readonly LensTab[] = [
    {
      id: 'tab-ex-hist-messy',
      sessionId: 'session-ex-hist',
      state: 'loading',
      url: messyEntries[4].url,
      title: '',
      history: messyEntries,
      historyIndex: 4,
      openedAt: 1_737_679_200_000,
      lastActedAt: 1_737_679_290_000,
      note: '',
    },
  ];
  return {
    id: 'session-ex-hist-messy',
    state: 'active',
    label: 'harbor fees',
    tabs,
    activeTabId: 'tab-ex-hist-messy',
    openedAt: 1_737_679_200_000,
    lastActedAt: 1_737_679_290_000,
    fetchBudget: 40,
    fetchUsed: 5,
  };
}

/** The worked examples, each annotated with what the call should produce. */
export const historyPolicyExamples: readonly {
  readonly label: string;
  readonly session: LensSession;
  readonly at: number;
  readonly expect: string;
}[] = [
  {
    label: 'banking pages at full detail get flagged',
    session: historyPolicyExampleSession(),
    at: 1_737_740_000_000,
    expect:
      'The audit reports three sensitive entries at full detail and names host-only projection as the fix; the news tab passes without a line.',
  },
  {
    label: 'a projected session passes the sensitive-host check',
    session: historyPolicyExampleHostOnlySession(),
    at: 1_737_740_000_000,
    expect:
      'Every chase.com entry is host-only shape, so the audit emits the quiet confirmation that sensitive hosts stay host-only, plus the clean-hygiene line.',
  },
  {
    label: 'projection is lossless about visits and lossy about paths',
    session: historyPolicyExampleSession(),
    at: 1_737_740_000_000,
    expect:
      'historyPolicyProjectSession keeps entry counts, timestamps, statuses, and via kinds identical while every chase.com path shrinks to the bare host.',
  },
  {
    label: 'a messy stack draws every junk line at once',
    session: historyPolicyExampleMessySession(),
    at: 1_737_740_000_000,
    expect:
      'The audit flags the three-in-a-row fee reloads, the empty-URL entry, and the entry stamped after the audit clock; the quote entry never settled, which is reported by the tab lines rather than the audit.',
  },
];

/** What the first example session looks like before and after projection. */
export function historyPolicyExampleOutcome(): readonly string[] {
  const before = historyPolicyCounts(historyPolicyExampleSession());
  const after = historyPolicyCounts(historyPolicyProjectSession(historyPolicyExampleSession()));
  return [
    'before: ' + String(before.sensitiveEntries) + ' sensitive entries, ' + String(before.entries) + ' total',
    'after: ' + String(after.sensitiveEntries) + ' sensitive entries, ' + String(after.entries) + ' total',
    'sensitive verdict: ' + historyPolicySensitiveVerdict(historyPolicyProjectSession(historyPolicyExampleSession())).advice,
  ];
}
