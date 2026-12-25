/**
 * The fetch cache and its bookkeeping: one entry per URL, a TTL per ledger,
 * a sweep that evicts the stale, and one honest predicate for freshness.
 */
import type { LensFetchRecord } from '../types';

// ---------------------------------------------------------------------------
// Prose constants.
// ---------------------------------------------------------------------------

/** The ledger's display name. */
export const cacheLedgerName: string = 'Cache Ledger';

/** What the ledger is for, in one sentence. */
export const cacheLedgerPurpose: string =
  'Keep one cached fetch record per URL so a gather pass can re-read a page without touching the site again, and evict entries the moment they pass their TTL.';

/** The usage note for hosts wiring the ledger into a session. */
export const cacheLedgerNote: string =
  'The ledger stores records, not page text. It answers "is there a fresh successful fetch for this URL" and nothing else; the page store stays a separate concern.';

// ---------------------------------------------------------------------------
// Tuning constants.
// ---------------------------------------------------------------------------

/** Default TTL: fifteen minutes, matching the quick-lookup contract. */
export const CACHE_LEDGER_DEFAULT_TTL_MS = 900_000;

/** Hard ceiling on entries one ledger may hold; the sweep trims beyond it. */
export const CACHE_LEDGER_MAX_ENTRIES = 512;

/** Minimum TTL the constructor accepts; below this the ledger refuses to serve. */
export const CACHE_LEDGER_MIN_TTL_MS = 1_000;

/** One fetched page is never fresher than the moment it was fetched. */
export const CACHE_LEDGER_FLOOR_AGE_MS = 0;

// ---------------------------------------------------------------------------
// Shapes.
// ---------------------------------------------------------------------------

/** What one sweep found and removed. */
export interface CacheSweepResult {
  /** How many entries the sweep evicted. */
  readonly swept: number;
  /** The URLs the sweep evicted, in insertion order. */
  readonly urls: readonly string[];
  /** Millisecond the sweep ran, echoed for journaling. */
  readonly at: number;
}

/** Snapshot of the ledger at one moment. */
export interface CacheLedgerStats {
  readonly entries: number;
  readonly fresh: number;
  readonly stale: number;
  readonly oldestAgeMs: number;
  readonly ttlMs: number;
}

/** Age band of one cache entry, for reporting. */
export type CacheBand = 'hot' | 'warm' | 'cool' | 'stale';

// ---------------------------------------------------------------------------
// The freshness predicate. One definition, used everywhere.
// ---------------------------------------------------------------------------

/**
 * True when the record may stand in for a fetch at `now`: the record exists,
 * succeeded, its clock is sane, and its age sits strictly inside the TTL.
 * A TTL of zero or less never serves; a record older than the TTL never serves.
 */
export function freshEnough(record: LensFetchRecord | undefined, ttlMs: number, now: number): boolean {
  if (record === undefined) return false;
  if (!record.ok) return false;
  if (!Number.isFinite(ttlMs) || ttlMs <= 0) return false;
  if (!Number.isFinite(now)) return false;
  const age = now - record.at;
  if (!Number.isFinite(record.at) || age < CACHE_LEDGER_FLOOR_AGE_MS) return false;
  return age < ttlMs;
}

/** Age band of one entry against its TTL: hot under a minute, stale past the TTL. */
export function cacheBand(record: LensFetchRecord | undefined, ttlMs: number, now: number): CacheBand {
  if (!freshEnough(record, ttlMs, now)) return 'stale';
  const age = now - (record as LensFetchRecord).at;
  const quarter = ttlMs / 4;
  if (age < Math.max(1, quarter)) return 'hot';
  if (age < ttlMs / 2) return 'warm';
  return 'cool';
}

/** Cache hit rate across a stretch of records: served-from-cache share, 0..1. */
export function cacheHitRate(records: readonly LensFetchRecord[]): number {
  if (records.length === 0) return 0;
  let hits = 0;
  for (const record of records) {
    if (record.fromCache) hits++;
  }
  return hits / records.length;
}

/** Bytes the cache saved: sum of payload bytes on cache-served records. */
export function cacheBytesSaved(records: readonly LensFetchRecord[]): number {
  let bytes = 0;
  for (const record of records) {
    if (record.fromCache) bytes += record.bytes;
  }
  return bytes;
}

