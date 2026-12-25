/**
 * A shortener is a link that refuses to say where it goes. This rule knows
 * the common shortener hosts, flags them with a concrete expand hint, and
 * denies shortener hops that arrive wrapped inside a deep redirect chain.
 */

import type { LensSafeRule, UrlVerdictValue } from '../types';

// ---------------------------------------------------------------------------
// Prose constants.
// ---------------------------------------------------------------------------

/** Display name. */
export const shortenerName: string = 'Shortener Link';

/** Threat class this rule defends against. */
export const shortenerThreat: string = 'destination concealment';

/** What this rule watches for. */
export const shortenerPurpose: string =
  'Knows the common shortener hosts, flags links that hide their destination behind a code, and denies shorteners that arrive inside deep redirect chains.';

/** Where the rule looks first, in prose. */
export const shortenerScanOrder: string =
  'Host match first, then chain depth: a bare shortener link is a flag with an expand hint, a shortener buried past three hops is a deny.';

/** How this rule typically mis-fires, in prose. */
export const shortenerFailureMode: string =
  'Brand shorteners (amzn.to, spoti.fi) are mundane shares. They get a flag and a quiet note, not the alarm; the alarm is for stacked shorteners and deep chains.';

/** Operator note. */
export const shortenerNote: string =
  'The code is not the destination. Expand first, then read where you actually land.';

/** Static reason attached to the spec when the rule matches. */
export const shortenerFlagReason: string =
  'This link passes through a shortener. The destination stays hidden until the code resolves; expand it before judging or opening it.';

// ---------------------------------------------------------------------------
// Spec — the registry item for this rule.
// ---------------------------------------------------------------------------

/** Safe-browse rule spec: shortener host detection with chain-depth escalation. */
export const shortenerRule: LensSafeRule = {
  id: 'shortener-link',
  name: shortenerName,
  threat: shortenerThreat,
  purpose: shortenerPurpose,
  note: shortenerNote,
  inspects: ['host', 'chain-depth', 'nested-shorteners'],
  verdict: 'flag',
  reason: shortenerFlagReason,
  evaluate: (url, chain) => shortenerEvaluate(url, chain),
};

// ---------------------------------------------------------------------------
// Shortener host catalog.
// ---------------------------------------------------------------------------

/** One known shortener host and what it usually is. */
export interface ShortenerHostEntry {
  readonly host: string;
  readonly class: 'general' | 'social' | 'brand' | 'marketing';
  readonly note: string;
}

/** The catalog: twenty shortener hosts, each annotated. */
export const shortenerHosts: readonly ShortenerHostEntry[] = [
  { host: 'bit.ly', class: 'general', note: 'Bitly. The default shortener of the last decade; destination unknown until resolved.' },
  { host: 't.co', class: 'social', note: 'The X (Twitter) wrapper. Every outbound link on that platform passes through it.' },
  { host: 'tinyurl.com', class: 'general', note: 'TinyURL. Old, simple, and a favorite in messages that want the destination forgotten.' },
  { host: 'goo.gl', class: 'brand', note: 'Google retired it years ago; old links still resolve, and old links get resold.' },
  { host: 'ow.ly', class: 'social', note: 'Hootsuite wrapper. Common in scheduled social posts.' },
  { host: 'is.gd', class: 'general', note: 'is.gd. No frills; resolves to whatever the creator typed.' },
  { host: 'v.gd', class: 'general', note: 'Sister service of is.gd, same behavior.' },
  { host: 'buff.ly', class: 'social', note: 'Buffer wrapper. Scheduling tools compress everything they post.' },
  { host: 'bit.do', class: 'general', note: 'bit.do. Small operator; treat its codes with the usual suspicion.' },
  { host: 'cutt.ly', class: 'general', note: 'Cuttly. Free-tier shortener; common in spam because it is free.' },
  { host: 'rebrand.ly', class: 'marketing', note: 'Rebrandly. Branded short domains; the brand shown may not be the sender.' },
  { host: 'shorturl.at', class: 'general', note: 'shorturl.at. Generic shortener.' },
  { host: 'tiny.cc', class: 'general', note: 'tiny.cc. Another veteran generic.' },
  { host: 'rb.gy', class: 'marketing', note: 'Rebrandly short domain; same operator, same overlay behavior.' },
  { host: 't.ly', class: 'general', note: 't.ly. Claims the shortest links on the market; claims are not destinations.' },
  { host: 's.id', class: 'general', note: 's.id. Regional generic that shows up in messaging apps.' },
  { host: 'snip.ly', class: 'marketing', note: 'Sniply wraps the destination in its own overlay page; you land on an ad frame first.' },
  { host: 'lnkd.in', class: 'social', note: 'LinkedIn share wrapper. Usually points back into LinkedIn; expand anyway.' },
  { host: 'amzn.to', class: 'brand', note: 'Amazon affiliate links. Mundane, but the affiliate tag is worth knowing about.' },
  { host: 'spoti.fi', class: 'brand', note: 'Spotify share links. Points into Spotify; low suspicion, still a wrapper.' },
];

