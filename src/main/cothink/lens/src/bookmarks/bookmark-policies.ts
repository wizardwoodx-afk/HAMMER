/**
 * Two policies, one judgment: does a bookmark still earn its place. The
 * standard policy keeps a personal shelf friendly and quiet; the research
 * policy runs a tighter desk where a link that stops earning gets swept
 * before it starts lying.
 */

import type { LensBookmarkPolicy, LensBookmarkRecord } from '../types';
import { bookmarkStoreDayMs, bookmarkStoreDaysIdle, bookmarkStoreNormalizeTag } from './bookmark-store';

// ---------------------------------------------------------------------------
// Prose constants.
// ---------------------------------------------------------------------------

/** Standard policy display name. */
export const bookmarkStandardName: string = 'Standard Bookmark Policy';

/** What the standard policy is for. */
export const bookmarkStandardPurpose: string =
  'Keeps a personal bookmark shelf friendly: recent visits, repeated visits, keeper tags, and fresh captures all earn their place; everything else is swept at the window.';

/** The one-line note that travels with the standard policy. */
export const bookmarkStandardNote: string =
  'A bookmark is a promise to future-you. The policy only clears promises that nobody has kept or looked at for a long time.';

/** Research policy display name. */
export const bookmarkResearchName: string = 'Research Bookmark Policy';

/** What the research policy is for. */
export const bookmarkResearchPurpose: string =
  'Runs a tighter desk for source lists: tighter recency and visit bars, explicit recheck cadences, and primary-source pins that survive until the work is done.';

/** The one-line note that travels with the research policy. */
export const bookmarkResearchNote: string =
  'A research list is a working tool, not an archive. Links that stop earning get swept before they start lying.';

// ---------------------------------------------------------------------------
// Tag rules.
// ---------------------------------------------------------------------------

/** One tag rule: what the tag means and when it is applied. */
export interface BookmarkTagRule {
  readonly tag: string;
  readonly meaning: string;
  readonly appliedWhen: string;
  readonly note: string;
}

/** The tag rules both policies share, each annotated. */
export const bookmarkTagRules: readonly BookmarkTagRule[] = [
  {
    tag: 'needs-summary',
    meaning: 'The page was captured for its content, and the summary has not been written yet.',
    appliedWhen: 'Applied on capture when the reader produced text but no digest exists.',
    note: 'It marks work in a queue, not a finished bookmark. Fresh captures keep their place until the queue either clears them or the grace window passes.',
  },
  {
    tag: 'source-ledger',
    meaning: 'The link is part of a standing source list for ongoing thinking.',
    appliedWhen: 'Applied by hand, once, when a link becomes a fixture of the work.',
    note: 'This tag pins against the mechanical sweep. Only the user unpins it; the engine never silently loses a ledger source.',
  },
  {
    tag: 'recheck-monthly',
    meaning: 'The content moves; the link is only honest if it is revisited.',
    appliedWhen: 'Applied to pages whose value decays with time: price pages, status pages, drafts.',
    note: 'A recheck tag that never rechecks is a lie with a bookmark around it. The research policy sweeps failed cadences; the standard one just lets the window do the work.',
  },
  {
    tag: 'primary-source',
    meaning: 'The link anchors an argument; a copy is not the same as the original.',
    appliedWhen: 'Applied when a claim in the research desk points at this URL specifically.',
    note: 'Research-policy pin. It survives sweeps until the work is done, then the user unpins it like any other fixture.',
  },
];

// ---------------------------------------------------------------------------
// Thresholds.
// ---------------------------------------------------------------------------

/** Threshold block for the standard policy. */
export const bookmarkStandardThresholds = {
  /** Days since last visit that still count as recent. */
  recentDays: 90,
  /** Visit count that earns a place on its own. */
  minVisits: 3,
  /** Days a fresh capture keeps its place before the summary exists. */
  freshCaptureDays: 30,
} as const;

/** Threshold block for the research policy. */
export const bookmarkResearchThresholds = {
  /** Days since last visit that still count as recent. */
  recentDays: 60,
  /** Visit count that earns a place on its own. */
  minVisits: 2,
  /** Days a fresh capture keeps its place before the summary exists. */
  freshCaptureDays: 30,
  /** Days a recheck-monthly link may sit before it failed its cadence. */
  recheckGraceDays: 45,
} as const;

// ---------------------------------------------------------------------------
// Shared helpers.
// ---------------------------------------------------------------------------

/** True when the record carries the tag (normalized comparison). Pure. */
export function bookmarkPolicyHasTag(record: LensBookmarkRecord, tag: string): boolean {
  const wanted = bookmarkStoreNormalizeTag(tag);
  return record.tags.some((tag_) => bookmarkStoreNormalizeTag(tag_) === wanted);
}