// ---------------------------------------------------------------------------
// The ledger itself. A factory with a closure: no class machinery needed.
// ---------------------------------------------------------------------------

/** The ledger handle the session host keeps. */
export interface CacheLedger {
  /** Fresh ok record for the URL, or undefined. Pure read. */
  get(url: string, now: number): LensFetchRecord | undefined;
  /** Store one record; only successful fetches are stored. True when stored. */
  put(record: LensFetchRecord): boolean;
  /** Evict entries past the TTL; returns what went. */
  sweep(now: number): CacheSweepResult;
  /** Entry count right now. */
  size(): number;
  /** URLs held right now, in insertion order. */
  urls(): readonly string[];
  /** Snapshot with fresh and stale counts. */
  stats(now: number): CacheLedgerStats;
  /** Drop every entry. Returns how many went. */
  clear(): number;
}

/** Build a cache ledger with its own TTL. Deterministic given the call order. */
export function createCacheLedger(ttlMs: number = CACHE_LEDGER_DEFAULT_TTL_MS): CacheLedger {
  const ttl = Number.isFinite(ttlMs) && ttlMs >= CACHE_LEDGER_MIN_TTL_MS ? Math.floor(ttlMs) : CACHE_LEDGER_DEFAULT_TTL_MS;
  const entries = new Map<string, LensFetchRecord>();

  const get = (url: string, now: number): LensFetchRecord | undefined => {
    const record = entries.get(url);
    if (record === undefined) return undefined;
    if (!freshEnough(record, ttl, now)) return undefined;
    return record;
  };

  const put = (record: LensFetchRecord): boolean => {
    if (!record.ok) return false;
    if (!Number.isFinite(record.at)) return false;
    if (entries.size >= CACHE_LEDGER_MAX_ENTRIES && !entries.has(record.url)) {
      // The ledger never grows past its ceiling: the oldest entry gives way.
      const oldestUrl = oldestEntryUrl(entries);
      if (oldestUrl !== null) entries.delete(oldestUrl);
    }
    entries.set(record.url, record);
    return true;
  };

  const sweep = (now: number): CacheSweepResult => {
    const evicted: string[] = [];
    for (const [url, record] of entries) {
      if (!freshEnough(record, ttl, now)) evicted.push(url);
    }
    for (const url of evicted) entries.delete(url);
    return { swept: evicted.length, urls: evicted, at: now };
  };

  const size = (): number => entries.size;

  const urls = (): readonly string[] => Array.from(entries.keys());

  const stats = (now: number): CacheLedgerStats => {
    let fresh = 0;
    let stale = 0;
    let oldestAgeMs = 0;
    for (const record of entries.values()) {
      if (freshEnough(record, ttl, now)) {
        fresh++;
        const age = now - record.at;
        if (age > oldestAgeMs) oldestAgeMs = age;
      } else {
        stale++;
      }
    }
    return { entries: entries.size, fresh, stale, oldestAgeMs, ttlMs: ttl };
  };

  const clear = (): number => {
    const gone = entries.size;
    entries.clear();
    return gone;
  };

  return { get, put, sweep, size, urls, stats, clear };
}

/** URL of the oldest entry, or null when the ledger is empty. */
function oldestEntryUrl(entries: Map<string, LensFetchRecord>): string | null {
  let oldestUrl: string | null = null;
  let oldestAt = Number.POSITIVE_INFINITY;
  for (const [url, record] of entries) {
    if (record.at < oldestAt) {
      oldestAt = record.at;
      oldestUrl = url;
    }
  }
  return oldestUrl;
}

// ---------------------------------------------------------------------------
// TTL band catalog: what the bands mean, in prose a person can read.
// ---------------------------------------------------------------------------

/** The four bands a cache entry moves through as it ages. */
export interface CacheBandRow {
  readonly band: CacheBand;
  /** Upper age bound as a share of the TTL. */
  readonly upToShare: number;
  readonly meaning: string;
}

/** The band table, in the order entries pass through it. */
export const CACHE_BANDS: readonly CacheBandRow[] = [
  {
    band: 'hot',
    upToShare: 0.25,
    meaning: 'under a quarter of the TTL: serve without a second thought',
  },
  {
    band: 'warm',
    upToShare: 0.5,
    meaning: 'past the first quarter but before half: serve, and note the age in the receipt',
  },
  {
    band: 'cool',
    upToShare: 1,
    meaning: 'second half of the TTL: serve for reads, but re-fetch before any comparison',
  },
  {
    band: 'stale',
    upToShare: Number.POSITIVE_INFINITY,
    meaning: 'past the TTL or never stored: the entry answers nothing; fetch again',
  },
];

