/**
 * The receipt book for downloads. Every decision lands here as a record,
 * quarantine is a flag rather than a copy, day-old weight sweeps out on a
 * schedule, and one function turns the ledger into short operator lines in
 * the house voice.
 */

import type { LensDownloadRecord } from '../types';

// ---------------------------------------------------------------------------
// Prose constants.
// ---------------------------------------------------------------------------

/** Display name. */
export const downloadLedgerName: string = 'Download Ledger';

/** What this module is for. */
export const downloadLedgerPurpose: string =
  'Keeps one record per download decision, flags quarantines in place, sweeps old weight on a retention schedule, and prints short operator lines about the day.';

/** The one-line note that travels with the module. */
export const downloadLedgerNote: string =
  'A ledger is memory with manners: it remembers what happened, says so briefly, and forgets on schedule.';

/** Why the ledger sweeps, in operator prose. */
export const downloadLedgerRetentionNote: string =
  'The engine is day-deletable. Download records carry no payload, but they still age out; the default retention is short because receipts do not need to live long.';

// ---------------------------------------------------------------------------
// Constants and day math.
// ---------------------------------------------------------------------------

/** Default retention in days before a record sweeps out. */
export const downloadLedgerRetentionDays = 7;

/** One day in milliseconds. */
const DAY_MS = 24 * 60 * 60 * 1000;

/** Kind families the ledger's line printer understands. */
export const downloadLedgerExecutableKinds: readonly string[] = ['exe', 'msi', 'dmg', 'deb', 'appimage', 'bat', 'ps1', 'sh'];
export const downloadLedgerMacroKinds: readonly string[] = ['docm', 'xlsm'];
export const downloadLedgerArchiveKinds: readonly string[] = ['zip', 'tar', 'gz', '7z'];
export const downloadLedgerDocumentKinds: readonly string[] = ['pdf', 'doc', 'docx', 'csv', 'txt'];

/** Normalize a kind: trim, lowercase, drop a leading dot. */
export function downloadLedgerNormalizeKind(kind: string): string {
  return kind.trim().toLowerCase().replace(/^\./, '');
}

/** UTC day key for a timestamp, so "today" means one deterministic thing. */
export function downloadLedgerDayKey(at: number): string {
  const date = new Date(at);
  const year = String(date.getUTCFullYear()).padStart(4, '0');
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  const day = String(date.getUTCDate()).padStart(2, '0');
  return year + '-' + month + '-' + day;
}

// ---------------------------------------------------------------------------
// Records and causes.
// ---------------------------------------------------------------------------

/** The input the ledger turns into a record. */
export interface DownloadLedgerDecision {
  readonly url: string;
  readonly kind: string;
  readonly sizeMb: number;
  readonly action: 'allow' | 'ask' | 'deny';
  readonly reason: string;
  readonly at: number;
}

/** Cause label for one record, derived from kind and reason text. Pure. */
export function downloadLedgerCause(record: LensDownloadRecord): string {
  const kind = downloadLedgerNormalizeKind(record.kind);
  const reason = record.reason.toLowerCase();
  if (downloadLedgerMacroKinds.includes(kind) || reason.includes('macro')) return 'macro-bearing document';
  if (reason.includes('unlisted')) return 'executable from an unlisted host';
  if (downloadLedgerExecutableKinds.includes(kind)) {
    if (reason.includes('cap') || reason.includes('size')) return 'executable over the size cap';
    return 'executable';
  }
  if (downloadLedgerArchiveKinds.includes(kind)) return 'archive';
  if (downloadLedgerDocumentKinds.includes(kind)) return 'document';
  return kind.length > 0 ? kind : 'download';
}

/**
 * Quarantine one record: same identity, same decision, quarantine flag set.
 * The ledger never rewrites history; quarantine is a state, not an edit.
 * Pure.
 */
export function quarantineRecord(record: LensDownloadRecord): LensDownloadRecord {
  return { ...record, quarantined: true };
}

/** Lines for one quarantined record, when a receipt needs the detail. */
export function downloadLedgerQuarantineLines(records: readonly LensDownloadRecord[]): readonly string[] {
  const quarantined = records.filter((record) => record.quarantined);
  return quarantined.map((record) => 'Quarantined: ' + downloadLedgerNormalizeKind(record.kind) + ' from ' + record.url + ' (' + downloadLedgerCause(record) + ').');
}

