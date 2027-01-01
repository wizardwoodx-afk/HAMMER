/**
 * The slow, patient gather policy: fewer requests per minute, wider breadth,
 * four hops of depth, and hosts nobody has opened yet go to the front.
 */
import type { LensFetchRecord, LensGatherPolicy } from '../types';

// ---------------------------------------------------------------------------
// Prose constants.
// ---------------------------------------------------------------------------

/** The policy's display name. */
export const researchDepthName: string = 'Research Depth';

/** What the policy is for, in one sentence. */
export const researchDepthPurpose: string =
  'Walk a subject properly: eight requests a minute, ten links per page, four hops deep, one polite retry on a failed fetch, and hosts with no visits yet always jump the queue.';

/** The usage note the session host reads before applying the policy. */
export const researchDepthNote: string =
  'Use when the user asked for real depth — a literature pass, a buying decision, a background brief. Do not use it for a two-minute fact check; that is what quick lookup is for.';

// ---------------------------------------------------------------------------
// Tuning constants.
// ---------------------------------------------------------------------------

/** Requests per minute ceiling. */
export const RESEARCH_PACE_PER_MINUTE = 8;

/** Minimum milliseconds between two fetches on the same host. */
export const RESEARCH_SAME_HOST_GAP_MS = 4_000;

/** Distinct links the policy follows per page. */
export const RESEARCH_BREADTH = 10;

/** Hops from the entry page. */
export const RESEARCH_DEPTH = 4;

/** Cache window: thirty minutes, long enough to survive a reading session. */
export const RESEARCH_CACHE_TTL_MS = 1_800_000;

/** Freshness scope: sources published or touched inside the last month. */
export const RESEARCH_FRESHNESS = 'month' as const;

/** Failure stance: one quiet retry before the URL is left behind. */
export const RESEARCH_ON_FAILURE = 'retry-once' as const;

/** How many attempts one URL gets before the policy moves on. */
export const RESEARCH_RETRY_CEILING = 1;

/** Freshness window in ms: thirty days, matching the month scope. */
export const RESEARCH_FRESHNESS_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

/** Milliseconds between fetches implied by the pace ceiling. */
export const RESEARCH_PACE_SLOT_MS = Math.round(60_000 / RESEARCH_PACE_PER_MINUTE);

/** Total candidates the whole walk may enqueue, breadth times depth. */
export const RESEARCH_FRONTIER_CAP = RESEARCH_BREADTH * RESEARCH_DEPTH;

// ---------------------------------------------------------------------------
// Shapes.
// ---------------------------------------------------------------------------

/** One planned fetch with the tier that earned it the slot. */
export interface ResearchCandidate {
  readonly url: string;
  readonly host: string;
  /** Why this URL went next: the tier name, in operator prose. */
  readonly reason: string;
  /** Which tier picked it: unvisited, opened-ring, or forced-same-host. */
  readonly tier: 'unvisited' | 'opened-ring' | 'forced-same-host';
  /** Earliest millisecond the fetch may start. */
  readonly at: number;
}

/** One queue entry per host: position, count, and whether the host looks opened. */
export interface HostStat {
  readonly host: string;
  readonly firstSeen: number;
  readonly queued: number;
  /** True when the queue itself says this host has been opened up already. */
  readonly looksOpened: boolean;
}

/** What the retry decision returns. */
export interface ResearchRetryVerdict {
  readonly retry: boolean;
  readonly attempt: number;
  readonly reason: string;
}

// ---------------------------------------------------------------------------
// URL helpers. Same parser discipline as the sibling policies.
// ---------------------------------------------------------------------------

