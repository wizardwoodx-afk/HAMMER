/**
 * The one door to the network. The engine never opens a socket; a host either
 * binds a real port or gets the null port, which reports its emptiness on
 * every fetch instead of faking a page.
 */

import type { LensFetchResult, LensPort } from '../types';

// ---------------------------------------------------------------------------
// Re-export note.
// ---------------------------------------------------------------------------

/**
 * LensPort is the canonical contract from `engine/lens/types.ts`. This family
 * re-exports the type so bridge callers keep one import path and never reach
 * past the bridge seam into the rest of lens.
 */
export type { LensPort };

// ---------------------------------------------------------------------------
// Prose constants.
// ---------------------------------------------------------------------------

/** Display name. */
export const lensPortName: string = 'Lens Port';

/** What this seam is for, in one sentence. */
export const lensPortPurpose: string =
  'Carries fetch requests from the engine to the host, and carries honest absence back when no host is bound.';

/** Operator note. */
export const lensPortNote: string =
  'The engine plans, paces, screens, and records. The port only moves bytes. Bound or not, it never pretends.';

/** The offline-honesty rule this module exists to enforce. */
export const lensPortOfflineHonesty: string =
  'A missing port is a fact, not an error to hide. The null port answers status 0 with the same reason every time.';

/** Why the type is re-exported here. */
export const lensPortReexportNote: string =
  'Bridge consumers import LensPort from this family, keeping the seam one import wide and the contract one definition deep.';

// ---------------------------------------------------------------------------
// Constants.
// ---------------------------------------------------------------------------

/** Status the null port always answers with: no response arrived. */
export const NULL_PORT_STATUS: number = 0;

/** Text the null port always answers with: nothing was downloaded. */
export const NULL_PORT_TEXT: string = '';

/** The reason string every null-port refusal carries. */
export const NULL_PORT_REASON: string = 'no host port bound — offline honesty';

/** Structural marker value carried by every NullLensPort instance. */
export const NULL_PORT_KIND: 'null' = 'null';

/** Marker value for a host-bound port, used in health reports. */
export const BOUND_PORT_KIND: 'host' = 'host';

/** What the null port does, line by line, so nobody has to reverse-engineer it. */
export const NULL_PORT_BEHAVIOR: readonly string[] = [
  'Every fetch resolves immediately with status 0, empty text, and the input url as finalUrl.',
  'Every fetch wrapper carries ok:false and the offline honesty reason, verbatim.',
  'It never waits, never retries, never opens a socket, and never answers with a fabricated page.',
  'It exposes no size probe, because reporting zero bytes would imply a question was asked of a host that does not exist.',
  'It is safe to hand to any pipeline: the pipeline records denials of transport exactly like denials of policy, each with its own reason.',
  'Its answers are stable across calls, sessions, and machines; offline is offline everywhere.',
];

// ---------------------------------------------------------------------------
// The null port.
// ---------------------------------------------------------------------------

/** Structural marker so `isNullLensPort` can recognize a null port cheaply. */
export interface NullPortMarker {
  readonly nullPortKind: 'null';
}

/**
 * NullLensPort — the fail-honest stand-in when no host port is bound.
 *
 * Every fetch returns status 0 with empty text and the same reason. It never
 * invents a page, never stalls, and never asks the host for anything, because
 * there is no host behind it.
 */
export class NullLensPort implements LensPort, NullPortMarker {
  /** Structural marker; stable across instances. */
  readonly nullPortKind: 'null' = NULL_PORT_KIND;

  /** The port contract's fetch, answered honestly with nothing. */
  async fetch(url: string): Promise<{ readonly status: number; readonly text: string; readonly finalUrl: string }> {
    return { status: NULL_PORT_STATUS, text: NULL_PORT_TEXT, finalUrl: url };
  }

  /** The full fail-honest wrapper the bridge pipeline produces for a null port. */
  fetchResult(url: string, now: number): LensFetchResult {
    return {
      ok: false,
      status: NULL_PORT_STATUS,
      text: NULL_PORT_TEXT,
      finalUrl: url,
      fetchedAt: now,
      via: 'denied',
      reason: NULL_PORT_REASON,
    };
  }

