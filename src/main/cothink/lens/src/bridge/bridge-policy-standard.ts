/**
 * The everyday bridge policy: serve from cache when the copy is young, go to
 * the port when it is not, trim to a sane byte budget, and screen the
 * destination before anything moves.
 */

import type { LensBridgePolicy, LensPage } from '../types';

// ---------------------------------------------------------------------------
// Prose constants.
// ---------------------------------------------------------------------------

/** Display name. */
export const standardBridgeName: string = 'Standard Bridge Policy';

/** Purpose, in one sentence. */
export const standardBridgePurpose: string =
  'Serves everyday bridge reads from a young cache, refreshes stale copies over the port, and caps the text it hands across.';

/** Operator note. */
export const standardBridgeNote: string =
  'Most bridge reads are repeat reads. Ten minutes of cache turns a refetch storm into a memory lookup without lying about freshness.';

/** Why the cache TTL is ten minutes. */
export const standardBridgeCacheRationale: string =
  'Ten minutes is long enough to absorb bursty repeat reads in one session and short enough that news pages, changelogs, and dashboards stay honest. Pages older than the TTL go back over the port.';

/** Why the byte budget is 400,000. */
export const standardBridgeBudgetRationale: string =
  'Four hundred thousand bytes covers nearly every readable article, doc page, or reference entry with room to spare. Anything larger is a data dump, and data dumps cross the bridge trimmed, not denied.';

/** Why screening runs first. */
export const standardBridgeScreenRationale: string =
  'The bridge serves other systems, and those systems trust it. Screening before the first byte moves keeps a poisoned URL from ever reaching the cache or the port.';

// ---------------------------------------------------------------------------
// Constants.
// ---------------------------------------------------------------------------

/** Policy id used by the family registry. */
export const STANDARD_BRIDGE_POLICY_ID: string = 'bridge-standard';

/** Cache freshness window: ten minutes. */
export const STANDARD_CACHE_TTL_MS: number = 10 * 60_000;

/** Max text bytes handed across the bridge. */
export const STANDARD_MAX_TEXT_BYTES: number = 400_000;

/** Screening runs before anything else under this policy. */
export const STANDARD_SCREEN_FIRST: boolean = true;

/** Freshness band when the cached copy is younger than a third of the TTL. */
export const FRESH_BAND_FRESH: 'fresh' = 'fresh';

/** Freshness band when the cached copy is past a third of the TTL but in window. */
export const FRESH_BAND_AGING: 'aging' = 'aging';

/** Freshness band when the cached copy is past the TTL. */
export const FRESH_BAND_STALE: 'stale' = 'stale';

/** Freshness band when there is no cached copy at all. */
export const FRESH_BAND_EMPTY: 'empty' = 'empty';

/** The bands, in order of youth. */
export const STANDARD_FRESHNESS_BANDS: readonly ('fresh' | 'aging' | 'stale' | 'empty')[] = [
  FRESH_BAND_FRESH,
  FRESH_BAND_AGING,
  FRESH_BAND_STALE,
  FRESH_BAND_EMPTY,
];

/** What each band means for the serve decision, in operator prose. */
export const STANDARD_BAND_TABLE: readonly string[] = [
  'fresh — under ' + String(STANDARD_CACHE_TTL_MS / 3 / 1000) + 's old: serve from cache and say so; the copy is young enough to trust.',
  'aging — under ' + String(STANDARD_CACHE_TTL_MS / 1000) + 's old but past fresh: still serve from cache; age is recorded, not hidden.',
  'stale — ' + String(STANDARD_CACHE_TTL_MS / 1000) + 's or older: the copy is a rumor; the port refreshes before anyone reads it.',
  'empty — no cached copy: first contact goes over the port, and the result opens the cache for the next read.',
];

/** One operator line per band, reusable in panels and drill output. */
export function standardBandLine(band: 'fresh' | 'aging' | 'stale' | 'empty'): string {
  if (band === FRESH_BAND_FRESH) return 'fresh copy — serving from cache, no fetch spent';
  if (band === FRESH_BAND_AGING) return 'aging copy — inside the window, serving from cache with the age on record';
  if (band === FRESH_BAND_STALE) return 'stale copy — past the window, refreshing over the port';
  return 'no copy — first contact, fetching over the port';
}

