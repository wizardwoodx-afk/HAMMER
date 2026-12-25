/**
 * One catalog for every way a fetch can fail, one classifier over it, and a
 * retry verdict per class so the policies never improvise at failure time.
 */
import type { LensFetchRecord } from '../types';

// ---------------------------------------------------------------------------
// Prose constants.
// ---------------------------------------------------------------------------

/** The module's display name. */
export const failureTaxonomyName: string = 'Failure Taxonomy';

/** What the taxonomy is for, in one sentence. */
export const failureTaxonomyPurpose: string =
  'Name every fetch failure the same way every time, decide once whether a class is worth a retry, and give each class a reason a person can read without decoding HTTP.';

/** The usage note for hosts that classify failures. */
export const failureTaxonomyNote: string =
  'Classify at failure time, log the class with the record, and let the gather policy read the retry flag. Nothing here touches the network; it only names what happened.';

// ---------------------------------------------------------------------------
// Failure kinds: what the transport layer can report before HTTP says anything.
// ---------------------------------------------------------------------------

/** The transport-level failure kinds the port may report. */
export const FailureKind = {
  None: 'none',
  Dns: 'dns',
  Refused: 'refused',
  Timeout: 'timeout',
  Tls: 'tls',
  RedirectLoop: 'redirect-loop',
  EmptyBody: 'empty-body',
  Oversized: 'oversized',
  Encoding: 'encoding',
  Unknown: 'unknown',
} as const;
export type FailureKindValue = (typeof FailureKind)[keyof typeof FailureKind];

/** Every kind value, for validation and dashboards. */
export const FAILURE_KIND_VALUES: readonly FailureKindValue[] = [
  FailureKind.None,
  FailureKind.Dns,
  FailureKind.Refused,
  FailureKind.Timeout,
  FailureKind.Tls,
  FailureKind.RedirectLoop,
  FailureKind.EmptyBody,
  FailureKind.Oversized,
  FailureKind.Encoding,
  FailureKind.Unknown,
];

// ---------------------------------------------------------------------------
// The catalog.
// ---------------------------------------------------------------------------

/** What layer produced the failure. */
export type FailureLayer = 'transport' | 'http' | 'content';

/** One row of the catalog: a class, its layer, its retry verdict, its reason. */
export interface FailureClassRow {
  /** Stable class id, used in records and reports. */
  readonly class: string;
  /** Which layer owns the failure. */
  readonly layer: FailureLayer;
  /** Whether the gather policy should retry one more time. */
  readonly retry: boolean;
  /** Backoff before that retry, in ms; zero when retry is false. */
  readonly backoffMs: number;
  /** Why the verdict lands, in operator prose. */
  readonly reason: string;
}

/**
 * The catalog. Sixteen rows, every failure the port can report, each with a
 * verdict fixed once here instead of improvised at the call site.
 */
export const FAILURE_CLASSES: readonly FailureClassRow[] = [
  {
    class: 'dns',
    layer: 'transport',
    retry: true,
    backoffMs: 4_000,
    reason: 'The name did not resolve; resolver hiccups are common and brief, so one retry is worth it.',
  },
  {
    class: 'refused',
    layer: 'transport',
    retry: true,
    backoffMs: 8_000,
    reason: 'The host refused the connection; often a momentary restart or a rate door, so one patient retry is fair.',
  },
  {
    class: 'timeout',
    layer: 'transport',
    retry: true,
    backoffMs: 6_000,
    reason: 'The host never answered in time; one retry with a fresh slot, then the URL waits for the next session.',
  },
  {
    class: 'tls',
    layer: 'transport',
    retry: false,
    backoffMs: 0,
    reason: 'The certificate or handshake failed; a retry sees the same certificate, so repeating the attempt teaches nothing.',
  },
  {
    class: 'redirect-loop',
    layer: 'transport',
    retry: false,
    backoffMs: 0,
    reason: 'The chain circled back on itself; another attempt walks the same circle, so the loop is reported and left alone.',
  },
  {
    class: 'empty-body',
    layer: 'content',
    retry: true,
    backoffMs: 2_000,
    reason: 'The status was fine but the body held nothing; one retry catches the page that was mid-render.',
  },
  {
    class: 'oversized',
    layer: 'content',
    retry: false,
    backoffMs: 0,
    reason: 'The payload blew past the size cap; a retry would download it again, so the cap is the feature.',
  },
  {
    class: 'encoding',
    layer: 'content',
    retry: false,
    backoffMs: 0,
    reason: 'The bytes would not decode cleanly; a retry returns the same bytes, so the page is reported unreadable.',
  },
  {
    class: 'auth',
    layer: 'http',
    retry: false,
    backoffMs: 0,
    reason: 'Status 401: the page wants credentials the session does not carry; retrying without them is noise.',
  },
  {
    class: 'blocked',
    layer: 'http',
    retry: false,
    backoffMs: 0,
    reason: 'Status 403: the host said no on purpose; the polite answer is to stop asking this session.',
  },
  {
    class: 'gone',
    layer: 'http',
    retry: false,
    backoffMs: 0,
    reason: 'Status 404: nothing lives at the address; a retry will find the same absence.',
  },
  {
    class: 'retired',
    layer: 'http',
    retry: false,
    backoffMs: 0,
    reason: 'Status 410: the resource was pulled on purpose and the host says so; no retry, and the watch book may want to know.',
  },
  {
    class: 'rate-limit',
    layer: 'http',
    retry: true,
    backoffMs: 60_000,
    reason: 'Status 429: the host asked for space; one retry after a full minute, and slower pacing next time.',
  },
  {
    class: 'server',
    layer: 'http',
    retry: true,
    backoffMs: 15_000,
    reason: 'Status 5xx: the server stumbled on its side; one retry after a pause, since many 5xx clear in seconds.',
  },
  {
    class: 'served',
    layer: 'http',
    retry: false,
    backoffMs: 0,
    reason: 'The status reports success; if the caller still calls this a failure, the trouble is in content handling, not HTTP.',
  },
  {
    class: 'unknown',
    layer: 'transport',
    retry: false,
    backoffMs: 0,
    reason: 'No status and no kind to read; the failure is recorded honestly as unnamed and left for the session journal.',
  },
];

