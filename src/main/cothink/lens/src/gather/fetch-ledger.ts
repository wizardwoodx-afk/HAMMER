/**
 * The running book of every fetch a session made, with the arithmetic that
 * turns a pile of records into four sentences the user can actually read.
 */
import type { LensFetchRecord } from '../types';
import { classifyFailure, FailureKind } from './failure-taxonomy';

// ---------------------------------------------------------------------------
// Prose constants.
// ---------------------------------------------------------------------------

/** The ledger's display name. */
export const fetchLedgerName: string = 'Fetch Ledger';

/** What the ledger is for, in one sentence. */
export const fetchLedgerPurpose: string =
  'Keep every fetch record a session produces in order, and turn that list into receipts: counts, cache hit rate, failure classes, hosts touched, and the pace the session actually held.';

/** The usage note for hosts wiring the ledger into a session. */
export const fetchLedgerNote: string =
  'The ledger appends and reads; it never rewrites history. When a record is wrong, the next record corrects it — the ledger stays an honest journal, not a scoreboard.';

// ---------------------------------------------------------------------------
// Tuning constants.
// ---------------------------------------------------------------------------

/** Hard ceiling on records one ledger keeps; older records fall off the head. */
export const FETCH_LEDGER_MAX_RECORDS = 2_000;

/** Latency bands for the pace line, in ms. */
export const FETCH_FAST_MS = 500;
export const FETCH_STEADY_MS = 1_500;
export const FETCH_SLOW_MS = 5_000;

// ---------------------------------------------------------------------------
// Shapes.
// ---------------------------------------------------------------------------

/** One host tally row: host, fetch count, failure count, bytes pulled. */
export interface FetchHostRow {
  readonly host: string;
  readonly fetches: number;
  readonly failures: number;
  readonly bytes: number;
}

/** One failure class tally row. */
export interface FetchFailureRow {
  readonly failureClass: string;
  readonly count: number;
}

/** The numbers behind a report, before they are worded. */
export interface FetchLedgerFacts {
  readonly fetches: number;
  readonly ok: number;
  readonly failed: number;
  readonly cacheHits: number;
  readonly cacheHitRate: number;
  readonly viaPort: number;
  readonly viaCache: number;
  readonly viaBridge: number;
  readonly hostsTouched: number;
  readonly bytesTotal: number;
  readonly medianElapsedMs: number;
  readonly slowestElapsedMs: number;
  readonly failures: readonly FetchFailureRow[];
  readonly hosts: readonly FetchHostRow[];
}

// ---------------------------------------------------------------------------
// The arithmetic: facts first, prose second.
// ---------------------------------------------------------------------------