/**
 * Lines for the approval queue: one line per unresolved ask, kind and size
 * named so the queue reads without opening anything. Pure.
 */
export function downloadLedgerPendingLines(records: readonly LensDownloadRecord[]): readonly string[] {
  const pending = records.filter((record) => record.action === 'ask');
  if (pending.length === 0) return ['Nothing waiting on your approval.'];
  const lines: string[] = [String(pending.length) + (pending.length === 1 ? ' download waits' : ' downloads wait') + ' on your approval:'];
  for (const record of pending) {
    const size = record.sizeMb > 0 ? String(record.sizeMb) + ' MB' : 'unknown size';
    lines.push('- ' + downloadLedgerNormalizeKind(record.kind) + ', ' + size + ', from ' + record.url);
  }
  return lines;
}

// ---------------------------------------------------------------------------
// Statistics.
// ---------------------------------------------------------------------------

/** Counts over a set of records. */
export interface DownloadLedgerStats {
  readonly total: number;
  readonly allowed: number;
  readonly asked: number;
  readonly denied: number;
  readonly quarantined: number;
  readonly oldestAt: number;
  readonly newestAt: number;
}

/** Statistics over a record set. Pure. */
export function downloadLedgerStats(records: readonly LensDownloadRecord[]): DownloadLedgerStats {
  let allowed = 0;
  let asked = 0;
  let denied = 0;
  let quarantined = 0;
  let oldestAt = Number.MAX_SAFE_INTEGER;
  let newestAt = 0;
  for (const record of records) {
    if (record.action === 'allow') allowed++;
    if (record.action === 'ask') asked++;
    if (record.action === 'deny') denied++;
    if (record.quarantined) quarantined++;
    if (record.at < oldestAt) oldestAt = record.at;
    if (record.at > newestAt) newestAt = record.at;
  }
  return {
    total: records.length,
    allowed,
    asked,
    denied,
    quarantined,
    oldestAt: records.length > 0 ? oldestAt : 0,
    newestAt: records.length > 0 ? newestAt : 0,
  };
}

// ---------------------------------------------------------------------------
// Ledger lines.
// ---------------------------------------------------------------------------

/**
 * The operator lines for a record set. With `now` the view is one UTC day
 * and the first line says "today"; without it the view is everything on
 * record. Quarantined and denied buckets name their cause; the closing line
 * is the privacy receipt. Pure.
 */
export function ledgerLines(records: readonly LensDownloadRecord[], now?: number): string[] {
  const scoped = now === undefined ? records : records.filter((record) => downloadLedgerDayKey(record.at) === downloadLedgerDayKey(now));
  if (scoped.length === 0) {
    return [now === undefined ? 'Nothing on the ledger.' : 'No downloads today.'];
  }
  const lines: string[] = [];
  const noun = scoped.length === 1 ? 'download' : 'downloads';
  lines.push(String(scoped.length) + ' ' + noun + (now === undefined ? ' on record.' : ' today.'));

  const quarantined = scoped.filter((record) => record.quarantined);
  const denied = scoped.filter((record) => record.action === 'deny' && !record.quarantined);
  const asked = scoped.filter((record) => record.action === 'ask');
  const allowed = scoped.filter((record) => record.action === 'allow' && !record.quarantined);

  const causeCounts = (records_: readonly LensDownloadRecord[]): readonly (readonly [string, number])[] => {
    const counts = new Map<string, number>();
    for (const record of records_) {
      const cause = downloadLedgerCause(record);
      counts.set(cause, (counts.get(cause) ?? 0) + 1);
    }
    return Array.from(counts.entries());
  };

  for (const [cause, count] of causeCounts(quarantined)) {
    lines.push(String(count) + (count === 1 ? ' quarantined (' : ' quarantined (') + cause + ').');
  }
  for (const [cause, count] of causeCounts(denied)) {
    lines.push(String(count) + (count === 1 ? ' denied (' : ' denied (') + cause + ').');
  }
  if (asked.length > 0) {
    lines.push(String(asked.length) + (asked.length === 1 ? ' waiting on your approval.' : ' waiting on your approval.'));
  }
  if (allowed.length > 0) {
    lines.push(String(allowed.length) + (allowed.length === 1 ? ' allowed.' : ' allowed.'));
  }
  lines.push('All local. Nothing left this machine.');
  return lines;
}