// ---------------------------------------------------------------------------
// The policy.
// ---------------------------------------------------------------------------

/**
 * standardBridgePolicy — the everyday operating point.
 *
 * serve() is deterministic: same url, same cache, same clock, same answer.
 * Cache age is reported in whole seconds inside the reason so the ledger can
 * quote it without recomputing.
 */
export const standardBridgePolicy: LensBridgePolicy = {
  id: STANDARD_BRIDGE_POLICY_ID,
  name: standardBridgeName,
  purpose: standardBridgePurpose,
  note: standardBridgeNote,
  serveFromCache: true,
  maxTextBytes: STANDARD_MAX_TEXT_BYTES,
  screenFirst: STANDARD_SCREEN_FIRST,
  serve(url: string, cached: LensPage | undefined, now: number): { readonly allow: boolean; readonly reason: string } {
    return standardServeDecision(url, cached, now);
  },
};

// ---------------------------------------------------------------------------
// Deterministic helpers.
// ---------------------------------------------------------------------------

/** Age of a cached page in ms; 0 when there is no cached copy. */
export function standardCacheAgeMs(cached: LensPage | undefined, now: number): number {
  if (cached === undefined) return 0;
  return Math.max(0, now - cached.fetchedAt);
}

/** True when a cached copy exists and sits inside the ten-minute window. */
export function standardCacheFresh(cached: LensPage | undefined, now: number): boolean {
  if (cached === undefined) return false;
  return standardCacheAgeMs(cached, now) < STANDARD_CACHE_TTL_MS;
}

/** Which freshness band the cached copy sits in right now. Deterministic. */
export function standardFreshnessBand(cached: LensPage | undefined, now: number): 'fresh' | 'aging' | 'stale' | 'empty' {
  if (cached === undefined) return FRESH_BAND_EMPTY;
  const age = standardCacheAgeMs(cached, now);
  if (age < STANDARD_CACHE_TTL_MS / 3) return FRESH_BAND_FRESH;
  if (age < STANDARD_CACHE_TTL_MS) return FRESH_BAND_AGING;
  return FRESH_BAND_STALE;
}

/** The allow/deny decision the policy's serve() returns, also exported standalone. */
export function standardServeDecision(url: string, cached: LensPage | undefined, now: number): { readonly allow: boolean; readonly reason: string } {
  const schemeEnd = url.indexOf('://');
  const scheme = schemeEnd === -1 ? '' : url.slice(0, schemeEnd).toLowerCase();
  if (scheme !== 'http' && scheme !== 'https') {
    return { allow: false, reason: 'the standard bridge serves http(s) only; this address does not name a fetchable scheme' };
  }
  const band = standardFreshnessBand(cached, now);
  if (band === FRESH_BAND_FRESH || band === FRESH_BAND_AGING) {
    const ageSeconds = Math.floor(standardCacheAgeMs(cached, now) / 1000);
    return {
      allow: true,
      reason: 'cache copy is ' + String(ageSeconds) + 's old, inside the ' + String(STANDARD_CACHE_TTL_MS / 1000) + 's window — serve without a fetch',
    };
  }
  if (band === FRESH_BAND_STALE) {
    const ageSeconds = Math.floor(standardCacheAgeMs(cached, now) / 1000);
    return { allow: true, reason: 'cache copy is stale at ' + String(ageSeconds) + 's — refresh over the port' };
  }
  return { allow: true, reason: 'no cached copy — fetch over the port' };
}

/** True when a byte length fits the standard text budget. */
export function standardBytesWithinBudget(bytes: number): boolean {
  return bytes <= STANDARD_MAX_TEXT_BYTES;
}

/** How many bytes over the budget a text sits; 0 when within. */
export function standardBytesOverBudget(bytes: number): number {
  return Math.max(0, bytes - STANDARD_MAX_TEXT_BYTES);
}

/** One-line summary of the standard operating point, for panels. */
export function standardOperatingPoint(): string {
  return 'cache ' + String(STANDARD_CACHE_TTL_MS / 1000) + 's, budget ' + String(STANDARD_MAX_TEXT_BYTES) + ' bytes, screen first';
}

// ---------------------------------------------------------------------------
// Tuning notes for hosts.
// ---------------------------------------------------------------------------