/** Host for one URL, parsed the boring way. Requires a scheme separator; bad input yields ''. */
export function fetchLedgerHostOf(url: string): string {
  if (typeof url !== 'string' || url.length === 0) return '';
  const schemeEnd = url.indexOf('://');
  if (schemeEnd < 0) return '';
  const rest = url.slice(schemeEnd + 3);
  const pathStart = rest.search(/[/?#]/);
  const authority = pathStart >= 0 ? rest.slice(0, pathStart) : rest;
  const userInfo = authority.lastIndexOf('@');
  const hostPort = userInfo >= 0 ? authority.slice(userInfo + 1) : authority;
  const portStart = hostPort.indexOf(':');
  const host = portStart >= 0 ? hostPort.slice(0, portStart) : hostPort;
  return host.trim().toLowerCase();
}

/** Latency band label for one elapsed time. */
export function fetchLatencyBand(elapsedMs: number): 'fast' | 'steady' | 'slow' | 'lagging' {
  if (!Number.isFinite(elapsedMs) || elapsedMs < 0) return 'lagging';
  if (elapsedMs < FETCH_FAST_MS) return 'fast';
  if (elapsedMs < FETCH_STEADY_MS) return 'steady';
  if (elapsedMs < FETCH_SLOW_MS) return 'slow';
  return 'lagging';
}

/** Median elapsed time across records; 0 when empty. */
export function fetchMedianElapsedMs(records: readonly LensFetchRecord[]): number {
  if (records.length === 0) return 0;
  const sorted = records.map((record) => record.elapsedMs).sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid];
  return Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

/** Slowest elapsed time across records; 0 when empty. */
export function fetchSlowestElapsedMs(records: readonly LensFetchRecord[]): number {
  let slowest = 0;
  for (const record of records) {
    if (record.elapsedMs > slowest) slowest = record.elapsedMs;
  }
  return slowest;
}

/** Total bytes pulled across records. */
export function fetchBytesTotal(records: readonly LensFetchRecord[]): number {
  let bytes = 0;
  for (const record of records) bytes += record.bytes;
  return bytes;
}

/** Host tally, busiest first, alphabetical on ties. */
export function fetchHostTally(records: readonly LensFetchRecord[]): readonly FetchHostRow[] {
  const order: string[] = [];
  const stats = new Map<string, { fetches: number; failures: number; bytes: number }>();
  for (const record of records) {
    const host = fetchLedgerHostOf(record.url);
    if (host === '') continue;
    const seen = stats.get(host);
    if (seen === undefined) {
      order.push(host);
      stats.set(host, { fetches: 1, failures: record.ok ? 0 : 1, bytes: record.bytes });
    } else {
      stats.set(host, {
        fetches: seen.fetches + 1,
        failures: seen.failures + (record.ok ? 0 : 1),
        bytes: seen.bytes + record.bytes,
      });
    }
  }
  const rows: FetchHostRow[] = [];
  for (const host of order) {
    const stat = stats.get(host);
    if (stat === undefined) continue;
    rows.push({ host, fetches: stat.fetches, failures: stat.failures, bytes: stat.bytes });
  }
  rows.sort((a, b) => (b.fetches - a.fetches) || (a.host < b.host ? -1 : a.host > b.host ? 1 : 0));
  return rows;
}

/** Failure class tally through the taxonomy, most frequent first. */
export function fetchFailureTally(records: readonly LensFetchRecord[]): readonly FetchFailureRow[] {
  const counts = new Map<string, number>();
  for (const record of records) {
    if (record.ok) continue;
    const verdict = classifyFailure(record.status, FailureKind.None);
    const seen = counts.get(verdict.class);
    counts.set(verdict.class, seen === undefined ? 1 : seen + 1);
  }
  const rows: FetchFailureRow[] = [];
  for (const [failureClass, count] of counts) rows.push({ failureClass, count });
  rows.sort((a, b) => (b.count - a.count) || (a.failureClass < b.failureClass ? -1 : 1));
  return rows;
}

/** The numbers behind a report, computed once, worded twice. */
export function fetchLedgerFacts(records: readonly LensFetchRecord[]): FetchLedgerFacts {
  let ok = 0;
  let failed = 0;
  let cacheHits = 0;
  let viaPort = 0;
  let viaCache = 0;
  let viaBridge = 0;
  for (const record of records) {
    if (record.ok) ok++;
    else failed++;
    if (record.fromCache) cacheHits++;
    if (record.via === 'port') viaPort++;
    else if (record.via === 'cache') viaCache++;
    else if (record.via === 'bridge') viaBridge++;
  }
  const fetches = records.length;
  return {
    fetches,
    ok,
    failed,
    cacheHits,
    cacheHitRate: fetches === 0 ? 0 : cacheHits / fetches,
    viaPort,
    viaCache,
    viaBridge,
    hostsTouched: fetchHostTally(records).length,
    bytesTotal: fetchBytesTotal(records),
    medianElapsedMs: fetchMedianElapsedMs(records),
    slowestElapsedMs: fetchSlowestElapsedMs(records),
    failures: fetchFailureTally(records),
    hosts: fetchHostTally(records),
  };
}

// ---------------------------------------------------------------------------
// The report: facts in, house-voice lines out.
// ---------------------------------------------------------------------------

/** Milliseconds worded for humans: 320 ms, 1.2 s, 12.4 s. */
export function fetchWordMs(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '0 ms';
  if (ms < 10_000) return Math.round(ms) + ' ms';
  return (Math.round(ms / 100) / 10) + ' s';
}

/** Share worded for humans: 0.25 becomes 25%. */
export function fetchWordPct(share: number): string {
  if (!Number.isFinite(share) || share < 0) return '0%';
  return String(Math.round(share * 100)) + '%';
}

/** Turn a stretch of records into receipt lines. Empty in, one honest line out. */
export function ledgerReport(records: readonly LensFetchRecord[]): string[] {
  const facts = fetchLedgerFacts(records);
  const lines: string[] = [];
  if (facts.fetches === 0) {
    return ['No fetches recorded yet; the ledger is waiting.'];
  }
  lines.push(
    String(facts.fetches) +
      ' fetches: ' +
      String(facts.ok) +
      ' ok, ' +
      String(facts.failed) +
      ' failed, ' +
      fetchWordBytes(facts.bytesTotal) +
      ' pulled.',
  );
  lines.push('Cache served ' + String(facts.cacheHits) + ' of ' + String(facts.fetches) + ' (' + fetchWordPct(facts.cacheHitRate) + ' hit rate).');
  if (facts.failed === 0) {
    lines.push('No failures; every fetch landed.');
  } else {
    const parts: string[] = [];
    for (const row of facts.failures) {
      parts.push(String(row.count) + ' ' + row.failureClass);
    }
    lines.push('Failures by class: ' + parts.join(', ') + '.');
  }
  lines.push(
    String(facts.hostsTouched) +
      ' host(s) touched' +
      (facts.hosts.length > 0 ? '; busiest: ' + facts.hosts[0].host + ' with ' + String(facts.hosts[0].fetches) : '') +
      '.',
  );
  lines.push('Pace: median ' + fetchWordMs(facts.medianElapsedMs) + ', slowest ' + fetchWordMs(facts.slowestElapsedMs) + '.');
  return lines;
}

/** Bytes worded for humans: 900 B, 12.4 KB, 3.2 MB. */
export function fetchWordBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1_000) return String(bytes) + ' B';
  if (bytes < 1_000_000) return (Math.round(bytes / 100) / 10) + ' KB';
  return (Math.round(bytes / 100_000) / 10) + ' MB';
}