/** Lowercased lookup built once at module load. Deterministic. */
const shortenerByHost: Readonly<Record<string, ShortenerHostEntry>> = (() => {
  const table: Record<string, ShortenerHostEntry> = {};
  for (const entry of shortenerHosts) table[entry.host] = entry;
  return table;
})();

/** Expand hints per shortener class, in operator prose. */
export const shortenerExpandHints: Readonly<Record<ShortenerHostEntry['class'], string>> = {
  general: 'Resolve the destination before opening; the code alone says nothing about where it lands.',
  social: 'These wrap everything posted on the platform. Expand once, then judge the destination on its own merits.',
  brand: 'Brand shorteners usually point back at the brand. Still worth one look at the resolved host.',
  marketing: 'Expect a marketing layer on top of the destination; what opens may not be the page that was shared.',
};

// ---------------------------------------------------------------------------
// Thresholds.
// ---------------------------------------------------------------------------

/** Chain-depth threshold: a shortener present in a chain this deep or deeper denies. */
export const shortenerMaxChainHops = 3;

/** Shortener hops inside one chain beyond this count deny regardless of depth. */
export const shortenerMaxNestedHops = 2;

// ---------------------------------------------------------------------------
// Parsing.
// ---------------------------------------------------------------------------

/** Host pulled from one URL, lowercased, without scheme, userinfo, port, or path. */
export interface ShortenerParts {
  readonly ok: boolean;
  readonly host: string;
  readonly path: string;
  readonly issues: readonly string[];
}