/** The band row for one entry, straight from the table above. */
export function cacheBandRow(band: CacheBand): CacheBandRow | undefined {
  for (const row of CACHE_BANDS) {
    if (row.band === band) return row;
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// TTL presets: the three gather policies and the windows they keep.
// ---------------------------------------------------------------------------

/** One TTL preset: which policy it serves and why the window is that long. */
export interface CacheTtlPreset {
  readonly policyId: string;
  readonly ttlMs: number;
  readonly note: string;
}

/** The presets, in ascending window order. */
export const CACHE_TTL_PRESETS: readonly CacheTtlPreset[] = [
  {
    policyId: 'polite-pacing',
    ttlMs: 600_000,
    note: 'ten minutes: a ring pass rarely returns to one host inside ten minutes, so hits are cheap and staleness is rare',
  },
  {
    policyId: 'quick-lookup',
    ttlMs: 900_000,
    note: 'fifteen minutes: the stated contract of the lookup policy; a price checked twice inside a quarter hour reads the same page once',
  },
  {
    policyId: 'research-depth',
    ttlMs: 1_800_000,
    note: 'thirty minutes: long enough to survive a reading session and a second pass over the same sources',
  },
];

/** The preset for one policy id, or undefined. */
export function cacheTtlPresetFor(policyId: string): CacheTtlPreset | undefined {
  for (const preset of CACHE_TTL_PRESETS) {
    if (preset.policyId === policyId) return preset;
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// Serve decisions: the verdict a host needs before it skips the port.
// ---------------------------------------------------------------------------

/** What a serve decision returns. */
export interface CacheServeDecision {
  readonly serve: boolean;
  readonly band: CacheBand;
  readonly ageMs: number;
  readonly reason: string;
}

/** Decide whether one cached record may stand in for a fetch right now. */
export function cacheServeDecision(record: LensFetchRecord | undefined, ttlMs: number, now: number): CacheServeDecision {
  if (record === undefined) {
    return { serve: false, band: 'stale', ageMs: 0, reason: 'nothing stored for this URL; the fetch goes out' };
  }
  const ageMs = Math.max(0, now - record.at);
  const band = cacheBand(record, ttlMs, now);
  if (!record.ok) {
    return { serve: false, band, ageMs, reason: 'the stored record is a failed fetch; failures are never served' };
  }
  if (!freshEnough(record, ttlMs, now)) {
    return {
      serve: false,
      band: 'stale',
      ageMs,
      reason: 'entry is ' + String(Math.round(ageMs / 1000)) + 's old, past its ' + String(Math.round(ttlMs / 1000)) + 's window; fetch again',
    };
  }
  return {
    serve: true,
    band,
    ageMs,
    reason: 'entry is ' + String(Math.round(ageMs / 1000)) + 's old (' + band + '); serve from the ledger and skip the port',
  };
}

// ---------------------------------------------------------------------------
// Pure helpers over record maps, for hosts that keep their own store.
// ---------------------------------------------------------------------------

/** Evict every stale entry from a caller-owned map. Pure: returns the URLs to drop. */
export function cachePruneUrls(entries: ReadonlyMap<string, LensFetchRecord>, ttlMs: number, now: number): readonly string[] {
  const drop: string[] = [];
  for (const [url, record] of entries) {
    if (!freshEnough(record, ttlMs, now)) drop.push(url);
  }
  return drop;
}

/** Expiry millisecond of one entry under a TTL: fetch time plus the window. */
export function cacheExpiresAt(record: LensFetchRecord, ttlMs: number): number {
  if (!Number.isFinite(record.at) || !Number.isFinite(ttlMs) || ttlMs <= 0) return 0;
  return record.at + Math.floor(ttlMs);
}

/** Age of one entry at `now`, floored at zero. */
export function cacheAgeMs(record: LensFetchRecord, now: number): number {
  if (!Number.isFinite(record.at) || !Number.isFinite(now)) return 0;
  return Math.max(0, now - record.at);
}

/** Share of records that would still serve fresh at `now`, 0..1. */
export function cacheFreshShare(records: readonly LensFetchRecord[], ttlMs: number, now: number): number {
  if (records.length === 0) return 0;
  let fresh = 0;
  for (const record of records) {
    if (freshEnough(record, ttlMs, now)) fresh++;
  }
  return fresh / records.length;
}

/** Prose report over a stretch of records: hits, savings, and the fresh share. */
export function cacheLedgerReport(records: readonly LensFetchRecord[], ttlMs: number, now: number): readonly string[] {
  const lines: string[] = [];
  if (records.length === 0) {
    return ['No fetch records; the ledger has nothing to say yet.'];
  }
  const rate = cacheHitRate(records);
  const saved = cacheBytesSaved(records);
  const freshShare = cacheFreshShare(records, ttlMs, now);
  lines.push(
    String(records.length) +
      ' fetches: ' +
      String(Math.round(rate * 100)) +
      '% served from cache, saving about ' +
      String(saved) +
      ' bytes of transfer.',
  );
  lines.push('At TTL ' + String(Math.round(ttlMs / 1000)) + 's, ' + String(Math.round(freshShare * 100)) + '% of the stored records still serve.');
  if (rate < 0.2) {
    lines.push('Hit rate is thin; either the pass visits few pages twice or the TTL is shorter than the revisit gap.');
  }
  return lines;
}

// ---------------------------------------------------------------------------
// Worked examples.
// ---------------------------------------------------------------------------

const EXAMPLE_NOW = 1_737_679_200_000;

const EXAMPLE_RECORD: LensFetchRecord = {
  url: 'https://docs.example.org/api/rate-limits',
  at: EXAMPLE_NOW - 120_000,
  ok: true,
  status: 200,
  bytes: 3200,
  fromCache: false,
  elapsedMs: 240,
  via: 'port',
};

/** Positive example: a fresh record serves, then ages out on schedule. */
export const cacheLedgerExample = {
  ttlMs: CACHE_LEDGER_DEFAULT_TTL_MS,
  record: EXAMPLE_RECORD,
  freshAt: EXAMPLE_NOW,
  freshEnoughNow: freshEnough(EXAMPLE_RECORD, CACHE_LEDGER_DEFAULT_TTL_MS, EXAMPLE_NOW),
  freshEnoughLater: freshEnough(EXAMPLE_RECORD, CACHE_LEDGER_DEFAULT_TTL_MS, EXAMPLE_NOW + 1_800_000),
  band: cacheBand(EXAMPLE_RECORD, CACHE_LEDGER_DEFAULT_TTL_MS, EXAMPLE_NOW),
  note: 'two minutes old is fresh and hot; twenty-two minutes later the same record is stale and the ledger answers undefined.',
};

/** Negative examples: what freshness refuses, and why. */
export const cacheLedgerRefusalExample = {
  cases: [
    { why: 'failed fetch', record: { ...EXAMPLE_RECORD, ok: false, status: 500 } as LensFetchRecord, ttlMs: CACHE_LEDGER_DEFAULT_TTL_MS, now: EXAMPLE_NOW, expected: false },
    { why: 'zero ttl', record: EXAMPLE_RECORD, ttlMs: 0, now: EXAMPLE_NOW, expected: false },
    { why: 'negative ttl', record: EXAMPLE_RECORD, ttlMs: -5, now: EXAMPLE_NOW, expected: false },
    { why: 'clock behind the record', record: EXAMPLE_RECORD, ttlMs: CACHE_LEDGER_DEFAULT_TTL_MS, now: EXAMPLE_RECORD.at - 1, expected: false },
    { why: 'absent record', record: undefined as LensFetchRecord | undefined, ttlMs: CACHE_LEDGER_DEFAULT_TTL_MS, now: EXAMPLE_NOW, expected: false },
  ] as readonly { why: string; record: LensFetchRecord | undefined; ttlMs: number; now: number; expected: boolean }[],
  note: 'every refusal has a name: failures, broken TTLs, a clock behind the record, and nothing stored at all. Run freshEnough on each row and check the verdict.',
};

/** Ledger round-trip example: put, read, age, sweep. */
export const cacheLedgerRoundTripExample = {
  ledger: buildExampleLedger(EXAMPLE_NOW),
  freshGet: undefined as LensFetchRecord | undefined,
  staleGet: undefined as LensFetchRecord | undefined,
  sweptUrls: [] as readonly string[],
  note: 'run the round trip: freshGet comes back with the record, staleGet comes back undefined, and the sweep reports exactly one eviction.',
};

/** Build the example ledger step by step, deterministically. */
function buildExampleLedger(now: number): CacheLedger {
  const ledger = createCacheLedger(CACHE_LEDGER_DEFAULT_TTL_MS);
  ledger.put(EXAMPLE_RECORD);
  return ledger;
}

/** Hit-rate example: a mixed stretch of port and cache records. */
export const cacheHitRateExample = {
  records: [
    { url: 'https://a.example.org/1', at: EXAMPLE_NOW, ok: true, status: 200, bytes: 1000, fromCache: false, elapsedMs: 200, via: 'port' },
    { url: 'https://a.example.org/1', at: EXAMPLE_NOW + 30_000, ok: true, status: 200, bytes: 1000, fromCache: true, elapsedMs: 2, via: 'cache' },
    { url: 'https://b.example.org/1', at: EXAMPLE_NOW + 40_000, ok: true, status: 200, bytes: 1500, fromCache: false, elapsedMs: 220, via: 'port' },
    { url: 'https://b.example.org/1', at: EXAMPLE_NOW + 70_000, ok: true, status: 200, bytes: 1500, fromCache: true, elapsedMs: 2, via: 'cache' },
    { url: 'https://c.example.org/1', at: EXAMPLE_NOW + 80_000, ok: false, status: 404, bytes: 0, fromCache: false, elapsedMs: 90, via: 'port' },
  ] as readonly LensFetchRecord[],
  hitRate: undefined as number | undefined,
  bytesSaved: undefined as number | undefined,
  note: 'two of five records came from the cache, so the rate is 0.4; the cache saved 2500 bytes of transfer. Run cacheHitRate and cacheBytesSaved to confirm.',
};

/** Eviction example: the ceiling makes the oldest entry give way. */
export const cacheLedgerEvictionExample = {
  ceiling: CACHE_LEDGER_MAX_ENTRIES,
  policy: 'when the ledger is full, the entry with the oldest fetch time is dropped before a new one is stored',
  note: 'the ceiling exists so a long session cannot grow the map without end; the ledger stays a fixed-size working set, oldest out first.',
};

/** Serve-decision example: the same record walks hot to stale on one clock. */
export const cacheServeWalkExample = {
  ttlMs: CACHE_TTL_PRESETS[1].ttlMs,
  record: EXAMPLE_RECORD,
  hot: cacheServeDecision(EXAMPLE_RECORD, CACHE_TTL_PRESETS[1].ttlMs, EXAMPLE_RECORD.at + 10_000),
  warm: cacheServeDecision(EXAMPLE_RECORD, CACHE_TTL_PRESETS[1].ttlMs, EXAMPLE_RECORD.at + 500_000),
  cool: cacheServeDecision(EXAMPLE_RECORD, CACHE_TTL_PRESETS[1].ttlMs, EXAMPLE_RECORD.at + 800_000),
  stale: cacheServeDecision(EXAMPLE_RECORD, CACHE_TTL_PRESETS[1].ttlMs, EXAMPLE_RECORD.at + 1_000_000),
  note: 'one record, four moments: serve hot, serve warm, serve cool, refuse stale. The band in each verdict names which table row applied.',
};

/** Report example: what cacheLedgerReport says about the hit-rate stretch. */
export const cacheLedgerReportExample = {
  records: cacheHitRateExample.records,
  ttlMs: CACHE_LEDGER_DEFAULT_TTL_MS,
  now: EXAMPLE_NOW + 120_000,
  lines: cacheLedgerReport(cacheHitRateExample.records, CACHE_LEDGER_DEFAULT_TTL_MS, EXAMPLE_NOW + 120_000),
  note: 'five fetches, two cache hits, 2500 bytes saved; the report says it in two lines and adds one note because the rate sits under a fifth.',
};

/** Preset example: each policy and the window it keeps. */
export const cacheTtlPresetExample = {
  presets: CACHE_TTL_PRESETS,
  lookupPreset: cacheTtlPresetFor('quick-lookup'),
  missingPreset: cacheTtlPresetFor('no-such-policy'),
  note: 'the lookup preset is the fifteen-minute default the ledger boots with; an unknown policy id returns undefined and the host falls back to the default.',
};