/** Row for one class id, or undefined for an unknown id. */
export function failureRow(failureClass: string): FailureClassRow | undefined {
  for (const row of FAILURE_CLASSES) {
    if (row.class === failureClass) return row;
  }
  return undefined;
}

/** Every class id, in catalog order. */
export const FAILURE_CLASS_IDS: readonly string[] = FAILURE_CLASSES.map((row) => row.class);

/** Classes worth one retry, in catalog order. */
export const RETRYABLE_CLASSES: readonly string[] = FAILURE_CLASSES.filter((row) => row.retry).map((row) => row.class);

// ---------------------------------------------------------------------------
// The status band table: HTTP status to class, when no kind was reported.
// ---------------------------------------------------------------------------

/** One status band: inclusive range mapped to a class. */
export interface StatusBand {
  readonly min: number;
  readonly max: number;
  readonly failureClass: string;
  /** Band-specific reason, sharper than the catalog row alone. */
  readonly reason: string;
}

/** The bands, ascending. Outside every band means unknown. */
export const STATUS_BANDS: readonly StatusBand[] = [
  {
    min: 100,
    max: 199,
    failureClass: 'unknown',
    reason: 'An informational status ended the fetch; nothing useful was transferred.',
  },
  {
    min: 200,
    max: 299,
    failureClass: 'served',
    reason: 'The status reports success; if this is logged as a failure, the trouble is in content handling, not HTTP.',
  },
  {
    min: 300,
    max: 399,
    failureClass: 'redirect-loop',
    reason: 'The fetch ended on a redirect; either the loop guard fired or the chain never landed on a page.',
  },
  {
    min: 401,
    max: 401,
    failureClass: 'auth',
    reason: 'Status 401: the page wants credentials the session does not carry.',
  },
  {
    min: 403,
    max: 403,
    failureClass: 'blocked',
    reason: 'Status 403: the host said no on purpose; the polite answer is to stop asking this session.',
  },
  {
    min: 404,
    max: 404,
    failureClass: 'gone',
    reason: 'Status 404: nothing lives at the address.',
  },
  {
    min: 410,
    max: 410,
    failureClass: 'retired',
    reason: 'Status 410: the resource was pulled on purpose and the host says so.',
  },
  {
    min: 429,
    max: 429,
    failureClass: 'rate-limit',
    reason: 'Status 429: the host asked for space; one retry after a full minute.',
  },
  {
    min: 500,
    max: 599,
    failureClass: 'server',
    reason: 'Status 5xx: the server stumbled on its side; one retry after a pause.',
  },
];

