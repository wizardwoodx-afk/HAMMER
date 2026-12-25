/**
 * The book of watched pages: add a target, learn when it is due, record a
 * check that diffs against the last snapshot, and keep only the changes worth
 * surfacing. One report turns the book back into sentences. A target's first
 * check settles its baseline and never alerts; that keeps a freshly added
 * page from shouting.
 */
import type { LensWatchPolicy, LensWatchTarget, PageDiff } from '../types';
import { computeDiff, diffIsNoChange, diffHeadline } from './change-diff';
import { standardWatch } from './watch-policy-standard';
import { alertWatch } from './watch-policy-alert';

// ---------------------------------------------------------------------------
// Prose constants.
// ---------------------------------------------------------------------------

/** The book's display name. */
export const watchBookName: string = 'Watch Book';

/** What the book is for, in one sentence. */
export const watchBookPurpose: string =
  'Hold the list of pages worth re-reading, decide which are due, record each check as a diff against the last snapshot, and surface only the changes the watch policy calls real.';

/** The usage note for hosts wiring the book into a session. */
export const watchBookNote: string =
  'The book stores snapshots and counts; the policy decides what counts as a change. One book carries one policy, so a quiet-hourly book and an alert book stay separate and neither learns the other\'s rhythm. A target\'s first check settles its baseline and never alerts; that is what keeps a freshly added page from shouting.';

// ---------------------------------------------------------------------------
// Shapes.
// ---------------------------------------------------------------------------

/** What the host hands the book when it adds a target. */
export interface WatchSeed {
  /** Stable id the host picks; duplicates are refused. */
  readonly id: string;
  /** The page to re-read. */
  readonly url: string;
  /** Short human label used in reports, e.g. "price watch". */
  readonly label: string;
  /** Minutes between checks; zero or less falls back to the policy's cadence. */
  readonly everyMinutes: number;
  /** Millisecond the target was added. */
  readonly at: number;
  /** Starting snapshot text. Providing it marks the target checked at `at`; omit it and the first check settles the baseline. */
  readonly lastText?: string;
}

/** What a check receipt records about one check. */
export interface WatchCheckReceipt {
  readonly targetId: string;
  readonly at: number;
  /** The diff between the old snapshot and the new one, empty when equal. */
  readonly diff: PageDiff;
  /** Whether the watch policy surfaced the change. */
  readonly surfaced: boolean;
}

/** Snapshot of the book at one moment. */
export interface WatchBookStats {
  readonly targets: number;
  readonly due: number;
  readonly changesRecorded: number;
  readonly changesSurfaced: number;
  readonly checksRecorded: number;
}

// ---------------------------------------------------------------------------
// Time helpers.
// ---------------------------------------------------------------------------

/** Age word for one elapsed span: just now, 3m ago, 2h ago, 5d ago. */
export function watchAgeWord(elapsedMs: number): string {
  if (!Number.isFinite(elapsedMs) || elapsedMs < 0) return 'unknown ago';
  const seconds = Math.floor(elapsedMs / 1_000);
  if (seconds < 60) return 'just now';
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return String(minutes) + 'm ago';
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return String(hours) + 'h ago';
  const days = Math.floor(hours / 24);
  return String(days) + 'd ago';
}

/** Whether one target is due at `now`, honoring its own cadence. */
export function watchTargetDue(target: LensWatchTarget, now: number): boolean {
  if (!Number.isFinite(target.lastCheckedAt) || target.lastCheckedAt <= 0) return true;
  if (!Number.isFinite(now) || now < target.lastCheckedAt) return false;
  const everyMinutes = target.everyMinutes > 0 ? target.everyMinutes : 60;
  return now - target.lastCheckedAt >= everyMinutes * 60_000;
}

/** Milliseconds until a target is due; zero when it is due already. */
export function watchTargetDueIn(target: LensWatchTarget, now: number): number {
  if (watchTargetDue(target, now)) return 0;
  const everyMinutes = target.everyMinutes > 0 ? target.everyMinutes : 60;
  return target.lastCheckedAt + everyMinutes * 60_000 - now;
}

// ---------------------------------------------------------------------------
// The book itself.
// ---------------------------------------------------------------------------

