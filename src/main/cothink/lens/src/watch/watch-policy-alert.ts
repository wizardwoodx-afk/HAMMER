/**
 * The fast watch stance: ten-minute checks around the clock, a twenty
 * character floor, and a standing pass for any line where a digit moved —
 * price and stock pages live here.
 */
import type { LensWatchTarget, LensWatchPolicy, PageDiff } from '../types';
import { diffIsNoChange, diffChangeKind, diffSubstantiveChars } from './change-diff';

// ---------------------------------------------------------------------------
// Prose constants.
// ---------------------------------------------------------------------------

/** The policy's display name. */
export const alertWatchName: string = 'Alert Watch';

/** What the policy is for, in one sentence. */
export const alertWatchPurpose: string =
  'Check fast-changing pages every ten minutes, day and night, and surface any change the moment a digit moves or twenty characters of real text shift.';

/** The usage note for hosts applying the policy. */
export const alertWatchNote: string =
  'The user opted into alerts, so quiet hours are pinned off. Keep the target list short: ten-minute checks against a handful of pages are polite, against a hundred they are a load no host asked for.';

// ---------------------------------------------------------------------------
// Tuning constants.
// ---------------------------------------------------------------------------

/** Minutes between checks. */
export const ALERT_CHECK_EVERY_MINUTES = 10;

/** Whether quiet hours hold the checks: false, by explicit user opt-in. */
export const ALERT_QUIET_HOURS = false;

/** Minimum changed characters worth surfacing when no digit moved. */
export const ALERT_MIN_CHANGE_CHARS = 20;

/** Whether diffs get a one-line summary. */
export const ALERT_SUMMARIZE = true;

/** Ceiling on targets one alert watch should carry, as a guard rail. */
export const ALERT_TARGET_CEILING = 12;

/** Lines shorter than this count as punctuation churn, not text. */
export const ALERT_MIN_LINE_CHARS = 3;

// ---------------------------------------------------------------------------
// Digit rules: the reason this policy exists.
// ---------------------------------------------------------------------------

/** True when a line carries a digit. */
export function alertHasDigit(line: string): boolean {
  return /\d/.test(line);
}

/** The changed lines that carry digits, added first then removed, shown lines only. */
export function alertDigitLines(diff: PageDiff): readonly string[] {
  const lines: string[] = [];
  for (const line of diff.addedLines) {
    if (alertHasDigit(line)) lines.push(line);
  }
  for (const line of diff.removedLines) {
    if (alertHasDigit(line)) lines.push(line);
  }
  return lines;
}

/** True when any shown changed line on either side carries a digit. */
export function alertHasDigitChange(diff: PageDiff): boolean {
  return alertDigitLines(diff).length > 0;
}

/** True when a line is boilerplate: blank, tiny, or pure punctuation. */
export function alertIsTrivialLine(line: string): boolean {
  const trimmed = line.trim();
  if (trimmed.length === 0) return true;
  if (trimmed.length < ALERT_MIN_LINE_CHARS) return true;
  // A line of nothing but punctuation carries no information either.
  return trimmed.replace(/[^\p{L}\p{N}]/gu, '').length === 0;
}

/** Chars a diff carries that are neither blank nor pure punctuation. */
export function alertChangeWeight(diff: PageDiff): number {
  return diffSubstantiveChars(diff);
}

// ---------------------------------------------------------------------------
// The surfacing rule.
// ---------------------------------------------------------------------------

/**
 * Surface a change when a digit moved — that is the standing pass — or when
 * the change carries at least twenty characters of real text. The empty diff
 * and pure whitespace churn never surface, alert mode or not.
 */
export function alertWorthSurfacing(diff: PageDiff): boolean {
  if (diffIsNoChange(diff)) return false;
  const kind = diffChangeKind(diff);
  if (kind === 'none' || kind === 'whitespace') return false;
  if (alertHasDigitChange(diff)) return true;
  return alertChangeWeight(diff) >= ALERT_MIN_CHANGE_CHARS;
}