/** Parse the host out of one URL. Pure. */
export function shortenerParse(url: string): ShortenerParts {
  const issues: string[] = [];
  const trimmed = url.trim();
  const schemeEnd = trimmed.indexOf('://');
  let rest = schemeEnd >= 0 ? trimmed.slice(schemeEnd + 3) : trimmed;
  if (schemeEnd < 0 && trimmed.includes(':')) issues.push('no scheme separator of the normal shape; host read may be off');
  const pathStart = rest.search(/[/?#]/);
  const hostPart = pathStart >= 0 ? rest.slice(0, pathStart) : rest;
  const path = pathStart >= 0 ? rest.slice(pathStart) : '';
  let host = hostPart;
  const at = host.lastIndexOf('@');
  if (at >= 0) {
    issues.push('userinfo before the host; reading the host after the @');
    host = host.slice(at + 1);
  }
  const colon = host.indexOf(':');
  if (colon >= 0) host = host.slice(0, colon);
  host = host.toLowerCase();
  if (host.length === 0) issues.push('empty host');
  return { ok: host.length > 0, host, path, issues };
}

/** Match a parsed host against the catalog: exact host, or a subdomain of a catalog host. */
export function shortenerMatchHost(host: string): ShortenerHostEntry | undefined {
  const exact = shortenerByHost[host];
  if (exact) return exact;
  for (const entry of shortenerHosts) {
    if (host.endsWith('.' + entry.host)) return entry;
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// Findings and evaluation.
// ---------------------------------------------------------------------------

/** One shortener sighting in a chain. */
export interface ShortenerHop {
  readonly position: number;
  readonly url: string;
  readonly host: string;
  readonly entry: ShortenerHostEntry;
  readonly hint: string;
}

/** Everything the rule learned about one navigation. */
export interface ShortenerAssessment {
  readonly url: string;
  readonly chainDepth: number;
  readonly hops: readonly ShortenerHop[];
  readonly nestedShortenerHops: number;
  readonly verdict: UrlVerdictValue;
  readonly reason: string;
}

/** Collect shortener hops across a navigation (chain plus destination). Pure. */
export function shortenerHopsIn(url: string, chain: readonly string[]): readonly ShortenerHop[] {
  const stops = chain.concat([url]);
  const hops: ShortenerHop[] = [];
  stops.forEach((stop, position) => {
    const parts = shortenerParse(stop);
    if (!parts.ok) return;
    const entry = shortenerMatchHost(parts.host);
    if (!entry) return;
    hops.push({ position: position + 1, url: stop, host: parts.host, entry, hint: shortenerExpandHints[entry.class] });
  });
  return hops;
}

/** Assess one navigation against the catalog and the depth threshold. Pure. */
export function shortenerAssess(url: string, chain: readonly string[]): ShortenerAssessment {
  const hops = shortenerHopsIn(url, chain);
  const chainDepth = chain.concat([url]).length - 1;
  const nested = hops.length;
  if (hops.length === 0) {
    return {
      url,
      chainDepth,
      hops,
      nestedShortenerHops: nested,
      verdict: 'allow',
      reason: 'No shortener host in the navigation.',
    };
  }
  const first = hops[0];
  if (chainDepth > shortenerMaxChainHops) {
    return {
      url,
      chainDepth,
      hops,
      nestedShortenerHops: nested,
      verdict: 'deny',
      reason:
        'A shortener rides a chain ' +
        String(chainDepth) +
        ' hops deep. At that depth the wrapping is the point; refuse to follow it.',
    };
  }
  if (nested > shortenerMaxNestedHops) {
    return {
      url,
      chainDepth,
      hops,
      nestedShortenerHops: nested,
      verdict: 'deny',
      reason:
        'Shortener stacked on shortener (' +
        String(nested) +
        ' hops). Each layer hides the last; resolve outside the browser instead.',
    };
  }
  return {
    url,
    chainDepth,
    hops,
    nestedShortenerHops: nested,
    verdict: 'flag',
    reason:
      'Shortener "' +
      first.host +
      '" at hop ' +
      String(first.position) +
      ' (' +
      first.entry.note +
      ') ' +
      first.hint,
  };
}

/** Worst of two verdicts. */
function shortenerWorst(a: UrlVerdictValue, b: UrlVerdictValue): UrlVerdictValue {
  const rank: Readonly<Record<UrlVerdictValue, number>> = { allow: 0, flag: 1, deny: 2 };
  return rank[a] >= rank[b] ? a : b;
}

/** The rule's evaluate: shortener detection across the chain plus destination. Pure. */
export function shortenerEvaluate(url: string, chain: readonly string[]): UrlVerdictValue {
  const assessment = shortenerAssess(url, chain);
  return assessment.verdict;
}

/** Per-hop audit rows for the console. Pure. */
export interface ShortenerAuditRow {
  readonly hop: number;
  readonly url: string;
  readonly host: string;
  readonly shortener: boolean;
  readonly class: string;
  readonly verdict: UrlVerdictValue;
}

/** Audit table across chain plus destination. Pure. */
export function shortenerAudit(url: string, chain: readonly string[]): readonly ShortenerAuditRow[] {
  const stops = chain.concat([url]);
  return stops.map((stop, index) => {
    const parts = shortenerParse(stop);
    const entry = parts.ok ? shortenerMatchHost(parts.host) : undefined;
    // Per-row verdict uses the prefix chain up to that hop, so the table reads left to right.
    const verdict = entry ? shortenerAssess(stop, stops.slice(0, index + 1)).verdict : 'allow';
    return {
      hop: index + 1,
      url: stop,
      host: parts.ok ? parts.host : '(unreadable)',
      shortener: entry !== undefined,
      class: entry ? entry.class : 'none',
      verdict,
    };
  });
}

/** One-line operator explanation of the whole navigation. */
export function shortenerExplain(url: string, chain: readonly string[]): string {
  const assessment = shortenerAssess(url, chain);
  if (assessment.verdict === 'allow') return 'No shortener in the chain. ' + String(assessment.chainDepth) + ' hop(s), all direct.';
  return (
    assessment.verdict +
    ': ' +
    String(assessment.hops.length) +
    ' shortener hop(s) across ' +
    String(assessment.chainDepth) +
    ' chain hops. ' +
    assessment.reason
  );
}

/** Batch summary across a set of links. Pure. */
export interface ShortenerSummary {
  readonly checked: number;
  readonly withShorteners: number;
  readonly denied: number;
  readonly flagged: number;
  readonly classesSeen: readonly string[];
}

/** Summarize a batch of links. Pure. */
export function shortenerSummary(urls: readonly string[]): ShortenerSummary {
  let withShorteners = 0;
  let denied = 0;
  let flagged = 0;
  const classes = new Set<string>();
  for (const url of urls) {
    const assessment = shortenerAssess(url, []);
    if (assessment.hops.length > 0) {
      withShorteners++;
      for (const hop of assessment.hops) classes.add(hop.entry.class);
    }
    if (assessment.verdict === 'deny') denied++;
    if (assessment.verdict === 'flag') flagged++;
  }
  return {
    checked: urls.length,
    withShorteners,
    denied,
    flagged,
    classesSeen: Array.from(classes).sort(),
  };
}

/**
 * The concrete next step for a flagged link: what to do before opening it.
 * The engine never auto-expands through the network; expansion is a user
 * decision the fetch port can serve on request.
 */
export function shortenerNextStep(assessment: ShortenerAssessment): string {
  if (assessment.verdict === 'allow') return 'Nothing to do. Open it.';
  if (assessment.verdict === 'deny') return 'Do not follow the chain. Resolve the outermost shortener manually, then re-run this rule on the result.';
  return 'Expand before opening: ' + assessment.hops[0].hint;
}

// ---------------------------------------------------------------------------
// Runbook and diagnostics.
// ---------------------------------------------------------------------------

/** The operator runbook that applies when this rule fires. */
export const shortenerRunbookSteps: readonly string[] = [
  'When Shortener Link flags:',
  'Offer to expand the link through the fetch port; show the resolved destination before anything opens.',
  'A deny on a deep chain is final for this navigation; resolving by hand and re-checking is the honest path back.',
  'Note the shortener class in the receipt; a marketing wrapper explains a landing page that looks nothing like the share.',
  'Repeats from one sender are a sender problem; say so plainly when it happens.',
];

/** Runbook accessor so registries can treat every rule uniformly. */
export function shortenerRunbook(): readonly string[] {
  return shortenerRunbookSteps;
}

/** Deterministic diagnostics snapshot for the posture scorer. */
export function shortenerDiagnostics(): {
  rule: string;
  threat: string;
  verdict: UrlVerdictValue;
  catalogSize: number;
  maxChainHops: number;
  ready: boolean;
} {
  const ready =
    shortenerHosts.length >= 20 &&
    shortenerHosts.every((entry) => entry.note.length > 0) &&
    shortenerMaxChainHops === 3;
  return {
    rule: 'shortener-link',
    threat: shortenerThreat,
    verdict: 'flag',
    catalogSize: shortenerHosts.length,
    maxChainHops: shortenerMaxChainHops,
    ready,
  };
}

/** Rules that corroborate this one when they fire on the same navigation. */
export const shortenerCorrelates: readonly string[] = ['redirect-chain', 'credential-bait', 'scheme-lock'];

// ---------------------------------------------------------------------------
// Worked examples.
// ---------------------------------------------------------------------------

/** One worked example for the console and the drill harness. */
export interface ShortenerExample {
  readonly url: string;
  readonly chain: readonly string[];
  readonly expected: UrlVerdictValue;
  readonly why: string;
}

/** Worked examples, positive and negative, each annotated. */
export const shortenerExamples: readonly ShortenerExample[] = [
  {
    url: 'https://bit.ly/3xKq2mZ',
    chain: [],
    expected: 'flag',
    why: 'Bare Bitly link. Flag with the general expand hint; the destination is a fact nobody has stated yet.',
  },
  {
    url: 'https://example.org/archives/report-2024.pdf',
    chain: [],
    expected: 'allow',
    why: 'Direct link, no wrapper. The rule stays silent.',
  },
  {
    url: 'https://t.co/abCdEf1234',
    chain: [],
    expected: 'flag',
    why: 'The platform wrapper. Every share goes through it; expand once, judge the destination.',
  },
  {
    url: 'https://amzn.to/4dPqLmW',
    chain: [],
    expected: 'flag',
    why: 'Brand shortener, mundane share. Flag quietly; the affiliate tag is the only story here.',
  },
  {
    url: 'https://shop.example.com/cart',
    chain: ['https://mail.example.net/digest', 'https://bit.ly/3xKq2mZ', 'https://track.example.net/jump'],
    expected: 'deny',
    why: 'The chain is four hops deep with a shortener in the middle. Depth plus concealment is the deny shape.',
  },
  {
    url: 'https://tinyurl.com/2p8hxk9j',
    chain: ['https://bit.ly/3xKq2mZ'],
    expected: 'flag',
    why: 'One shortener wrapped by another, shallow chain. Two layers still resolve; the deny line sits at deeper stacking.',
  },
  {
    url: 'https://final.example.net/page',
    chain: ['https://bit.ly/1', 'https://tinyurl.com/2', 'https://cutt.ly/3'],
    expected: 'deny',
    why: 'Three shortener hops stacked, past the nesting threshold. Resolve outside the browser.',
  },
  {
    url: 'https://snip.ly/x9zQ1',
    chain: [],
    expected: 'flag',
    why: 'Marketing wrapper: the destination gets an overlay. The hint says what will actually open.',
  },
  {
    url: 'https://lnkd.in/gKd2vXh',
    chain: [],
    expected: 'flag',
    why: 'LinkedIn share wrapper on a plain path. Routine flag with the social-class hint.',
  },
  {
    url: 'https://is.gd/nothing',
    chain: ['https://is.gd/also-nothing', 'https://v.gd/more-nothing'],
    expected: 'flag',
    why: 'Three generic shorteners in a shallow chain. Below the deny thresholds on both axes; the flag says expand first.',
  },
];