/** The book handle the session host keeps. */
export interface WatchBook {
  /** The policy this book judges changes with. */
  readonly policyId: string;
  /** Add a target from a seed; refuses duplicate ids and returns the stored target. */
  add(seed: WatchSeed): LensWatchTarget | undefined;
  /** Remove a target by id; true when one was removed. */
  remove(id: string): boolean;
  /** One target by id, or undefined. */
  find(id: string): LensWatchTarget | undefined;
  /** Every target, in insertion order. */
  targets(): readonly LensWatchTarget[];
  /** Targets due at `now`, most overdue first, id as the tie-break. */
  dueTargets(now: number): readonly LensWatchTarget[];
  /** Record one check: diff against the last snapshot, update state, return the surfaced diff or null. The first check settles the baseline and returns null. */
  recordCheck(targetId: string, text: string, at: number): PageDiff | null;
  /** Every check receipt since the book was opened, oldest first. */
  receipts(): readonly WatchCheckReceipt[];
  /** Snapshot of counts. */
  stats(now: number): WatchBookStats;
  /** Drop every target. Returns how many went. */
  clear(): number;
}

/** Build a watch book around one policy. Defaults to the standard stance. */
export function createWatchBook(policy: LensWatchPolicy = standardWatch): WatchBook {
  const targets = new Map<string, LensWatchTarget>();
  const order: string[] = [];
  const receipts: WatchCheckReceipt[] = [];
  let changesRecorded = 0;
  let changesSurfaced = 0;
  let checksRecorded = 0;

  const add = (seed: WatchSeed): LensWatchTarget | undefined => {
    if (targets.has(seed.id)) return undefined;
    const hasBaseline = seed.lastText !== undefined;
    const target: LensWatchTarget = {
      id: seed.id,
      url: seed.url,
      label: seed.label,
      everyMinutes: seed.everyMinutes > 0 ? seed.everyMinutes : policy.checkEveryMinutes,
      // A seeded snapshot counts as checked once; without one the target has
      // never been checked and lastCheckedAt stays 0 so dueTargets picks it first.
      lastCheckedAt: hasBaseline ? seed.at : 0,
      lastText: seed.lastText === undefined ? '' : seed.lastText,
      changeCount: 0,
    };
    targets.set(seed.id, target);
    order.push(seed.id);
    return target;
  };

  const remove = (id: string): boolean => {
    if (!targets.has(id)) return false;
    targets.delete(id);
    const index = order.indexOf(id);
    if (index >= 0) order.splice(index, 1);
    return true;
  };

  const find = (id: string): LensWatchTarget | undefined => targets.get(id);

  const all = (): readonly LensWatchTarget[] => {
    const list: LensWatchTarget[] = [];
    for (const id of order) {
      const target = targets.get(id);
      if (target !== undefined) list.push(target);
    }
    return list;
  };

  const dueTargets = (now: number): readonly LensWatchTarget[] => {
    const due = all().filter((target) => watchTargetDue(target, now));
    due.sort((a, b) => {
      const overdueA = now - a.lastCheckedAt;
      const overdueB = now - b.lastCheckedAt;
      if (overdueB !== overdueA) return overdueB - overdueA;
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });
    return due;
  };

  const recordCheck = (targetId: string, text: string, at: number): PageDiff | null => {
    const target = targets.get(targetId);
    if (target === undefined) return null;
    const diff = computeDiff(target.lastText, text, target.url, at);
    checksRecorded++;
    const settled = target.lastText !== '';
    const changed = settled && !diffIsNoChange(diff);
    if (changed) {
      changesRecorded++;
    }
    const surfaced = changed && policy.worthSurfacing(diff);
    const updated: LensWatchTarget = {
      ...target,
      lastCheckedAt: at,
      lastText: text,
      lastDiff: changed ? diff : target.lastDiff,
      changeCount: changed ? target.changeCount + 1 : target.changeCount,
    };
    targets.set(targetId, updated);
    receipts.push({ targetId, at, diff, surfaced });
    if (surfaced) {
      changesSurfaced++;
      return diff;
    }
    return null;
  };

  const stats = (now: number): WatchBookStats => ({
    targets: all().length,
    due: dueTargets(now).length,
    changesRecorded,
    changesSurfaced,
    checksRecorded,
  });

  const clear = (): number => {
    const gone = all().length;
    targets.clear();
    order.length = 0;
    receipts.length = 0;
    changesRecorded = 0;
    changesSurfaced = 0;
    checksRecorded = 0;
    return gone;
  };

  return { policyId: policy.id, add, remove, find, targets: all, dueTargets, recordCheck, receipts: () => receipts.slice(), stats, clear };
}

// ---------------------------------------------------------------------------
// The report.
// ---------------------------------------------------------------------------

/** Newest surfaced or recorded diff across targets, with its target, or undefined. */
export function watchLastChange(targets: readonly LensWatchTarget[]): { target: LensWatchTarget; diff: PageDiff } | undefined {
  let newest: { target: LensWatchTarget; diff: PageDiff } | undefined;
  for (const target of targets) {
    const diff = target.lastDiff;
    if (diff === undefined) continue;
    if (newest === undefined || diff.at > newest.diff.at) {
      newest = { target, diff };
    }
  }
  return newest;
}

