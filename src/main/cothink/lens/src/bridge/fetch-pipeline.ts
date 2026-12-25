/**
 * One deterministic path from a URL to text: screen first, gate on policy,
 * check the cache, fetch over the port, trim to budget, cache the success.
 * Every step leaves a reason behind.
 */

import { UrlVerdict } from '../types';
import type { LensBridgePolicy, LensFetchResult, LensPage, LensPort, UrlVerdictValue } from '../types';
import { NULL_PORT_REASON, bindLensPort, isNullLensPort, lensPortStatusSummary } from './lens-port';

// ---------------------------------------------------------------------------
// Prose constants.
// ---------------------------------------------------------------------------

/** Display name. */
export const fetchPipelineName: string = 'Bridge Fetch Pipeline';

/** Purpose, in one sentence. */
export const fetchPipelinePurpose: string =
  'Turns one bridge request into one honest result: screened, gated, cache-aware, budget-trimmed, and fully reasoned.';

/** Operator note. */
export const fetchPipelineNote: string =
  'Async lives only at the port seam. Every decision around it is a pure function of url, cache, policy, and the injected clock.';

/** Why the pipeline keeps reasons on every outcome. */
export const fetchPipelineReasonNote: string =
  'A result without a reason is a claim. The pipeline hands back reasons so the ledger, the report, and the user all quote the same words.';

// ---------------------------------------------------------------------------
// Constants.
// ---------------------------------------------------------------------------

/**
 * The pipeline's freshness window for cache serves, aligned with the standard
 * bridge policy. Policies with serveFromCache false never reach this check.
 */
export const BRIDGE_CACHE_TTL_MS: number = 10 * 60_000;

/** The pipeline steps, in the order they run. */
export const PIPELINE_STEPS: readonly string[] = [
  'screen the destination when policy.screenFirst is set; a deny short-circuits with via denied and nothing is fetched',
  'read the cache entry for the url; the policy gate sees its page metadata, never its text',
  'ask policy.serve; a refusal short-circuits with via denied',
  'when policy.serveFromCache holds and the copy is fresh within BRIDGE_CACHE_TTL_MS, serve the cached text',
  'otherwise fetch over the port; a port throw becomes a status-0 failure, never a crash',
  'apply the policy byte budget to the text, trimming at a code-point boundary',
  'cache successful pages only; failures and denials cache nothing',
];

// ---------------------------------------------------------------------------
// Cache seam.
// ---------------------------------------------------------------------------

/** One cached bridge result: page metadata plus the exact text that was kept. */
export interface BridgeCacheEntry {
  readonly page: LensPage;
  readonly text: string;
}

/** The cache the pipeline talks to. Hosts may bind any store behind this. */
export interface BridgeCache {
  /** Return the entry for one url, or undefined when absent. */
  get(url: string): BridgeCacheEntry | undefined;
  /** Store or replace one entry, keyed by the page url. */
  put(entry: BridgeCacheEntry): void;
}

/**
 * A deterministic in-memory cache: most-recently-used wins, oldest entries
 * fall out past the cap. Insertion order is the eviction clock, so the same
 * sequence of calls produces the same contents every time.
 */
export function createMemoryBridgeCache(maxEntries: number = 64): BridgeCache {
  const store = new Map<string, BridgeCacheEntry>();
  return {
    get(url: string): BridgeCacheEntry | undefined {
      const hit = store.get(url);
      if (hit !== undefined) {
        store.delete(url);
        store.set(url, hit);
      }
      return hit;
    },
    put(entry: BridgeCacheEntry): void {
      store.delete(entry.page.url);
      store.set(entry.page.url, entry);
      while (store.size > maxEntries) {
        const oldest = store.keys().next();
        if (oldest.done === true) break;
        store.delete(oldest.value);
      }
    },
  };
}

// ---------------------------------------------------------------------------
// Screening.
// ---------------------------------------------------------------------------