/** What a host may tune, and what it may not. */
export const STANDARD_TUNING_NOTES: readonly string[] = [
  'The TTL is a constant, not a knob the bridge re-reads per call; hosts that want a different window write a different policy, they do not mutate this one.',
  'The byte budget trims, it never denies; a trimmed page is still a page, and the ledger records that a trim happened.',
  'screenFirst is fixed at true for this policy; a host that wants unscreened bridging writes its own policy and owns the consequences.',
  'Serve decisions quote cache age in whole seconds so reports can carry the exact reason the user saw.',
  'The policy never sees page text; it decides from the URL, the cached metadata, and the clock alone, which keeps it pure and replayable.',
];

// ---------------------------------------------------------------------------
// Worked examples.
// ---------------------------------------------------------------------------

/** One worked serve() decision with the expected outcome and why. */
export interface StandardServeExample {
  readonly scenario: string;
  readonly url: string;
  readonly cacheAgeSeconds: number | null;
  readonly expectAllow: boolean;
  readonly expectReasonContains: string;
  readonly why: string;
}

/** Worked examples for the standard policy, positive and negative. */
export const standardServeExamples: readonly StandardServeExample[] = [
  {
    scenario: 'Young cache, same page requested twice',
    url: 'https://docs.example.org/guide/start',
    cacheAgeSeconds: 30,
    expectAllow: true,
    expectReasonContains: 'serve without a fetch',
    why: 'Thirty seconds old is fresh band; the second read costs nothing and the ledger logs a cache hit.',
  },
  {
    scenario: 'Aging cache inside the window',
    url: 'https://news.example.com/story/today',
    cacheAgeSeconds: 300,
    expectAllow: true,
    expectReasonContains: 'serve without a fetch',
    why: 'Five minutes is aging band but still inside the TTL; the policy serves the copy rather than spending a fetch.',
  },
  {
    scenario: 'Stale cache past the window',
    url: 'https://news.example.com/story/today',
    cacheAgeSeconds: 900,
    expectAllow: true,
    expectReasonContains: 'refresh over the port',
    why: 'Fifteen minutes beats the ten-minute window; the copy may be wrong about a story that moved, so the port refreshes it.',
  },
  {
    scenario: 'No cache at all',
    url: 'https://reference.example.org/entry/loop',
    cacheAgeSeconds: null,
    expectAllow: true,
    expectReasonContains: 'no cached copy',
    why: 'First contact goes over the port; the pipeline puts the result in the cache so the next read is cheap.',
  },
  {
    scenario: 'Non-http scheme refused',
    url: 'file:///etc/hosts',
    cacheAgeSeconds: null,
    expectAllow: false,
    expectReasonContains: 'http(s) only',
    why: 'The bridge moves web pages, not local files; the refusal names the rule instead of pretending the file was empty.',
  },
  {
    scenario: 'Schemeless string refused',
    url: 'example.org/page',
    cacheAgeSeconds: null,
    expectAllow: false,
    expectReasonContains: 'does not name a fetchable scheme',
    why: 'A URL without a scheme is a guess; the bridge does not guess, it asks callers to be explicit.',
  },
  {
    scenario: 'Fresh cache, unusual but legal scheme casing',
    url: 'HTTPS://docs.example.org/guide/start',
    cacheAgeSeconds: 60,
    expectAllow: true,
    expectReasonContains: 'serve without a fetch',
    why: 'Scheme comparison is case-insensitive and deterministic; uppercase schemes are normal links, not tricks.',
  },
  {
    scenario: 'Stale cache on an address the screen will later deny',
    url: 'https://lookalike.example.org/login',
    cacheAgeSeconds: 1200,
    expectAllow: true,
    expectReasonContains: 'refresh over the port',
    why: 'serve() judges freshness and scheme only; the screen judges destination safety. Two checks, one short-circuit each, and the screen runs first in the pipeline.',
  },
  {
    scenario: 'Cache age exactly at the TTL boundary',
    url: 'https://news.example.com/story/today',
    cacheAgeSeconds: 600,
    expectAllow: true,
    expectReasonContains: 'refresh over the port',
    why: 'Ten minutes exactly is stale band, not aging; the boundary is inclusive on the stale side so a copy never outlives its stated window.',
  },
  {
    scenario: 'Cache age exactly at the fresh boundary',
    url: 'https://docs.example.org/guide/start',
    cacheAgeSeconds: 200,
    expectAllow: true,
    expectReasonContains: 'serve without a fetch',
    why: 'A third of the TTL exactly is aging band; the serve outcome is identical, and the band only decides what the report calls it.',
  },
  {
    scenario: 'Empty scheme prefix refused deterministically',
    url: '//example.org/protocol-relative',
    cacheAgeSeconds: null,
    expectAllow: false,
    expectReasonContains: 'does not name a fetchable scheme',
    why: 'Protocol-relative links inherit whatever scheme the caller used; the bridge refuses to inherit, it fetches what is named.',
  },
];

