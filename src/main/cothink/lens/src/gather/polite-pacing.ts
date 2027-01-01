/**
 * The default gather policy: steady request pace, a hard gap between hits on
 * the same host, and a ring that walks hosts in turn so no site gets hounded.
 */
import type { LensFetchRecord, LensGatherPolicy } from '../types';

// ---------------------------------------------------------------------------
// Prose constants.
// ---------------------------------------------------------------------------

/** The policy's display name. */
export const politePacingName: string = 'Polite Pacing';

/** What the policy is for, in one sentence. */
export const politePacingPurpose: string =
  'Collect pages at a fixed twelve-per-minute pace, keep at least 2.5 seconds between hits on one host, and walk hosts in a ring so every site gets the same courtesy.';

/** The usage note the session host reads before applying the policy. */
export const politePacingNote: string =
  'The default gather stance. Use it whenever nothing argues for a special shape; it trades a little speed for never being the reason a site slows down.';

// ---------------------------------------------------------------------------
// Tuning constants. Everything derived, nothing magic mid-function.
// ---------------------------------------------------------------------------

/** Requests per minute ceiling. */
export const POLITE_PACE_PER_MINUTE = 12;

/** Minimum milliseconds between two fetches on the same host. */
export const POLITE_SAME_HOST_GAP_MS = 2_500;

/** Distinct links the policy follows per page. */
export const POLITE_BREADTH = 6;

/** Hops from the entry page the policy is willing to take. */
export const POLITE_DEPTH = 2;

/** Cache window: a page fetched inside ten minutes is served from the ledger. */
export const POLITE_CACHE_TTL_MS = 600_000;

/** Freshness scope: the default ring prefers pages touched inside a week. */
export const POLITE_FRESHNESS = 'week' as const;

/** Failure stance: one bad fetch never escalates; the ring just moves on. */
export const POLITE_ON_FAILURE = 'skip' as const;

/** Milliseconds between fetches implied by the pace ceiling. */
export const POLITE_PACE_SLOT_MS = Math.round(60_000 / POLITE_PACE_PER_MINUTE);

/** Guard rail: a host ring larger than this is probably a mistake, not research. */
export const POLITE_RING_WARN_SIZE = 24;

/** Guard rail: a queue deeper than this gets trimmed to the head before planning. */
export const POLITE_QUEUE_TRIM = 96;

// ---------------------------------------------------------------------------
// Shapes the planner hands back.
// ---------------------------------------------------------------------------

/** One planned fetch: the URL, its host, the time it may run, and why. */
export interface PaceCandidate {
  readonly url: string;
  readonly host: string;
  /** Earliest millisecond this fetch may start. */
  readonly at: number;
  /** Gap the planner applied before this fetch, in ms. */
  readonly gapMs: number;
  /** Short reason the planner picked this URL now. */
  readonly reason: string;
}

/** A batch of planned fetches, in the order they should run. */
export interface PacePlan {
  readonly candidates: readonly PaceCandidate[];
  /** Hosts the plan touches, in first-planned order. */
  readonly hostOrder: readonly string[];
  /** True when every remaining URL sits on one host and the caller must wait out gaps. */
  readonly sameHostLocked: boolean;
}

/** One host in the ring: its first-seen position and how many URLs it holds. */
export interface RingEntry {
  readonly host: string;
  readonly firstSeen: number;
  readonly queued: number;
}

/** What the guard found when it audited a stretch of fetch records. */
export interface PaceViolation {
  readonly url: string;
  readonly kind: 'pace' | 'same-host-gap';
  readonly detail: string;
}

// ---------------------------------------------------------------------------
// URL helpers. Small, boring, deterministic — the whole point.
// ---------------------------------------------------------------------------