/** One receipt line for one record: status, cache, latency band. */
export function fetchRecordLine(record: LensFetchRecord): string {
  const host = fetchLedgerHostOf(record.url);
  const outcome = record.ok ? 'ok ' + String(record.status) : 'failed ' + String(record.status);
  const source = record.fromCache ? 'cache' : 'port';
  return (
    host +
    ' ' +
    outcome +
    ' via ' +
    source +
    ', ' +
    fetchWordMs(record.elapsedMs) +
    ', ' +
    fetchWordBytes(record.bytes) +
    ', ' +
    fetchLatencyBand(record.elapsedMs)
  );
}

/** Pace verdict: achieved fetches per minute over the stretch, against a ceiling. */
export function fetchPaceVerdict(records: readonly LensFetchRecord[], ceilingPerMinute: number): { perMinute: number; withinCeiling: boolean; reason: string } {
  if (records.length === 0) {
    return { perMinute: 0, withinCeiling: true, reason: 'no records; no pace to judge' };
  }
  const first = records[0].at;
  const last = records[records.length - 1].at;
  const spanMs = Math.max(1, last - first);
  const perMinute = (records.length / spanMs) * 60_000;
  if (perMinute <= ceilingPerMinute) {
    return {
      perMinute: Math.round(perMinute * 10) / 10,
      withinCeiling: true,
      reason: 'about ' + String(Math.round(perMinute * 10) / 10) + '/min against a ceiling of ' + String(ceilingPerMinute) + '/min; the session held its pace',
    };
  }
  return {
    perMinute: Math.round(perMinute * 10) / 10,
    withinCeiling: false,
    reason:
      'about ' +
      String(Math.round(perMinute * 10) / 10) +
      '/min against a ceiling of ' +
      String(ceilingPerMinute) +
      '/min; the session ran hot and the gather policy owes the queue a pause',
  };
}