  /** One-line self-description, for logs and health panels. */
  describe(): string {
    return 'NullLensPort — every fetch answers status 0 with the offline honesty reason; nothing is downloaded, nothing is faked.';
  }
}

// ---------------------------------------------------------------------------
// Binding and recognition.
// ---------------------------------------------------------------------------

/** True when the port is absent or is a null port. Deterministic. */
export function isNullLensPort(port: LensPort | undefined): boolean {
  if (port === undefined) return true;
  return 'nullPortKind' in port && (port as NullLensPort).nullPortKind === NULL_PORT_KIND;
}

/**
 * bindLensPort — accept what the host handed over, or fall back to the null
 * port. Fail-honest: the engine downstream can always call fetch, and the
 * answer always tells the truth about whether a host exists.
 */
export function bindLensPort(port: LensPort | undefined): LensPort {
  return port === undefined ? new NullLensPort() : port;
}

/** Free-function form of the null port's fail-honest fetch wrapper. */
export function nullPortFetchResult(url: string, now: number): LensFetchResult {
  const port = new NullLensPort();
  return port.fetchResult(url, now);
}

/**
 * portFromFactory — bind through a factory, or fall back to the null port.
 *
 * Hosts that construct ports lazily hand over a factory instead of an
 * instance. If the factory is missing or throws, the answer is the null
 * port, and the failure stays a fact instead of becoming a crash.
 */
export function portFromFactory(factory: (() => LensPort | undefined) | undefined): LensPort {
  if (factory === undefined) return new NullLensPort();
  try {
    const port = factory();
    return port === undefined ? new NullLensPort() : port;
  } catch {
    return new NullLensPort();
  }
}

// ---------------------------------------------------------------------------
// Status bands.
// ---------------------------------------------------------------------------

/** Status bands the pipeline and reports agree on. */
export const LensPortStatusBand = {
  Empty: 'empty',
  Served: 'served',
  Redirect: 'redirect',
  Refused: 'refused',
  ServerError: 'server-error',
  Other: 'other',
} as const;
export type LensPortStatusBandValue = (typeof LensPortStatusBand)[keyof typeof LensPortStatusBand];

/** Which band one status falls into. Deterministic and total. */
export function lensPortStatusBand(status: number): LensPortStatusBandValue {
  if (status === NULL_PORT_STATUS) return LensPortStatusBand.Empty;
  if (status >= 200 && status < 300) return LensPortStatusBand.Served;
  if (status >= 300 && status < 400) return LensPortStatusBand.Redirect;
  if (status >= 400 && status < 500) return LensPortStatusBand.Refused;
  if (status >= 500 && status < 600) return LensPortStatusBand.ServerError;
  return LensPortStatusBand.Other;
}

// ---------------------------------------------------------------------------
// Status vocabulary.
// ---------------------------------------------------------------------------

/**
 * One operator line per status band. Deterministic and pure; used by the
 * fetch pipeline and by reports so every status reads the same way.
 */
export function lensPortStatusSummary(status: number): string {
  if (status === NULL_PORT_STATUS) {
    return 'status 0 — transport answered nothing; treat as unreachable, never as an empty page';
  }
  if (status >= 200 && status < 300) {
    return 'status ' + String(status) + ' — served';
  }
  if (status >= 300 && status < 400) {
    return 'status ' + String(status) + ' — a redirect the port did not resolve';
  }
  if (status === 401 || status === 403) {
    return 'status ' + String(status) + ' — the page wants credentials the bridge does not hold';
  }
  if (status === 404) {
    return 'status 404 — nothing lives at this address';
  }
  if (status === 429) {
    return 'status 429 — the far end is rate-limiting; back off, do not retry blind';
  }
  if (status >= 400 && status < 500) {
    return 'status ' + String(status) + ' — the request was refused';
  }
  if (status >= 500 && status < 600) {
    return 'status ' + String(status) + ' — the far end stumbled';
  }
  return 'status ' + String(status) + ' — outside the usual bands';
}

// ---------------------------------------------------------------------------
// Health report.
// ---------------------------------------------------------------------------