/** The target whose last check is oldest, or undefined for an empty list. */
export function watchStalestTarget(targets: readonly LensWatchTarget[]): LensWatchTarget | undefined {
  let stalest: LensWatchTarget | undefined;
  for (const target of targets) {
    if (stalest === undefined || target.lastCheckedAt < stalest.lastCheckedAt) stalest = target;
  }
  return stalest;
}

/** Minutes a target is past its due time; zero when it is not due. */
export function watchOverdueMinutes(target: LensWatchTarget, now: number): number {
  const dueInMs = watchTargetDueIn(target, now);
  if (dueInMs >= 0) return 0;
  return Math.ceil(-dueInMs / 60_000);
}

/** One audit row per target: never checked, overdue, or comfortable. */
export interface WatchAuditRow {
  readonly targetId: string;
  readonly label: string;
  readonly state: 'never-checked' | 'overdue' | 'comfortable';
  readonly detail: string;
}

/** Audit a stretch of targets: who was never checked, who is overdue, and by how much. */
export function watchAudit(targets: readonly LensWatchTarget[], now: number): readonly WatchAuditRow[] {
  const rows: WatchAuditRow[] = [];
  for (const target of targets) {
    if (target.lastCheckedAt <= 0) {
      rows.push({ targetId: target.id, label: target.label, state: 'never-checked', detail: 'added but never checked once; it goes to the front of the next sweep' });
      continue;
    }
    const overdue = watchOverdueMinutes(target, now);
    if (overdue > 0) {
      rows.push({ targetId: target.id, label: target.label, state: 'overdue', detail: 'due ' + String(overdue) + 'min ago on a ' + String(target.everyMinutes) + 'm cadence' });
      continue;
    }
    rows.push({
      targetId: target.id,
      label: target.label,
      state: 'comfortable',
      detail: 'next check in ' + String(Math.ceil(watchTargetDueIn(target, now) / 60_000)) + 'min, ' + String(target.changeCount) + ' change(s) so far',
    });
  }
  return rows;
}

/** Build the report lines for a stretch of targets at `now`. */
export function watchReport(targets: readonly LensWatchTarget[], now: number): string[] {
  const lines: string[] = [];
  const due = targets.filter((target) => watchTargetDue(target, now));
  lines.push('Watching ' + String(targets.length) + ' page(s). ' + String(due.length) + ' due now.');
  const totalChanges = targets.reduce((sum, target) => sum + target.changeCount, 0);
  if (totalChanges === 0) {
    lines.push('No changes recorded yet; the book is still learning what these pages look like.');
  } else {
    lines.push(String(totalChanges) + ' change(s) recorded across the book.');
  }
  const last = watchLastChange(targets);
  if (last !== undefined) {
    lines.push('Last change: ' + watchAgeWord(Math.max(0, now - last.diff.at)) + ' on ' + last.target.label + '.');
    lines.push(diffHeadline(last.diff));
  }
  for (const target of due) {
    lines.push(target.label + ' is due now (every ' + String(target.everyMinutes) + 'm, ' + String(target.changeCount) + ' change(s) so far).');
  }
  return lines;
}

/** Audit lines: the same rows as watchAudit, worded for a report. */
export function watchAuditLines(targets: readonly LensWatchTarget[], now: number): string[] {
  const lines: string[] = [];
  for (const row of watchAudit(targets, now)) {
    lines.push(row.label + ' (' + row.state + '): ' + row.detail);
  }
  if (lines.length === 0) {
    lines.push('The book holds no targets; add one with a url and a cadence.');
  }
  return lines;
}

// ---------------------------------------------------------------------------
// Worked examples.
// ---------------------------------------------------------------------------

const EXAMPLE_AT = 1_737_679_200_000;

const PRICE_BEFORE = 'Widget: 40 dollars\nIn stock\nShips in 2 days';
const PRICE_AFTER = 'Widget: 45 dollars\nIn stock\nShips in 2 days';
const PRICE_NEWSY = 'Widget: 45 dollars\nIn stock\nShips in 2 days\nBackorder note: none';