/** True when the record carries any of the tags. Pure. */
export function bookmarkPolicyHasAnyTag(record: LensBookmarkRecord, tags: readonly string[]): boolean {
  return tags.some((tag) => bookmarkPolicyHasTag(record, tag));
}

/** Whether the record is inside its fresh-capture grace window. Pure. */
export function bookmarkPolicyIsFreshCapture(record: LensBookmarkRecord, now: number, graceDays: number): boolean {
  return now - record.addedAt <= graceDays * bookmarkStoreDayMs;
}

/**
 * Which rule kept a bookmark, as one operator sentence; or why it lost its
 * place. Works for both policies: pass the thresholds block that matches.
 * Pure.
 */
export function bookmarkPolicyEarnReason(
  record: LensBookmarkRecord,
  now: number,
  thresholds: { readonly recentDays: number; readonly minVisits: number; readonly freshCaptureDays: number; readonly recheckGraceDays?: number },
): string {
  const daysIdle = bookmarkStoreDaysIdle(record, now);
  if (bookmarkPolicyHasAnyTag(record, ['source-ledger', 'keep'])) {
    return 'Kept: pinned to the source ledger; it stays until you unpin it.';
  }
  if (bookmarkPolicyHasTag(record, 'primary-source')) {
    return 'Kept: a primary source for work in progress.';
  }
  if (daysIdle <= thresholds.recentDays) {
    return 'Kept: visited ' + String(daysIdle) + ' day(s) ago, inside the ' + String(thresholds.recentDays) + '-day recency bar.';
  }
  if (record.visitCount >= thresholds.minVisits) {
    return 'Kept: ' + String(record.visitCount) + ' visits; you keep coming back, so it stays.';
  }
  if (bookmarkPolicyHasTag(record, 'needs-summary') && bookmarkPolicyIsFreshCapture(record, now, thresholds.freshCaptureDays)) {
    return 'Kept: fresh capture waiting on its summary; ' + String(thresholds.freshCaptureDays) + ' days of grace.';
  }
  if (
    thresholds.recheckGraceDays !== undefined &&
    bookmarkPolicyHasTag(record, 'recheck-monthly') &&
    daysIdle <= thresholds.recheckGraceDays
  ) {
    return 'Kept: recheck-monthly, last visited ' + String(daysIdle) + ' day(s) ago; inside the cadence grace.';
  }
  return (
    'Swept: ' +
    String(daysIdle) +
    ' day(s) idle, ' +
    String(record.visitCount) +
    ' visit(s), no keeper tags. The window closed.'
  );
}

// ---------------------------------------------------------------------------
// The earn functions.
// ---------------------------------------------------------------------------

/**
 * Standard policy judgment. A bookmark earns its place when any of these
 * holds: pinned to the ledger, visited recently, visited often, or a fresh
 * capture waiting on its summary. Pure.
 */
export function bookmarkStandardEarnsPlace(record: LensBookmarkRecord, now: number): boolean {
  if (bookmarkPolicyHasAnyTag(record, ['source-ledger', 'keep'])) return true;
  if (bookmarkStoreDaysIdle(record, now) <= bookmarkStandardThresholds.recentDays) return true;
  if (record.visitCount >= bookmarkStandardThresholds.minVisits) return true;
  if (bookmarkPolicyHasTag(record, 'needs-summary') && bookmarkPolicyIsFreshCapture(record, now, bookmarkStandardThresholds.freshCaptureDays)) return true;
  return false;
}

/**
 * Research policy judgment. Tighter bars, explicit cadence, and a
 * primary-source pin. A recheck-monthly link that misses its grace window
 * loses its place even though it is tagged; a failed recheck is a broken
 * promise the desk does not keep. Pure.
 */
export function bookmarkResearchEarnsPlace(record: LensBookmarkRecord, now: number): boolean {
  if (bookmarkPolicyHasAnyTag(record, ['source-ledger', 'primary-source'])) return true;
  const daysIdle = bookmarkStoreDaysIdle(record, now);
  if (daysIdle <= bookmarkResearchThresholds.recentDays) return true;
  if (record.visitCount >= bookmarkResearchThresholds.minVisits) return true;
  if (bookmarkPolicyHasTag(record, 'recheck-monthly') && daysIdle <= bookmarkResearchThresholds.recheckGraceDays) return true;
  if (bookmarkPolicyHasTag(record, 'needs-summary') && bookmarkPolicyIsFreshCapture(record, now, bookmarkResearchThresholds.freshCaptureDays)) return true;
  return false;
}

// ---------------------------------------------------------------------------
// Specs.
// ---------------------------------------------------------------------------

