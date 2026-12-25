/**
 * The default watch stance: hourly checks that respect quiet hours, an eighty
 * character floor, and a weight function that refuses to count cookie-banner
 * churn as news.
 */
import type { LensWatchTarget, LensWatchPolicy, PageDiff } from '../types';
import { diffIsNoChange, diffChangeKind } from './change-diff';

// ---------------------------------------------------------------------------
// Prose constants.
// ---------------------------------------------------------------------------

/** The policy's display name. */
export const standardWatchName: string = 'Standard Watch';

/** What the policy is for, in one sentence. */
export const standardWatchPurpose: string =
  'Check watched pages once an hour, stay silent through the night, and surface only changes that clear eighty characters of real, non-boilerplate text.';

/** The usage note for hosts applying the policy. */
export const standardWatchNote: string =
  'The default for pages whose changes matter eventually, not immediately: a changelog, a docs page, a policy page. For price and stock pages the alert policy exists; do not slow that one down to this tempo.';

// ---------------------------------------------------------------------------
// Tuning constants.
// ---------------------------------------------------------------------------

/** Minutes between checks. */
export const STANDARD_CHECK_EVERY_MINUTES = 60;

/** Whether quiet hours hold the checks. */
export const STANDARD_QUIET_HOURS = true;

/** Minimum changed characters worth surfacing. */
export const STANDARD_MIN_CHANGE_CHARS = 80;

/** Whether diffs get a one-line summary. */
export const STANDARD_SUMMARIZE = true;

/** Quiet window start, hour UTC, inclusive. */
export const QUIET_START_HOUR_UTC = 22;

/** Quiet window end, hour UTC, exclusive. */
export const QUIET_END_HOUR_UTC = 7;

/** Lines shorter than this count as punctuation churn, not text. */
export const STANDARD_MIN_LINE_CHARS = 3;

// ---------------------------------------------------------------------------
// Boilerplate catalog: lines that never count as change.
// ---------------------------------------------------------------------------

/** One boilerplate pattern: what the line must equal, lowercase and trimmed. */
export interface TrivialLineRow {
  readonly pattern: string;
  readonly note: string;
}

/** The catalog, in no particular order; matched by exact lowercase equality. */
export const TRIVIAL_LINE_PATTERNS: readonly TrivialLineRow[] = [
  { pattern: '-', note: 'a bare dash is a layout placeholder, not a sentence' },
  { pattern: '\u2014', note: 'same, em dash variant' },
  { pattern: '*', note: 'a lone bullet carries no information' },
  { pattern: 'read more', note: 'the eternal call-to-action; it changes nothing' },
  { pattern: 'learn more', note: 'its sibling' },
  { pattern: 'advertisement', note: 'ad slot label; ad servers rotate it hourly' },
  { pattern: 'sponsored', note: 'paid slot label; same rotation problem' },
  { pattern: 'cookie settings', note: 'consent banner furniture' },
  { pattern: 'accept cookies', note: 'consent banner furniture' },
  { pattern: 'manage preferences', note: 'consent banner furniture' },
  { pattern: 'subscribe', note: 'newsletter furniture' },
  { pattern: 'sign up', note: 'account funnel furniture' },
  { pattern: 'log in', note: 'account funnel furniture' },
  { pattern: 'share this', note: 'social widget label' },
  { pattern: 'related articles', note: 'recommendation rail label; its contents churn constantly' },
  { pattern: 'back to top', note: 'navigation furniture' },
  { pattern: 'all rights reserved', note: 'footer boilerplate' },
  { pattern: 'loading', note: 'a spinner caught mid-flight by the snapshot' },
];

/** True when a line is boilerplate: blank, tiny, or in the catalog. */
export function standardIsTrivialLine(line: string): boolean {
  const trimmed = line.trim().toLowerCase();
  if (trimmed.length === 0) return true;
  if (trimmed.length < STANDARD_MIN_LINE_CHARS) return true;
  for (const row of TRIVIAL_LINE_PATTERNS) {
    if (trimmed === row.pattern) return true;
  }
  return false;
}

/** Weight one line contributes to a change: zero for boilerplate, else length plus newline. */
export function standardLineWeight(line: string): number {
  if (standardIsTrivialLine(line)) return 0;
  return line.length + 1;
}

