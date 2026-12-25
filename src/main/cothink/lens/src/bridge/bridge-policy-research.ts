/**
 * The research desk's operating point: no cache serves, every read goes over
 * the port, the budget is generous, and the screen still runs first. Research
 * wants the page as it stands right now, not as it stood ten minutes ago.
 */

import type { LensBridgePolicy, LensPage } from '../types';

// ---------------------------------------------------------------------------
// Prose constants.
// ---------------------------------------------------------------------------

/** Display name. */
export const researchBridgeName: string = 'Research Bridge Policy';

/** Purpose, in one sentence. */
export const researchBridgePurpose: string =
  'Serves research reads fresh from the port every time, with a wide byte budget and screening still in front.';

/** Operator note. */
export const researchBridgeNote: string =
  'Research cites pages as they are. A cached copy is a memory of a page; this policy refuses to let a memory stand in for the source.';

/** Why the cache is bypassed entirely. */
export const researchBridgeNoCacheRationale: string =
  'Research runs verification steps, quote pulls, and change checks. Serving a ten-minute-old copy would turn those steps into theater. The cost is one fetch per read, and the gather budget exists to pay it.';

/** Why the byte budget is one million. */
export const researchBridgeBudgetRationale: string =
  'Research reads long primaries: filings, standards drafts, long wires, full man pages. One million bytes keeps a trimmed page rare; when a dump does cross, it crosses whole enough to work with.';

/** Why screening still runs first even though everything goes fresh. */
export const researchBridgeScreenRationale: string =
  'Freshness and safety are different questions. A denied destination is denied before the port is asked, whether the copy would have been cached or not.';

// ---------------------------------------------------------------------------
// Constants.
// ---------------------------------------------------------------------------

/** Policy id used by the family registry. */
export const RESEARCH_BRIDGE_POLICY_ID: string = 'bridge-research';

/** Research never serves cache; the TTL is zero by definition. */
export const RESEARCH_CACHE_TTL_MS: number = 0;

/** Max text bytes handed across the bridge under research. */
export const RESEARCH_MAX_TEXT_BYTES: number = 1_000_000;

/** Screening runs before anything else under this policy. */
export const RESEARCH_SCREEN_FIRST: boolean = true;

/** The reason prefix every cache-bypass line carries. */
export const RESEARCH_FRESH_PREFIX: string = 'research serves fresh text only';

/** The freshness stance in full, for anyone tempted to add a TTL here. */
export const RESEARCH_FRESHNESS_STANCE: readonly string[] = [
  'A cached copy answers what the page said; research answers what the page says.',
  'Verification steps that reread a page must not be silently answered from memory; the whole value is the second look.',
  'Quote pulls need byte-stable sources; a background refresh between pull and cite would change the text under the quote.',
  'Change checks compare two fresh fetches; serving one from cache would compare the present to the recent past and call the difference a change.',
  'If a host ever needs cached research reads, that host writes a third policy; this one does not grow a TTL by accident.',
];

// ---------------------------------------------------------------------------
// The policy.
// ---------------------------------------------------------------------------

/**
 * researchBridgePolicy — fresh-only operating point.
 *
 * serve() is deterministic. It always allows the read (scheme permitting) and
 * always names the freshness stance; when a cached copy exists it says so and
 * explains why it is being ignored, in whole seconds, so the ledger quotes
 * the same line the user sees.
 */
export const researchBridgePolicy: LensBridgePolicy = {
  id: RESEARCH_BRIDGE_POLICY_ID,
  name: researchBridgeName,
  purpose: researchBridgePurpose,
  note: researchBridgeNote,
  serveFromCache: false,
  maxTextBytes: RESEARCH_MAX_TEXT_BYTES,
  screenFirst: RESEARCH_SCREEN_FIRST,
  serve(url: string, cached: LensPage | undefined, now: number): { readonly allow: boolean; readonly reason: string } {
    return researchServeDecision(url, cached, now);
  },
};

// ---------------------------------------------------------------------------
// Deterministic helpers.
// ---------------------------------------------------------------------------