/** Build the example book step by step, deterministically. Three targets carry baselines; the changelog has none yet. */
function buildExampleBook(): WatchBook {
  const book = createWatchBook(alertWatch);
  book.add({ id: 'price-watch', url: 'https://shop.example.com/item/42', label: 'price watch', everyMinutes: 10, at: EXAMPLE_AT, lastText: PRICE_BEFORE });
  book.add({ id: 'docs-watch', url: 'https://docs.example.org/guide', label: 'docs watch', everyMinutes: 60, at: EXAMPLE_AT, lastText: 'Welcome to the guide.' });
  book.add({ id: 'status-watch', url: 'https://status.example.org/feed', label: 'status watch', everyMinutes: 30, at: EXAMPLE_AT, lastText: 'All systems normal.' });
  book.add({ id: 'changelog-watch', url: 'https://builds.example.org/changelog', label: 'changelog watch', everyMinutes: 0, at: EXAMPLE_AT });
  return book;
}

/** Positive example: a price move is recorded and surfaced in one check. */
export const watchBookExample = {
  book: buildExampleBook(),
  surfaced: buildExampleBook().recordCheck('price-watch', PRICE_AFTER, EXAMPLE_AT + 600_000),
  note: 'the baseline was seeded with the page text, the price line moved 40 to 45 against it, the alert policy fires on the digit pass, and recordCheck returns the diff the user should see.',
};

/** Negative example: blank-line churn updates the snapshot quietly. */
export const watchBookQuietExample = {
  book: buildExampleBook(),
  surfaced: buildExampleBook().recordCheck('docs-watch', 'Welcome to the guide.\n\n', EXAMPLE_AT + 3_600_000),
  note: 'trailing blank lines moved nothing the reader can see; the kind gate swallows the change before the weight is read, the snapshot updates, and recordCheck returns null.',
};

/** Baseline example: a first check settles the baseline and surfaces nothing. */
export const watchBookBaselineExample = {
  book: ((): WatchBook => {
    const book = createWatchBook(alertWatch);
    book.add({ id: 'fresh-target', url: 'https://fresh.example.org/feed', label: 'fresh target', everyMinutes: 10, at: EXAMPLE_AT });
    return book;
  })(),
  surfaced: ((): PageDiff | null => {
    const book = createWatchBook(alertWatch);
    book.add({ id: 'fresh-target', url: 'https://fresh.example.org/feed', label: 'fresh target', everyMinutes: 10, at: EXAMPLE_AT });
    return book.recordCheck('fresh-target', 'All quiet, all night.', EXAMPLE_AT + 60_000);
  })(),
  note: 'the target had no baseline, so the first check stores the snapshot, marks the target checked, and returns null; a freshly added page never shouts.',
};

/** No-change example: the same text records a check and stops there. */
export const watchBookNoChangeExample = {
  book: buildExampleBook(),
  first: buildExampleBook().recordCheck('status-watch', 'All systems normal.', EXAMPLE_AT + 1_800_000),
  second: buildExampleBook().recordCheck('status-watch', 'All systems normal.', EXAMPLE_AT + 3_600_000),
  note: 'the first check stores the snapshot and returns null, the second check diffs equal text and returns null; two receipts, zero changes.',
};

/** Due example: four targets, one overdue on its own cadence. */
export const watchBookDueExample = {
  book: buildExampleBook(),
  checkedBook: ((): WatchBook => {
    const book = buildExampleBook();
    book.recordCheck('price-watch', PRICE_NEWSY, EXAMPLE_AT + 600_000);
    book.recordCheck('docs-watch', 'Welcome to the guide.', EXAMPLE_AT + 3_600_000);
    book.recordCheck('status-watch', 'All systems normal.', EXAMPLE_AT + 1_800_000);
    return book;
  })(),
  now: EXAMPLE_AT + 3_600_000,
  note: 'run book.dueTargets(EXAMPLE_AT + 3_600_000) on checkedBook; changelog has never been checked and leads, price is forty minutes past its ten-minute cadence, status lands due on the half hour, and docs just checked so it waits an hour.',
};

/** Report example: what watchReport says about a lived-in book. */
export const watchBookReportExample = {
  targets: ((): readonly LensWatchTarget[] => {
    const book = buildExampleBook();
    book.recordCheck('price-watch', PRICE_NEWSY, EXAMPLE_AT + 600_000);
    book.recordCheck('docs-watch', 'Welcome to the guide, second edition.', EXAMPLE_AT + 3_600_000);
    return book.targets();
  })(),
  now: EXAMPLE_AT + 3_600_000 + 1_800_000,
  lines: watchReport(
    ((): readonly LensWatchTarget[] => {
      const book = buildExampleBook();
      book.recordCheck('price-watch', PRICE_NEWSY, EXAMPLE_AT + 600_000);
      book.recordCheck('docs-watch', 'Welcome to the guide, second edition.', EXAMPLE_AT + 3_600_000);
      return book.targets();
    })(),
    EXAMPLE_AT + 3_600_000 + 1_800_000,
  ),
  note: 'four targets, one change recorded on each of two pages, a last-change line naming the freshest diff with its age, and due lines for the price and changelog targets that are next.',
};