/** One screening outcome: a canonical verdict plus the reason it landed. */
export interface BridgeScreenOutcome {
  readonly verdict: UrlVerdictValue;
  readonly reason: string;
}

/** Query parameters that carry an open-redirect destination. */
const OPEN_REDIRECT_PARAMS: readonly string[] = ['redirect=', 'url=', 'next=', 'goto=', 'dest=', 'continue='];

/** Query parameters that carry credentials the bridge must not forward. */
const CREDENTIAL_PARAMS: readonly string[] = ['password=', 'token=', 'apikey=', 'api_key=', 'secret='];

/** Host prefixes that name private or link-local networks. */
const PRIVATE_HOST_PREFIXES: readonly string[] = ['localhost', '127.', '10.', '192.168.', '169.254.', '0.0.0.0', '[::1]'];

/** Host of a url between the scheme and the first slash, lowercased. Pure. */
export function hostOf(url: string): string {
  const schemeEnd = url.indexOf('://');
  if (schemeEnd === -1) return '';
  const rest = url.slice(schemeEnd + 3);
  const slash = rest.indexOf('/');
  const host = slash === -1 ? rest : rest.slice(0, slash);
  return host.toLowerCase();
}

/** Query string of a url, or an empty string when there is none. Pure. */
function queryOf(url: string): string {
  const queryStart = url.indexOf('?');
  if (queryStart === -1) return '';
  const hashStart = url.indexOf('#');
  const raw = hashStart === -1 ? url.slice(queryStart + 1) : url.slice(queryStart + 1, hashStart);
  return raw.toLowerCase();
}

/**
 * screenBridgeUrl — the screen-first step. Deterministic checks in a fixed
 * order: scheme, then destination traps, then private networks, then query
 * payloads. Deny short-circuits the pipeline before the cache or the port.
 */
export function screenBridgeUrl(url: string): BridgeScreenOutcome {
  const schemeEnd = url.indexOf('://');
  const scheme = schemeEnd === -1 ? '' : url.slice(0, schemeEnd).toLowerCase();
  if (scheme !== 'http' && scheme !== 'https') {
    return { verdict: UrlVerdict.Deny, reason: 'scheme "' + (scheme === '' ? 'none' : scheme) + '" is outside the bridge; the bridge fetches web pages' };
  }
  const host = hostOf(url);
  if (host.includes('@')) {
    return { verdict: UrlVerdict.Deny, reason: 'userinfo component in the host hides the real destination; a link should not smuggle an address' };
  }
  if (host.includes('xn--')) {
    return { verdict: UrlVerdict.Deny, reason: 'punycode host label — lookalike-domain shape; the bridge does not gamble on look-alikes' };
  }
  for (const prefix of PRIVATE_HOST_PREFIXES) {
    if (host.startsWith(prefix)) {
      return { verdict: UrlVerdict.Deny, reason: 'host names a private or link-local network; the bridge does not knock on inside doors' };
    }
  }
  const query = queryOf(url);
  for (const param of OPEN_REDIRECT_PARAMS) {
    if (query.includes(param) && (query.includes('http%3a') || query.includes('http://') || query.includes('https%3a') || query.includes('https://'))) {
      return { verdict: UrlVerdict.Deny, reason: 'query carries an open-redirect parameter pointing at another host; the destination is not the link' };
    }
  }
  for (const param of CREDENTIAL_PARAMS) {
    if (query.includes(param)) {
      return { verdict: UrlVerdict.Deny, reason: 'query carries what looks like a credential; links that carry secrets leak them, so the bridge refuses' };
    }
  }
  if (scheme === 'http') {
    return { verdict: UrlVerdict.Flag, reason: 'cleartext transport; the bridge will fetch it, and the ledger will say so' };
  }
  return { verdict: UrlVerdict.Allow, reason: '' };
}

// ---------------------------------------------------------------------------
// Byte budget.
// ---------------------------------------------------------------------------