// ---------------------------------------------------------------------------
// The factory.
// ---------------------------------------------------------------------------

/** Options for the factory. */
export interface DownloadLedgerOptions {
  readonly retentionDays?: number;
  readonly idPrefix?: string;
}

/** The API one ledger instance exposes. */
export interface DownloadLedgerInstance {
  /** Record one decision; returns the stored record with its id assigned. */
  readonly record: (decision: DownloadLedgerDecision) => LensDownloadRecord;
  /** Every record for one exact URL, oldest first. */
  readonly byUrl: (url: string) => readonly LensDownloadRecord[];
  /** Drop records older than the retention window; returns what was removed. */
  readonly sweep: (now: number) => readonly LensDownloadRecord[];
  /** All records still on the ledger, oldest first. */
  readonly all: () => readonly LensDownloadRecord[];
  /** Records held for approval, unresolved. */
  readonly pending: () => readonly LensDownloadRecord[];
  /** Statistics over everything still on the ledger. */
  readonly stats: () => DownloadLedgerStats;
  /** Operator lines for everything still on the ledger (all-time view). */
  readonly lines: () => readonly string[];
  /** The retention window in days, as configured. */
  readonly retentionDays: () => number;
}

/**
 * Build one ledger. Seeded records load as-is; ids for new records continue
 * from the seed count. Everything is in memory and deterministic; the host
 * decides when to persist and when to sweep. Pure factory.
 */
export function DownloadLedger(seed?: readonly LensDownloadRecord[], options?: DownloadLedgerOptions): DownloadLedgerInstance {
  const retentionDays = options?.retentionDays ?? downloadLedgerRetentionDays;
  const idPrefix = options?.idPrefix ?? 'dl';
  const records: LensDownloadRecord[] = seed === undefined ? [] : seed.map((record) => ({ ...record }));
  let sequence = records.length;

  const record = (decision: DownloadLedgerDecision): LensDownloadRecord => {
    sequence++;
    const entry: LensDownloadRecord = {
      id: idPrefix + '-' + String(sequence).padStart(4, '0'),
      url: decision.url,
      kind: downloadLedgerNormalizeKind(decision.kind),
      sizeMb: decision.sizeMb,
      at: decision.at,
      action: decision.action,
      quarantined: false,
      reason: decision.reason,
    };
    records.push(entry);
    return entry;
  };

  const byUrl = (url: string): readonly LensDownloadRecord[] => records.filter((entry) => entry.url === url);

  const sweep = (now: number): readonly LensDownloadRecord[] => {
    const cutoff = now - retentionDays * DAY_MS;
    const removed: LensDownloadRecord[] = [];
    for (let index = records.length - 1; index >= 0; index--) {
      const entry = records[index];
      if (entry.at < cutoff) {
        removed.unshift(entry);
        records.splice(index, 1);
      }
    }
    return removed;
  };

  const pending = (): readonly LensDownloadRecord[] => records.filter((entry) => entry.action === 'ask');

  const stats = (): DownloadLedgerStats => downloadLedgerStats(records);

  const lines = (): readonly string[] => ledgerLines(records);

  return {
    record,
    byUrl,
    sweep,
    all: (): readonly LensDownloadRecord[] => records.map((entry) => ({ ...entry })),
    pending,
    stats,
    lines,
    retentionDays: (): number => retentionDays,
  };
}

// ---------------------------------------------------------------------------
// Runbook and diagnostics.
// ---------------------------------------------------------------------------

/** The operator runbook that applies around the ledger. */
export const downloadLedgerRunbookSteps: readonly string[] = [
  'When a download resolves:',
  'Record it. A decision that leaves no receipt is a decision that never happened.',
  'Quarantine before narrating; the flag goes on the record, the lines follow.',
  'Print the day lines at session close, not after every download; the ledger is a summary, not a ticker.',
  'Swept records are gone, not archived; say that plainly if the user asks where yesterday went.',
];

/** Runbook accessor so registries can treat every module uniformly. */
export function downloadLedgerRunbook(): readonly string[] {
  return downloadLedgerRunbookSteps;
}