/** The surfacing rule with its reason, for receipts and reports. */
export interface AlertVerdict {
  readonly surface: boolean;
  readonly viaDigits: boolean;
  readonly weight: number;
  readonly reason: string;
}

/** Same rule as alertWorthSurfacing, with the why spelled out. */
export function alertSurfaceVerdict(diff: PageDiff): AlertVerdict {
  const weight = alertChangeWeight(diff);
  if (diffIsNoChange(diff)) {
    return { surface: false, viaDigits: false, weight, reason: 'the snapshots match; nothing to alert on' };
  }
  const kind = diffChangeKind(diff);
  if (kind === 'whitespace') {
    return { surface: false, viaDigits: false, weight, reason: 'only whitespace moved; the page reads the same' };
  }
  if (alertHasDigitChange(diff)) {
    const digits = alertDigitLines(diff);
    return {
      surface: true,
      viaDigits: true,
      weight,
      reason: 'a digit moved on ' + String(digits.length) + ' line(s); the figure pass fires before any char floor',
    };
  }
  if (weight < ALERT_MIN_CHANGE_CHARS) {
    return {
      surface: false,
      viaDigits: false,
      weight,
      reason: 'no digits moved and weight ' + String(weight) + ' sits under the floor of ' + String(ALERT_MIN_CHANGE_CHARS),
    };
  }
  return {
    surface: true,
    viaDigits: false,
    weight,
    reason: 'no digits, but ' + String(weight) + ' chars of ' + kind + ' clears the floor of ' + String(ALERT_MIN_CHANGE_CHARS),
  };
}

// ---------------------------------------------------------------------------
// Cadence helpers. Quiet hours are pinned off, so checks never pause.
// ---------------------------------------------------------------------------

/** Whether a check is due: ten minutes since the last one, or never checked. */
export function alertDue(lastCheckedAt: number, now: number, everyMinutes: number = ALERT_CHECK_EVERY_MINUTES): boolean {
  if (!Number.isFinite(lastCheckedAt) || lastCheckedAt <= 0) return true;
  if (!Number.isFinite(now) || now < lastCheckedAt) return false;
  return now - lastCheckedAt >= everyMinutes * 60_000;
}

/**
 * When the next check runs. With quiet hours pinned off this is simply the
 * due time; the function exists so callers can share one shape with the
 * standard policy and so the pinned-off choice is visible in code, not just
 * in prose.
 */
export function alertNextCheckAt(lastCheckedAt: number, now: number, everyMinutes: number = ALERT_CHECK_EVERY_MINUTES): { at: number; waitedForQuiet: boolean } {
  const dueAt = (Number.isFinite(lastCheckedAt) && lastCheckedAt > 0 ? lastCheckedAt : now) + everyMinutes * 60_000;
  return { at: Math.max(dueAt, now), waitedForQuiet: false };
}

/** Whether the alert watch would respect quiet hours at `at`. Always false here. */
export function alertIsQuietHour(at: number): boolean {
  void at;
  return false;
}

// ---------------------------------------------------------------------------
// The policy object.
// ---------------------------------------------------------------------------

/** Alert Watch: the fast, digits-first watch policy. */
export const alertWatch: LensWatchPolicy = {
  id: 'alert-watch',
  name: alertWatchName,
  purpose: alertWatchPurpose,
  note: alertWatchNote,
  checkEveryMinutes: ALERT_CHECK_EVERY_MINUTES,
  quietHours: ALERT_QUIET_HOURS,
  minChangeChars: ALERT_MIN_CHANGE_CHARS,
  summarize: ALERT_SUMMARIZE,
  worthSurfacing: (diff) => alertWorthSurfacing(diff),
};

// ---------------------------------------------------------------------------
// Reporting helpers.
// ---------------------------------------------------------------------------