/** What a structural health check can say about a port without any network. */
export interface LensPortHealthReport {
  /** False only when the port is undefined or a null port. */
  readonly bound: boolean;
  /** Which kind answered the structural check. */
  readonly kind: 'null' | 'host';
  /** Whether the port exposes the optional byte-count probe. */
  readonly hasSizeProbe: boolean;
  /** One-line verdict for the panel. */
  readonly via: string;
  /** Longer note, in operator prose. */
  readonly note: string;
}

/**
 * Structural port health: no network, no clocks, no I/O. It reports what the
 * object itself admits to. Deterministic.
 */
export function lensPortHealth(port: LensPort | undefined): LensPortHealthReport {
  if (isNullLensPort(port)) {
    return {
      bound: false,
      kind: 'null',
      hasSizeProbe: false,
      via: 'null-port',
      note: 'No host port is bound. Fetches will answer status 0 with the offline honesty reason until a host binds one.',
    };
  }
  const candidate = port as LensPort;
  const hasSize = typeof candidate.size === 'function';
  return {
    bound: true,
    kind: 'host',
    hasSizeProbe: hasSize,
    via: 'host-port',
    note: hasSize
      ? 'A host port is bound and exposes the byte-count probe.'
      : 'A host port is bound; the optional byte-count probe is absent, so size questions stay unanswered.',
  };
}

// ---------------------------------------------------------------------------
// Binding records.
// ---------------------------------------------------------------------------

/** What a host records when it binds a port, for the session journal. */
export interface LensPortBindingRecord {
  readonly kind: 'null' | 'host';
  readonly hasSizeProbe: boolean;
  readonly boundAt: number;
  /** The host's own one-line name for the transport it bound. */
  readonly transport: string;
}

/** Build a binding record from the structural facts of a port. Pure. */
export function describeBinding(port: LensPort | undefined, boundAt: number, transport: string): LensPortBindingRecord {
  const health = lensPortHealth(port);
  return {
    kind: health.kind,
    hasSizeProbe: health.hasSizeProbe,
    boundAt,
    transport: health.kind === 'null' ? 'none — null port stands in' : transport,
  };
}

// ---------------------------------------------------------------------------
// Port contract, in prose.
// ---------------------------------------------------------------------------

/** What any host implementation of LensPort must honor. */
export const LENS_PORT_CONTRACT: readonly string[] = [
  'fetch(url) resolves with a real HTTP status, or 0 when nothing arrived at all; never with a fabricated 200.',
  'text is the readable text of the page, not raw markup; the engine screens and trims, it does not scrape.',
  'finalUrl is where the request actually landed after redirects, or the input url when nothing moved.',
  'size(url) is optional; when present it reports downloaded bytes without re-downloading the body.',
  'HTTP-level failures (404, 429, 500) resolve, not throw; throwing is reserved for transport catastrophe, and the pipeline catches it anyway.',
  'The port holds no cache. The engine owns caching and freshness; a caching port would hide staleness from the ledger.',
  'The port carries no credentials and no cookies the user did not bind on purpose; the bridge serves what was asked, nothing more.',
  'Every call through the port is journalable; the port stays quiet, the ledger does the talking.',
];

// ---------------------------------------------------------------------------
// Worked examples.
// ---------------------------------------------------------------------------

/** One worked port scenario, positive or negative, with the reason it lands. */
export interface LensPortExample {
  readonly scenario: string;
  readonly url: string;
  readonly portBound: boolean;
  readonly expectStatus: number;
  readonly expectOk: boolean;
  readonly expectReason: string;
  readonly why: string;
}