/** UTF-8 byte size of one code point. Pure. */
function utf8CharBytes(code: number): number {
  if (code < 0x80) return 1;
  if (code < 0x800) return 2;
  if (code < 0x10000) return 3;
  return 4;
}

/** UTF-8 byte length of a string, counted without host encoders. Pure. */
export function utf8ByteLength(text: string): number {
  let bytes = 0;
  for (const char of text) {
    bytes += utf8CharBytes(char.codePointAt(0) ?? 0);
  }
  return bytes;
}

/** Result of applying a byte budget to a text. */
export interface BridgeTrimOutcome {
  readonly text: string;
  readonly bytes: number;
  readonly originalBytes: number;
  readonly truncated: boolean;
}

/**
 * truncateToByteBudget — cut at a code-point boundary so the result is never
 * half a character. Deterministic; the same text and budget always produce
 * the same trimmed text.
 */
export function truncateToByteBudget(text: string, maxBytes: number): BridgeTrimOutcome {
  const originalBytes = utf8ByteLength(text);
  if (originalBytes <= maxBytes) {
    return { text, bytes: originalBytes, originalBytes, truncated: false };
  }
  let bytes = 0;
  let out = '';
  for (const char of text) {
    const size = utf8CharBytes(char.codePointAt(0) ?? 0);
    if (bytes + size > maxBytes) break;
    bytes += size;
    out += char;
  }
  return { text: out, bytes, originalBytes, truncated: true };
}

// ---------------------------------------------------------------------------
// Cache freshness.
// ---------------------------------------------------------------------------

/** Age of a cached page in ms; 0 when there is no cached copy. Pure. */
export function cacheAgeMs(cached: LensPage | undefined, now: number): number {
  if (cached === undefined) return 0;
  return Math.max(0, now - cached.fetchedAt);
}

/** True when a cached copy sits inside the given freshness window. Pure. */
export function cacheIsFresh(cached: LensPage, now: number, ttlMs: number): boolean {
  return cacheAgeMs(cached, now) < ttlMs;
}

// ---------------------------------------------------------------------------
// Page building.
// ---------------------------------------------------------------------------

/** Build the LensPage metadata the cache stores for one successful fetch. */
export function buildBridgePage(url: string, finalUrl: string, status: number, text: string, now: number): LensPage {
  return {
    url,
    finalUrl,
    title: hostOf(finalUrl),
    status,
    fetchedAt: now,
    textLength: text.length,
    links: [],
    resources: [],
  };
}

// ---------------------------------------------------------------------------
// The pipeline.
// ---------------------------------------------------------------------------

/**
 * runFetch — the bridge's one path from url to text.
 *
 * Order is fixed: screen, gate, cache, port, trim, cache-put. Denials carry
 * via 'denied'; cache serves carry via 'cache'; port answers carry via
 * 'port'. Failures never populate the cache. Deterministic decisions around
 * one async port call.
 */
