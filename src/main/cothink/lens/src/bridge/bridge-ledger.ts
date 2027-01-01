/**
 * The bridge keeps its own books: every serve attempt, every denial, every
 * cache hit, every port serve, every failure. The report reads the books and
 * speaks plainly, one line at a time.
 */

import type { LensFetchResult } from '../types';

// ---------------------------------------------------------------------------
// Prose constants.
// ---------------------------------------------------------------------------

/** Display name. */
export const bridgeLedgerName: string = 'Bridge Ledger';

/** Purpose, in one sentence. */
export const bridgeLedgerPurpose: string =
  'Counts what the bridge actually did — serves, denials, cache hits, failures — and turns the counts into lines a person can read.';

/** Operator note. */
export const bridgeLedgerNote: string =
  'The ledger never interprets pages and never judges URLs. It counts events and quotes the reasons other layers already decided.';

/** Why the report speaks in full lines. */
export const bridgeReportVoiceNote: string =
  'A number without a sentence invites misreading. Each report line states the count, the share, and what the share means, in that order.';

// ---------------------------------------------------------------------------
// Event shapes.
// ---------------------------------------------------------------------------

/** Kinds of ledger events, fixed and closed. */
export const BridgeLedgerEventKind = {
  ServeAttempt: 'serve-attempt',
  Denial: 'denial',
  CacheHit: 'cache-hit',
  PortServe: 'port-serve',
  Failure: 'failure',
} as const;
export type BridgeLedgerEventKindValue = (typeof BridgeLedgerEventKind)[keyof typeof BridgeLedgerEventKind];

/** One recorded bridge event. */
export interface BridgeLedgerEvent {
  readonly kind: BridgeLedgerEventKindValue;
  readonly url: string;
  readonly at: number;
  /** Status when one arrived; 0 for denials and transport deaths. */
  readonly status: number;
  /** Chars served on cache hits; bytes kept on port serves; 0 otherwise. */
  readonly amount: number;
  /** The reason the layer above decided, quoted verbatim. */
  readonly reason: string;
}

/** One deny-reason tally for the report. */
export interface DenyReasonTally {
  readonly reason: string;
  readonly count: number;
}

/** A point-in-time snapshot of the ledger, safe to store or send. */
export interface BridgeLedgerSnapshot {
  readonly serveAttempts: number;
  readonly denials: number;
  readonly cacheHits: number;
  readonly portServes: number;
  readonly failures: number;
  /** Chars handed over on cache serves. */
  readonly cacheCharsServed: number;
  /** Bytes kept after budget trims on port serves. */
  readonly portBytesServed: number;
  /** Cache hits divided by serves that could have hit cache. */
  readonly cacheHitRate: number;
  /** Port failures divided by port-bound serves and failures. */
  readonly failureRate: number;
  /** Deny reasons, heaviest first, capped for display. */
  readonly topDenyReasons: readonly DenyReasonTally[];
  readonly openedAt: number | null;
  readonly lastEventAt: number | null;
}

// ---------------------------------------------------------------------------
// Thresholds the report reads against.
// ---------------------------------------------------------------------------

/** Cache hit rate at or above which the report calls the cache productive. */
export const REPORT_HIT_RATE_GOOD: number = 0.4;

/** Failure rate at or above which the report calls the port troubled. */
export const REPORT_FAILURE_RATE_BAD: number = 0.25;

/** How many deny reasons the report names at most. */
export const REPORT_MAX_DENY_REASONS: number = 3;

/** How many events the ledger keeps in its recent ring. */
export const LEDGER_EVENT_RING: number = 200;

// ---------------------------------------------------------------------------
// The ledger.
// ---------------------------------------------------------------------------

/** The live ledger interface. Create one per bridge session. */
export interface BridgeLedger {
  /** Record that a bridge request arrived at all. */
  recordServeAttempt(url: string, now: number): void;
  /** Record a refusal by the screen or the policy gate. */
  recordDenial(url: string, reason: string, now: number): void;
  /** Record a serve from cache, with the char count handed over. */
  recordCacheHit(url: string, chars: number, now: number): void;
  /** Record a successful port serve, with bytes kept after any trim. */
  recordPortServe(url: string, status: number, bytes: number, now: number): void;
  /** Record a failed fetch, with the status or transport reason. */
  recordFailure(url: string, status: number, reason: string, now: number): void;
  /** Route one pipeline result into the right record call. */
  recordBridgeFetch(result: LensFetchResult, url: string, now: number): void;
  /** A pure snapshot of the counts right now. */
  snapshot(): BridgeLedgerSnapshot;
  /** The most recent events, newest first, up to the limit asked. */
  recentEvents(limit: number): readonly BridgeLedgerEvent[];
  /** Zero the books. Drill resets only, never production paths. */
  reset(): void;
}

