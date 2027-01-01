/**
 * The store is the smallest honest database in the engine: add, remove, tag,
 * sweep. Staleness is a date math question, not a judgment call; whether a
 * stale link still earns its place belongs to the bookmark policies, not to
 * the store.
 */

import type { LensBookmarkRecord } from '../types';

// ---------------------------------------------------------------------------
// Prose constants.
// ---------------------------------------------------------------------------

/** Display name. */
export const bookmarkStoreName: string = 'Bookmark Store';

/** What this module is for. */
export const bookmarkStorePurpose: string =
  'Holds bookmark records, applies tags, computes staleness on a fixed window, and sweeps stale links on request, returning exactly what it removed.';

/** The one-line note that travels with the module. */
export const bookmarkStoreNote: string =
  'The store counts days. The policies count worth. Sweeping is mechanical; judgment lives one file over.';

/** Why the default window is 180 days, in operator prose. */
export const bookmarkStoreStaleNote: string =
  'Half a year without a visit is a long time for a link. The default window is 180 days: long enough that nothing a person still uses gets swept, short enough that the store never turns into a landfill.';

// ---------------------------------------------------------------------------
// Constants.
// ---------------------------------------------------------------------------

/** The default staleness window in days. */
export const staleAfterDays = 180;

/** One day in milliseconds. */
export const bookmarkStoreDayMs = 24 * 60 * 60 * 1000;

/**
 * Tags that pin a record against the mechanical sweep. The policies can
 * still deny a pinned link its place; the store just refuses to lose it
 * silently.
 */
export const bookmarkStoreKeepTags: readonly string[] = ['source-ledger', 'keep'];

// ---------------------------------------------------------------------------
// Normalization and staleness.
// ---------------------------------------------------------------------------

/** Normalize one tag: trim, lowercase, collapse inner spaces to hyphens. */
export function bookmarkStoreNormalizeTag(tag: string): string {
  return tag.trim().toLowerCase().replace(/\s+/g, '-');
}

/** Normalize a tag list: normalized, deduplicated, order preserved. */
export function bookmarkStoreNormalizeTags(tags: readonly string[]): readonly string[] {
  const tags_: string[] = [];
  for (const tag of tags) {
    const normalized = bookmarkStoreNormalizeTag(tag);
    if (normalized.length > 0 && !tags_.includes(normalized)) tags_.push(normalized);
  }
  return tags_;
}

/** True when the record carries one of the keep tags. */
export function bookmarkStoreIsPinned(record: LensBookmarkRecord): boolean {
  return record.tags.some((tag) => bookmarkStoreKeepTags.includes(bookmarkStoreNormalizeTag(tag)));
}

/**
 * The last-visit timestamp that staleness reads: zero or missing values
 * fall back to the added date, so a never-visited bookmark ages from the
 * day it was saved, not from the epoch. Pure.
 */
export function bookmarkStoreEffectiveLastVisit(record: LensBookmarkRecord): number {
  if (record.lastVisitedAt > 0) return record.lastVisitedAt;
  return record.addedAt;
}

/** Days since the last visit, rounded down to whole days. Pure. */
export function bookmarkStoreDaysIdle(record: LensBookmarkRecord, now: number): number {
  const last = bookmarkStoreEffectiveLastVisit(record);
  return Math.floor(Math.max(0, now - last) / bookmarkStoreDayMs);
}

/** True when the record is past the window and not pinned. Pure. */
export function bookmarkStoreIsStale(record: LensBookmarkRecord, now: number, windowDays: number): boolean {
  if (bookmarkStoreIsPinned(record)) return false;
  return bookmarkStoreDaysIdle(record, now) >= windowDays;
}

// ---------------------------------------------------------------------------
// The factory.
// ---------------------------------------------------------------------------

/** Options for the factory. */
export interface BookmarkStoreOptions {
  /** Staleness window in days; defaults to staleAfterDays. */
  readonly staleAfterDays?: number;
  /** Extra tags that pin records against the sweep, merged with the defaults. */
  readonly keepTags?: readonly string[];
}