/** Worked examples used by the console, drills, and reviewers. */
export const lensPortExamples: readonly LensPortExample[] = [
  {
    scenario: 'Host port bound, page serves',
    url: 'https://docs.example.org/guide/start',
    portBound: true,
    expectStatus: 200,
    expectOk: true,
    expectReason: '',
    why: 'A bound port resolves with the real status and the real final URL; the pipeline records it as served over the port.',
  },
  {
    scenario: 'No port bound at all',
    url: 'https://docs.example.org/guide/start',
    portBound: false,
    expectStatus: NULL_PORT_STATUS,
    expectOk: false,
    expectReason: NULL_PORT_REASON,
    why: 'bindLensPort(undefined) hands back NullLensPort; the fetch result says status 0 and names the absence instead of faking text.',
  },
  {
    scenario: 'Null port asked directly',
    url: 'https://example.org/anything',
    portBound: false,
    expectStatus: NULL_PORT_STATUS,
    expectOk: false,
    expectReason: NULL_PORT_REASON,
    why: 'The null port answers the same way for every URL; the answer is a property of the seam, not of the destination.',
  },
  {
    scenario: 'Address not found',
    url: 'https://example.org/gone-page',
    portBound: true,
    expectStatus: 404,
    expectOk: false,
    expectReason: 'status 404 — nothing lives at this address',
    why: 'The port resolves HTTP-level failure honestly; the pipeline turns it into a failed result and caches nothing.',
  },
  {
    scenario: 'Rate limited',
    url: 'https://api.example.org/v2/things',
    portBound: true,
    expectStatus: 429,
    expectOk: false,
    expectReason: 'status 429 — the far end is rate-limiting; back off, do not retry blind',
    why: 'A 429 is the far end speaking; the bridge reports it and leaves pacing to the gather policy, not to blind retries.',
  },
  {
    scenario: 'Redirect left unresolved',
    url: 'https://example.org/old-link',
    portBound: true,
    expectStatus: 302,
    expectOk: false,
    expectReason: 'status 302 — a redirect the port did not resolve',
    why: 'The port contract says finalUrl carries the landing page; a bare 3xx without one is a port bug worth naming.',
  },
  {
    scenario: 'Port threw mid-flight',
    url: 'https://flaky.example.net/heavy-page',
    portBound: true,
    expectStatus: NULL_PORT_STATUS,
    expectOk: false,
    expectReason: 'the port threw during fetch — transport catastrophe, reported as unreachable',
    why: 'The pipeline catches port throws so one flaky socket never escalates into a crash; it becomes a status-0 fact.',
  },
  {
    scenario: 'Health check on an unbound seam',
    url: '',
    portBound: false,
    expectStatus: NULL_PORT_STATUS,
    expectOk: false,
    expectReason: 'null-port',
    why: 'lensPortHealth reports bound:false with the null kind before any fetch happens; panels show absence without a probe request.',
  },
  {
    scenario: 'Server error on the far end',
    url: 'https://heavy.example.org/dump',
    portBound: true,
    expectStatus: 503,
    expectOk: false,
    expectReason: 'status 503 — the far end stumbled',
    why: 'A 503 is the far end asking for patience; the reason line says which side stumbled so retries are a decision, not a reflex.',
  },
  {
    scenario: 'Factory returns nothing',
    url: 'https://example.org/anything',
    portBound: false,
    expectStatus: NULL_PORT_STATUS,
    expectOk: false,
    expectReason: NULL_PORT_REASON,
    why: 'portFromFactory treats a factory that yields nothing the same as no factory at all; the null port speaks, and the reason is identical.',
  },
  {
    scenario: 'Success with an oversized body',
    url: 'https://standards.example.org/draft/full-spec',
    portBound: true,
    expectStatus: 200,
    expectOk: true,
    expectReason: '',
    why: 'The port delivers the whole text; trimming to the policy budget happens in the pipeline, so the port stays a pure transport.',
  },
];

// ---------------------------------------------------------------------------
// Contract worked examples.
// ---------------------------------------------------------------------------

/** One worked contract scenario a host port must satisfy or must not attempt. */
export interface LensPortContractExample {
  readonly scenario: string;
  readonly expectation: string;
  readonly compliant: boolean;
  readonly why: string;
}