/**
 * createBridgeLedger — the factory. Counts live in a closure; the snapshot
 * and the report are pure views over them. Same calls, same snapshot, every
 * time.
 */
export function createBridgeLedger(): BridgeLedger {
  let serveAttempts = 0;
  let denials = 0;
  let cacheHits = 0;
  let portServes = 0;
  let failures = 0;
  let cacheCharsServed = 0;
  let portBytesServed = 0;
  let openedAt: number | null = null;
  let lastEventAt: number | null = null;
  const denyReasons = new Map<string, number>();
  const events: BridgeLedgerEvent[] = [];

  const push = (event: BridgeLedgerEvent): void => {
    events.push(event);
    if (events.length > LEDGER_EVENT_RING) events.shift();
    lastEventAt = event.at;
  };

  return {
    recordServeAttempt(url: string, now: number): void {
      if (openedAt === null) openedAt = now;
      serveAttempts += 1;
      push({ kind: BridgeLedgerEventKind.ServeAttempt, url, at: now, status: 0, amount: 0, reason: '' });
    },
    recordDenial(url: string, reason: string, now: number): void {
      if (openedAt === null) openedAt = now;
      denials += 1;
      denyReasons.set(reason, (denyReasons.get(reason) ?? 0) + 1);
      push({ kind: BridgeLedgerEventKind.Denial, url, at: now, status: 0, amount: 0, reason });
    },
    recordCacheHit(url: string, chars: number, now: number): void {
      if (openedAt === null) openedAt = now;
      cacheHits += 1;
      cacheCharsServed += chars;
      push({ kind: BridgeLedgerEventKind.CacheHit, url, at: now, status: 0, amount: chars, reason: '' });
    },
    recordPortServe(url: string, status: number, bytes: number, now: number): void {
      if (openedAt === null) openedAt = now;
      portServes += 1;
      portBytesServed += bytes;
      push({ kind: BridgeLedgerEventKind.PortServe, url, at: now, status, amount: bytes, reason: '' });
    },
    recordFailure(url: string, status: number, reason: string, now: number): void {
      if (openedAt === null) openedAt = now;
      failures += 1;
      push({ kind: BridgeLedgerEventKind.Failure, url, at: now, status, amount: 0, reason });
    },
    recordBridgeFetch(result: LensFetchResult, url: string, now: number): void {
      this.recordServeAttempt(url, now);
      if (result.via === 'denied') {
        this.recordDenial(url, result.reason ?? 'denied without a recorded reason', now);
        return;
      }
      if (result.via === 'cache' && result.ok) {
        this.recordCacheHit(url, result.text.length, now);
        return;
      }
      if (result.ok) {
        const bytes = utf8Length(result.text);
        this.recordPortServe(url, result.status, bytes, now);
        return;
      }
      this.recordFailure(url, result.status, result.reason ?? 'failed without a recorded reason', now);
    },
    snapshot(): BridgeLedgerSnapshot {
      const cacheEligible = cacheHits + portServes + failures;
      const portBound = portServes + failures;
      return {
        serveAttempts,
        denials,
        cacheHits,
        portServes,
        failures,
        cacheCharsServed,
        portBytesServed,
        cacheHitRate: cacheEligible === 0 ? 0 : Math.round((cacheHits / cacheEligible) * 100) / 100,
        failureRate: portBound === 0 ? 0 : Math.round((failures / portBound) * 100) / 100,
        topDenyReasons: denyReasonTallies(denyReasons, REPORT_MAX_DENY_REASONS),
        openedAt,
        lastEventAt,
      };
    },
    recentEvents(limit: number): readonly BridgeLedgerEvent[] {
      const take = Math.max(0, Math.min(limit, events.length));
      return events.slice(events.length - take).reverse();
    },
    reset(): void {
      serveAttempts = 0;
      denials = 0;
      cacheHits = 0;
      portServes = 0;
      failures = 0;
      cacheCharsServed = 0;
      portBytesServed = 0;
      openedAt = null;
      lastEventAt = null;
      denyReasons.clear();
      events.length = 0;
    },
  };
}