/** The standard bookmark policy. */
export const standardBookmarkPolicy: LensBookmarkPolicy = {
  id: 'bookmark-standard',
  name: bookmarkStandardName,
  purpose: bookmarkStandardPurpose,
  note: bookmarkStandardNote,
  sweepStale: true,
  staleAfterDays: 180,
  tagRules: ['needs-summary', 'source-ledger', 'recheck-monthly'],
  earnsPlace: (record, now) => bookmarkStandardEarnsPlace(record, now),
};

/** The research bookmark policy. */
export const researchBookmarkPolicy: LensBookmarkPolicy = {
  id: 'bookmark-research',
  name: bookmarkResearchName,
  purpose: bookmarkResearchPurpose,
  note: bookmarkResearchNote,
  sweepStale: true,
  staleAfterDays: 120,
  tagRules: ['source-ledger', 'primary-source', 'recheck-monthly', 'needs-summary'],
  earnsPlace: (record, now) => bookmarkResearchEarnsPlace(record, now),
};

/** Both policies, in registry order. */
export const bookmarkPolicyCatalog: readonly LensBookmarkPolicy[] = [standardBookmarkPolicy, researchBookmarkPolicy];

// ---------------------------------------------------------------------------
// Batch views.
// ---------------------------------------------------------------------------

/** One row of an earn report. */
export interface BookmarkEarnRow {
  readonly id: string;
  readonly url: string;
  readonly earns: boolean;
  readonly reason: string;
}

/**
 * An earn report over a record set: one row per record with the operator
 * sentence for its verdict. Uses the standard thresholds; pass
 * bookmarkPolicyEarnReason directly for research-flavored reports. Pure.
 */
export function bookmarkEarnReport(records: readonly LensBookmarkRecord[], now: number): readonly BookmarkEarnRow[] {
  return records.map((record) => ({
    id: record.id,
    url: record.url,
    earns: bookmarkStandardEarnsPlace(record, now),
    reason: bookmarkPolicyEarnReason(record, now, {
      recentDays: bookmarkStandardThresholds.recentDays,
      minVisits: bookmarkStandardThresholds.minVisits,
      freshCaptureDays: bookmarkStandardThresholds.freshCaptureDays,
    }),
  }));
}

/** Lines summarizing an earn report, in operator prose. Pure. */
export function bookmarkEarnLines(records: readonly LensBookmarkRecord[], now: number): readonly string[] {
  const rows = bookmarkEarnReport(records, now);
  const kept = rows.filter((row) => row.earns).length;
  const swept = rows.length - kept;
  const lines: string[] = [
    String(rows.length) +
      ' bookmark(s) judged: ' +
      String(kept) +
      ' earn their place, ' +
      String(swept) +
      ' ready to sweep.',
  ];
  for (const row of rows) {
    lines.push((row.earns ? 'keep' : 'sweep') + ' — ' + row.url + ': ' + row.reason);
  }
  return lines;
}

// ---------------------------------------------------------------------------
// Runbook and diagnostics.
// ---------------------------------------------------------------------------

/** The operator runbook that applies around the policies. */
export const bookmarkPolicyRunbookSteps: readonly string[] = [
  'When a policy judgment is reported:',
  'Lead with the count, then the sweeps by title; nobody reads a wall of keeps.',
  'Pinned links swept by policy are a bug; pinned links kept forever are the point. Check which one happened.',
  'The research desk sweeps failed recheck cadences without ceremony; say it as fact, not as judgment of the user.',
  'A swept link can be re-added and re-pinned; one sentence covers that, at the end.',
];

/** Runbook accessor so registries can treat every module uniformly. */
export function bookmarkPolicyRunbook(): readonly string[] {
  return bookmarkPolicyRunbookSteps;
}

/** Deterministic diagnostics snapshot for the posture scorer. */
export function bookmarkPolicyDiagnostics(): {
  policies: number;
  tagRules: number;
  standardWindowDays: number;
  researchWindowDays: number;
  ready: boolean;
} {
  const ready =
    bookmarkPolicyCatalog.length === 2 &&
    bookmarkTagRules.length === 4 &&
    standardBookmarkPolicy.staleAfterDays === 180 &&
    researchBookmarkPolicy.staleAfterDays === 120 &&
    bookmarkResearchThresholds.recheckGraceDays < researchBookmarkPolicy.staleAfterDays;
  return {
    policies: bookmarkPolicyCatalog.length,
    tagRules: bookmarkTagRules.length,
    standardWindowDays: standardBookmarkPolicy.staleAfterDays,
    researchWindowDays: researchBookmarkPolicy.staleAfterDays,
    ready,
  };
}

// ---------------------------------------------------------------------------
// Worked examples.
// ---------------------------------------------------------------------------

/** Timestamps for the examples. */
const EXAMPLE_NOW = Date.UTC(2025, 6, 1, 12, 0, 0);
const DAY = bookmarkStoreDayMs;