/** Pull the host out of a URL without any host API. Requires a scheme separator; bad input yields ''. */
export function politePacingHostOf(url: string): string {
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

/** Milliseconds between fetches implied by the pace ceiling. */
export function politePacingSlotMs(): number {
  return POLITE_PACE_SLOT_MS;
}

/** Pacing slot index for a timestamp; the ring advances one notch per slot. */
export function politePacingSlot(now: number): number {
  if (!Number.isFinite(now) || now <= 0) return 0;
  return Math.floor(now / POLITE_PACE_SLOT_MS);
}

/** True when `elapsedMs` since the last fetch on a host clears the same-host gap. */
export function politePacingGapOk(elapsedMs: number): boolean {
  if (elapsedMs < 0) return false;
  return elapsedMs >= POLITE_SAME_HOST_GAP_MS;
}

/** Fetch budget a window of `minutes` allows at this pace. */
export function politePacingBudgetFor(minutes: number): number {
  if (!Number.isFinite(minutes) || minutes <= 0) return 0;
  return Math.floor(minutes * POLITE_PACE_PER_MINUTE);
}

/** Links the policy will follow from one page at the given hop depth. */
export function politePacingBreadthAt(depthUsed: number): number {
  if (!Number.isFinite(depthUsed) || depthUsed < 0) return 0;
  if (depthUsed >= POLITE_DEPTH) return 0;
  // The entry page gets the full breadth; deeper hops get one fewer link each,
  // so the frontier shrinks instead of exploding.
  return Math.max(0, POLITE_BREADTH - depthUsed);
}

/** Hard cap on total candidates across the whole walk. */
export function politePacingFrontierCap(): number {
  return POLITE_BREADTH * (POLITE_DEPTH + 1);
}

// ---------------------------------------------------------------------------
// The host ring.
// ---------------------------------------------------------------------------

/** Hosts in the queue in first-seen order, with counts. */
export function politePacingRing(queue: readonly string[]): readonly RingEntry[] {
  const order: string[] = [];
  const counts = new Map<string, number>();
  for (const url of queue) {
    const host = politePacingHostOf(url);
    if (host === '') continue;
    const seen = counts.get(host);
    if (seen === undefined) {
      order.push(host);
      counts.set(host, 1);
    } else {
      counts.set(host, seen + 1);
    }
  }
  const entries: RingEntry[] = [];
  for (let i = 0; i < order.length; i++) {
    const host = order[i];
    entries.push({ host, firstSeen: i, queued: counts.get(host) ?? 0 });
  }
  return entries;
}

/** Rotate the ring forward by `notches`, wrapping deterministically. */
export function politePacingRotate(entries: readonly RingEntry[], notches: number): readonly RingEntry[] {
  if (entries.length === 0) return [];
  const n = entries.length;
  const shift = ((notches % n) + n) % n;
  return entries.slice(shift).concat(entries.slice(0, shift));
}

/**
 * Pick the next URL: walk the rotated ring, take the first host that differs
 * from `lastHost`, and return that host's oldest queued URL. When the queue
 * only holds one host, return its head and let the caller wait out the gap.
 */
export function politePacingPickVerdict(queue: readonly string[], lastHost: string, now: number): PaceCandidate | null {
  if (queue.length === 0) return null;
  const trimmed = queue.slice(0, POLITE_QUEUE_TRIM);
  const ring = politePacingRotate(politePacingRing(trimmed), politePacingSlot(now));
  const last = lastHost.trim().toLowerCase();
  for (const entry of ring) {
    if (entry.host === last) continue;
    for (const url of trimmed) {
      if (politePacingHostOf(url) === entry.host) {
        return {
          url,
          host: entry.host,
          at: now,
          gapMs: 0,
          reason: 'ring turn: host ' + entry.host + ' is next and differs from the last host fetched',
        };
      }
    }
  }
  // Every remaining URL shares the last host (or the ring holds no hosts).
  const head = trimmed[0];
  const headHost = politePacingHostOf(head);
  return {
    url: head,
    host: headHost,
    at: now + POLITE_SAME_HOST_GAP_MS,
    gapMs: POLITE_SAME_HOST_GAP_MS,
    reason:
      headHost === last
        ? 'single-host queue: head only, and the caller owes a ' + POLITE_SAME_HOST_GAP_MS + 'ms gap first'
        : 'ring empty of parseable hosts: falling back to the queue head',
  };
}

/** A batch plan: up to `count` fetches, interleaved across hosts, each stamped with its earliest time. */
export function politePacingPlan(queue: readonly string[], lastHost: string, startAt: number, count: number): PacePlan {
  const remaining: string[] = [];
  for (const url of queue) remaining.push(url);
  const candidates: PaceCandidate[] = [];
  const hostOrder: string[] = [];
  let cursor = startAt;
  let previousHost = lastHost.trim().toLowerCase();
  const ring = politePacingRing(remaining);
  const sameHostLocked = ring.length <= 1;
  while (candidates.length < count && remaining.length > 0) {
    const pick = politePacingPickVerdict(remaining, previousHost, cursor);
    if (pick === null) break;
    let at = Math.max(cursor, pick.at);
    if (pick.host === previousHost) {
      at = Math.max(at, cursor + POLITE_SAME_HOST_GAP_MS);
    } else {
      at = Math.max(at, cursor + POLITE_PACE_SLOT_MS);
    }
    candidates.push({ url: pick.url, host: pick.host, at, gapMs: at - cursor, reason: pick.reason });
    if (!hostOrder.includes(pick.host)) hostOrder.push(pick.host);
    const index = remaining.indexOf(pick.url);
    if (index >= 0) remaining.splice(index, 1);
    previousHost = pick.host;
    cursor = at;
  }
  return { candidates, hostOrder, sameHostLocked };
}

// ---------------------------------------------------------------------------
// Guard: audit fetch records against the pace and the gap.
// ---------------------------------------------------------------------------

/** Audit a stretch of records in order; report pace and same-host breaches. */
export function politePacingGuard(records: readonly LensFetchRecord[]): readonly PaceViolation[] {
  const violations: PaceViolation[] = [];
  const lastByHost = new Map<string, number>();
  let previousAt = -1;
  for (const record of records) {
    const host = politePacingHostOf(record.url);
    const lastHostAt = lastByHost.get(host);
    if (previousAt >= 0 && record.at - previousAt < POLITE_PACE_SLOT_MS && record.fromCache === false) {
      violations.push({
        url: record.url,
        kind: 'pace',
        detail:
          'fetch ran ' +
          String(record.at - previousAt) +
          'ms after the previous one; the pace allows one slot of ' +
          String(POLITE_PACE_SLOT_MS) +
          'ms',
      });
    }
    if (lastHostAt !== undefined && record.at - lastHostAt < POLITE_SAME_HOST_GAP_MS && record.fromCache === false) {
      violations.push({
        url: record.url,
        kind: 'same-host-gap',
        detail:
          'host ' +
          host +
          ' was hit ' +
          String(record.at - lastHostAt) +
          'ms ago; the policy owes it ' +
          String(POLITE_SAME_HOST_GAP_MS) +
          'ms',
      });
    }
    previousAt = record.at;
    lastByHost.set(host, record.at);
  }
  return violations;
}

// ---------------------------------------------------------------------------
// The policy object. planNext delegates to the ring walk above.
// ---------------------------------------------------------------------------

/** Polite Pacing: the default gather policy. */
export const politePacing: LensGatherPolicy = {
  id: 'polite-pacing',
  name: politePacingName,
  purpose: politePacingPurpose,
  note: politePacingNote,
  pacePerMinute: POLITE_PACE_PER_MINUTE,
  sameHostGapMs: POLITE_SAME_HOST_GAP_MS,
  breadth: POLITE_BREADTH,
  depth: POLITE_DEPTH,
  cacheTtlMs: POLITE_CACHE_TTL_MS,
  freshness: POLITE_FRESHNESS,
  onFailure: POLITE_ON_FAILURE,
  planNext: (queue, lastHost, now) => {
    const pick = politePacingPickVerdict(queue, lastHost, now);
    return pick === null ? null : pick.url;
  },
};

// ---------------------------------------------------------------------------
// Reporting helpers.
// ---------------------------------------------------------------------------

/** One-line description with the real numbers. */
export function politePacingDescribe(): string {
  return (
    politePacing.name +
    ': ' +
    politePacing.pacePerMinute +
    '/min, same-host gap ' +
    politePacing.sameHostGapMs +
    'ms, breadth ' +
    politePacing.breadth +
    ', depth ' +
    politePacing.depth +
    ', cache TTL ' +
    Math.round(politePacing.cacheTtlMs / 60_000) +
    'min, freshness ' +
    politePacing.freshness +
    ', on failure ' +
    politePacing.onFailure
  );
}

/** Contrast this policy's shape against another gather policy, line by line. */
export function politePacingCompare(other: {
  readonly name: string;
  readonly pacePerMinute: number;
  readonly sameHostGapMs: number;
  readonly breadth: number;
  readonly depth: number;
}): readonly string[] {
  const lines: string[] = [];
  lines.push('pace: ' + politePacing.pacePerMinute + '/min vs ' + other.pacePerMinute + '/min (' + other.name + ')');
  lines.push('same-host gap: ' + politePacing.sameHostGapMs + 'ms vs ' + other.sameHostGapMs + 'ms');
  lines.push('breadth: ' + politePacing.breadth + ' vs ' + other.breadth);
  lines.push('depth: ' + politePacing.depth + ' vs ' + other.depth);
  lines.push(
    politePacing.pacePerMinute > other.pacePerMinute
      ? 'this ring runs faster; check the target site can take it'
      : 'this ring runs slower or equal; it is the gentler guest',
  );
  return lines;
}

/** Flat row for dashboards and notebooks. */
export function politePacingExportRow(): Readonly<Record<string, string | number>> {
  return {
    policy: politePacing.id,
    pacePerMinute: politePacing.pacePerMinute,
    sameHostGapMs: politePacing.sameHostGapMs,
    breadth: politePacing.breadth,
    depth: politePacing.depth,
    cacheTtlMs: politePacing.cacheTtlMs,
    freshness: politePacing.freshness,
    onFailure: politePacing.onFailure,
    slotMs: POLITE_PACE_SLOT_MS,
  };
}

/** Whether the ring size and queue depth sit inside the guard rails. */
export function politePacingShapeOk(queue: readonly string[]): { ok: boolean; notes: readonly string[] } {
  const notes: string[] = [];
  const ring = politePacingRing(queue);
  if (ring.length > POLITE_RING_WARN_SIZE) {
    notes.push('ring holds ' + ring.length + ' hosts; past the ' + POLITE_RING_WARN_SIZE + '-host guard rail');
  }
  if (queue.length > POLITE_QUEUE_TRIM) {
    notes.push('queue holds ' + queue.length + ' URLs; the planner trims to the first ' + POLITE_QUEUE_TRIM);
  }
  const cap = politePacingFrontierCap();
  if (queue.length > cap) {
    notes.push('frontier cap is ' + cap + ' candidates for breadth ' + POLITE_BREADTH + ' at depth ' + POLITE_DEPTH);
  }
  return { ok: notes.length === 0, notes };
}

// ---------------------------------------------------------------------------
// Worked examples. Positive first, then the case that stays home.
// ---------------------------------------------------------------------------

const EXAMPLE_QUEUE: readonly string[] = [
  'https://docs.example.org/guide',
  'https://news.example.net/today',
  'https://shop.example.com/item/42',
  'https://docs.example.org/api',
  'https://news.example.net/tech',
];

const EXAMPLE_NOW = 1_737_679_200_000;

/** Positive example: three hosts in the queue, ring walk spreads the fetches. */
export const politePacingExample = {
  queue: EXAMPLE_QUEUE,
  lastHost: 'docs.example.org',
  now: EXAMPLE_NOW,
  plan: politePacingPlan(EXAMPLE_QUEUE, 'docs.example.org', EXAMPLE_NOW, 5),
  note: 'run politePacingPlan(example.queue, example.lastHost, example.now, 5); the first pick leaves docs.example.org because the ring turns away from the last host fetched.',
};

/** Negative example: one host only, so the plan locks onto the gap clock. */
export const politePacingSingleHostExample = {
  queue: ['https://archive.example.org/a', 'https://archive.example.org/b', 'https://archive.example.org/c'] as readonly string[],
  lastHost: 'archive.example.org',
  plan: politePacingPlan(
    ['https://archive.example.org/a', 'https://archive.example.org/b', 'https://archive.example.org/c'],
    'archive.example.org',
    EXAMPLE_NOW,
    3,
  ),
  expectedSameHostLocked: true,
  note: 'with a single-host queue there is nowhere to rotate; every candidate after the first carries the full 2500ms gap and sameHostLocked reports true.',
};

const GUARD_RECORDS: readonly LensFetchRecord[] = [
  { url: 'https://a.example.org/1', at: EXAMPLE_NOW, ok: true, status: 200, bytes: 1200, fromCache: false, elapsedMs: 210, via: 'port' },
  { url: 'https://a.example.org/2', at: EXAMPLE_NOW + 400, ok: true, status: 200, bytes: 900, fromCache: false, elapsedMs: 180, via: 'port' },
  { url: 'https://b.example.org/1', at: EXAMPLE_NOW + 600, ok: true, status: 200, bytes: 800, fromCache: false, elapsedMs: 150, via: 'port' },
];

/** Guard example: a burst that broke the gap, and what the audit says. */
export const politePacingGuardExample = {
  records: GUARD_RECORDS,
  violations: politePacingGuard(GUARD_RECORDS),
  note: 'the audit names three breaches: the re-hit on a.example.org breaks both the pace slot and the same-host gap, and the third fetch ran 200ms after the second; cache hits are exempt because reading the ledger costs the site nothing.',
};

/** Host parse examples: what the helper accepts and what it refuses. */
export const politePacingHostExamples = {
  cases: [
    { url: 'https://Docs.Example.org:8443/path?q=1', host: 'docs.example.org' },
    { url: 'http://user@shop.example.com/item', host: 'shop.example.com' },
    { url: 'mailto:list@example.org', host: '' },
    { url: 'not-a-url', host: '' },
    { url: '', host: '' },
  ] as readonly { url: string; host: string }[],
  note: 'the parser requires a scheme separator, then strips userinfo, port, and path, and folds case; scheme-less strings and anything without a host part yield an empty string and never enter the ring.',
};