/** One-line description with the real numbers. */
export function alertWatchDescribe(): string {
  return (
    alertWatch.name +
    ': every ' +
    String(alertWatch.checkEveryMinutes) +
    'min, quiet hours ' +
    (alertWatch.quietHours ? 'on' : 'off (user opted into alerts)') +
    ', floor ' +
    String(alertWatch.minChangeChars) +
    ' chars, figure pass always on, summaries ' +
    (alertWatch.summarize ? 'on' : 'off')
  );
}

/** Contrast this policy against the standard watch, line by line. */
export function alertWatchCompare(other: {
  readonly name: string;
  readonly checkEveryMinutes: number;
  readonly quietHours: boolean;
  readonly minChangeChars: number;
}): readonly string[] {
  const lines: string[] = [];
  lines.push('cadence: ' + String(alertWatch.checkEveryMinutes) + 'min vs ' + String(other.checkEveryMinutes) + 'min (' + other.name + ')');
  lines.push('quiet hours: ' + (alertWatch.quietHours ? 'on' : 'off') + ' vs ' + (other.quietHours ? 'on' : 'off'));
  lines.push('floor: ' + String(alertWatch.minChangeChars) + ' vs ' + String(other.minChangeChars) + ' chars');
  lines.push('figure pass: this policy surfaces any digit change outright; the other weighs digits like any other text');
  return lines;
}

/** Flat row for dashboards and notebooks. */
export function alertWatchExportRow(): Readonly<Record<string, string | number | boolean>> {
  return {
    policy: alertWatch.id,
    checkEveryMinutes: alertWatch.checkEveryMinutes,
    quietHours: alertWatch.quietHours,
    minChangeChars: alertWatch.minChangeChars,
    summarize: alertWatch.summarize,
    targetCeiling: ALERT_TARGET_CEILING,
  };
}

/** Whether a target list fits the guard rail. */
export function alertShapeOk(targetCount: number): { ok: boolean; note: string } {
  if (!Number.isFinite(targetCount) || targetCount < 0) return { ok: false, note: 'target count is not a number this policy can read' };
  if (targetCount > ALERT_TARGET_CEILING) {
    return {
      ok: false,
      note:
        'alert watch holds ' +
        String(targetCount) +
        ' targets; past ' +
        String(ALERT_TARGET_CEILING) +
        ' the ten-minute cadence is a load no site agreed to, so split the list or slow some targets',
    };
  }
  return { ok: true, note: String(targetCount) + ' targets fit inside the guard rail of ' + String(ALERT_TARGET_CEILING) };
}

// ---------------------------------------------------------------------------
// Sweep and stagger: how a batch of targets rides one ten-minute window.
// ---------------------------------------------------------------------------

/** One sweep decision for one target: check it now, or wait for its slot. */
export interface AlertSweepDecision {
  readonly targetId: string;
  readonly check: boolean;
  readonly reason: string;
}

/** Sweep a list of targets at `now`: due targets pass, the rest wait. No quiet holds. */
export function alertSweepTargets(targets: readonly LensWatchTarget[], now: number): readonly AlertSweepDecision[] {
  const decisions: AlertSweepDecision[] = [];
  for (const target of targets) {
    const everyMinutes = target.everyMinutes > 0 ? target.everyMinutes : ALERT_CHECK_EVERY_MINUTES;
    if (alertDue(target.lastCheckedAt, now, everyMinutes)) {
      decisions.push({ targetId: target.id, check: true, reason: 'due now' });
    } else {
      const waitMs = target.lastCheckedAt + everyMinutes * 60_000 - now;
      decisions.push({ targetId: target.id, check: false, reason: 'not due; next check in ' + String(Math.ceil(waitMs / 60_000)) + 'min' });
    }
  }
  return decisions;
}

/**
 * Stagger targets evenly across one cadence window so a batch never fires as
 * one burst. Target i gets slot floor(i * window / n); with three targets on
 * a ten-minute window the slots land at minutes 0, 3, and 6.
 */