/** Deterministic diagnostics snapshot for the posture scorer. */
export function downloadLedgerDiagnostics(): {
  module: string;
  retentionDays: number;
  kindFamilies: number;
  ready: boolean;
} {
  const ready =
    downloadLedgerRetentionDays === 7 &&
    downloadLedgerExecutableKinds.length === 8 &&
    downloadLedgerArchiveKinds.length === 4 &&
    downloadLedgerDayKey(0) === '1970-01-01';
  return {
    module: 'download-ledger',
    retentionDays: downloadLedgerRetentionDays,
    kindFamilies: 4,
    ready,
  };
}

// ---------------------------------------------------------------------------
// Worked examples.
// ---------------------------------------------------------------------------

/** One worked example: records plus the lines they must produce. */
export interface DownloadLedgerExample {
  readonly name: string;
  readonly records: readonly LensDownloadRecord[];
  readonly now: number | undefined;
  readonly expected: readonly string[];
  readonly why: string;
}

/** Timestamps for the examples: three records on one day, two on another. */
const EXAMPLE_AT_A = Date.UTC(2025, 2, 14, 10, 0, 0);
const EXAMPLE_AT_B = Date.UTC(2025, 2, 14, 15, 30, 0);
const EXAMPLE_AT_C = Date.UTC(2025, 2, 20, 9, 0, 0);

/** Worked examples, positive and negative, each annotated. */
export const downloadLedgerExamples: readonly DownloadLedgerExample[] = [
  {
    name: 'a mixed day',
    records: [
      {
        id: 'dl-0001',
        url: 'https://reports.example.co/quarterly.xlsx',
        kind: 'xlsm',
        sizeMb: 2.1,
        at: EXAMPLE_AT_A,
        action: 'allow',
        quarantined: true,
        reason: 'Macro-bearing document. Macros run code inside the document when it opens.',
      },
      {
        id: 'dl-0002',
        url: 'https://tools.example.net/build/app',
        kind: 'exe',
        sizeMb: 240,
        at: EXAMPLE_AT_B,
        action: 'deny',
        quarantined: false,
        reason: 'Over the 200 MB executable cap from an unlisted host; refused, not queued for approval.',
      },
    ],
    now: EXAMPLE_AT_B,
    expected: [
      '2 downloads today.',
      '1 quarantined (macro-bearing document).',
      '1 denied (executable from an unlisted host).',
      'All local. Nothing left this machine.',
    ],
    why: 'One quarantined macro document and one refused oversized executable, same day. The cause labels come from kind and reason, not from vibes.',
  },
  {
    name: 'a quiet record',
    records: [
      {
        id: 'dl-0003',
        url: 'https://example.org/manual.pdf',
        kind: 'pdf',
        sizeMb: 1.4,
        at: EXAMPLE_AT_C,
        action: 'allow',
        quarantined: false,
        reason: 'Document under the 25 MB cap. It opens in the reader; nothing executes.',
      },
    ],
    now: EXAMPLE_AT_C,
    expected: [
      '1 download today.',
      '1 allowed.',
      'All local. Nothing left this machine.',
    ],
    why: 'The happy path prints three lines and stops. No quarantine, no denial, nothing pending.',
  },
  {
    name: 'nothing on the day',
    records: [],
    now: EXAMPLE_AT_B,
    expected: ['No downloads today.'],
    why: 'An empty day says one line. Silence is not a summary.',
  },
  {
    name: 'the all-time view',
    records: [
      {
        id: 'dl-0001',
        url: 'https://reports.example.co/quarterly.xlsx',
        kind: 'xlsm',
        sizeMb: 2.1,
        at: EXAMPLE_AT_A,
        action: 'allow',
        quarantined: true,
        reason: 'Macro-bearing document.',
      },
      {
        id: 'dl-0003',
        url: 'https://example.org/manual.pdf',
        kind: 'pdf',
        sizeMb: 1.4,
        at: EXAMPLE_AT_C,
        action: 'allow',
        quarantined: false,
        reason: 'Document under the 25 MB cap.',
      },
    ],
    now: undefined,
    expected: [
      '2 downloads on record.',
      '1 quarantined (macro-bearing document).',
      '1 allowed.',
      'All local. Nothing left this machine.',
    ],
    why: 'Without a now, the view spans everything on record and the first line says so instead of claiming a day.',
  },
];