/** Age of a cached page in ms; 0 when there is no cached copy. */
export function researchCacheAgeMs(cached: LensPage | undefined, now: number): number {
  if (cached === undefined) return 0;
  return Math.max(0, now - cached.fetchedAt);
}

/**
 * The allow/deny decision the research policy's serve() returns. Scheme is
 * the only gate; freshness is a stance, not a decision.
 */
export function researchServeDecision(url: string, cached: LensPage | undefined, now: number): { readonly allow: boolean; readonly reason: string } {
  const schemeEnd = url.indexOf('://');
  const scheme = schemeEnd === -1 ? '' : url.slice(0, schemeEnd).toLowerCase();
  if (scheme !== 'http' && scheme !== 'https') {
    return { allow: false, reason: 'the research bridge serves http(s) only; this address does not name a fetchable scheme' };
  }
  if (cached === undefined) {
    return { allow: true, reason: RESEARCH_FRESH_PREFIX + ' — no cached copy exists, fetch over the port' };
  }
  const ageSeconds = Math.floor(researchCacheAgeMs(cached, now) / 1000);
  return {
    allow: true,
    reason: RESEARCH_FRESH_PREFIX + ' — a cache copy exists at ' + String(ageSeconds) + 's old and is ignored on purpose; fetch over the port',
  };
}

/** True when a byte length fits the research text budget. */
export function researchBytesWithinBudget(bytes: number): boolean {
  return bytes <= RESEARCH_MAX_TEXT_BYTES;
}

/** How many bytes over the research budget a text sits; 0 when within. */
export function researchBytesOverBudget(bytes: number): number {
  return Math.max(0, bytes - RESEARCH_MAX_TEXT_BYTES);
}

/** One-line summary of the research operating point, for panels. */
export function researchOperatingPoint(): string {
  return 'fresh only, budget ' + String(RESEARCH_MAX_TEXT_BYTES) + ' bytes, screen first';
}

/** One operator line for the freshness stance given a cache state. Pure. */
export function researchStanceLine(cached: LensPage | undefined, now: number): string {
  if (cached === undefined) return 'no cached copy — the fetch is the point';
  const ageSeconds = Math.floor(researchCacheAgeMs(cached, now) / 1000);
  return 'cached copy ' + String(ageSeconds) + 's old is bypassed — research reads the page as it stands now';
}

// ---------------------------------------------------------------------------
// Standard vs research, in prose.
// ---------------------------------------------------------------------------

/** Where the two bridge policies part ways, line by line. */
export const RESEARCH_VS_STANDARD: readonly string[] = [
  'Standard serves a cache copy younger than ten minutes; research serves nothing but the port.',
  'Standard trims at 400,000 bytes; research trims at 1,000,000 because primaries run long.',
  'Both screen first; a denial is a denial under either policy and short-circuits before the port.',
  'Standard spends the fetch budget on repeats; research spends it on verification, and that is the point.',
  'Standard reasons quote cache age to justify a cheap serve; research reasons quote cache age to justify ignoring it.',
  'Neither policy mutates state; both are pure decisions the pipeline can replay byte for byte.',
];

// ---------------------------------------------------------------------------
// Worked examples.
// ---------------------------------------------------------------------------

/** One worked serve() decision with the expected outcome and why. */
export interface ResearchServeExample {
  readonly scenario: string;
  readonly url: string;
  readonly cacheAgeSeconds: number | null;
  readonly expectAllow: boolean;
  readonly expectReasonContains: string;
  readonly why: string;
}