/** Weight a diff carries under this policy, over every shown line on both sides. */
export function standardChangeWeight(diff: PageDiff): number {
  let weight = 0;
  for (const line of diff.addedLines) weight += standardLineWeight(line);
  for (const line of diff.removedLines) weight += standardLineWeight(line);
  return weight;
}

// ---------------------------------------------------------------------------
// Quiet hours. Pure UTC arithmetic; the same instant always answers the same.
// ---------------------------------------------------------------------------

/** Hour-of-day in UTC for one timestamp. */
export function standardHourUtc(at: number): number {
  if (!Number.isFinite(at) || at <= 0) return 0;
  return new Date(at).getUTCHours();
}

/** True when the timestamp falls inside the quiet window. */
export function standardIsQuietHour(at: number): boolean {
  const hour = standardHourUtc(at);
  if (QUIET_START_HOUR_UTC > QUIET_END_HOUR_UTC) {
    // The window wraps midnight: 22:00 through 06:59.
    return hour >= QUIET_START_HOUR_UTC || hour < QUIET_END_HOUR_UTC;
  }
  return hour >= QUIET_START_HOUR_UTC && hour < QUIET_END_HOUR_UTC;
}

/** First non-quiet millisecond at or after `at`. */
export function standardQuietEndsAt(at: number): number {
  if (!standardIsQuietHour(at)) return at;
  const date = new Date(at);
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth();
  const day = date.getUTCDate();
  const hour = date.getUTCHours();
  if (hour >= QUIET_START_HOUR_UTC) {
    // Midnight passed inside the window; the window ends tomorrow 07:00 UTC.
    return Date.UTC(year, month, day + 1, QUIET_END_HOUR_UTC, 0, 0, 0);
  }
  return Date.UTC(year, month, day, QUIET_END_HOUR_UTC, 0, 0, 0);
}

/** Whether a check is due: the interval has elapsed since the last check. */
export function standardDue(lastCheckedAt: number, now: number, everyMinutes: number = STANDARD_CHECK_EVERY_MINUTES): boolean {
  if (!Number.isFinite(lastCheckedAt) || lastCheckedAt <= 0) return true;
  if (!Number.isFinite(now) || now < lastCheckedAt) return false;
  return now - lastCheckedAt >= everyMinutes * 60_000;
}

/** When the next check may run, quiet hours included: a due check inside the night waits for morning. */
export function standardNextCheckAt(lastCheckedAt: number, now: number, everyMinutes: number = STANDARD_CHECK_EVERY_MINUTES): { at: number; waitedForQuiet: boolean } {
  const dueAt = (Number.isFinite(lastCheckedAt) && lastCheckedAt > 0 ? lastCheckedAt : now) + everyMinutes * 60_000;
  const candidate = Math.max(dueAt, now);
  if (standardIsQuietHour(candidate)) {
    return { at: standardQuietEndsAt(candidate), waitedForQuiet: true };
  }
  return { at: candidate, waitedForQuiet: false };
}

// ---------------------------------------------------------------------------
// The surfacing rule.
// ---------------------------------------------------------------------------

/**
 * Surface a change only when it is real: not the empty diff, not pure
 * whitespace churn, and at least eighty characters of weight after the
 * boilerplate discount. Digits do not get special treatment here; that is the
 * alert policy's job.
 */
export function standardWorthSurfacing(diff: PageDiff): boolean {
  if (diffIsNoChange(diff)) return false;
  const kind = diffChangeKind(diff);
  if (kind === 'none' || kind === 'whitespace') return false;
  return standardChangeWeight(diff) >= STANDARD_MIN_CHANGE_CHARS;
}

/** The surfacing rule with its reason, for receipts and reports. */
export interface SurfaceVerdict {
  readonly surface: boolean;
  readonly weight: number;
  readonly kind: string;
  readonly reason: string;
}

/** Same rule as standardWorthSurfacing, with the why spelled out. */
export function standardSurfaceVerdict(diff: PageDiff): SurfaceVerdict {
  const weight = standardChangeWeight(diff);
  const kind = diffChangeKind(diff);
  if (diffIsNoChange(diff)) {
    return { surface: false, weight, kind, reason: 'the snapshots match; there is nothing to report' };
  }
  if (kind === 'whitespace') {
    return { surface: false, weight, kind, reason: 'only whitespace moved; the page reads the same' };
  }
  if (weight < STANDARD_MIN_CHANGE_CHARS) {
    return {
      surface: false,
      weight,
      kind,
      reason: 'weight ' + String(weight) + ' chars after the boilerplate discount, under the floor of ' + String(STANDARD_MIN_CHANGE_CHARS),
    };
  }
  return {
    surface: true,
    weight,
    kind,
    reason: 'weight ' + String(weight) + ' chars of ' + kind + ' clears the floor of ' + String(STANDARD_MIN_CHANGE_CHARS),
  };
}

