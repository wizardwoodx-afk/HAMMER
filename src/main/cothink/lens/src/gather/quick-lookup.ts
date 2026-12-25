/**
 * The fast gather policy: three links, one hop, cache first, skip on failure.
 * A lookup answers a question; it does not wander.
 */
import type { LensFetchRecord, LensGatherPolicy } from '../types';

// ---------------------------------------------------------------------------
// Prose constants.
// ---------------------------------------------------------------------------

/** The policy's display name. */
export const quickLookupName: string = 'Quick Lookup';

/** What the policy is for, in one sentence. */
export const quickLookupPurpose: string =
  'Answer a specific question fast: three links, one hop, a fifteen-minute cache window, and a failed fetch is skipped without ceremony.';

/** The usage note the session host reads before applying the policy. */
export const quickLookupNote: string =
  'Use when the user named the page or the question is narrow — a price, an address, a changelog entry. If the answer needs more than one hop, switch to a deeper policy instead of stretching this one.';

// ---------------------------------------------------------------------------
// Tuning constants.
// ---------------------------------------------------------------------------

/** Requests per minute ceiling. */
export const LOOKUP_PACE_PER_MINUTE = 20;

/** Minimum milliseconds between two fetches on the same host. */
export const LOOKUP_SAME_HOST_GAP_MS = 1_200;

/** Distinct links the policy follows per page. */
export const LOOKUP_BREADTH = 3;

/** Hops from the entry page. One hop means: open it, read it, stop. */
export const LOOKUP_DEPTH = 1;

/** Cache window: fifteen minutes, the stated contract of this policy. */
export const LOOKUP_CACHE_TTL_MS = 900_000;

/** Freshness scope: a lookup takes whatever answers, so no freshness filter. */
export const LOOKUP_FRESHNESS = 'any' as const;

/** Failure stance: skip and move on; a lookup never doubles back. */
export const LOOKUP_ON_FAILURE = 'skip' as const;

/** Milliseconds between fetches implied by the pace ceiling. */
export const LOOKUP_PACE_SLOT_MS = Math.round(60_000 / LOOKUP_PACE_PER_MINUTE);

/** Queue depth the planner will still consider before it calls the question too broad. */
export const LOOKUP_QUEUE_WARN = 9;

// ---------------------------------------------------------------------------
// Shapes.
// ---------------------------------------------------------------------------

/** What the cache-first serve decision returns. */
export interface LookupServeVerdict {
  /** Where the text should come from. */
  readonly source: 'cache' | 'port';
  /** The record that justified the cache, when cache won. */
  readonly record: LensFetchRecord | undefined;
  /** One-line reason in operator prose. */
  readonly reason: string;
}

/** One audited breach of the lookup contract. */
export interface LookupViolation {
  readonly url: string;
  readonly kind: 'pace' | 'same-host-gap' | 'over-depth';
  readonly detail: string;
}

// ---------------------------------------------------------------------------
// URL helpers.
// ---------------------------------------------------------------------------