/** One worked example judged under both policies. */
export interface BookmarkPolicyExample {
  readonly name: string;
  readonly record: LensBookmarkRecord;
  readonly standardEarns: boolean;
  readonly researchEarns: boolean;
  readonly why: string;
}

/** Worked examples, positive and negative, each annotated. */
export const bookmarkPolicyExamples: readonly BookmarkPolicyExample[] = [
  {
    name: 'the daily brief',
    record: {
      id: 'bm-0011',
      url: 'https://news.example.org/daily',
      title: 'Daily brief',
      tags: [],
      addedAt: EXAMPLE_NOW - 400 * DAY,
      lastVisitedAt: EXAMPLE_NOW - 2 * DAY,
      visitCount: 128,
    },
    standardEarns: true,
    researchEarns: true,
    why: 'Visited two days ago under both recency bars. Both policies keep it; the visit does the arguing.',
  },
  {
    name: 'the forgotten conversion tool',
    record: {
      id: 'bm-0012',
      url: 'https://tools.example.net/converter',
      title: 'Converts things',
      tags: [],
      addedAt: EXAMPLE_NOW - 300 * DAY,
      lastVisitedAt: EXAMPLE_NOW - 75 * DAY,
      visitCount: 1,
    },
    standardEarns: true,
    researchEarns: false,
    why: 'Visited once, 75 idle days: inside the standard 90-day recency bar, outside the research 60-day bar with too few visits to compensate.',
  },
  {
    name: 'the ledger source',
    record: {
      id: 'bm-0013',
      url: 'https://papers.example.org/corpus-index',
      title: 'Corpus index',
      tags: ['source-ledger'],
      addedAt: EXAMPLE_NOW - 500 * DAY,
      lastVisitedAt: EXAMPLE_NOW - 300 * DAY,
      visitCount: 2,
    },
    standardEarns: true,
    researchEarns: true,
    why: 'Pinned on both policies. Staleness is irrelevant for fixtures; unpinning is a user action, never a sweep.',
  },
  {
    name: 'the fresh capture',
    record: {
      id: 'bm-0014',
      url: 'https://review.example.com/summer-reading',
      title: 'Summer reading list',
      tags: ['needs-summary'],
      addedAt: EXAMPLE_NOW - 10 * DAY,
      lastVisitedAt: EXAMPLE_NOW - 10 * DAY,
      visitCount: 0,
    },
    standardEarns: true,
    researchEarns: true,
    why: 'Ten days old with a summary owed. Inside the 30-day grace on both desks; the queue gets time to work.',
  },
  {
    name: 'the stale capture',
    record: {
      id: 'bm-0015',
      url: 'https://review.example.com/winter-reading',
      title: 'Winter reading list',
      tags: ['needs-summary'],
      addedAt: EXAMPLE_NOW - 120 * DAY,
      lastVisitedAt: EXAMPLE_NOW - 120 * DAY,
      visitCount: 0,
    },
    standardEarns: false,
    researchEarns: false,
    why: 'Four months old with the summary still owed. The 30-day grace closed long ago and the idle days exceed both recency bars; the capture stops pretending otherwise.',
  },
  {
    name: 'the failed recheck',
    record: {
      id: 'bm-0016',
      url: 'https://status.example.net/incidents',
      title: 'Incident status',
      tags: ['recheck-monthly'],
      addedAt: EXAMPLE_NOW - 200 * DAY,
      lastVisitedAt: EXAMPLE_NOW - 100 * DAY,
      visitCount: 1,
    },
    standardEarns: false,
    researchEarns: false,
    why: 'One visit, 100 idle days. Past both recency bars, short on both visit bars, and the 45-day recheck grace closed long ago. The cadence died; both desks sweep it.',
  },
  {
    name: 'the recheck still alive',
    record: {
      id: 'bm-0017',
      url: 'https://status.example.net/rollout',
      title: 'Rollout status',
      tags: ['recheck-monthly'],
      addedAt: EXAMPLE_NOW - 60 * DAY,
      lastVisitedAt: EXAMPLE_NOW - 20 * DAY,
      visitCount: 3,
    },
    standardEarns: true,
    researchEarns: true,
    why: 'Last visited 20 days ago: inside the cadence grace and both recency bars. The tag and the visits agree.',
  },
  {
    name: 'the primary source',
    record: {
      id: 'bm-0018',
      url: 'https://spec.example.org/draft-7',
      title: 'Spec draft',
      tags: ['primary-source'],
      addedAt: EXAMPLE_NOW - 100 * DAY,
      lastVisitedAt: EXAMPLE_NOW - 90 * DAY,
      visitCount: 1,
    },
    standardEarns: true,
    researchEarns: true,
    why: 'One visit, 90 idle days, and the standard desk still keeps it on recency; the research desk keeps it on the pin. Anchors do not age out while the argument stands.',
  },
];