/**
 * The standard policy's decision order, for anyone reading a serve reason
 * and wondering why it says what it says.
 */
export const STANDARD_SERVE_ORDER: readonly string[] = [
  'Scheme check first: non-web schemes are refused outright, cache state irrelevant.',
  'Fresh or aging cache copy: allow, and say the age in whole seconds with the window it fits inside.',
  'Stale cache copy: allow, and say the copy is stale and the port will refresh it.',
  'No cached copy: allow, and say this is first contact.',
  'Screening is not part of serve(); it runs before serve() in the pipeline when screenFirst is set.',
];

// ---------------------------------------------------------------------------
// Byte budget worked examples.
// ---------------------------------------------------------------------------

/** One worked budget check with the expected outcome and why. */
export interface StandardBudgetExample {
  readonly scenario: string;
  readonly bytes: number;
  readonly expectWithinBudget: boolean;
  readonly expectOverBytes: number;
  readonly why: string;
}

/** Worked examples for the standard byte budget. */
export const standardBudgetExamples: readonly StandardBudgetExample[] = [
  {
    scenario: 'Typical doc page',
    bytes: 48_000,
    expectWithinBudget: true,
    expectOverBytes: 0,
    why: 'Most doc pages sit under fifty kilobytes of text; the budget exists for the outliers, not the ordinary.',
  },
  {
    scenario: 'Long reference entry',
    bytes: 210_000,
    expectWithinBudget: true,
    expectOverBytes: 0,
    why: 'A big encyclopedia entry fits with room to spare; the standard budget is generous on purpose.',
  },
  {
    scenario: 'Full standards draft',
    bytes: 512_000,
    expectWithinBudget: false,
    expectOverBytes: 112_000,
    why: 'Just past the line: the bridge trims and records the trim; readers who need the whole draft use the research policy.',
  },
  {
    scenario: 'Data dump posing as a page',
    bytes: 3_400_000,
    expectWithinBudget: false,
    expectOverBytes: 3_000_000,
    why: 'Millions of bytes of JSON in a page frame is a dataset, not an article; the trim keeps the bridge predictable.',
  },
  {
    scenario: 'Exactly at the budget',
    bytes: STANDARD_MAX_TEXT_BYTES,
    expectWithinBudget: true,
    expectOverBytes: 0,
    why: 'The boundary is inclusive: at exactly 400,000 bytes nothing is trimmed, and the ledger records no trim.',
  },
  {
    scenario: 'One byte past the budget',
    bytes: STANDARD_MAX_TEXT_BYTES + 1,
    expectWithinBudget: false,
    expectOverBytes: 1,
    why: 'One byte over trims one byte; deterministic to the byte, so the same page always trims the same way.',
  },
];

/** One operator line for a byte length against the standard budget. Pure. */
export function standardBudgetLine(bytes: number): string {
  if (standardBytesWithinBudget(bytes)) {
    return String(bytes) + ' bytes fits the standard budget of ' + String(STANDARD_MAX_TEXT_BYTES) + '; nothing is trimmed.';
  }
  return String(bytes) + ' bytes exceeds the standard budget by ' + String(standardBytesOverBudget(bytes)) + '; the bridge trims and records the trim.';
}