export function alertStaggerSlots(targetCount: number, everyMinutes: number = ALERT_CHECK_EVERY_MINUTES): readonly number[] {
  const n = Math.max(0, Math.floor(targetCount));
  if (n === 0) return [];
  const window = Math.max(1, everyMinutes);
  const slots: number[] = [];
  for (let i = 0; i < n; i++) {
    slots.push(Math.floor((i * window) / n));
  }
  return slots;
}

/** Priority tier for a surfaced diff, for the order notifications appear in. */
export type AlertPriority = 'figure' | 'structural' | 'prose';

/** Rank a diff: digits first, then structure, then plain prose. */
export function alertPriority(diff: PageDiff): AlertPriority {
  const kind = diffChangeKind(diff);
  if (kind === 'figure') return 'figure';
  if (kind === 'structural') return 'structural';
  return 'prose';
}

// ---------------------------------------------------------------------------
// Worked examples.
// ---------------------------------------------------------------------------

const EXAMPLE_AT = 1_737_679_200_000;

/** A price drop, the canonical alert. */
const PRICE_DIFF: PageDiff = {
  url: 'https://shop.example.com/item/42',
  addedChars: 15,
  removedChars: 13,
  addedLines: ['In stock \u2014 45 dollars'],
  removedLines: ['In stock \u2014 40 dollars'],
  at: EXAMPLE_AT,
  summary: '1 line replaced; one figure changed in place',
};

/** Positive example: the digit pass fires even under the char floor. */
export const alertWatchExample = {
  diff: PRICE_DIFF,
  digitLines: alertDigitLines(PRICE_DIFF),
  verdict: alertSurfaceVerdict(PRICE_DIFF),
  surfaced: alertWorthSurfacing(PRICE_DIFF),
  note: 'the swap is 44 chars of weight, past the floor anyway, but the digit pass would surface it even at one char; a price move is the news this policy watches for.',
};

/** Negative example: a punctuation-only tweak stays under the floor. */
export const alertWatchQuietExample = {
  diff: {
    url: 'https://shop.example.com/about',
    addedChars: 9,
    removedChars: 10,
    addedLines: ['Open now'],
    removedLines: ['Open now.'],
    at: EXAMPLE_AT,
    summary: '1 line replaced',
  } as PageDiff,
  verdict: alertSurfaceVerdict({
    url: 'https://shop.example.com/about',
    addedChars: 9,
    removedChars: 10,
    addedLines: ['Open now'],
    removedLines: ['Open now.'],
    at: EXAMPLE_AT,
    summary: '1 line replaced',
  }),
  note: 'no digits, and the weight is 19 chars against a floor of 20; the policy holds it and the next check decides again.',
};

/** Positive example: no digits, but a real sentence moved. */
export const alertWatchProseExample = {
  diff: {
    url: 'https://shop.example.com/shipping',
    addedChars: 42,
    removedChars: 0,
    addedLines: ['Orders placed after noon ship the following Monday.'],
    removedLines: [],
    at: EXAMPLE_AT,
    summary: '1 line added',
  } as PageDiff,
  verdict: alertSurfaceVerdict({
    url: 'https://shop.example.com/shipping',
    addedChars: 42,
    removedChars: 0,
    addedLines: ['Orders placed after noon ship the following Monday.'],
    removedLines: [],
    at: EXAMPLE_AT,
    summary: '1 line added',
  }),
  note: 'fifty chars of real text, no digits; the floor path surfaces it, and the verdict says so instead of crediting the digit pass.',
};

/** Cadence example: checks at ten minutes, through the night, no holds. */
export const alertWatchCadenceExample = {
  lastCheckedAt: Date.UTC(2025, 0, 23, 23, 55, 0, 0),
  now: Date.UTC(2025, 0, 24, 0, 5, 0, 0),
  due: alertDue(Date.UTC(2025, 0, 23, 23, 55, 0, 0), Date.UTC(2025, 0, 24, 0, 5, 0, 0)),
  nextCheck: alertNextCheckAt(Date.UTC(2025, 0, 23, 23, 55, 0, 0), Date.UTC(2025, 0, 23, 23, 55, 0, 0)),
  quietAtMidnight: alertIsQuietHour(Date.UTC(2025, 0, 24, 0, 0, 0, 0)),
  note: 'ten minutes past the last check the target is due again, midnight or not; the quiet function answers false at every hour because the user opted in.',
};