/** The API one bookmark store instance exposes. */
export interface BookmarkStoreInstance {
  /** Add one record (replaces on id collision); returns the stored copy. */
  readonly add: (record: LensBookmarkRecord) => LensBookmarkRecord;
  /** Remove by id; true when something was removed. */
  readonly remove: (id: string) => boolean;
  /** Apply one tag to a record; returns the updated copy or undefined. */
  readonly tag: (id: string, tag: string) => LensBookmarkRecord | undefined;
  /** Record a visit: bumps visitCount and stamps lastVisitedAt. */
  readonly touch: (id: string, now: number) => LensBookmarkRecord | undefined;
  /** Records past the staleness window, unpinned, in stored order. */
  readonly staleIds: (now: number) => readonly string[];
  /** Remove stale records; returns exactly what was removed. */
  readonly sweepStale: (now: number) => readonly LensBookmarkRecord[];
  /** All records, in stored order. */
  readonly all: () => readonly LensBookmarkRecord[];
  /** One record by id. */
  readonly get: (id: string) => LensBookmarkRecord | undefined;
  /** How many records the store holds. */
  readonly size: () => number;
  /** The staleness window in days, as configured. */
  readonly staleWindowDays: () => number;
}

/**
 * Build one bookmark store. Seeded records load normalized; everything is
 * in memory and deterministic, and the host decides when to persist. The
 * store mutates its own array; every returned record is a copy. Pure factory.
 */
export function BookmarkStore(seed?: readonly LensBookmarkRecord[], options?: BookmarkStoreOptions): BookmarkStoreInstance {
  const windowDays = options?.staleAfterDays ?? staleAfterDays;
  const extraKeepTags = options?.keepTags ?? [];
  const keepTags = bookmarkStoreNormalizeTags(bookmarkStoreKeepTags.concat(extraKeepTags));
  const records: LensBookmarkRecord[] = [];

  if (seed !== undefined) {
    for (const entry of seed) {
      records.push({
        ...entry,
        tags: bookmarkStoreNormalizeTags(entry.tags),
      });
    }
  }

  const isPinnedBy = (record: LensBookmarkRecord): boolean =>
    record.tags.some((tag) => keepTags.includes(bookmarkStoreNormalizeTag(tag)));

  const add = (record: LensBookmarkRecord): LensBookmarkRecord => {
    const stored: LensBookmarkRecord = {
      ...record,
      url: record.url.trim(),
      title: record.title.trim(),
      tags: bookmarkStoreNormalizeTags(record.tags),
      visitCount: Math.max(0, record.visitCount),
    };
    const index = records.findIndex((entry) => entry.id === stored.id);
    if (index >= 0) records[index] = stored;
    else records.push(stored);
    return { ...stored };
  };

  const remove = (id: string): boolean => {
    const index = records.findIndex((entry) => entry.id === id);
    if (index < 0) return false;
    records.splice(index, 1);
    return true;
  };

  const tag = (id: string, tag: string): LensBookmarkRecord | undefined => {
    const index = records.findIndex((entry) => entry.id === id);
    if (index < 0) return undefined;
    const normalized = bookmarkStoreNormalizeTag(tag);
    if (normalized.length === 0) return { ...records[index] };
    const current = records[index];
    const tags = current.tags.includes(normalized) ? current.tags : current.tags.concat([normalized]);
    const updated: LensBookmarkRecord = { ...current, tags };
    records[index] = updated;
    return { ...updated };
  };

  const touch = (id: string, now: number): LensBookmarkRecord | undefined => {
    const index = records.findIndex((entry) => entry.id === id);
    if (index < 0) return undefined;
    const current = records[index];
    const updated: LensBookmarkRecord = {
      ...current,
      lastVisitedAt: now,
      visitCount: current.visitCount + 1,
    };
    records[index] = updated;
    return { ...updated };
  };

  const staleIds = (now: number): readonly string[] => {
    const ids: string[] = [];
    for (const record of records) {
      if (!isPinnedBy(record) && bookmarkStoreDaysIdle(record, now) >= windowDays) ids.push(record.id);
    }
    return ids;
  };

  const sweepStale = (now: number): readonly LensBookmarkRecord[] => {
    const stale = staleIds(now);
    const removed: LensBookmarkRecord[] = [];
    for (const id of stale) {
      const index = records.findIndex((entry) => entry.id === id);
      if (index >= 0) {
        removed.push({ ...records[index] });
        records.splice(index, 1);
      }
    }
    return removed;
  };

  return {
    add,
    remove,
    tag,
    touch,
    staleIds,
    sweepStale,
    all: (): readonly LensBookmarkRecord[] => records.map((entry) => ({ ...entry })),
    get: (id: string): LensBookmarkRecord | undefined => {
      const found = records.find((entry) => entry.id === id);
      return found ? { ...found } : undefined;
    },
    size: (): number => records.length,
    staleWindowDays: (): number => windowDays,
  };
}