/** The one-line summary, or null when the policy keeps summaries off. */
export function standardSummaryLine(diff: PageDiff): string | null {
  if (!STANDARD_SUMMARIZE) return null;
  if (diffIsNoChange(diff)) return null;
  return diff.summary;
}

/** One sweep decision for one target: check it, or hold it. */
export interface SweepDecision {
  readonly targetId: string;
  readonly check: boolean;
  readonly reason: string;
}

/**
 * Sweep a list of watch targets at `now`: due targets pass, due-but-quiet
 * targets wait for the morning window, and targets that are simply not due
 * stay untouched.
 */
export function standardSweepTargets(targets: readonly LensWatchTarget[], now: number): readonly SweepDecision[] {
  const decisions: SweepDecision[] = [];
  for (const target of targets) {
    const everyMinutes = target.everyMinutes > 0 ? target.everyMinutes : STANDARD_CHECK_EVERY_MINUTES;
    if (!standardDue(target.lastCheckedAt, now, everyMinutes)) {
      decisions.push({ targetId: target.id, check: false, reason: 'not due; next check in ' + String(Math.ceil((target.lastCheckedAt + everyMinutes * 60_000 - now) / 60_000)) + 'min' });
      continue;
    }
    if (STANDARD_QUIET_HOURS && standardIsQuietHour(now)) {
      decisions.push({ targetId: target.id, check: false, reason: 'due, but quiet hours hold until ' + String(QUIET_END_HOUR_UTC) + ':00 UTC' });
      continue;
    }
    decisions.push({ targetId: target.id, check: true, reason: 'due now' });
  }
  return decisions;
}

// ---------------------------------------------------------------------------
// The policy object.
// ---------------------------------------------------------------------------

/** Standard Watch: the default watch policy. */
export const standardWatch: LensWatchPolicy = {
  id: 'standard-watch',
  name: standardWatchName,
  purpose: standardWatchPurpose,
  note: standardWatchNote,
  checkEveryMinutes: STANDARD_CHECK_EVERY_MINUTES,
  quietHours: STANDARD_QUIET_HOURS,
  minChangeChars: STANDARD_MIN_CHANGE_CHARS,
  summarize: STANDARD_SUMMARIZE,
  worthSurfacing: (diff) => standardWorthSurfacing(diff),
};

// ---------------------------------------------------------------------------
// Reporting helpers.
// ---------------------------------------------------------------------------

/** One-line description with the real numbers. */
export function standardWatchDescribe(): string {
  return (
    standardWatch.name +
    ': every ' +
    String(standardWatch.checkEveryMinutes) +
    'min, quiet hours ' +
    (standardWatch.quietHours ? 'on (' + String(QUIET_START_HOUR_UTC) + ':00-' + String(QUIET_END_HOUR_UTC) + ':00 UTC)' : 'off') +
    ', floor ' +
    String(standardWatch.minChangeChars) +
    ' chars after boilerplate, summaries ' +
    (standardWatch.summarize ? 'on' : 'off')
  );
}

/** Contrast this policy against another watch policy, line by line. */
export function standardWatchCompare(other: {
  readonly name: string;
  readonly checkEveryMinutes: number;
  readonly quietHours: boolean;
  readonly minChangeChars: number;
}): readonly string[] {
  const lines: string[] = [];
  lines.push('cadence: ' + String(standardWatch.checkEveryMinutes) + 'min vs ' + String(other.checkEveryMinutes) + 'min (' + other.name + ')');
  lines.push('quiet hours: ' + (standardWatch.quietHours ? 'on' : 'off') + ' vs ' + (other.quietHours ? 'on' : 'off'));
  lines.push('floor: ' + String(standardWatch.minChangeChars) + ' vs ' + String(other.minChangeChars) + ' chars');
  if (standardWatch.minChangeChars > other.minChangeChars) {
    lines.push('this policy is the pickier one; it swallows churn the other would report');
  } else {
    lines.push('the other policy is the pickier one; this one reports more noise');
  }
  return lines;
}