/** Band for one status, or undefined when the status falls outside every band. */
export function statusBand(status: number): StatusBand | undefined {
  if (!Number.isFinite(status)) return undefined;
  for (const band of STATUS_BANDS) {
    if (status >= band.min && status <= band.max) return band;
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// The classifier.
// ---------------------------------------------------------------------------

/** What classifyFailure returns. */
export interface FailureVerdict {
  /** Stable class id from the catalog. */
  readonly class: string;
  /** Whether the class earns one retry. */
  readonly retry: boolean;
  /** The reason, in operator prose. */
  readonly reason: string;
}

/**
 * Classify one failed fetch. A reported kind wins over the status; kind 'none'
 * means the classifier reads the status bands; status 0 with no kind means the
 * transport blew up without a label and the verdict is honest 'unknown'.
 */
export function classifyFailure(status: number, kind: FailureKindValue = FailureKind.None): FailureVerdict {
  if (kind !== FailureKind.None) {
    const row = kindRow(kind);
    if (row !== undefined) {
      return { class: row.class, retry: row.retry, reason: row.reason };
    }
    return {
      class: 'unknown',
      retry: false,
      reason: 'Kind "' + kind + '" is not in the catalog; recorded as unnamed and left for the session journal.',
    };
  }
  if (!Number.isFinite(status) || status <= 0) {
    const unknown = requireRow('unknown');
    return { class: unknown.class, retry: unknown.retry, reason: 'No status and no transport kind; nothing to classify, so the failure stays unnamed.' };
  }
  const band = statusBand(status);
  if (band === undefined) {
    const unknown = requireRow('unknown');
    return {
      class: unknown.class,
      retry: unknown.retry,
      reason: 'Status ' + String(status) + ' falls outside every band; recorded as unnamed.',
    };
  }
  const row = requireRow(band.failureClass);
  return { class: row.class, retry: row.retry, reason: band.reason };
}

/** Catalog row for one transport kind, or undefined for kinds without a row. */
function kindRow(kind: FailureKindValue): FailureClassRow | undefined {
  return failureRow(kind);
}

/** Catalog row lookup that treats a missing row as a build-time bug. */
function requireRow(failureClass: string): FailureClassRow {
  const row = failureRow(failureClass);
  if (row === undefined) {
    // The catalog is static; reaching this means the table was edited badly.
    return FAILURE_CLASSES[FAILURE_CLASSES.length - 1];
  }
  return row;
}

/** Backoff before the one retry a class earns, in ms; zero when no retry. */
export function retryBackoffFor(failureClass: string): number {
  const row = failureRow(failureClass);
  return row === undefined ? 0 : row.backoffMs;
}

// ---------------------------------------------------------------------------
// Tally and advice: reading a stretch of records through the catalog.
// ---------------------------------------------------------------------------

/** One class and how many records fell into it. */
export interface FailureTallyRow {
  readonly failureClass: string;
  readonly count: number;
}

/** Count failures across records by catalog class; ok records are ignored. */
export function failureTally(records: readonly LensFetchRecord[]): readonly FailureTallyRow[] {
  const counts = new Map<string, number>();
  let total = 0;
  for (const record of records) {
    if (record.ok) continue;
    const verdict = classifyFailure(record.status, FailureKind.None);
    const seen = counts.get(verdict.class);
    counts.set(verdict.class, seen === undefined ? 1 : seen + 1);
    total++;
  }
  const rows: FailureTallyRow[] = [];
  for (const row of FAILURE_CLASSES) {
    const count = counts.get(row.class);
    if (count !== undefined) rows.push({ failureClass: row.class, count });
  }
  for (const [failureClass, count] of counts) {
    if (!failureRow(failureClass)) rows.push({ failureClass, count });
  }
  if (total === 0) return [];
  return rows;
}

/** The next step a class calls for, in one line. */
export function failureAdvice(failureClass: string): string {
  const row = failureRow(failureClass);
  if (row === undefined) return 'Unknown class; read the session journal before doing anything.';
  if (row.retry) {
    return 'Retry once after ' + String(row.backoffMs) + 'ms, then leave the URL for the next session.';
  }
  switch (row.layer) {
    case 'transport':
      return 'Do not retry blindly; the transport fault will repeat. Check the address, then decide whether the host is worth another session.';
    case 'http':
      return 'The host answered with a decision, not a glitch; honor it and move the queue on.';
    case 'content':
      return 'The body is the problem; a retry would fetch the same bytes, so note the page and move on.';
    default:
      return 'No advice recorded for this layer; treat it as a plain skip.';
  }
}

/** One-line classification for a receipt: class, retry flag, and the reason. */
export function failureLine(verdict: FailureVerdict): string {
  const flag = verdict.retry ? 'retryable' : 'final';
  return verdict.class + ' (' + flag + '): ' + verdict.reason;
}

// ---------------------------------------------------------------------------
// Worked examples.
// ---------------------------------------------------------------------------

/** Positive examples: one per transport kind, each with the expected verdict. */
export const failureKindExamples = {
  cases: [
    { kind: 'dns', status: 0, expectedClass: 'dns', expectedRetry: true },
    { kind: 'refused', status: 0, expectedClass: 'refused', expectedRetry: true },
    { kind: 'timeout', status: 0, expectedClass: 'timeout', expectedRetry: true },
    { kind: 'tls', status: 0, expectedClass: 'tls', expectedRetry: false },
    { kind: 'redirect-loop', status: 0, expectedClass: 'redirect-loop', expectedRetry: false },
    { kind: 'empty-body', status: 200, expectedClass: 'empty-body', expectedRetry: true },
    { kind: 'oversized', status: 200, expectedClass: 'oversized', expectedRetry: false },
    { kind: 'encoding', status: 200, expectedClass: 'encoding', expectedRetry: false },
    { kind: 'unknown', status: 0, expectedClass: 'unknown', expectedRetry: false },
  ] as readonly { kind: FailureKindValue; status: number; expectedClass: string; expectedRetry: boolean }[],
  note: 'run classifyFailure(case.status, case.kind) on each row; the kind wins over the status, which is why empty-body and oversized can carry a 200.',
};

/** Status band examples: no kind, so the bands speak. */
export const failureStatusExamples = {
  cases: [
    { status: 401, expectedClass: 'auth', expectedRetry: false },
    { status: 403, expectedClass: 'blocked', expectedRetry: false },
    { status: 404, expectedClass: 'gone', expectedRetry: false },
    { status: 410, expectedClass: 'retired', expectedRetry: false },
    { status: 429, expectedClass: 'rate-limit', expectedRetry: true },
    { status: 503, expectedClass: 'server', expectedRetry: true },
    { status: 204, expectedClass: 'served', expectedRetry: false },
    { status: 304, expectedClass: 'redirect-loop', expectedRetry: false },
    { status: 0, expectedClass: 'unknown', expectedRetry: false },
    { status: 999, expectedClass: 'unknown', expectedRetry: false },
  ] as readonly { status: number; expectedClass: string; expectedRetry: boolean }[],
  note: 'kind is none on every row, so classifyFailure reads the band table; 999 lands outside every band and stays honestly unnamed.',
};

/** Tally example: a mixed stretch with three failures in two classes. */
export const failureTallyExample = {
  records: [
    { url: 'https://a.example.org/1', at: 1_737_679_200_000, ok: true, status: 200, bytes: 900, fromCache: false, elapsedMs: 180, via: 'port' },
    { url: 'https://b.example.org/1', at: 1_737_679_200_000 + 1_000, ok: false, status: 404, bytes: 0, fromCache: false, elapsedMs: 90, via: 'port' },
    { url: 'https://c.example.org/1', at: 1_737_679_200_000 + 2_000, ok: false, status: 503, bytes: 0, fromCache: false, elapsedMs: 4_000, via: 'port' },
    { url: 'https://d.example.org/1', at: 1_737_679_200_000 + 3_000, ok: false, status: 429, bytes: 0, fromCache: false, elapsedMs: 120, via: 'port' },
    { url: 'https://e.example.org/1', at: 1_737_679_200_000 + 4_000, ok: true, status: 200, bytes: 1_100, fromCache: false, elapsedMs: 200, via: 'port' },
  ] as readonly LensFetchRecord[],
  tally: failureTally([
    { url: 'https://a.example.org/1', at: 1_737_679_200_000, ok: true, status: 200, bytes: 900, fromCache: false, elapsedMs: 180, via: 'port' },
    { url: 'https://b.example.org/1', at: 1_737_679_200_000 + 1_000, ok: false, status: 404, bytes: 0, fromCache: false, elapsedMs: 90, via: 'port' },
    { url: 'https://c.example.org/1', at: 1_737_679_200_000 + 2_000, ok: false, status: 503, bytes: 0, fromCache: false, elapsedMs: 4_000, via: 'port' },
    { url: 'https://d.example.org/1', at: 1_737_679_200_000 + 3_000, ok: false, status: 429, bytes: 0, fromCache: false, elapsedMs: 120, via: 'port' },
    { url: 'https://e.example.org/1', at: 1_737_679_200_000 + 4_000, ok: true, status: 200, bytes: 1_100, fromCache: false, elapsedMs: 200, via: 'port' },
  ]),
  note: 'three failures across three hosts: one gone, one server, one rate-limit; the ok records never reach the tally.',
};

/** Advice example: what the engine tells the user for each verdict shape. */
export const failureAdviceExample = {
  gone: failureAdvice('gone'),
  rateLimit: failureAdvice('rate-limit'),
  tls: failureAdvice('tls'),
  encoding: failureAdvice('encoding'),
  note: 'a gone page stops the queue politely, a rate-limited page earns one slow retry, a tls fault needs a human look, and an encoding fault is a content problem, not a network one.',
};

/** Backoff example: the classes that earn a retry, with their pauses. */
export const failureBackoffExample = {
  rows: RETRYABLE_CLASSES.map((failureClass) => ({ failureClass, backoffMs: retryBackoffFor(failureClass) })),
  note: 'four classes retry: dns at 4s, timeout at 6s, refused at 8s, server at 15s, and rate-limit at a full 60s. Everything else refuses the retry on principle.',
};