// ---------------------------------------------------------------------------
// Batch views.
// ---------------------------------------------------------------------------

/** Tag frequency over a record set, sorted by count then name. Pure. */
export function bookmarkStoreTagCounts(records: readonly LensBookmarkRecord[]): readonly (readonly [string, number])[] {
  const counts = new Map<string, number>();
  for (const record of records) {
    for (const tag of record.tags) {
      counts.set(tag, (counts.get(tag) ?? 0) + 1);
    }
  }
  return Array.from(counts.entries()).sort((a, b) => (b[1] - a[1]) || (a[0] < b[0] ? -1 : 1));
}

/** First record whose url matches exactly; undefined otherwise. Pure. */
export function bookmarkStoreFindByUrl(records: readonly LensBookmarkRecord[], url: string): LensBookmarkRecord | undefined {
  const target = url.trim();
  return records.find((record) => record.url === target);
}

/** Idle-day report across a store snapshot, oldest idle first. Pure. */
export interface BookmarkStoreIdleRow {
  readonly id: string;
  readonly url: string;
  readonly daysIdle: number;
  readonly pinned: boolean;
}

/** One row per record, idle days computed against now. Pure. */
export function bookmarkStoreIdleRows(records: readonly LensBookmarkRecord[], now: number): readonly BookmarkStoreIdleRow[] {
  const rows: BookmarkStoreIdleRow[] = records.map((record) => ({
    id: record.id,
    url: record.url,
    daysIdle: bookmarkStoreDaysIdle(record, now),
    pinned: bookmarkStoreIsPinned(record),
  }));
  return rows.sort((a, b) => b.daysIdle - a.daysIdle);
}

/** A short store report in operator prose. Pure. */
export function bookmarkStoreLines(records: readonly LensBookmarkRecord[], now: number, windowDays: number): readonly string[] {
  const lines: string[] = [];
  const staleCount = records.filter((record) => bookmarkStoreIsStale(record, now, windowDays)).length;
  const pinned = records.filter((record) => bookmarkStoreIsPinned(record)).length;
  lines.push(
    String(records.length) +
      (records.length === 1 ? ' bookmark on file.' : ' bookmarks on file.') +
      ' ' +
      String(staleCount) +
      (staleCount === 1 ? ' sits past the ' : ' sit past the ') +
      String(windowDays) +
      '-day window' +
      (pinned > 0 ? '; ' + String(pinned) + ' pinned and kept.' : '.'),
  );
  return lines;
}

// ---------------------------------------------------------------------------
// Runbook and diagnostics.
// ---------------------------------------------------------------------------

/** The operator runbook that applies around the store. */
export const bookmarkStoreRunbookSteps: readonly string[] = [
  'When a sweep runs:',
  'Report what was removed by title, not by id; ids are for machines.',
  'Pinned records survive the sweep and the report says so; silent exceptions are how trust erodes.',
  'A removed bookmark can always be re-added; say that once so a sweep never feels like a verdict.',
  'Sweeps run when the user asks or the policy schedules them; never on open.',
];

/** Runbook accessor so registries can treat every module uniformly. */
export function bookmarkStoreRunbook(): readonly string[] {
  return bookmarkStoreRunbookSteps;
}

/** Deterministic diagnostics snapshot for the posture scorer. */
export function bookmarkStoreDiagnostics(): {
  module: string;
  staleAfterDays: number;
  keepTags: number;
  ready: boolean;
} {
  const ready =
    staleAfterDays === 180 &&
    bookmarkStoreKeepTags.includes('source-ledger') &&
    bookmarkStoreNormalizeTag('  Needs Summary ') === 'needs-summary';
  return {
    module: 'bookmark-store',
    staleAfterDays,
    keepTags: bookmarkStoreKeepTags.length,
    ready,
  };
}

// ---------------------------------------------------------------------------
// Worked examples.
// ---------------------------------------------------------------------------

/** Timestamps for the examples. */
const EXAMPLE_NOW = Date.UTC(2025, 6, 1, 12, 0, 0);
const DAY = bookmarkStoreDayMs;