/** Age word example: the same span in seconds, minutes, hours, days. */
export const watchAgeExample = {
  cases: [
    { elapsedMs: 30_000, word: 'just now' },
    { elapsedMs: 180_000, word: '3m ago' },
    { elapsedMs: 7_200_000, word: '2h ago' },
    { elapsedMs: 432_000_000, word: '5d ago' },
  ] as readonly { elapsedMs: number; word: string }[],
  note: 'run watchAgeWord on each span; the words stay short because they live inside sentences like the report lines above.',
};

/** Duplicate example: a repeated id is refused, not merged. */
export const watchBookDuplicateExample = {
  book: buildExampleBook(),
  refused: buildExampleBook().add({ id: 'price-watch', url: 'https://shop.example.com/item/43', label: 'price watch two', everyMinutes: 10, at: EXAMPLE_AT + 1_000 }),
  note: 'the second add returns undefined and leaves the original untouched; an id is an identity, and the host picks a new one if it means a new page.',
};

/** Unknown-id example: a check against nothing returns null cleanly. */
export const watchBookUnknownExample = {
  book: buildExampleBook(),
  surfaced: buildExampleBook().recordCheck('no-such-target', 'anything', EXAMPLE_AT),
  note: 'an unknown id returns null and records no receipt; the book never invents a target to match a call.',
};

/** Audit example: one never-checked target, one overdue, two comfortable. */
export const watchBookAuditExample = {
  targets: ((): readonly LensWatchTarget[] => {
    const book = buildExampleBook();
    book.recordCheck('price-watch', PRICE_NEWSY, EXAMPLE_AT + 600_000);
    book.recordCheck('docs-watch', 'Welcome to the guide.', EXAMPLE_AT + 3_600_000);
    return book.targets();
  })(),
  now: EXAMPLE_AT + 3_600_000 + 1_800_000,
  rows: watchAudit(
    ((): readonly LensWatchTarget[] => {
      const book = buildExampleBook();
      book.recordCheck('price-watch', PRICE_NEWSY, EXAMPLE_AT + 600_000);
      book.recordCheck('docs-watch', 'Welcome to the guide.', EXAMPLE_AT + 3_600_000);
      return book.targets();
    })(),
    EXAMPLE_AT + 3_600_000 + 1_800_000,
  ),
  lines: watchAuditLines(
    ((): readonly LensWatchTarget[] => {
      const book = buildExampleBook();
      book.recordCheck('price-watch', PRICE_NEWSY, EXAMPLE_AT + 600_000);
      book.recordCheck('docs-watch', 'Welcome to the guide.', EXAMPLE_AT + 3_600_000);
      return book.targets();
    })(),
    EXAMPLE_AT + 3_600_000 + 1_800_000,
  ),
  note: 'status and changelog were never checked and carry no baseline, so the audit sends them to the front; price and docs are comfortable and name their next window.',
};

/** Stalest example: the target the next sweep owes a check first. */
export const watchBookStalestExample = {
  targets: watchBookReportExample.targets,
  stalest: watchStalestTarget(watchBookReportExample.targets),
  overdueMinutes: undefined as number | undefined,
  note: 'run watchStalestTarget on the report targets; the changelog target has no checks at all, so its zero timestamp makes it the stalest by construction.',
};

/** Receipts example: what the book keeps after a run of checks. */
export const watchBookReceiptsExample = {
  receipts: ((): readonly WatchCheckReceipt[] => {
    const book = buildExampleBook();
    book.recordCheck('price-watch', PRICE_AFTER, EXAMPLE_AT + 600_000);
    book.recordCheck('docs-watch', 'Welcome to the guide.\n\n', EXAMPLE_AT + 3_600_000);
    book.recordCheck('price-watch', PRICE_NEWSY, EXAMPLE_AT + 1_200_000);
    return book.receipts();
  })(),
  note: 'three receipts in order: two surfaced changes and one swallowed whitespace check; the receipts are the session journal the report reads from.',
};

/** Empty-book example: the report on nothing is still a sentence. */
export const watchBookEmptyExample = {
  lines: watchReport([], EXAMPLE_AT),
  auditLines: watchAuditLines([], EXAMPLE_AT),
  note: 'zero targets reads as watching nothing and an invitation to add one; the book never answers an empty list with an empty report.',
};
