/**
 * The lens bridge, dressed as a fetch. Research systems that speak the scout
 * seam's optional fetch shape can call through here and get lens policy,
 * screening, caching, and honesty without importing a thing from scout.
 */

import type { LensBridgePolicy, LensFetchResult, LensPort } from '../types';
import { bindLensPort, isNullLensPort, lensPortStatusSummary } from './lens-port';
import { runFetch } from './fetch-pipeline';
import type { BridgeCache } from './fetch-pipeline';

// ---------------------------------------------------------------------------
// Prose constants.
// ---------------------------------------------------------------------------

/** Display name. */
export const scoutAdapterName: string = 'Scout Adapter';

/** Purpose, in one sentence. */
export const scoutAdapterPurpose: string =
  'Hands other systems a fetch-shaped function that runs lens bridge policy, screening, caching, and reporting under the hood.';

/** Operator note. */
export const scoutAdapterNote: string =
  'The adapter never imports from scout. Shapes meet by structural typing; if scout changes its seam, nothing here breaks silently.';

/** Why the returned function reads the host clock instead of taking now. */
export const scoutAdapterClockNote: string =
  'The seam is the one async boundary, so the adapter reads the host clock at call time; every decision downstream is still deterministic given that instant.';

/** Why status passes through untouched. */
export const scoutAdapterStatusNote: string =
  'Status is passed through as received: a 404 stays a 404 with empty text. Only denials and transport deaths collapse to status 0, so callers never confuse refusal with absence.';

// ---------------------------------------------------------------------------
// Constants.
// ---------------------------------------------------------------------------

/** The URL a health ping probes. Small, stable, cheap on the far end. */
export const BRIDGE_PING_CANARY: string = 'https://example.com/';

/** Status the adapter reports when the bridge refused before any transport. */
export const ADAPTER_DENIED_STATUS: number = 0;

/** Caller guidance per status band, so adapters behave the same everywhere. */
export const ADAPTER_STATUS_VOCABULARY: readonly string[] = [
  'status 0 after via denied — a refusal, not an outage; retrying the same URL through the same policy will refuse again.',
  'status 0 after the port — the seam, not the page; run bridgePing before blaming the destination.',
  '2xx — normal serve; the text is what the reader gets.',
  '3xx — the port did not resolve a redirect; treat as a port contract problem, not a caller problem.',
  '4xx — the destination refused or is missing; only 429 justifies a retry, and only through the gather policy pace.',
  '5xx — the far end stumbled; back off once, then move on for this pass and let the watch family catch recovery.',
];

/** One guidance line for one bridge result. Deterministic and pure. */
export function adapterCallerGuidance(result: LensFetchResult): string {
  if (result.via === 'denied') {
    return 'Treat as refused: nothing reached transport. Read the reason; a retry through the same policy refuses again.';
  }
  if (result.via === 'cache') {
    return 'Treat as fresh enough for context. For citations or verification, call through the research policy instead.';
  }
  if (result.ok) {
    return 'Serve the text downstream as fetched; journal the status beside it if the caller keeps books.';
  }
  if (result.status === 0) {
    return 'Check bridgePing before assuming the destination is dead; status 0 usually means the seam, not the page.';
  }
  if (result.status >= 300 && result.status < 400) {
    return 'Treat as a port contract problem: the port should resolve redirects before answering.';
  }
  if (result.status === 429) {
    return 'Back off through the gather policy pace; a blind retry makes the limit last longer.';
  }
  if (result.status >= 500) {
    return 'Back off once, then move on for this pass; the watch family catches recovery.';
  }
  return 'Treat as a refused or missing destination; do not retry on a 4xx that is not 429.';
}

// ---------------------------------------------------------------------------
// The scout fetch shape, declared locally.
// ---------------------------------------------------------------------------

/**
 * Shape-compatible with the optional fetch response the scout seam carries
 * (url, text, at, ok). Declared here, not imported, so the lens bridge stays
 * decoupled from scout; structural typing makes the two meet at the call site.
 */
export interface ScoutFetchShape {
  readonly url: string;
  readonly text: string;
  readonly at: number;
  readonly ok: boolean;
}

// ---------------------------------------------------------------------------
// The fetch-shaped factory.
// ---------------------------------------------------------------------------

/**
 * scoutFetchFromLens — a factory that returns a fetch-shaped function.
 *
 * The returned function takes one url and resolves with status and text. It
 * runs the full pipeline for every call: screen-first when the policy says
 * so, the policy gate, cache checks, the port fetch, byte-budget trimming,
 * and cache put. The clock is read at call time; everything else is policy.
 */