/** One worked example: seed records, a window, and what the sweep must do. */
export interface BookmarkStoreExample {
  readonly name: string;
  readonly records: readonly LensBookmarkRecord[];
  readonly windowDays: number;
  readonly now: number;
  readonly expectedStaleIds: readonly string[];
  readonly why: string;
}

/** Worked examples, positive and negative, each annotated. */
export const bookmarkStoreExamples: readonly BookmarkStoreExample[] = [
  {
    name: 'the half-year rule',
    records: [
      {
        id: 'bm-0001',
        url: 'https://docs.example.dev/api/auth',
        title: 'Auth docs',
        tags: [],
        addedAt: EXAMPLE_NOW - 200 * DAY,
        lastVisitedAt: EXAMPLE_NOW - 181 * DAY,
        visitCount: 14,
      },
      {
        id: 'bm-0002',
        url: 'https://news.example.org/daily',
        title: 'Daily brief',
        tags: [],
        addedAt: EXAMPLE_NOW - 190 * DAY,
        lastVisitedAt: EXAMPLE_NOW - 179 * DAY,
        visitCount: 40,
      },
    ],
    windowDays: 180,
    now: EXAMPLE_NOW,
    expectedStaleIds: ['bm-0001'],
    why: '181 idle days crosses the window; 179 does not. One day of margin decides, exactly as the math says.',
  },
  {
    name: 'never visited ages from the save',
    records: [
      {
        id: 'bm-0003',
        url: 'https://tools.example.net/converter',
        title: 'Converts things',
        tags: [],
        addedAt: EXAMPLE_NOW - 210 * DAY,
        lastVisitedAt: 0,
        visitCount: 0,
      },
    ],
    windowDays: 180,
    now: EXAMPLE_NOW,
    expectedStaleIds: ['bm-0003'],
    why: 'Zero lastVisitedAt falls back to addedAt; a bookmark nobody ever opened ages from the day it was saved.',
  },
  {
    name: 'pins survive',
    records: [
      {
        id: 'bm-0004',
        url: 'https://papers.example.org/corpus-index',
        title: 'Corpus index',
        tags: ['source-ledger'],
        addedAt: EXAMPLE_NOW - 400 * DAY,
        lastVisitedAt: EXAMPLE_NOW - 365 * DAY,
        visitCount: 9,
      },
    ],
    windowDays: 180,
    now: EXAMPLE_NOW,
    expectedStaleIds: [],
    why: 'A year idle, but the source-ledger tag pins it. The store refuses to lose it silently; the policy decides its place separately.',
  },
  {
    name: 'a fresh capture stays',
    records: [
      {
        id: 'bm-0005',
        url: 'https://review.example.com/summer-reading',
        title: 'Summer reading list',
        tags: ['needs-summary'],
        addedAt: EXAMPLE_NOW - 3 * DAY,
        lastVisitedAt: EXAMPLE_NOW - 3 * DAY,
        visitCount: 0,
      },
    ],
    windowDays: 180,
    now: EXAMPLE_NOW,
    expectedStaleIds: [],
    why: 'Three days old, unvisited, tagged for the summary queue. Nowhere near the window; nothing to do.',
  },
  {
    name: 'a touch resets the clock',
    records: [
      {
        id: 'bm-0006',
        url: 'https://docs.example.dev/api/rate-limits',
        title: 'Rate limit notes',
        tags: [],
        addedAt: EXAMPLE_NOW - 300 * DAY,
        lastVisitedAt: EXAMPLE_NOW - 190 * DAY,
        visitCount: 3,
      },
    ],
    windowDays: 180,
    now: EXAMPLE_NOW,
    expectedStaleIds: ['bm-0006'],
    why: 'Stale today, and one touch would have saved it: lastVisitedAt jumps to now and the window starts over. Visit or lose it.',
  },
  {
    name: 'a custom window tightens the store',
    records: [
      {
        id: 'bm-0007',
        url: 'https://jobs.example.com/roles/front-end',
        title: 'Front-end role',
        tags: ['recheck-monthly'],
        addedAt: EXAMPLE_NOW - 40 * DAY,
        lastVisitedAt: EXAMPLE_NOW - 35 * DAY,
        visitCount: 2,
      },
    ],
    windowDays: 30,
    now: EXAMPLE_NOW,
    expectedStaleIds: ['bm-0007'],
    why: 'A 30-day window sweeps at 35 idle days even though the tag asks for a monthly recheck. The store is mechanical; the policy is where that tag gets its say.',
  },
];