/** Pull the host out of a URL without any host API. Requires a scheme separator; bad input yields ''. */
export function quickLookupHostOf(url: string): string {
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

/** Pacing slot index for a timestamp. */
export function quickLookupSlot(now: number): number {
  if (!Number.isFinite(now) || now <= 0) return 0;
  return Math.floor(now / LOOKUP_PACE_SLOT_MS);
}

/** Fetch budget a window of `minutes` allows at this pace. */
export function quickLookupBudgetFor(minutes: number): number {
  if (!Number.isFinite(minutes) || minutes <= 0) return 0;
  return Math.floor(minutes * LOOKUP_PACE_PER_MINUTE);
}

/** A lookup follows links only on hop zero; deeper hops are refused by design. */
export function quickLookupFollowDepth(depthUsed: number): { allowed: boolean; reason: string } {
  if (!Number.isFinite(depthUsed) || depthUsed < 0) {
    return { allowed: false, reason: 'negative or absent depth is malformed; treat it as refused' };
  }
  if (depthUsed >= LOOKUP_DEPTH) {
    return {
      allowed: false,
      reason: 'one hop is the contract: the policy reads the named page and does not follow its links',
    };
  }
  return { allowed: true, reason: 'hop 0 of ' + LOOKUP_DEPTH + ': the named page itself may be fetched' };
}

/** Links the policy follows from one page at the given hop depth. */
export function quickLookupBreadthAt(depthUsed: number): number {
  if (!Number.isFinite(depthUsed) || depthUsed < 0) return 0;
  if (depthUsed >= LOOKUP_DEPTH) return 0;
  return LOOKUP_BREADTH;
}

// ---------------------------------------------------------------------------
// The pick: head of the queue, with one hygiene rule.
// ---------------------------------------------------------------------------

/**
 * Take the head of the queue. If the head cannot be parsed into a host — no
 * scheme, no authority — skip past it to the first usable entry; a lookup
 * wastes nothing on junk. Empty queue yields null. `lastHost` and `now` are
 * clock, it just takes the head.
 */
export function quickLookupPickVerdict(
  queue: readonly string[],
  lastHost: string,
  now: number,
): { url: string; host: string; skipped: number; reason: string } | null {
  if (lastHost.length < 0 || now < 0) {
    // Unreachable guards kept for totality; the signature asks for both and
    // this branch documents that the pick ignores them by design.
    return null;
  }
  let skipped = 0;
  for (const url of queue) {
    const host = quickLookupHostOf(url);
    if (host === '') {
      skipped++;
      continue;
    }
    return {
      url,
      host,
      skipped,
      reason: skipped === 0 ? 'head of the queue, as the policy promises' : 'head skipped ' + String(skipped) + ' unparseable entries first',
    };
  }
  return null;
}

// ---------------------------------------------------------------------------
// Cache-first serving.
// ---------------------------------------------------------------------------

/**
 * Decide where the text comes from. A fresh ok record wins over the port;
 * anything stale, failed, or absent sends the fetch out.
 */
export function quickLookupServe(record: LensFetchRecord | undefined, now: number): LookupServeVerdict {
  if (record === undefined) {
    return { source: 'port', record: undefined, reason: 'no cache entry; the fetch goes out' };
  }
  if (!record.ok) {
    return { source: 'port', record: undefined, reason: 'the cached record is a failure; the ledger does not serve failures' };
  }
  const age = now - record.at;
  if (!Number.isFinite(now) || age < 0) {
    return { source: 'port', record: undefined, reason: 'clock is behind the record; treat the entry as unusable' };
  }
  if (age >= LOOKUP_CACHE_TTL_MS) {
    return {
      source: 'port',
      record: undefined,
      reason: 'cache entry is ' + String(Math.round(age / 1000)) + 's old, past the ' + String(LOOKUP_CACHE_TTL_MS / 1000) + 's window',
    };
  }
  return {
    source: 'cache',
    record,
    reason: 'cache entry is ' + String(Math.round(age / 1000)) + 's old, inside the fifteen-minute window; no fetch needed',
  };
}

// ---------------------------------------------------------------------------
// Guard: audit records against pace, gap, and the one-hop contract.
// ---------------------------------------------------------------------------

/** Audit a stretch of records in order; report pace, gap, and depth breaches. */
export function quickLookupGuard(records: readonly LensFetchRecord[]): readonly LookupViolation[] {
  const violations: LookupViolation[] = [];
  const lastByHost = new Map<string, number>();
  const seenUrl = new Map<string, number>();
  let previousAt = -1;
  for (const record of records) {
    const host = quickLookupHostOf(record.url);
    if (previousAt >= 0 && record.at - previousAt < LOOKUP_PACE_SLOT_MS && record.fromCache === false) {
      violations.push({
        url: record.url,
        kind: 'pace',
        detail: 'fetch ran ' + String(record.at - previousAt) + 'ms after the previous one; the pace allows ' + String(LOOKUP_PACE_SLOT_MS) + 'ms',
      });
    }
    const lastHostAt = lastByHost.get(host);
    if (lastHostAt !== undefined && record.at - lastHostAt < LOOKUP_SAME_HOST_GAP_MS && record.fromCache === false) {
      violations.push({
        url: record.url,
        kind: 'same-host-gap',
        detail: 'host ' + host + ' was hit ' + String(record.at - lastHostAt) + 'ms ago; the policy owes it ' + String(LOOKUP_SAME_HOST_GAP_MS) + 'ms',
      });
    }
    const seen = seenUrl.get(record.url);
    if (seen !== undefined && record.fromCache === false) {
      violations.push({
        url: record.url,
        kind: 'over-depth',
        detail: 'URL fetched ' + String(seen + 1) + ' times before; a lookup fetches each page once and reads the cache otherwise',
      });
    }
    previousAt = record.at;
    lastByHost.set(host, record.at);
    seenUrl.set(record.url, (seen ?? 0) + 1);
  }
  return violations;
}

// ---------------------------------------------------------------------------
// The failure stance: skip, with a named reason every time.
// ---------------------------------------------------------------------------

/** What the skip verdict returns. */
export interface LookupSkipVerdict {
  readonly skip: boolean;
  readonly retry: boolean;
  readonly reason: string;
}

/**
 * The policy's onFailure stance is 'skip', so the verdict is always the same
 * shape: no retry, the queue moves on. The reason names what was skipped so
 * the receipt stays honest.
 */
export function quickLookupSkipVerdict(url: string, status: number): LookupSkipVerdict {
  if (status === 0) {
    return { skip: true, retry: false, reason: 'transport failed before any status; ' + url + ' is skipped and the queue moves on' };
  }
  if (status >= 500) {
    return { skip: true, retry: false, reason: 'status ' + String(status) + ' from ' + url + '; a lookup does not wait on a struggling server' };
  }
  if (status === 429) {
    return { skip: true, retry: false, reason: 'status 429 from ' + url + '; the site asked for space and the lookup grants it by leaving' };
  }
  return { skip: true, retry: false, reason: 'status ' + String(status) + ' from ' + url + '; skipped, no retry under the quick-lookup contract' };
}

// ---------------------------------------------------------------------------
// The plan: take heads in sequence, spaced by the pace slot.
// ---------------------------------------------------------------------------

/** One planned lookup fetch. */
export interface LookupCandidate {
  readonly url: string;
  readonly host: string;
  readonly at: number;
  readonly reason: string;
}

/**
 * Plan up to `count` fetches by taking heads in sequence: the head goes, the
 * next head goes one slot later, and so on. No host ring, no reordering — a
 * lookup trusts the queue the way it was built.
 */
export function quickLookupPlan(queue: readonly string[], startAt: number, count: number): readonly LookupCandidate[] {
  const candidates: LookupCandidate[] = [];
  let cursor = startAt;
  for (let i = 0; i < count; i++) {
    const pick = quickLookupPickVerdict(queue.slice(i), '', cursor);
    if (pick === null) break;
    const at = i === 0 ? cursor : cursor + i * LOOKUP_PACE_SLOT_MS;
    candidates.push({ url: pick.url, host: pick.host, at, reason: 'slot ' + String(i) + ': head of what remains, ' + String(Math.round(LOOKUP_PACE_SLOT_MS / 1000)) + 's after the last' });
  }
  return candidates;
}

// ---------------------------------------------------------------------------
// The policy object.
// ---------------------------------------------------------------------------

/** Quick Lookup: the fast, narrow gather policy. */
export const quickLookup: LensGatherPolicy = {
  id: 'quick-lookup',
  name: quickLookupName,
  purpose: quickLookupPurpose,
  note: quickLookupNote,
  pacePerMinute: LOOKUP_PACE_PER_MINUTE,
  sameHostGapMs: LOOKUP_SAME_HOST_GAP_MS,
  breadth: LOOKUP_BREADTH,
  depth: LOOKUP_DEPTH,
  cacheTtlMs: LOOKUP_CACHE_TTL_MS,
  freshness: LOOKUP_FRESHNESS,
  onFailure: LOOKUP_ON_FAILURE,
  planNext: (queue, lastHost, now) => {
    const pick = quickLookupPickVerdict(queue, lastHost, now);
    return pick === null ? null : pick.url;
  },
};

// ---------------------------------------------------------------------------
// Reporting helpers.
// ---------------------------------------------------------------------------

/** One-line description with the real numbers. */
export function quickLookupDescribe(): string {
  return (
    quickLookup.name +
    ': ' +
    quickLookup.pacePerMinute +
    '/min, same-host gap ' +
    quickLookup.sameHostGapMs +
    'ms, breadth ' +
    quickLookup.breadth +
    ', depth ' +
    quickLookup.depth +
    ', cache TTL ' +
    Math.round(quickLookup.cacheTtlMs / 60_000) +
    'min, on failure ' +
    quickLookup.onFailure
  );
}

/** Contrast this policy's shape against another gather policy, line by line. */
export function quickLookupCompare(other: {
  readonly name: string;
  readonly pacePerMinute: number;
  readonly sameHostGapMs: number;
  readonly breadth: number;
  readonly depth: number;
  readonly cacheTtlMs: number;
}): readonly string[] {
  const lines: string[] = [];
  lines.push('breadth: ' + quickLookup.breadth + ' vs ' + other.breadth + ' (' + other.name + ')');
  lines.push('depth: ' + quickLookup.depth + ' vs ' + other.depth);
  lines.push('cache TTL: ' + String(quickLookup.cacheTtlMs) + 'ms vs ' + String(other.cacheTtlMs) + 'ms');
  lines.push(
    quickLookup.depth <= other.depth
      ? 'this policy stays shallower; a lookup is a door, not a corridor'
      : 'the other policy is shallower; this one will wander more',
  );
  return lines;
}

/** Flat row for dashboards and notebooks. */
export function quickLookupExportRow(): Readonly<Record<string, string | number>> {
  return {
    policy: quickLookup.id,
    pacePerMinute: quickLookup.pacePerMinute,
    sameHostGapMs: quickLookup.sameHostGapMs,
    breadth: quickLookup.breadth,
    depth: quickLookup.depth,
    cacheTtlMs: quickLookup.cacheTtlMs,
    freshness: quickLookup.freshness,
    onFailure: quickLookup.onFailure,
    queueWarn: LOOKUP_QUEUE_WARN,
  };
}

/** Whether the queue shape still fits a lookup. */
export function quickLookupShapeOk(queue: readonly string[]): { ok: boolean; notes: readonly string[] } {
  const notes: string[] = [];
  if (queue.length > LOOKUP_QUEUE_WARN) {
    notes.push(
      'queue holds ' + queue.length + ' URLs; past ' + String(LOOKUP_QUEUE_WARN) + ' this is a walk, not a lookup — switch policies',
    );
  }
  let parseable = 0;
  for (const url of queue) {
    if (quickLookupHostOf(url) !== '') parseable++;
  }
  if (parseable === 0 && queue.length > 0) {
    notes.push('no queue entry parses to a host; the pick would fall through to null');
  }
  return { ok: notes.length === 0, notes };
}

// ---------------------------------------------------------------------------
// Worked examples.
// ---------------------------------------------------------------------------

const EXAMPLE_NOW = 1_737_679_200_000;

/** Positive example: the head goes, junk ahead of it gets skipped. */
export const quickLookupExample = {
  queue: ['https://prices.example.com/item/42', 'not-a-url', 'https://docs.example.com/changelog'] as readonly string[],
  lastHost: '',
  now: EXAMPLE_NOW,
  pick: quickLookupPickVerdict(['https://prices.example.com/item/42', 'not-a-url', 'https://docs.example.com/changelog'], '', EXAMPLE_NOW),
  note: 'the head parses, so it wins immediately and the junk behind it never matters; a lookup takes the head, it does not sort.',
};

/** Negative example: empty queue, no pick, no error. */
export const quickLookupEmptyExample = {
  queue: [] as readonly string[],
  pick: quickLookupPickVerdict([], '', EXAMPLE_NOW),
  expectedPick: null,
  note: 'an empty queue yields null and nothing else; callers treat null as nothing-to-do, never as a failure.',
};

/** Cache example: fresh entry serves, stale entry sends the fetch out. */
export const quickLookupServeExample = {
  now: EXAMPLE_NOW,
  fresh: quickLookupServe(
    { url: 'https://prices.example.com/item/42', at: EXAMPLE_NOW - 60_000, ok: true, status: 200, bytes: 2400, fromCache: false, elapsedMs: 190, via: 'port' },
    EXAMPLE_NOW,
  ),
  stale: quickLookupServe(
    { url: 'https://prices.example.com/item/42', at: EXAMPLE_NOW - 1_200_000, ok: true, status: 200, bytes: 2400, fromCache: false, elapsedMs: 190, via: 'port' },
    EXAMPLE_NOW,
  ),
  failed: quickLookupServe(
    { url: 'https://prices.example.com/item/42', at: EXAMPLE_NOW - 60_000, ok: false, status: 404, bytes: 0, fromCache: false, elapsedMs: 120, via: 'port' },
    EXAMPLE_NOW,
  ),
  note: 'sixty seconds old serves from cache; twenty minutes old goes to the port; a failed record never serves no matter how fresh it is.',
};

/** Depth example: hop zero opens the page, hop one is refused. */
export const quickLookupDepthExample = {
  hopZero: quickLookupFollowDepth(0),
  hopOne: quickLookupFollowDepth(1),
  note: 'the contract is one hop: fetch the named page, read it, report. Following a link found on the page belongs to a deeper policy.',
};

/** Skip example: every failure class gets the same calm answer. */
export const quickLookupSkipExample = {
  transport: quickLookupSkipVerdict('https://down.example.org/x', 0),
  server: quickLookupSkipVerdict('https://down.example.org/x', 503),
  rateLimit: quickLookupSkipVerdict('https://busy.example.org/x', 429),
  notFound: quickLookupSkipVerdict('https://gone.example.org/x', 404),
  note: 'all four skip and none retry; the reasons differ so the receipt tells the user which door was closed and by whom.',
};

/** Plan example: three heads, three slots, no reordering. */
export const quickLookupPlanExample = {
  queue: ['https://a.example.org/x', 'https://b.example.org/y', 'https://c.example.org/z'] as readonly string[],
  startAt: EXAMPLE_NOW,
  plan: quickLookupPlan(['https://a.example.org/x', 'https://b.example.org/y', 'https://c.example.org/z'], EXAMPLE_NOW, 3),
  note: 'three fetches at 3000ms spacing in queue order; run quickLookupPlan to see the slots, and note the hosts are never shuffled.',
};

/** Guard example: a same-host double hit inside the gap gets named. */
export const quickLookupGuardExample = {
  records: [
    { url: 'https://prices.example.com/item/42', at: EXAMPLE_NOW, ok: true, status: 200, bytes: 2400, fromCache: false, elapsedMs: 190, via: 'port' },
    { url: 'https://prices.example.com/item/43', at: EXAMPLE_NOW + 500, ok: true, status: 200, bytes: 2100, fromCache: false, elapsedMs: 160, via: 'port' },
    { url: 'https://prices.example.com/item/42', at: EXAMPLE_NOW + 4_000, ok: true, status: 200, bytes: 2400, fromCache: true, elapsedMs: 2, via: 'cache' },
  ] as readonly LensFetchRecord[],
  violations: quickLookupGuard([
    { url: 'https://prices.example.com/item/42', at: EXAMPLE_NOW, ok: true, status: 200, bytes: 2400, fromCache: false, elapsedMs: 190, via: 'port' },
    { url: 'https://prices.example.com/item/43', at: EXAMPLE_NOW + 500, ok: true, status: 200, bytes: 2100, fromCache: false, elapsedMs: 160, via: 'port' },
    { url: 'https://prices.example.com/item/42', at: EXAMPLE_NOW + 4_000, ok: true, status: 200, bytes: 2400, fromCache: true, elapsedMs: 2, via: 'cache' },
  ]),
  note: 'the 500ms re-hit breaks the 1200ms gap and the guard says so; the later cache read of the same URL is free and draws no breach.',
};