/** Flat row for dashboards and notebooks. */
export function standardWatchExportRow(): Readonly<Record<string, string | number | boolean>> {
  return {
    policy: standardWatch.id,
    checkEveryMinutes: standardWatch.checkEveryMinutes,
    quietHours: standardWatch.quietHours,
    quietStartUtc: QUIET_START_HOUR_UTC,
    quietEndUtc: QUIET_END_HOUR_UTC,
    minChangeChars: standardWatch.minChangeChars,
    summarize: standardWatch.summarize,
    boilerplatePatterns: TRIVIAL_LINE_PATTERNS.length,
  };
}

// ---------------------------------------------------------------------------
// Worked examples.
// ---------------------------------------------------------------------------

const EXAMPLE_AT = 1_737_679_200_000;

/** A real change: a paragraph moved. Eighty-plus chars of true text. */
const REAL_ADDED = 'The library will close early on Friday for shelving maintenance. Books due that day are automatically renewed through the weekend, and holds wait at the desk until Monday.';

/** Positive example: a substantial paragraph clears the floor. */
export const standardWatchExample = {
  diff: {
    url: 'https://library.example.org/notices',
    addedChars: REAL_ADDED.length + 1,
    removedChars: 0,
    addedLines: [REAL_ADDED],
    removedLines: [],
    at: EXAMPLE_AT,
    summary: '1 line added',
  } as PageDiff,
  surfaced: standardWorthSurfacing({
    url: 'https://library.example.org/notices',
    addedChars: REAL_ADDED.length + 1,
    removedChars: 0,
    addedLines: [REAL_ADDED],
    removedLines: [],
    at: EXAMPLE_AT,
    summary: '1 line added',
  }),
  note: 'one paragraph of 170-odd characters, none of it boilerplate; the weight clears eighty and the policy surfaces it.',
};

/** Negative example: cookie-banner churn weighs nothing. */
export const standardWatchChurnExample = {
  diff: {
    url: 'https://news.example.net/front',
    addedChars: 26,
    removedChars: 22,
    addedLines: ['Accept cookies', 'Advertisement', 'Subscribe'],
    removedLines: ['Manage preferences', 'Sponsored', 'Sign up'],
    at: EXAMPLE_AT,
    summary: '3 lines replaced',
  } as PageDiff,
  weight: standardChangeWeight({
    url: 'https://news.example.net/front',
    addedChars: 26,
    removedChars: 22,
    addedLines: ['Accept cookies', 'Advertisement', 'Subscribe'],
    removedLines: ['Manage preferences', 'Sponsored', 'Sign up'],
    at: EXAMPLE_AT,
    summary: '3 lines replaced',
  }),
  surfaced: standardWorthSurfacing({
    url: 'https://news.example.net/front',
    addedChars: 26,
    removedChars: 22,
    addedLines: ['Accept cookies', 'Advertisement', 'Subscribe'],
    removedLines: ['Manage preferences', 'Sponsored', 'Sign up'],
    at: EXAMPLE_AT,
    summary: '3 lines replaced',
  }),
  expectedWeight: 0,
  note: 'every line on both sides is in the boilerplate catalog, so the weight is zero and the diff is swallowed no matter what the raw char counts say.',
};

/** Negative example: whitespace-only and no-change diffs never surface. */
export const standardWatchBlankExample = {
  whitespaceDiff: {
    url: 'https://a.example.org/x',
    addedChars: 40,
    removedChars: 40,
    addedLines: ['   ', '\t', '    '],
    removedLines: ['', '  ', '\t'],
    at: EXAMPLE_AT,
    summary: '3 lines replaced',
  } as PageDiff,
  noChangeDiff: {
    url: 'https://a.example.org/x',
    addedChars: 0,
    removedChars: 0,
    addedLines: [],
    removedLines: [],
    at: EXAMPLE_AT,
    summary: 'no change',
  } as PageDiff,
  surfacedWhitespace: standardWorthSurfacing({
    url: 'https://a.example.org/x',
    addedChars: 40,
    removedChars: 40,
    addedLines: ['   ', '\t', '    '],
    removedLines: ['', '  ', '\t'],
    at: EXAMPLE_AT,
    summary: '3 lines replaced',
  }),
  surfacedNoChange: standardWorthSurfacing({
    url: 'https://a.example.org/x',
    addedChars: 0,
    removedChars: 0,
    addedLines: [],
    removedLines: [],
    at: EXAMPLE_AT,
    summary: 'no change',
  }),
  note: 'both verdicts are false: whitespace churn fails the kind gate before the weight is even read, and the empty diff fails before that.',
};