/** Notes on how the standard budget behaves at the seam. */
export const STANDARD_BUDGET_NOTES: readonly string[] = [
  'The budget counts UTF-8 bytes, not characters; a page full of wide glyphs trims sooner than its character count suggests.',
  'Trims cut at a code-point boundary, so a trimmed page never ends mid-character.',
  'Both the cache serve and the fresh fetch apply the same budget; a cached copy never crosses fatter than a fresh one.',
  'A trim is recorded in the result reason with original and kept counts, so the ledger carries the fact without a second channel.',
];

// ---------------------------------------------------------------------------
// Tradeoffs and selection notes.
// ---------------------------------------------------------------------------

/** What the standard operating point buys and what it costs. */
export const STANDARD_POLICY_TRADEOFFS: readonly string[] = [
  'Buys: repeat reads inside ten minutes cost no fetch and no wait; bursty sessions stop hammering polite hosts.',
  'Costs: a page that changed nine minutes ago reads as it was, not as it is; the TTL is a bet, and stale refreshes pay it back.',
  'Buys: a 400,000-byte cap keeps one huge page from drowning a session transcript.',
  'Costs: the rare long primary crosses trimmed; the reason line says so, and research exists for the whole thing.',
  'Buys: screen-first means a poisoned URL never reaches the cache, so one bad link cannot haunt later reads.',
  'Costs: one extra pure check per request; the pipeline measures it in microseconds and the ledger measures it in nothing.',
];

/** When a host should pick this policy over the research one. */
export const WHEN_TO_CHOOSE_STANDARD: readonly string[] = [
  'The caller reads pages for context, not for citation; freshness past ten minutes is a non-issue.',
  'The caller may request the same page many times in one session; the cache pays for itself within minutes.',
  'The fetch budget is tight and the caller would rather spend it on breadth than on repeats.',
  'Pages are the kind that change hourly at most; ten minutes of staleness is invisible at that rate.',
  'The caller wants trimmed oversize pages rather than refusals; standard trims, it does not turn work away.',
];

// ---------------------------------------------------------------------------
// Report lines.
// ---------------------------------------------------------------------------

/** Lines the console shows when this policy is active. */
export function standardPolicyReportLines(): readonly string[] {
  return [
    'Standard bridge: cache ' + String(STANDARD_CACHE_TTL_MS / 1000) + 's, trim at ' + String(STANDARD_MAX_TEXT_BYTES) + ' bytes, screen first.',
    'Repeat reads inside ten minutes never touch the port; the ledger counts them as cache hits.',
    'Stale copies refresh silently; the report says which reads were refreshes, not which pages changed.',
    'Oversized pages cross trimmed, and the ledger carries the trimmed byte count as a fact.',
  ];
}

// ---------------------------------------------------------------------------
// Diagnostics.
// ---------------------------------------------------------------------------

/** Deterministic diagnostics snapshot for panels and drills. */
export function standardBridgeDiagnostics(): {
  readonly id: string;
  readonly serveFromCache: boolean;
  readonly screenFirst: boolean;
  readonly maxTextBytes: number;
  readonly cacheTtlMs: number;
  readonly serveExamples: number;
  readonly budgetExamples: number;
  readonly ready: boolean;
} {
  const probe = standardServeDecision('https://example.org/x', undefined, 0);
  const bandProbe = standardFreshnessBand(undefined, 0);
  const budgetProbe = standardBytesOverBudget(STANDARD_MAX_TEXT_BYTES + 7);
  const ready =
    standardBridgePolicy.id === STANDARD_BRIDGE_POLICY_ID &&
    standardBridgePolicy.serveFromCache === true &&
    standardBridgePolicy.screenFirst === true &&
    standardBridgePolicy.maxTextBytes === STANDARD_MAX_TEXT_BYTES &&
    probe.allow === true &&
    bandProbe === FRESH_BAND_EMPTY &&
    budgetProbe === 7 &&
    standardServeExamples.every((example) => example.why.length > 0) &&
    standardBudgetExamples.every((example) => example.why.length > 0);
  return {
    id: standardBridgePolicy.id,
    serveFromCache: standardBridgePolicy.serveFromCache,
    screenFirst: standardBridgePolicy.screenFirst,
    maxTextBytes: standardBridgePolicy.maxTextBytes,
    cacheTtlMs: STANDARD_CACHE_TTL_MS,
    serveExamples: standardServeExamples.length,
    budgetExamples: standardBudgetExamples.length,
    ready,
  };
}