export function scoutFetchFromLens(
  port: LensPort | undefined,
  policy: LensBridgePolicy,
  cache: BridgeCache,
): (url: string) => Promise<{ status: number; text: string }> {
  const bound = bindLensPort(port);
  return async (url: string): Promise<{ status: number; text: string }> => {
    const now = Date.now();
    const result = await runFetch(bound, url, policy, cache, now);
    return { status: result.status, text: result.text };
  };
}

// ---------------------------------------------------------------------------
// Shape mapping.
// ---------------------------------------------------------------------------

/**
 * Map one LensFetchResult onto the locally declared scout fetch shape. Pure.
 * The host decides the timestamp; the adapter does not read the clock here.
 */
export function toScoutFetchShape(result: LensFetchResult, url: string, at: number): ScoutFetchShape {
  return {
    url,
    text: result.text,
    at,
    ok: result.ok,
  };
}

/** One operator line for a bridge outcome, for logs beside the adapter. */
export function summarizeAdapterOutcome(result: LensFetchResult): string {
  if (result.via === 'denied') {
    return 'denied before transport — ' + (result.reason ?? 'no reason recorded');
  }
  if (result.via === 'cache') {
    return 'served from cache — ' + String(result.text.length) + ' chars' + (result.reason ? ' — ' + result.reason : '');
  }
  if (result.ok) {
    return 'served over the port, status ' + String(result.status) + (result.reason ? ' — ' + result.reason : '');
  }
  return lensPortStatusSummary(result.status) + (result.reason ? ' — ' + result.reason : '');
}

// ---------------------------------------------------------------------------
// Health ping.
// ---------------------------------------------------------------------------

/**
 * bridgePing — a cheap health check across the seam.
 *
 * With no host bound it answers ok:false and says why, without any network.
 * With a host bound it probes the canary URL once and reports the status it
 * saw, or the failure, in the via line. A ping is a seam function; this is
 * the one place in the adapter that touches the network on purpose.
 */
export async function bridgePing(port: LensPort | undefined): Promise<{ ok: boolean; via: string }> {
  const bound = bindLensPort(port);
  if (isNullLensPort(bound)) {
    return { ok: false, via: 'null-port — no host port bound; nothing to ping' };
  }
  try {
    const response = await bound.fetch(BRIDGE_PING_CANARY);
    const healthy = response.status >= 200 && response.status < 400;
    return { ok: healthy, via: 'lens-port canary — status ' + String(response.status) };
  } catch (error) {
    return { ok: false, via: 'lens-port canary failed — ' + (error instanceof Error ? error.message : 'unknown transport failure') };
  }
}

// ---------------------------------------------------------------------------
// Wiring notes.
// ---------------------------------------------------------------------------

/** How a host wires the adapter into a scout-shaped seam. */
export const SCOUT_ADAPTER_WIRING_NOTES: readonly string[] = [
  'Build the cache once per session with createMemoryBridgeCache; sharing one cache across adapter calls is what makes repeat reads cheap.',
  'Pick the policy per caller: the standard policy for everyday reads, the research policy when the caller verifies or quotes.',
  'Assign the returned function to the optional fetch member by shape; no import from scout is needed or wanted.',
  'Call bridgePing on session start and after transport errors; between pings, trust the statuses the port already answered.',
  'Keep summarizeAdapterOutcome beside the journal line; the adapter stays quiet, the ledger quotes it.',
  'Pass undefined as the port when offline; the adapter still answers, and every answer is an honest no.',
];

// ---------------------------------------------------------------------------
// Shape mapping worked examples.
// ---------------------------------------------------------------------------

/** One worked shape mapping with the expected fields and why. */
export interface ScoutAdapterMappingExample {
  readonly scenario: string;
  readonly resultVia: 'port' | 'cache' | 'denied';
  readonly resultOk: boolean;
  readonly expectShapeOk: boolean;
  readonly expectShapeTextEmpty: boolean;
  readonly why: string;
}