/** Quiet hours example: a due check at 23:00 UTC waits for 07:00. */
export const standardWatchQuietExample = {
  lastCheckedAt: Date.UTC(2025, 0, 23, 22, 0, 0, 0) - 60 * 60_000,
  now: Date.UTC(2025, 0, 23, 22, 0, 0, 0),
  quietNow: standardIsQuietHour(Date.UTC(2025, 0, 23, 22, 0, 0, 0)),
  quietAtNoon: standardIsQuietHour(Date.UTC(2025, 0, 23, 12, 0, 0, 0)),
  quietAt6am: standardIsQuietHour(Date.UTC(2025, 0, 23, 6, 0, 0, 0)),
  nextCheck: standardNextCheckAt(Date.UTC(2025, 0, 23, 22, 0, 0, 0) - 60 * 60_000, Date.UTC(2025, 0, 23, 22, 0, 0, 0)),
  note: '22:00 UTC is already quiet, 12:00 is not, and 06:59 still is; the next check lands at 07:00 UTC with waitedForQuiet true.',
};

/** Trivial-line example: each catalog row and one non-trivial line for contrast. */
export const standardWatchTrivialExample = {
  trivial: ['-', 'Read More', 'advertisement', 'All rights reserved', ''],
  weights: ['-', 'Read More', 'advertisement', 'All rights reserved', ''].map(standardLineWeight),
  notTrivial: 'The reading room opens at nine.',
  notTrivialWeight: standardLineWeight('The reading room opens at nine.'),
  note: 'matching is exact on the trimmed lowercase line, so "Read More" hits the catalog but "The reading room opens at nine." sails through with full weight.',
};

/** Verdict example: the same diff, surfacing and not, with reasons. */
export const standardWatchVerdictExample = {
  surface: standardSurfaceVerdict(standardWatchExample.diff),
  churn: standardSurfaceVerdict(standardWatchChurnExample.diff),
  blank: standardSurfaceVerdict(standardWatchBlankExample.whitespaceDiff),
  summaryLine: standardSummaryLine(standardWatchExample.diff),
  note: 'the verdict carries the weight and the reason so a receipt can say why a change passed or was swallowed; worthSurfacing stays the boolean gate the policy object exposes.',
};

/** Sweep example: three targets, one due, one held by quiet hours, one waiting. */
export const standardWatchSweepExample = {
  targets: [
    { id: 'notices', url: 'https://library.example.org/notices', label: 'library notices', everyMinutes: 60, lastCheckedAt: Date.UTC(2025, 0, 23, 12, 0, 0, 0), lastText: '', changeCount: 0 },
    { id: 'faq', url: 'https://support.example.org/faq', label: 'support faq', everyMinutes: 30, lastCheckedAt: Date.UTC(2025, 0, 23, 21, 30, 0, 0), lastText: '', changeCount: 0 },
    { id: 'pricing-page', url: 'https://shop.example.com/pricing', label: 'pricing page', everyMinutes: 60, lastCheckedAt: Date.UTC(2025, 0, 23, 11, 45, 0, 0), lastText: '', changeCount: 0 },
  ] as readonly LensWatchTarget[],
  now: Date.UTC(2025, 0, 23, 22, 0, 0, 0),
  decisions: standardSweepTargets(
    [
      { id: 'notices', url: 'https://library.example.org/notices', label: 'library notices', everyMinutes: 60, lastCheckedAt: Date.UTC(2025, 0, 23, 12, 0, 0, 0), lastText: '', changeCount: 0 },
      { id: 'faq', url: 'https://support.example.org/faq', label: 'support faq', everyMinutes: 30, lastCheckedAt: Date.UTC(2025, 0, 23, 21, 30, 0, 0), lastText: '', changeCount: 0 },
      { id: 'pricing-page', url: 'https://shop.example.com/pricing', label: 'pricing page', everyMinutes: 60, lastCheckedAt: Date.UTC(2025, 0, 23, 11, 45, 0, 0), lastText: '', changeCount: 0 },
    ],
    Date.UTC(2025, 0, 23, 22, 0, 0, 0),
  ),
  note: 'at 22:00 UTC quiet hours hold every due target: the faq lands due exactly on the hour, the pricing page is hours overdue, and nothing gets checked until 07:00 UTC.',
};