// ---------------------------------------------------------------------------
// Pure helpers the ledger and report share.
// ---------------------------------------------------------------------------

/** UTF-8 byte length, counted without host encoders. Pure. */
function utf8Length(text: string): number {
  let bytes = 0;
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
  }
  return bytes;
}

/** Deny reasons sorted heaviest first, capped. Pure. */
function denyReasonTallies(reasons: ReadonlyMap<string, number>, cap: number): readonly DenyReasonTally[] {
  const all: DenyReasonTally[] = [];
  reasons.forEach((count, reason) => {
    all.push({ reason, count });
  });
  all.sort((a, b) => b.count - a.count || (a.reason < b.reason ? -1 : 1));
  return all.slice(0, Math.max(0, cap));
}

/** Percent for report lines: 0–100 with one decimal when fractional. */
function percentShare(part: number, whole: number): string {
  if (whole === 0) return '0%';
  const pct = Math.round((part / whole) * 1000) / 10;
  return (Number.isInteger(pct) ? String(Math.round(pct)) : pct.toFixed(1)) + '%';
}

// ---------------------------------------------------------------------------
// The report.
// ---------------------------------------------------------------------------

/**
 * bridgeReport — read the ledger and speak plainly.
 *
 * Pure: same ledger state, same lines. Empty books get one line, not a page.
 * Line order is fixed so panels can diff reports across sessions.
 */
export function bridgeReport(ledger: BridgeLedger): string[] {
  return bridgeReportFromSnapshot(ledger.snapshot());
}

/** True when the cache hit rate clears the productive line. Pure. */
export function cacheIsProductive(snapshot: BridgeLedgerSnapshot): boolean {
  return snapshot.cacheHitRate >= REPORT_HIT_RATE_GOOD;
}

/** True when the failure rate crosses the troubled line. Pure. */
export function portIsTroubled(snapshot: BridgeLedgerSnapshot): boolean {
  return snapshot.failureRate >= REPORT_FAILURE_RATE_BAD;
}

/** One operator line for one ledger event, for panels and exports. Pure. */
export function summarizeLedgerEvent(event: BridgeLedgerEvent): string {
  if (event.kind === BridgeLedgerEventKind.ServeAttempt) {
    return 'serve attempt — ' + event.url;
  }
  if (event.kind === BridgeLedgerEventKind.Denial) {
    return 'denied — ' + event.url + ' — ' + event.reason;
  }
  if (event.kind === BridgeLedgerEventKind.CacheHit) {
    return 'cache hit — ' + event.url + ' — ' + String(event.amount) + ' chars served';
  }
  if (event.kind === BridgeLedgerEventKind.PortServe) {
    return 'port serve — ' + event.url + ' — status ' + String(event.status) + ', ' + String(event.amount) + ' bytes kept';
  }
  return 'failure — ' + event.url + ' — status ' + String(event.status) + ' — ' + event.reason;
}