/** Worked examples for the research policy, positive and negative. */
export const researchServeExamples: readonly ResearchServeExample[] = [
  {
    scenario: 'No cache, first research read',
    url: 'https://standards.example.org/draft/web-transport',
    cacheAgeSeconds: null,
    expectAllow: true,
    expectReasonContains: 'no cached copy exists',
    why: 'First contact is what research does; the fetch is the point, not overhead to be dodged.',
  },
  {
    scenario: 'Young cache exists and is ignored',
    url: 'https://filing.example.gov/report/q3',
    cacheAgeSeconds: 45,
    expectAllow: true,
    expectReasonContains: 'ignored on purpose',
    why: 'A 45-second-old copy would read the same in almost every case; research does not run on almost.',
  },
  {
    scenario: 'Stale cache exists and is ignored',
    url: 'https://wire.example.net/bulletin/1774',
    cacheAgeSeconds: 1800,
    expectAllow: true,
    expectReasonContains: 'ignored on purpose',
    why: 'A half-hour-old wire copy could miss the correction; the port answers with what stands now.',
  },
  {
    scenario: 'Non-http scheme refused',
    url: 'data:text/html,hello',
    cacheAgeSeconds: null,
    expectAllow: false,
    expectReasonContains: 'http(s) only',
    why: 'Data URLs are content pretending to be addresses; the bridge does not fetch content that arrives inside the link itself.',
  },
  {
    scenario: 'Schemeless string refused',
    url: 'filing.example.gov/report/q3',
    cacheAgeSeconds: null,
    expectAllow: false,
    expectReasonContains: 'does not name a fetchable scheme',
    why: 'Research citations must resolve to the page that was actually read; a schemeless guess cannot be cited honestly.',
  },
  {
    scenario: 'Https with uppercase scheme',
    url: 'HTTPS://standards.example.org/draft/web-transport',
    cacheAgeSeconds: null,
    expectAllow: true,
    expectReasonContains: 'no cached copy exists',
    why: 'Scheme casing is normalized before the gate; the read proceeds exactly as the lowercase form would.',
  },
  {
    scenario: 'Byte budget check on a long primary',
    url: 'https://standards.example.org/draft/full-spec',
    cacheAgeSeconds: null,
    expectAllow: true,
    expectReasonContains: 'no cached copy exists',
    why: 'A million-byte budget makes trimming rare; the serve decision never sees bytes anyway, the pipeline applies the budget at the seam.',
  },
  {
    scenario: 'Verification reread of a page already cached',
    url: 'https://filing.example.gov/report/q3',
    cacheAgeSeconds: 300,
    expectAllow: true,
    expectReasonContains: RESEARCH_FRESH_PREFIX,
    why: 'This is the policy doing its job: the reread that would have been a cache hit under standard is a fresh fetch under research.',
  },
  {
    scenario: 'Cache age zero, still bypassed',
    url: 'https://wire.example.net/bulletin/1774',
    cacheAgeSeconds: 0,
    expectAllow: true,
    expectReasonContains: 'ignored on purpose',
    why: 'A copy fetched this instant is still a copy; research does not trade a fetch for a memory, even a fresh one.',
  },
  {
    scenario: 'Protocol-relative link refused',
    url: '//filing.example.gov/report/q3',
    cacheAgeSeconds: null,
    expectAllow: false,
    expectReasonContains: 'does not name a fetchable scheme',
    why: 'Citations must resolve to an exact address; a scheme-inheriting link cannot be pinned to what was actually read.',
  },
  {
    scenario: 'Second read of a source the screen denied earlier',
    url: 'https://xn--filng-example-gov.example.net/mirror',
    cacheAgeSeconds: null,
    expectAllow: true,
    expectReasonContains: 'no cached copy exists',
    why: 'serve() judges scheme only and allows the https punycode mirror; in the live pipeline the screen denies it first, which is exactly why the two layers stay separate.',
  },
  {
    scenario: 'Verification reread after a policy swap mid-session',
    url: 'https://filing.example.gov/report/q3',
    cacheAgeSeconds: 600,
    expectAllow: true,
    expectReasonContains: 'ignored on purpose',
    why: 'Switching policies mid-session changes the stance, not the URL: standard would have served the copy, research refetches it.',
  },
];

/**
 * The research policy's decision order, for anyone reading a serve reason
 * and wondering why it says what it says.
 */
export const RESEARCH_SERVE_ORDER: readonly string[] = [
  'Scheme check first: non-web schemes are refused outright, cache state irrelevant.',
  'No cached copy: allow, and say the fetch is the point.',
  'Cached copy present: allow, and say the copy exists and is ignored on purpose, with its age in whole seconds.',
  'Byte budget never appears in a serve reason; it is applied later at the seam, after the text exists.',
  'Screening is not part of serve(); it runs before serve() in the pipeline when screenFirst is set.',
];