export async function runFetch(
  port: LensPort | undefined,
  url: string,
  policy: LensBridgePolicy,
  cache: BridgeCache,
  now: number,
): Promise<LensFetchResult> {
  if (policy.screenFirst) {
    const screen = screenBridgeUrl(url);
    if (screen.verdict === UrlVerdict.Deny) {
      return {
        ok: false,
        status: 0,
        text: '',
        finalUrl: url,
        fetchedAt: now,
        via: 'denied',
        reason: 'screen denied before anything moved — ' + screen.reason,
      };
    }
  }

  const cachedEntry = cache.get(url);
  const gate = policy.serve(url, cachedEntry === undefined ? undefined : cachedEntry.page, now);
  if (!gate.allow) {
    return {
      ok: false,
      status: 0,
      text: '',
      finalUrl: url,
      fetchedAt: now,
      via: 'denied',
      reason: 'policy declined — ' + gate.reason,
    };
  }

  if (policy.serveFromCache && cachedEntry !== undefined && cacheIsFresh(cachedEntry.page, now, BRIDGE_CACHE_TTL_MS)) {
    const served = truncateToByteBudget(cachedEntry.text, policy.maxTextBytes);
    return {
      ok: true,
      status: cachedEntry.page.status,
      text: served.text,
      finalUrl: cachedEntry.page.finalUrl,
      fetchedAt: now,
      via: 'cache',
      reason: gate.reason + (served.truncated ? '; served trimmed from ' + String(served.originalBytes) + ' to ' + String(served.bytes) + ' bytes' : ''),
    };
  }

  const bound = bindLensPort(port);
  let response: { readonly status: number; readonly text: string; readonly finalUrl: string };
  try {
    response = await bound.fetch(url);
  } catch (error) {
    return {
      ok: false,
      status: 0,
      text: '',
      finalUrl: url,
      fetchedAt: now,
      via: 'port',
      reason: 'the port threw during fetch — ' + (error instanceof Error ? error.message : 'unknown transport failure'),
    };
  }

  if (isNullLensPort(bound)) {
    return {
      ok: false,
      status: response.status,
      text: '',
      finalUrl: response.finalUrl,
      fetchedAt: now,
      via: 'port',
      reason: NULL_PORT_REASON,
    };
  }

  if (response.status === 0) {
    return {
      ok: false,
      status: 0,
      text: '',
      finalUrl: response.finalUrl,
      fetchedAt: now,
      via: 'port',
      reason: 'the port returned status 0 — no response arrived; unreachable, not empty',
    };
  }

  if (response.status < 200 || response.status >= 300) {
    return {
      ok: false,
      status: response.status,
      text: '',
      finalUrl: response.finalUrl,
      fetchedAt: now,
      via: 'port',
      reason: lensPortStatusSummary(response.status),
    };
  }

  const trimmed = truncateToByteBudget(response.text, policy.maxTextBytes);
  const finalUrl = response.finalUrl.length > 0 ? response.finalUrl : url;
  cache.put({
    page: buildBridgePage(url, finalUrl, response.status, trimmed.text, now),
    text: trimmed.text,
  });
  return {
    ok: true,
    status: response.status,
    text: trimmed.text,
    finalUrl,
    fetchedAt: now,
    via: 'port',
    reason: trimmed.truncated
      ? 'fetched over the port; trimmed from ' + String(trimmed.originalBytes) + ' to ' + String(trimmed.bytes) + ' bytes at the policy budget'
      : 'fetched over the port',
  };
}

// ---------------------------------------------------------------------------
// Worked traces.
// ---------------------------------------------------------------------------

/** One worked pipeline trace with the expected outcome and why. */
export interface PipelineTraceExample {
  readonly scenario: string;
  readonly url: string;
  readonly cacheAgeSeconds: number | null;
  readonly expectVia: 'port' | 'cache' | 'denied';
  readonly expectOk: boolean;
  readonly why: string;
}