/** The report lines for any snapshot, including ones pulled from storage. */
export function bridgeReportFromSnapshot(snapshot: BridgeLedgerSnapshot): string[] {
  const lines: string[] = [];
  if (snapshot.serveAttempts === 0) {
    lines.push('Bridge ledger: nothing served yet. The first fetch will open the books.');
    return lines;
  }

  const served = snapshot.cacheHits + snapshot.portServes;
  lines.push(
    'Bridge served ' + String(served) + ' of ' + String(snapshot.serveAttempts) +
    ' requests: ' + String(snapshot.cacheHits) + ' from cache, ' + String(snapshot.portServes) +
    ' over the port, ' + String(snapshot.denials) + ' denied.',
  );

  if (snapshot.cacheHits > 0) {
    const share = percentShare(snapshot.cacheHits, snapshot.cacheHits + snapshot.portServes);
    lines.push(
      'Cache hits were ' + share + ' of serves at a hit rate of ' + String(snapshot.cacheHitRate) +
      (cacheIsProductive(snapshot)
        ? ' — the freshness window is pulling its weight.'
        : ' — most reads wanted fresh text anyway; that is what the numbers say, not a complaint.'),
    );
  } else {
    lines.push('No cache hits; every serve crossed the port, which is the research shape of a session.');
  }

  if (snapshot.denials > 0) {
    const top = snapshot.topDenyReasons[0];
    const head = top === undefined
      ? 'no leading reason recorded'
      : 'leading reason: "' + top.reason + '" (' + String(top.count) + ' of ' + String(snapshot.denials) + ')';
    lines.push('Denials: ' + String(snapshot.denials) + '; ' + head + '.');
  } else {
    lines.push('Denials: none. The screen and the policy gate found nothing to refuse.');
  }

  if (snapshot.portServes + snapshot.failures > 0) {
    lines.push(
      'Port fetches: ' + String(snapshot.portServes) + ' succeeded, ' + String(snapshot.failures) +
      ' failed (' + percentShare(snapshot.failures, snapshot.portServes + snapshot.failures) + ' of port work)' +
      (portIsTroubled(snapshot) ? ' — the port is having a rough stretch; check the canary before blaming the pages.' : '.'),
    );
  } else {
    lines.push('No port work this session; the cache did everything.');
  }

  lines.push(
    'Text handed over: ' + String(snapshot.portBytesServed) + ' bytes from the port after budget trims, ' +
    String(snapshot.cacheCharsServed) + ' chars from cache.',
  );

  if (snapshot.lastEventAt !== null) {
    lines.push('The books opened at ' + String(snapshot.openedAt ?? 0) + ' and last moved at ' + String(snapshot.lastEventAt) + '.');
  }
  return lines;
}

// ---------------------------------------------------------------------------
// Worked walkthrough.
// ---------------------------------------------------------------------------

/** One scripted step in the worked ledger walkthrough. */
export interface LedgerWalkthroughStep {
  readonly step: string;
  readonly call: string;
  readonly expectSnapshotChange: string;
}

/** A scripted session the drills replay to check the report's voice. */
export const ledgerWalkthrough: readonly LedgerWalkthroughStep[] = [
  {
    step: 'First read, nothing cached',
    call: 'recordBridgeFetch(port 200 result, 300 bytes)',
    expectSnapshotChange: 'serveAttempts 1, portServes 1, portBytesServed 300',
  },
  {
    step: 'Same url read again inside the window',
    call: 'recordBridgeFetch(cache 200 result, 300 chars)',
    expectSnapshotChange: 'serveAttempts 2, cacheHits 1, cacheCharsServed 300',
  },
  {
    step: 'Screen refuses a lookalike',
    call: 'recordBridgeFetch(denied result, screen reason)',
    expectSnapshotChange: 'serveAttempts 3, denials 1, topDenyReasons carries the screen line',
  },
  {
    step: 'Far end rate-limits a fetch',
    call: 'recordBridgeFetch(port 429 failure)',
    expectSnapshotChange: 'serveAttempts 4, failures 1, failureRate 0.5',
  },
  {
    step: 'Policy refuses a non-web scheme',
    call: 'recordBridgeFetch(denied result, policy reason)',
    expectSnapshotChange: 'serveAttempts 5, denials 2; the report names the leading deny reason',
  },
  {
    step: 'Oversized success, trimmed',
    call: 'recordBridgeFetch(port 200 result, 900 bytes kept of 1200)',
    expectSnapshotChange: 'portServes 2, portBytesServed 1200; trims are baked into the kept count',
  },
];

/** The report lines the scripted walkthrough is expected to produce. */
export const ledgerWalkthroughExpectedLines: readonly string[] = [
  'Bridge served 4 of 5 requests: 1 from cache, 3 over the port, 2 denied.',
  'Cache hits were 25% of serves at a hit rate of 0.25 — most reads wanted fresh text anyway; that is what the numbers say, not a complaint.',
  'Denials: 2; leading reason: quoted from the screen and policy lines (2 of 2).',
  'Port fetches: 3 succeeded, 1 failed (25% of port work).',
];

// ---------------------------------------------------------------------------
// Report tuning notes.
// ---------------------------------------------------------------------------