/** Worked examples for toScoutFetchShape, positive and negative. */
export const scoutAdapterMappingExamples: readonly ScoutAdapterMappingExample[] = [
  {
    scenario: 'Port success maps cleanly',
    resultVia: 'port',
    resultOk: true,
    expectShapeOk: true,
    expectShapeTextEmpty: false,
    why: 'The shape carries the text and the ok flag verbatim; the caller cannot tell it arrived by port, and does not need to.',
  },
  {
    scenario: 'Cache serve maps with the same ok flag',
    resultVia: 'cache',
    resultOk: true,
    expectShapeOk: true,
    expectShapeTextEmpty: false,
    why: 'A cache serve is a real serve; the shape treats it the same, while the ledger keeps the distinction.',
  },
  {
    scenario: 'Screen denial maps to ok false with empty text',
    resultVia: 'denied',
    resultOk: false,
    expectShapeOk: false,
    expectShapeTextEmpty: true,
    why: 'The shape has no reason field, so the refusal travels as ok:false; the reason lives in the ledger line beside it.',
  },
  {
    scenario: 'Failed port fetch maps to ok false with empty text',
    resultVia: 'port',
    resultOk: false,
    expectShapeOk: false,
    expectShapeTextEmpty: true,
    why: 'Status stays real (404, 429, 500), but the shape carries no text; failures never masquerade as empty pages.',
  },
];

// ---------------------------------------------------------------------------
// Anti-patterns.
// ---------------------------------------------------------------------------

/** What hosts should not do with the adapter, and why not. */
export const SCOUT_ADAPTER_ANTI_PATTERNS: readonly string[] = [
  'Do not build one adapter per URL; the factory returns one function that handles every URL through the same policy and cache.',
  'Do not wrap the returned function in another retry loop; pacing belongs to the gather policy, and stacked retries defeat it.',
  'Do not share a cache across policies with different budgets; the trimmed text of one policy is not the truth of another.',
  'Do not pre-trim text before the pipeline; the pipeline trims at code-point boundaries and records the trim.',
  'Do not treat status 0 as a slow page; it is a refusal or a transport death, and the via line says which.',
  'Do not log page text at the adapter; the adapter stays quiet, the ledger speaks, and the transcript stays lean.',
];

/** The adapter lifecycle, in order, for hosts wiring the seam the first time. */
export const ADAPTER_LIFECYCLE_STEPS: readonly string[] = [
  'Bind the port once through bindLensPort; the adapter accepts undefined and lets the null port speak.',
  'Create one BridgeCache for the session and pass it to the factory; the cache is the adapter memory.',
  'Pick the policy per caller at factory time; the returned function carries that policy for its whole life.',
  'Assign the returned function to the fetch-shaped member by structure; the seam is typed, not coupled.',
  'Ping at session start and after transport surprises; between pings, statuses are the only health signal needed.',
];

// ---------------------------------------------------------------------------
// Worked examples.
// ---------------------------------------------------------------------------

/** One worked adapter scenario with the expected outcome and why. */
export interface ScoutAdapterExample {
  readonly scenario: string;
  readonly url: string;
  readonly portBound: boolean;
  readonly expectStatus: number;
  readonly expectTextEmpty: boolean;
  readonly why: string;
}

/** Worked examples for the adapter, positive and negative. */
export const scoutAdapterExamples: readonly ScoutAdapterExample[] = [
  {
    scenario: 'Plain success through a bound port',
    url: 'https://docs.example.org/guide/start',
    portBound: true,
    expectStatus: 200,
    expectTextEmpty: false,
    why: 'The pipeline serves the page and the adapter passes status and text through untouched; the caller sees one fetch-shaped answer.',
  },
  {
    scenario: 'Screened destination collapses to status 0',
    url: 'https://xn--bait.example.net/signin',
    portBound: true,
    expectStatus: ADAPTER_DENIED_STATUS,
    expectTextEmpty: true,
    why: 'A denial happens before transport, so there is no real status to report; status 0 with empty text is the honest shape of refusal.',
  },
  {
    scenario: 'Cache hit under the standard policy',
    url: 'https://docs.example.org/guide/start',
    portBound: true,
    expectStatus: 200,
    expectTextEmpty: false,
    why: 'The cached entry carries its original status; the adapter serves it identically to a port fetch, and the ledger knows the difference.',
  },
  {
    scenario: 'Fresh cache bypassed under research',
    url: 'https://docs.example.org/guide/start',
    portBound: true,
    expectStatus: 200,
    expectTextEmpty: false,
    why: 'The research policy refuses cache serves, so the same url that hit cache a moment ago crosses the port again; that is the point.',
  },
  {
    scenario: 'Address not found passes the real status',
    url: 'https://example.org/gone-page',
    portBound: true,
    expectStatus: 404,
    expectTextEmpty: true,
    why: 'Status passes through untouched; the caller can distinguish a missing page from a refusal because the adapter never flattens them.',
  },
  {
    scenario: 'Rate limit passes the real status',
    url: 'https://api.example.org/v2/things',
    portBound: true,
    expectStatus: 429,
    expectTextEmpty: true,
    why: 'The caller sees the far end pacing; the adapter adds no retry logic, because pacing belongs to the gather policy.',
  },
  {
    scenario: 'No port bound, offline honesty',
    url: 'https://example.org/anything',
    portBound: false,
    expectStatus: ADAPTER_DENIED_STATUS,
    expectTextEmpty: true,
    why: 'The null port answers through the pipeline; the adapter returns status 0, empty text, and the ledger records the reason verbatim.',
  },
  {
    scenario: 'Oversized page crosses trimmed',
    url: 'https://standards.example.org/draft/full-spec',
    portBound: true,
    expectStatus: 200,
    expectTextEmpty: false,
    why: 'The adapter hands back the trimmed text with the real status; the trim lives in the pipeline reason, not in a lost page.',
  },
  {
    scenario: 'Cleartext http page passes the screen with a flag',
    url: 'http://news.example.com/story/today',
    portBound: true,
    expectStatus: 200,
    expectTextEmpty: false,
    why: 'A flag is not a denial; the fetch proceeds and the ledger notes the cleartext transport, which is exactly as loud as it should be.',
  },
];