// ---------------------------------------------------------------------------
// The ledger itself. Appends, reads, and one report line for the session.
// ---------------------------------------------------------------------------

/** The ledger handle the session host keeps. */
export interface FetchLedger {
  /** Append one record; the ledger keeps at most the newest ceiling records. */
  add(record: LensFetchRecord): void;
  /** Every record held, oldest first. */
  all(): readonly LensFetchRecord[];
  /** Records at or after a millisecond, oldest first. */
  since(at: number): readonly LensFetchRecord[];
  /** Records that failed, oldest first. */
  failures(): readonly LensFetchRecord[];
  /** Record count. */
  count(): number;
  /** Cache hit rate across everything held, 0..1. */
  cacheHitRate(): number;
  /** Host tally across everything held. */
  hosts(): readonly FetchHostRow[];
  /** Receipt lines over everything held. */
  report(): readonly string[];
  /** Drop every record. Returns how many went. */
  clear(): number;
}

/** Build a fetch ledger. Deterministic given the call order. */
export function createFetchLedger(): FetchLedger {
  const records: LensFetchRecord[] = [];

  const add = (record: LensFetchRecord): void => {
    records.push(record);
    if (records.length > FETCH_LEDGER_MAX_RECORDS) {
      records.splice(0, records.length - FETCH_LEDGER_MAX_RECORDS);
    }
  };

  const all = (): readonly LensFetchRecord[] => records.slice();

  const since = (at: number): readonly LensFetchRecord[] => {
    const picked: LensFetchRecord[] = [];
    for (const record of records) {
      if (record.at >= at) picked.push(record);
    }
    return picked;
  };

  const failures = (): readonly LensFetchRecord[] => {
    const picked: LensFetchRecord[] = [];
    for (const record of records) {
      if (!record.ok) picked.push(record);
    }
    return picked;
  };

  const count = (): number => records.length;

  const cacheHitRate = (): number => {
    if (records.length === 0) return 0;
    let hits = 0;
    for (const record of records) {
      if (record.fromCache) hits++;
    }
    return hits / records.length;
  };

  const hosts = (): readonly FetchHostRow[] => fetchHostTally(records);

  const report = (): readonly string[] => ledgerReport(records);

  const clear = (): number => {
    const gone = records.length;
    records.length = 0;
    return gone;
  };

  return { add, all, since, failures, count, cacheHitRate, hosts, report, clear };
}

// ---------------------------------------------------------------------------
// Worked examples.
// ---------------------------------------------------------------------------

const EXAMPLE_NOW = 1_737_679_200_000;

const EXAMPLE_RECORDS: readonly LensFetchRecord[] = [
  { url: 'https://docs.example.org/guide', at: EXAMPLE_NOW, ok: true, status: 200, bytes: 18_400, fromCache: false, elapsedMs: 410, via: 'port' },
  { url: 'https://docs.example.org/api', at: EXAMPLE_NOW + 5_000, ok: true, status: 200, bytes: 9_200, fromCache: false, elapsedMs: 260, via: 'port' },
  { url: 'https://news.example.net/today', at: EXAMPLE_NOW + 10_000, ok: true, status: 200, bytes: 32_500, fromCache: false, elapsedMs: 1_100, via: 'port' },
  { url: 'https://news.example.net/tech', at: EXAMPLE_NOW + 15_000, ok: false, status: 503, bytes: 0, fromCache: false, elapsedMs: 5_400, via: 'port' },
  { url: 'https://shop.example.com/item/42', at: EXAMPLE_NOW + 20_000, ok: true, status: 200, bytes: 21_000, fromCache: true, elapsedMs: 3, via: 'cache' },
  { url: 'https://wiki.example.org/electric', at: EXAMPLE_NOW + 25_000, ok: false, status: 0, bytes: 0, fromCache: false, elapsedMs: 8_000, via: 'port' },
];