// ---------------------------------------------------------------------------
// Byte budget worked examples.
// ---------------------------------------------------------------------------

/** One worked budget check with the expected outcome and why. */
export interface ResearchBudgetExample {
  readonly scenario: string;
  readonly bytes: number;
  readonly expectWithinBudget: boolean;
  readonly expectOverBytes: number;
  readonly why: string;
}

/** Worked examples for the research byte budget. */
export const researchBudgetExamples: readonly ResearchBudgetExample[] = [
  {
    scenario: 'Quarterly filing, full text',
    bytes: 640_000,
    expectWithinBudget: true,
    expectOverBytes: 0,
    why: 'Long primaries are the reason the research budget is two and a half times the standard one.',
  },
  {
    scenario: 'Multi-part standards draft',
    bytes: 950_000,
    expectWithinBudget: true,
    expectOverBytes: 0,
    why: 'Just inside the line; the bridge hands over the whole draft and the citation stays byte-stable.',
  },
  {
    scenario: 'Aggregated report bundle',
    bytes: 1_600_000,
    expectWithinBudget: false,
    expectOverBytes: 600_000,
    why: 'Past the line the bridge trims and records the trim; the research note should treat the tail as unread.',
  },
  {
    scenario: 'Exactly at the research budget',
    bytes: RESEARCH_MAX_TEXT_BYTES,
    expectWithinBudget: true,
    expectOverBytes: 0,
    why: 'The boundary is inclusive, same as the standard policy; determinism at boundaries is not negotiable.',
  },
  {
    scenario: 'One byte past the research budget',
    bytes: RESEARCH_MAX_TEXT_BYTES + 1,
    expectWithinBudget: false,
    expectOverBytes: 1,
    why: 'One byte over trims one byte at a code-point boundary; the same text always trims the same way.',
  },
];

/** One operator line for a byte length against the research budget. Pure. */
export function researchBudgetLine(bytes: number): string {
  if (researchBytesWithinBudget(bytes)) {
    return String(bytes) + ' bytes fits the research budget of ' + String(RESEARCH_MAX_TEXT_BYTES) + '; nothing is trimmed.';
  }
  return String(bytes) + ' bytes exceeds the research budget by ' + String(researchBytesOverBudget(bytes)) + '; the bridge trims and records the trim.';
}

/** Notes on how the research budget behaves at the seam. */
export const RESEARCH_BUDGET_NOTES: readonly string[] = [
  'The budget applies to text handed across the bridge, not to bytes on the wire; the port may download more and deliver less.',
  'Trimming cuts at a code-point boundary, so a trimmed primary never ends mid-character.',
  'The reason line on a trimmed result states the original and kept byte counts; notes should quote it, not recompute it.',
  'The budget never denies; a too-big primary still crosses, and the research note marks the tail as unread.',
];

// ---------------------------------------------------------------------------
// Selection and failure posture.
// ---------------------------------------------------------------------------

/** When a host should pick this policy over the standard one. */
export const WHEN_TO_CHOOSE_RESEARCH: readonly string[] = [
  'The caller verifies claims against sources; a cached verification is not a verification.',
  'The caller quotes text; quotes need the bytes that exist at citation time.',
  'The caller watches for changes; cache serves would invent or suppress diffs.',
  'The session reads long primaries where the standard budget would trim the parts that matter.',
  'The fetch budget is sized for one fetch per read; breadth comes from the gather plan, not from reuse.',
];

/** What the research bridge does when the port fails, in prose. */
export const RESEARCH_FAILURE_POSTURE: readonly string[] = [
  'A failed fetch is reported as failed; research never substitutes a cached copy to cover a failure.',
  'Retry pacing belongs to the gather policy; the bridge reports 429 and leaves the waiting to the plan.',
  'A trimmed success is still a success, and the reason line records the exact bytes kept.',
  'Every failure carries its status or transport reason verbatim, so the research note can quote provenance.',
];