/** Worked contract examples, compliant and non-compliant, for reviewers. */
export const lensPortContractExamples: readonly LensPortContractExample[] = [
  {
    scenario: 'Port resolves a 404 instead of throwing',
    expectation: 'fetch resolves with status 404 and empty text',
    compliant: true,
    why: 'HTTP-level facts are statuses; the pipeline builds reasons from them and the ledger counts them as failures, not crashes.',
  },
  {
    scenario: 'Port returns raw markup as text',
    expectation: 'text must be readable text, not HTML',
    compliant: false,
    why: 'The reader and grader families assume extracted prose; raw markup poisons every layer downstream of the bridge.',
  },
  {
    scenario: 'Port caches responses behind fetch',
    expectation: 'the port holds no cache',
    compliant: false,
    why: 'Freshness decisions belong to the engine; a hidden cache turns the ledger cache-hit counts into fiction.',
  },
  {
    scenario: 'Port reports finalUrl after a redirect chain',
    expectation: 'finalUrl is the landing page',
    compliant: true,
    why: 'The cache and the watch family key off where the request landed; a stale input URL would corrupt both.',
  },
  {
    scenario: 'Port injects a session cookie the user never bound',
    expectation: 'no credentials beyond what the user bound on purpose',
    compliant: false,
    why: 'The bridge serves what was asked and nothing more; surprise credentials turn an anonymous read into an identified one.',
  },
  {
    scenario: 'Port resolves slowly but truthfully',
    expectation: 'latency is the host problem; correctness is the contract',
    compliant: true,
    why: 'Pacing and timeouts live in the gather policy and the host; the port only has to be honest about what came back.',
  },
];

// ---------------------------------------------------------------------------
// Health reading guide.
// ---------------------------------------------------------------------------

/** How a person reads a LensPortHealthReport, line by line. */
export const LENS_PORT_HEALTH_GUIDE: readonly string[] = [
  'bound:false is not an error state; it is the offline fact, and the panel should show it the way it shows a closed door.',
  'kind:null with bound:false confirms the null port is standing in; fetches will answer status 0 until a host binds.',
  'hasSizeProbe:false only means byte-count questions go unanswered; fetches still work normally.',
  'The report is structural: it never touches the network, so it is safe to call on every panel refresh.',
  'For liveness, pair the structural report with bridgePing from the scout adapter, which makes exactly one canary request.',
];

// ---------------------------------------------------------------------------
// Adoption runbook.
// ---------------------------------------------------------------------------

/** Steps a host follows to bind a real port and stay honest. */
export const LENS_PORT_ADOPTION_STEPS: readonly string[] = [
  'Implement fetch(url) against the contract: real statuses, readable text, resolved finalUrl.',
  'Decide on size(url). If you cannot answer byte counts without re-downloading, leave the member off; absence is honest.',
  'Bind once at startup through bindLensPort; pass undefined when offline so the null port speaks for you.',
  'Never cache inside the port; freshness belongs to the engine and its ledger.',
  'Never inject credentials into port fetches; pages that need login are pages the bridge declines with a reason.',
  'Resolve redirects inside fetch and report where you landed; the pipeline distrusts bare 3xx responses.',
  'Throw only for transport catastrophe. Everything else is a status, and statuses are facts.',
];

// ---------------------------------------------------------------------------
// Diagnostics.
// ---------------------------------------------------------------------------

/** Deterministic diagnostics snapshot for panels and drills. */
export function lensPortDiagnostics(): {
  readonly name: string;
  readonly nullReason: string;
  readonly nullStatus: number;
  readonly contractLines: number;
  readonly contractExamples: number;
  readonly runbookSteps: number;
  readonly examples: number;
  readonly ready: boolean;
} {
  const nullPort = new NullLensPort();
  const ready =
    nullPort.nullPortKind === NULL_PORT_KIND &&
    NULL_PORT_STATUS === 0 &&
    NULL_PORT_TEXT.length === 0 &&
    lensPortStatusBand(0) === LensPortStatusBand.Empty &&
    lensPortStatusBand(204) === LensPortStatusBand.Served &&
    lensPortStatusBand(302) === LensPortStatusBand.Redirect &&
    lensPortStatusBand(429) === LensPortStatusBand.Refused &&
    lensPortStatusBand(503) === LensPortStatusBand.ServerError &&
    LENS_PORT_CONTRACT.length > 0 &&
    lensPortExamples.every((example) => example.why.length > 0) &&
    lensPortContractExamples.every((example) => example.why.length > 0);
  return {
    name: lensPortName,
    nullReason: NULL_PORT_REASON,
    nullStatus: NULL_PORT_STATUS,
    contractLines: LENS_PORT_CONTRACT.length,
    contractExamples: lensPortContractExamples.length,
    runbookSteps: LENS_PORT_ADOPTION_STEPS.length,
    examples: lensPortExamples.length,
    ready,
  };
}