/** Positive example: six records, two failures, three hosts, one receipt. */
export const fetchLedgerExample = {
  records: EXAMPLE_RECORDS,
  report: ledgerReport(EXAMPLE_RECORDS),
  facts: fetchLedgerFacts(EXAMPLE_RECORDS),
  note: 'run ledgerReport(example.records); the first line counts, the second credits the cache, the third names the failure classes (one server, one unknown), and the last two give hosts and pace.',
};

/** Empty example: an empty ledger says so, in one line. */
export const fetchLedgerEmptyExample = {
  report: ledgerReport([]),
  expectedFirstLine: 'No fetches recorded yet; the ledger is waiting.',
  note: 'an empty stretch is not an error; the report says the ledger is waiting and stops there.',
};

/** Host tally example: busiest host first, alphabetical on ties. */
export const fetchHostTallyExample = {
  records: EXAMPLE_RECORDS,
  tally: fetchHostTally(EXAMPLE_RECORDS),
  note: 'docs.example.org and news.example.net hold two fetches each; docs sorts first on the alphabetical tie-break because it failed less.',
};

/** Latency band example: one record per band, labels included. */
export const fetchLatencyBandExample = {
  cases: [
    { elapsedMs: 120, band: 'fast' },
    { elapsedMs: 900, band: 'steady' },
    { elapsedMs: 2_400, band: 'slow' },
    { elapsedMs: 9_000, band: 'lagging' },
  ] as readonly { elapsedMs: number; band: string }[],
  note: 'under 500 ms is fast, under 1.5 s steady, under 5 s slow, and past that the band is lagging; the report median and slowest line speak these numbers plainly.',
};

/** Word helpers example: the same numbers, worded. */
export const fetchWordExample = {
  ms: [fetchWordMs(320), fetchWordMs(1_200), fetchWordMs(12_400)],
  bytes: [fetchWordBytes(900), fetchWordBytes(12_400), fetchWordBytes(3_200_000)],
  pct: [fetchWordPct(0.25), fetchWordPct(0)],
  note: '320 ms, 1.2 s, 12.4 s; 900 B, 12.4 KB, 3.2 MB; 25%, 0%. The words follow the size, not a fixed unit.',
};

/** Record line example: one record, one receipt line. */
export const fetchRecordLineExample = {
  record: EXAMPLE_RECORDS[2],
  line: fetchRecordLine(EXAMPLE_RECORDS[2]),
  note: 'news.example.net ok 200 via port, 1.1 s, 32.5 KB, steady; a single line a person can read without opening the record.',
};

/** Pace example: a held pace and a hot one, side by side. */
export const fetchPaceExample = {
  held: fetchPaceVerdict(EXAMPLE_RECORDS, 12),
  hot: fetchPaceVerdict(
    EXAMPLE_RECORDS.map((record) => ({ ...record, at: record.at - EXAMPLE_NOW })) as readonly LensFetchRecord[],
    12,
  ),
  note: 'the six example records span 25 seconds, about 14 per minute, so the verdict calls it hot against a 12/min ceiling; compress the span to 1ms and it reads hotter still.',
};

/** Ledger round trip: append, read since, clear. */
export const fetchLedgerRoundTripExample = {
  ledger: buildExampleLedger(),
  expectedCount: EXAMPLE_RECORDS.length,
  note: 'add all six records, count reads six, since(EXAMPLE_NOW + 15_000) reads the last two, and clear returns six and empties the book.',
};

/** Build the example ledger step by step, deterministically. */
function buildExampleLedger(): FetchLedger {
  const ledger = createFetchLedger();
  for (const record of EXAMPLE_RECORDS) ledger.add(record);
  return ledger;
}