/** How research reasons double as provenance, line by line. */
export const RESEARCH_PROVENANCE_NOTES: readonly string[] = [
  'The serve reason is provenance for the decision; the fetch status is provenance for the page. Research notes should keep both.',
  'A reason that says a cached copy was ignored is the receipt that proves the read was live.',
  'Policy ids are stable strings; a note citing bridge-research will still mean the same policy next year.',
  'Reasons are pure functions of url, cache state, and the injected clock; a research log can replay them byte for byte.',
  'When a host summarizes a session, it summarizes statuses and keeps reasons verbatim; paraphrase is where provenance goes to die.',
];

// ---------------------------------------------------------------------------
// Report lines.
// ---------------------------------------------------------------------------

/** Lines the console shows when this policy is active. */
export function researchPolicyReportLines(): readonly string[] {
  return [
    'Research bridge: fresh only, trim at ' + String(RESEARCH_MAX_TEXT_BYTES) + ' bytes, screen first.',
    'Every read crosses the port; the cache exists for other policies and is bypassed here on purpose.',
    'Denials happen before the port is asked, so a screened destination costs no fetch budget.',
    'Long primaries cross trimmed only past a million bytes, and the ledger records each trim.',
  ];
}

// ---------------------------------------------------------------------------
// Adoption runbook.
// ---------------------------------------------------------------------------

/** Steps for hosts wiring research reads through this policy. */
export const RESEARCH_POLICY_STEPS: readonly string[] = [
  'Wire research reads through researchBridgePolicy; do not reuse the standard policy and toggle the flag per call.',
  'Expect one fetch per read; size the gather budget before the run, not after the first budget stop.',
  'Keep the screen in front. A fresher denial is still a denial, and it is cheaper.',
  'Treat trim notices in the ledger as real: a trimmed primary may be missing a section you assumed.',
  'Quote serve reasons verbatim in research notes; the reason line is the provenance of the fetch decision.',
];

// ---------------------------------------------------------------------------
// Diagnostics.
// ---------------------------------------------------------------------------

/** Deterministic diagnostics snapshot for panels and drills. */
export function researchBridgeDiagnostics(): {
  readonly id: string;
  readonly serveFromCache: boolean;
  readonly screenFirst: boolean;
  readonly maxTextBytes: number;
  readonly cacheTtlMs: number;
  readonly serveExamples: number;
  readonly budgetExamples: number;
  readonly ready: boolean;
} {
  const probe = researchServeDecision('https://example.org/x', undefined, 0);
  const cachedProbe = researchServeDecision('https://example.org/x', {
    url: 'https://example.org/x',
    finalUrl: 'https://example.org/x',
    title: 'x',
    status: 200,
    fetchedAt: 0,
    textLength: 10,
    links: [],
    resources: [],
  }, 60_000);
  const budgetProbe = researchBytesOverBudget(RESEARCH_MAX_TEXT_BYTES + 5);
  const ready =
    researchBridgePolicy.id === RESEARCH_BRIDGE_POLICY_ID &&
    researchBridgePolicy.serveFromCache === false &&
    researchBridgePolicy.screenFirst === true &&
    researchBridgePolicy.maxTextBytes === RESEARCH_MAX_TEXT_BYTES &&
    probe.allow === true &&
    cachedProbe.allow === true &&
    cachedProbe.reason.indexOf('ignored on purpose') !== -1 &&
    budgetProbe === 5 &&
    researchServeExamples.every((example) => example.why.length > 0) &&
    researchBudgetExamples.every((example) => example.why.length > 0);
  return {
    id: researchBridgePolicy.id,
    serveFromCache: researchBridgePolicy.serveFromCache,
    screenFirst: researchBridgePolicy.screenFirst,
    maxTextBytes: researchBridgePolicy.maxTextBytes,
    cacheTtlMs: RESEARCH_CACHE_TTL_MS,
    serveExamples: researchServeExamples.length,
    budgetExamples: researchBudgetExamples.length,
    ready,
  };
}