/** Worked traces covering each branch of the pipeline. */
export const pipelineTraces: readonly PipelineTraceExample[] = [
  {
    scenario: 'Deny at the screen, nothing fetched',
    url: 'https://xn--lookalike.example.com/login',
    cacheAgeSeconds: null,
    expectVia: 'denied',
    expectOk: false,
    why: 'Punycode host shape denies before the cache or the port are touched; the cost of a poisoned link is one reason string.',
  },
  {
    scenario: 'Policy refusal short-circuits',
    url: 'file:///etc/hosts',
    cacheAgeSeconds: null,
    expectVia: 'denied',
    expectOk: false,
    why: 'Both shipped policies refuse non-web schemes at serve(); the pipeline records the refusal without touching the port.',
  },
  {
    scenario: 'Fresh cache serve under standard',
    url: 'https://docs.example.org/guide/start',
    cacheAgeSeconds: 120,
    expectVia: 'cache',
    expectOk: true,
    why: 'Two minutes old is inside the ten-minute window and the standard policy serves cache; the port is never asked.',
  },
  {
    scenario: 'Fresh cache exists but research ignores it',
    url: 'https://docs.example.org/guide/start',
    cacheAgeSeconds: 120,
    expectVia: 'port',
    expectOk: true,
    why: 'researchBridgePolicy sets serveFromCache false, so the freshness check never fires; the read crosses the port.',
  },
  {
    scenario: 'Stale cache refreshes over the port',
    url: 'https://news.example.com/story/today',
    cacheAgeSeconds: 900,
    expectVia: 'port',
    expectOk: true,
    why: 'Past the TTL the copy is a rumor; the port refreshes it and the pipeline replaces the cache entry.',
  },
  {
    scenario: 'Port answers 404',
    url: 'https://example.org/gone-page',
    cacheAgeSeconds: null,
    expectVia: 'port',
    expectOk: false,
    why: 'HTTP-level failure resolves with the real status; the cache stays empty and the ledger records the failure.',
  },
  {
    scenario: 'Port answers 429',
    url: 'https://api.example.org/v2/things',
    cacheAgeSeconds: null,
    expectVia: 'port',
    expectOk: false,
    why: 'Rate limiting is the far end pacing the bridge; the reason names it so retries go through the gather policy, not blind.',
  },
  {
    scenario: 'Null port, honest absence',
    url: 'https://example.org/anything',
    cacheAgeSeconds: null,
    expectVia: 'port',
    expectOk: false,
    why: 'With no host bound the null port answers status 0 and the pipeline reports the offline honesty reason verbatim.',
  },
  {
    scenario: 'Oversized success, trimmed at the boundary',
    url: 'https://standards.example.org/draft/full-spec',
    cacheAgeSeconds: null,
    expectVia: 'port',
    expectOk: true,
    why: 'Success trims at a code-point boundary to the policy budget; the result and the cached entry carry the trimmed text.',
  },
];

// ---------------------------------------------------------------------------
// Diagnostics.
// ---------------------------------------------------------------------------

/** Describe the path one policy takes through the pipeline, for panels. */
export function describePipelineFor(policy: LensBridgePolicy): readonly string[] {
  const cacheLine = policy.serveFromCache
    ? 'cache serves within ' + String(BRIDGE_CACHE_TTL_MS / 1000) + 's of the fetch'
    : 'cache bypassed; every read crosses the port';
  return [
    'policy ' + policy.id + ' — screen first: ' + (policy.screenFirst ? 'yes' : 'no') + ', budget ' + String(policy.maxTextBytes) + ' bytes',
    cacheLine,
    'denials quote their rule; successes quote their source',
  ];
}

/** Deterministic diagnostics snapshot for panels and drills. */
export function fetchPipelineDiagnostics(): {
  readonly name: string;
  readonly steps: number;
  readonly cacheTtlMs: number;
  readonly screenChecks: number;
  readonly traces: number;
  readonly ready: boolean;
} {
  const cache = createMemoryBridgeCache(8);
  cache.put({
    page: {
      url: 'https://example.org/x',
      finalUrl: 'https://example.org/x',
      title: 'example.org',
      status: 200,
      fetchedAt: 0,
      textLength: 4,
      links: [],
      resources: [],
    },
    text: 'test',
  });
  const roundTrip = cache.get('https://example.org/x');
  const ready =
    PIPELINE_STEPS.length === 7 &&
    roundTrip !== undefined &&
    roundTrip.text === 'test' &&
    utf8ByteLength('é') === 2 &&
    utf8ByteLength('𝄞') === 4 &&
    pipelineTraces.length === 9;
  return {
    name: fetchPipelineName,
    steps: PIPELINE_STEPS.length,
    cacheTtlMs: BRIDGE_CACHE_TTL_MS,
    screenChecks: OPEN_REDIRECT_PARAMS.length + CREDENTIAL_PARAMS.length + PRIVATE_HOST_PREFIXES.length,
    traces: pipelineTraces.length,
    ready,
  };
}