/** Shape example: a short list passes the guard rail, a long one does not. */
export const alertWatchShapeExample = {
  fits: alertShapeOk(8),
  over: alertShapeOk(20),
  note: 'eight targets ride the ten-minute cadence fine; twenty is past the ceiling of twelve and the note says to split the list or slow some targets down.',
};

/** Compare example: alert against standard, the two stances side by side. */
export const alertWatchCompareExample = {
  lines: alertWatchCompare({
    name: 'Standard Watch',
    checkEveryMinutes: 60,
    quietHours: true,
    minChangeChars: 80,
  }),
  note: 'the alert watch runs six times as often, sleeps never, and passes digits the standard policy would weigh; the lines name each difference.',
};

/** Sweep example: two due targets and one waiting, with the stagger slots. */
export const alertWatchSweepExample = {
  targets: [
    { id: 'price-watch', url: 'https://shop.example.com/item/42', label: 'price watch', everyMinutes: 10, lastCheckedAt: Date.UTC(2025, 0, 24, 0, 0, 0, 0), lastText: '', changeCount: 0 },
    { id: 'stock-watch', url: 'https://shop.example.com/item/42/stock', label: 'stock watch', everyMinutes: 10, lastCheckedAt: Date.UTC(2025, 0, 24, 0, 0, 0, 0), lastText: '', changeCount: 0 },
    { id: 'release-tag', url: 'https://builds.example.org/release/latest', label: 'release tag', everyMinutes: 10, lastCheckedAt: Date.UTC(2025, 0, 24, 0, 3, 0, 0), lastText: '', changeCount: 0 },
  ] as readonly LensWatchTarget[],
  now: Date.UTC(2025, 0, 24, 0, 10, 0, 0),
  decisions: alertSweepTargets(
    [
      { id: 'price-watch', url: 'https://shop.example.com/item/42', label: 'price watch', everyMinutes: 10, lastCheckedAt: Date.UTC(2025, 0, 24, 0, 0, 0, 0), lastText: '', changeCount: 0 },
      { id: 'stock-watch', url: 'https://shop.example.com/item/42/stock', label: 'stock watch', everyMinutes: 10, lastCheckedAt: Date.UTC(2025, 0, 24, 0, 0, 0, 0), lastText: '', changeCount: 0 },
      { id: 'release-tag', url: 'https://builds.example.org/release/latest', label: 'release tag', everyMinutes: 10, lastCheckedAt: Date.UTC(2025, 0, 24, 0, 3, 0, 0), lastText: '', changeCount: 0 },
    ],
    Date.UTC(2025, 0, 24, 0, 10, 0, 0),
  ),
  stagger: alertStaggerSlots(3),
  note: 'two targets are due at 00:10 and one waits three minutes; the stagger slots at 0, 3, and 6 minutes show how the batch spreads across the window instead of firing together.',
};

/** Priority example: a figure outranks a heading, which outranks a sentence. */
export const alertWatchPriorityExample = {
  figure: alertPriority(PRICE_DIFF),
  structural: alertPriority({
    url: 'https://shop.example.com/policy',
    addedChars: 20,
    removedChars: 0,
    addedLines: ['Returns:'],
    removedLines: [],
    at: EXAMPLE_AT,
    summary: '1 line added; 1 section heading changed',
  } as PageDiff),
  prose: alertPriority({
    url: 'https://shop.example.com/shipping',
    addedChars: 42,
    removedChars: 0,
    addedLines: ['Orders placed after noon ship the following Monday.'],
    removedLines: [],
    at: EXAMPLE_AT,
    summary: '1 line added',
  } as PageDiff),
  note: 'the reading order for surfaced diffs is digits, then structure, then prose; a price move always outranks a reworded sentence.',
};