/** What the report deliberately does and does not say. */
export const BRIDGE_REPORT_NOTES: readonly string[] = [
  'The report never names a page dangerous; the screen already said what it said, and the ledger quotes rather than paraphrases.',
  'Cache hit rate counts only serves that could have hit cache; denials are not cache misses.',
  'Failure rate counts port work only; a cache-heavy session with one flaky fetch does not read as troubled.',
  'Trims are folded into bytes served; a line pointing at the trim lives in the pipeline result reason, not here.',
  'Reset exists for drills. Production reports describe a whole session, not the part someone wanted to forget.',
];

// ---------------------------------------------------------------------------
// Report worked examples.
// ---------------------------------------------------------------------------

/** One worked report reading with the expected line and why. */
export interface LedgerReportExample {
  readonly scenario: string;
  readonly snapshotShape: string;
  readonly expectLineContains: string;
  readonly why: string;
}

/** Worked examples for the report, one per shape a session tends to take. */
export const ledgerReportExamples: readonly LedgerReportExample[] = [
  {
    scenario: 'Empty books',
    snapshotShape: 'serveAttempts 0',
    expectLineContains: 'nothing served yet',
    why: 'An empty ledger gets one line, not a page; the report refuses to narrate a session that did not happen.',
  },
  {
    scenario: 'Cache-heavy session',
    snapshotShape: 'cacheHits 6, portServes 2, hitRate 0.75',
    expectLineContains: 'pulling its weight',
    why: 'Above the productive line the report credits the freshness window; the number and the verdict travel together.',
  },
  {
    scenario: 'Research-shaped session',
    snapshotShape: 'cacheHits 0, portServes 9',
    expectLineContains: 'the research shape',
    why: 'Zero cache hits is not a failure; the report names the shape so a healthy fresh-only session does not read as a bug.',
  },
  {
    scenario: 'Troubled port',
    snapshotShape: 'portServes 2, failures 2, failureRate 0.5',
    expectLineContains: 'rough stretch',
    why: 'Past the failure line the report points at the canary first; the seam is the more likely culprit than nine different pages.',
  },
  {
    scenario: 'Denials with a leading reason',
    snapshotShape: 'denials 3, top reason count 2',
    expectLineContains: 'leading reason',
    why: 'The report quotes the heaviest deny reason verbatim and counts it, so the fix targets the rule that actually fires.',
  },
];

// ---------------------------------------------------------------------------
// Diagnostics.
// ---------------------------------------------------------------------------

/** Deterministic diagnostics snapshot for panels and drills. */
export function bridgeLedgerDiagnostics(): {
  readonly name: string;
  readonly eventRing: number;
  readonly walkthroughSteps: number;
  readonly expectedLines: number;
  readonly reportExamples: number;
  readonly ready: boolean;
} {
  const ledger = createBridgeLedger();
  ledger.recordDenial('https://example.org/x', 'screen denied before anything moved', 1);
  ledger.recordDenial('https://example.org/x', 'screen denied before anything moved', 2);
  ledger.recordDenial('https://example.org/y', 'policy declined — scheme outside the bridge', 3);
  const snap = ledger.snapshot();
  const replay = bridgeReportFromSnapshot(ledger.snapshot());
  const eventLine = summarizeLedgerEvent({
    kind: BridgeLedgerEventKind.CacheHit,
    url: 'https://example.org/x',
    at: 1,
    status: 0,
    amount: 120,
    reason: '',
  });
  const ready =
    snap.denials === 3 &&
    snap.topDenyReasons.length === 2 &&
    snap.topDenyReasons[0] !== undefined &&
    snap.topDenyReasons[0].count === 2 &&
    replay.length > 0 &&
    eventLine.indexOf('cache hit') === 0 &&
    eventLine.indexOf('120') !== -1 &&
    ledgerWalkthrough.length === 6 &&
    ledgerWalkthroughExpectedLines.length === 4 &&
    ledgerReportExamples.length === 5;
  return {
    name: bridgeLedgerName,
    eventRing: LEDGER_EVENT_RING,
    walkthroughSteps: ledgerWalkthrough.length,
    expectedLines: ledgerWalkthroughExpectedLines.length,
    reportExamples: ledgerReportExamples.length,
    ready,
  };
}