/** Pull the host out of a URL without any host API. Requires a scheme separator; bad input yields ''. */
export function researchDepthHostOf(url: string): string {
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

/** Pacing slot index; the walk order advances one notch per slot. */
export function researchDepthSlot(now: number): number {
  if (!Number.isFinite(now) || now <= 0) return 0;
  return Math.floor(now / RESEARCH_PACE_SLOT_MS);
}

/** Fetch budget a window of `minutes` allows at this pace. */
export function researchDepthBudgetFor(minutes: number): number {
  if (!Number.isFinite(minutes) || minutes <= 0) return 0;
  return Math.floor(minutes * RESEARCH_PACE_PER_MINUTE);
}

/** Links the policy follows from one page at the given hop depth. */
export function researchDepthBreadthAt(depthUsed: number): number {
  if (!Number.isFinite(depthUsed) || depthUsed < 0) return 0;
  if (depthUsed >= RESEARCH_DEPTH) return 0;
  // Full breadth at the entry page, then a step down per hop so the frontier
  // narrows as the walk descends instead of widening without end.
  return Math.max(1, RESEARCH_BREADTH - depthUsed * 2);
}

/** How many new links may still be enqueued given what is already queued. */
export function researchDepthFrontierAllowance(queued: number): number {
  if (!Number.isFinite(queued) || queued < 0) return 0;
  return Math.max(0, RESEARCH_FRONTIER_CAP - Math.floor(queued));
}

/** True when a source published at `publishedAt` sits inside the month window. */
export function researchDepthFreshnessOk(publishedAt: number, now: number): boolean {
  if (!Number.isFinite(publishedAt) || publishedAt <= 0) return false;
  if (publishedAt > now) return false;
  return now - publishedAt <= RESEARCH_FRESHNESS_WINDOW_MS;
}

// ---------------------------------------------------------------------------
// Host statistics and the unvisited-first walk.
// ---------------------------------------------------------------------------

/** Queue stats per host, in first-seen order. */
export function researchDepthHostStats(queue: readonly string[]): readonly HostStat[] {
  const order: string[] = [];
  const counts = new Map<string, number>();
  for (const url of queue) {
    const host = researchDepthHostOf(url);
    if (host === '') continue;
    const seen = counts.get(host);
    if (seen === undefined) {
      order.push(host);
      counts.set(host, 1);
    } else {
      counts.set(host, seen + 1);
    }
  }
  const stats: HostStat[] = [];
  for (let i = 0; i < order.length; i++) {
    const host = order[i];
    const queued = counts.get(host) ?? 0;
    stats.push({ host, firstSeen: i, queued, looksOpened: queued >= 2 });
  }
  return stats;
}

/**
 * Hosts the queue itself marks as opened: two or more pending links means the
 * walk has already been inside that host once. This is the only memory the
 * pure planNext signature has; the fuller pick below takes a real visited set.
 */
export function researchDepthInferredVisited(queue: readonly string[]): readonly string[] {
  const opened: string[] = [];
  for (const stat of researchDepthHostStats(queue)) {
    if (stat.looksOpened) opened.push(stat.host);
  }
  return opened;
}

/**
 * The full pick. Order of preference:
 *   1. a host never visited and not the last host fetched,
 *   2. a visited host that is not the last host fetched, rotating by slot,
 *   3. the queue head, with the caller owing the same-host gap.
 */
export function researchDepthPickNext(
  queue: readonly string[],
  lastHost: string,
  now: number,
  visitedHosts: readonly string[],
): ResearchCandidate | null {
  if (queue.length === 0) return null;
  const last = lastHost.trim().toLowerCase();
  const visited = new Set<string>();
  for (const host of visitedHosts) visited.add(host.trim().toLowerCase());
  const stats = researchDepthHostStats(queue);
  const slotShift = researchDepthSlot(now);

  // Tier 1: unvisited hosts, first-seen order, skipping the last host.
  for (const stat of stats) {
    if (visited.has(stat.host)) continue;
    if (stat.host === last) continue;
    const url = firstUrlOfHost(queue, stat.host);
    if (url !== null) {
      return { url, host: stat.host, reason: 'unvisited host ' + stat.host + ' goes ahead of every opened one', tier: 'unvisited', at: now };
    }
  }

  // Tier 2: visited hosts, rotated by slot, still avoiding the last host.
  const openedRing = stats.filter((stat) => visited.has(stat.host) && stat.host !== last);
  if (openedRing.length > 0) {
    const shift = openedRing.length > 0 ? slotShift % openedRing.length : 0;
    const rotated = openedRing.slice(shift).concat(openedRing.slice(0, shift));
    for (const stat of rotated) {
      const url = firstUrlOfHost(queue, stat.host);
      if (url !== null) {
        return { url, host: stat.host, reason: 'opened ring continues on ' + stat.host + ', away from the last host', tier: 'opened-ring', at: now };
      }
    }
  }

  // Tier 3: nothing left but the last host (or hosts the parser cannot read).
  const head = queue[0];
  const headHost = researchDepthHostOf(head);
  return {
    url: head,
    host: headHost,
    reason:
      headHost === last
        ? 'single-host queue remains: head only, caller owes a ' + RESEARCH_SAME_HOST_GAP_MS + 'ms gap first'
        : 'no ring tier applied: falling back to the queue head',
    tier: 'forced-same-host',
    at: now + (headHost === last ? RESEARCH_SAME_HOST_GAP_MS : 0),
  };
}

/** Oldest queued URL for one host, or null when the host has none. */
function firstUrlOfHost(queue: readonly string[], host: string): string | null {
  for (const url of queue) {
    if (researchDepthHostOf(url) === host) return url;
  }
  return null;
}

/** Retry verdict for a URL that already failed `attempts` times. */
export function researchDepthRetryVerdict(attempts: number): ResearchRetryVerdict {
  const used = Math.max(0, Math.floor(attempts));
  if (used < RESEARCH_RETRY_CEILING) {
    return {
      retry: true,
      attempt: used + 1,
      reason: 'attempt ' + (used + 1) + ' of ' + RESEARCH_RETRY_CEILING + ': one quiet retry before the URL is left behind',
    };
  }
  return {
    retry: false,
    attempt: used,
    reason: 'retry ceiling of ' + RESEARCH_RETRY_CEILING + ' reached: the URL waits for the next session instead',
  };
}

// ---------------------------------------------------------------------------
// Guard: audit a stretch of records against pace, gap, and retry ceiling.
// ---------------------------------------------------------------------------

/** One audited breach: pace, same-host gap, or a retry beyond the ceiling. */
export interface ResearchViolation {
  readonly url: string;
  readonly kind: 'pace' | 'same-host-gap' | 'retry-ceiling';
  readonly detail: string;
}

/** How many times each URL appears in the record stretch (failures only). */
function failureCounts(records: readonly LensFetchRecord[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const record of records) {
    if (record.ok) continue;
    const seen = counts.get(record.url);
    counts.set(record.url, seen === undefined ? 1 : seen + 1);
  }
  return counts;
}

/** Audit a stretch of records in order; report pace, gap, and retry breaches. */
export function researchDepthGuard(records: readonly LensFetchRecord[]): readonly ResearchViolation[] {
  const violations: ResearchViolation[] = [];
  const lastByHost = new Map<string, number>();
  const attempts = failureCounts(records);
  let previousAt = -1;
  for (const record of records) {
    const host = researchDepthHostOf(record.url);
    if (previousAt >= 0 && record.at - previousAt < RESEARCH_PACE_SLOT_MS && record.fromCache === false) {
      violations.push({
        url: record.url,
        kind: 'pace',
        detail: 'fetch ran ' + String(record.at - previousAt) + 'ms after the previous one; the pace allows ' + String(RESEARCH_PACE_SLOT_MS) + 'ms',
      });
    }
    const lastHostAt = lastByHost.get(host);
    if (lastHostAt !== undefined && record.at - lastHostAt < RESEARCH_SAME_HOST_GAP_MS && record.fromCache === false) {
      violations.push({
        url: record.url,
        kind: 'same-host-gap',
        detail: 'host ' + host + ' was hit ' + String(record.at - lastHostAt) + 'ms ago; the policy owes it ' + String(RESEARCH_SAME_HOST_GAP_MS) + 'ms',
      });
    }
    if (!record.ok && (attempts.get(record.url) ?? 0) > RESEARCH_RETRY_CEILING) {
      violations.push({
        url: record.url,
        kind: 'retry-ceiling',
        detail: 'URL failed ' + String(attempts.get(record.url) ?? 0) + ' times; the policy allows ' + String(RESEARCH_RETRY_CEILING) + ' retry',
      });
    }
    previousAt = record.at;
    lastByHost.set(host, record.at);
  }
  return violations;
}

// ---------------------------------------------------------------------------
// The policy object.
// ---------------------------------------------------------------------------

/** Research Depth: the patient gather policy. */
export const researchDepth: LensGatherPolicy = {
  id: 'research-depth',
  name: researchDepthName,
  purpose: researchDepthPurpose,
  note: researchDepthNote,
  pacePerMinute: RESEARCH_PACE_PER_MINUTE,
  sameHostGapMs: RESEARCH_SAME_HOST_GAP_MS,
  breadth: RESEARCH_BREADTH,
  depth: RESEARCH_DEPTH,
  cacheTtlMs: RESEARCH_CACHE_TTL_MS,
  freshness: RESEARCH_FRESHNESS,
  onFailure: RESEARCH_ON_FAILURE,
  planNext: (queue, lastHost, now) => {
    const pick = researchDepthPickNext(queue, lastHost, now, researchDepthInferredVisited(queue));
    return pick === null ? null : pick.url;
  },
};

// ---------------------------------------------------------------------------
// Reporting helpers.
// ---------------------------------------------------------------------------

/** One-line description with the real numbers. */
export function researchDepthDescribe(): string {
  return (
    researchDepth.name +
    ': ' +
    researchDepth.pacePerMinute +
    '/min, same-host gap ' +
    researchDepth.sameHostGapMs +
    'ms, breadth ' +
    researchDepth.breadth +
    ', depth ' +
    researchDepth.depth +
    ', freshness ' +
    researchDepth.freshness +
    ', on failure ' +
    researchDepth.onFailure +
    ', frontier cap ' +
    String(RESEARCH_FRONTIER_CAP)
  );
}

/** Contrast this policy's shape against another gather policy, line by line. */
export function researchDepthCompare(other: {
  readonly name: string;
  readonly pacePerMinute: number;
  readonly sameHostGapMs: number;
  readonly breadth: number;
  readonly depth: number;
}): readonly string[] {
  const lines: string[] = [];
  lines.push('pace: ' + researchDepth.pacePerMinute + '/min vs ' + other.pacePerMinute + '/min (' + other.name + ')');
  lines.push('breadth: ' + researchDepth.breadth + ' vs ' + other.breadth);
  lines.push('depth: ' + researchDepth.depth + ' vs ' + other.depth);
  lines.push('same-host gap: ' + researchDepth.sameHostGapMs + 'ms vs ' + other.sameHostGapMs + 'ms');
  if (researchDepth.depth > other.depth) {
    lines.push('this walk goes ' + (researchDepth.depth - other.depth) + ' hop(s) deeper; budget the time for it');
  } else {
    lines.push('the other policy reaches at least as deep; this one is the breadth-and-patience shape');
  }
  return lines;
}

/** Flat row for dashboards and notebooks. */
export function researchDepthExportRow(): Readonly<Record<string, string | number>> {
  return {
    policy: researchDepth.id,
    pacePerMinute: researchDepth.pacePerMinute,
    sameHostGapMs: researchDepth.sameHostGapMs,
    breadth: researchDepth.breadth,
    depth: researchDepth.depth,
    cacheTtlMs: researchDepth.cacheTtlMs,
    freshness: researchDepth.freshness,
    onFailure: researchDepth.onFailure,
    frontierCap: RESEARCH_FRONTIER_CAP,
    freshnessWindowDays: Math.round(RESEARCH_FRESHNESS_WINDOW_MS / 86_400_000),
  };
}

// ---------------------------------------------------------------------------
// Worked examples.
// ---------------------------------------------------------------------------

const EXAMPLE_QUEUE: readonly string[] = [
  'https://wiki.example.net/topic/electric',
  'https://wiki.example.net/topic/electric/battery',
  'https://papers.example.org/2024/grid',
  'https://forum.example.com/thread/918',
  'https://wiki.example.net/topic/electric/grid',
];

const EXAMPLE_NOW = 1_737_679_200_000;

/** Positive example: the fresh host jumps ahead of the opened wiki. */
export const researchDepthExample = {
  queue: EXAMPLE_QUEUE,
  lastHost: 'wiki.example.net',
  now: EXAMPLE_NOW,
  pick: researchDepthPickNext(EXAMPLE_QUEUE, 'wiki.example.net', EXAMPLE_NOW, researchDepthInferredVisited(EXAMPLE_QUEUE)),
  note: 'wiki.example.net holds three links, so the queue marks it opened; papers.example.org and forum.example.com hold one each and are unvisited, so papers goes first in first-seen order.',
};

/** Negative example: a single-host queue cannot show its tiered preference. */
export const researchDepthSingleHostExample = {
  queue: ['https://manual.example.com/ch/1', 'https://manual.example.com/ch/2'] as readonly string[],
  lastHost: 'manual.example.com',
  pick: researchDepthPickNext(
    ['https://manual.example.com/ch/1', 'https://manual.example.com/ch/2'],
    'manual.example.com',
    EXAMPLE_NOW,
    ['manual.example.com'],
  ),
  expectedTier: 'forced-same-host',
  note: 'with one visited host and nothing else queued, every tier falls through and the pick lands on the head with the same-host gap owed.',
};

/** Retry example: first failure retries, the second stands down. */
export const researchDepthRetryExample = {
  firstFailure: researchDepthRetryVerdict(0),
  secondFailure: researchDepthRetryVerdict(1),
  note: 'the first failed fetch earns one quiet retry; after that the URL is parked for the session and the walk spends its budget on pages that answer.',
};

/** Freshness examples: what passes the month window and what does not. */
export const researchDepthFreshnessExamples = {
  now: EXAMPLE_NOW,
  cases: [
    { publishedAt: EXAMPLE_NOW - 5 * 86_400_000, ok: true },
    { publishedAt: EXAMPLE_NOW - 29 * 86_400_000, ok: true },
    { publishedAt: EXAMPLE_NOW - 31 * 86_400_000, ok: false },
    { publishedAt: EXAMPLE_NOW + 60_000, ok: false },
    { publishedAt: 0, ok: false },
  ] as readonly { publishedAt: number; ok: boolean }[],
  note: 'inside thirty days passes, outside does not, future dates and absent timestamps fail closed; run researchDepthFreshnessOk on each row to confirm.',
};