/** One worked ping scenario with the expected outcome and why. */
export interface BridgePingExample {
  readonly scenario: string;
  readonly portBound: boolean;
  readonly expectOk: boolean;
  readonly expectViaContains: string;
  readonly why: string;
}

/** Worked examples for the health ping. */
export const bridgePingExamples: readonly BridgePingExample[] = [
  {
    scenario: 'Ping with nothing bound',
    portBound: false,
    expectOk: false,
    expectViaContains: 'null-port',
    why: 'The cheapest honest answer: no network call, no hope, no lie; the panel shows the seam as unbound.',
  },
  {
    scenario: 'Ping through a healthy host port',
    portBound: true,
    expectOk: true,
    expectViaContains: 'status 2',
    why: 'The canary answered inside the 2xx band; the via line carries the exact status so the panel can trend it.',
  },
  {
    scenario: 'Ping through a port that throws',
    portBound: true,
    expectOk: false,
    expectViaContains: 'canary failed',
    why: 'A transport catastrophe on the canary is a health fact; the ping reports it instead of letting the session discover it later.',
  },
];

// ---------------------------------------------------------------------------
// Diagnostics.
// ---------------------------------------------------------------------------

/** Deterministic diagnostics snapshot for panels and drills. */
export function scoutAdapterDiagnostics(): {
  readonly name: string;
  readonly canary: string;
  readonly wiringNotes: number;
  readonly antiPatterns: number;
  readonly examples: number;
  readonly mappingExamples: number;
  readonly pingExamples: number;
  readonly ready: boolean;
} {
  const sample: LensFetchResult = {
    ok: true,
    status: 200,
    text: 'abcd',
    finalUrl: 'https://example.org/x',
    fetchedAt: 0,
    via: 'cache',
    reason: '',
  };
  const shape = toScoutFetchShape(sample, sample.finalUrl, 0);
  const guidance = adapterCallerGuidance({
    ok: false,
    status: 0,
    text: '',
    finalUrl: 'https://example.org/x',
    fetchedAt: 0,
    via: 'denied',
    reason: 'screen denied before anything moved',
  });
  const ready =
    shape.ok === true &&
    shape.url === sample.finalUrl &&
    shape.text.length === sample.text.length &&
    guidance.indexOf('refused') !== -1 &&
    SCOUT_ADAPTER_WIRING_NOTES.length === 6 &&
    SCOUT_ADAPTER_ANTI_PATTERNS.length === 6 &&
    ADAPTER_STATUS_VOCABULARY.length === 6 &&
    scoutAdapterExamples.length === 9 &&
    scoutAdapterMappingExamples.length === 4 &&
    bridgePingExamples.length === 3;
  return {
    name: scoutAdapterName,
    canary: BRIDGE_PING_CANARY,
    wiringNotes: SCOUT_ADAPTER_WIRING_NOTES.length,
    antiPatterns: SCOUT_ADAPTER_ANTI_PATTERNS.length,
    examples: scoutAdapterExamples.length,
    mappingExamples: scoutAdapterMappingExamples.length,
    pingExamples: bridgePingExamples.length,
    ready,
  };
}
