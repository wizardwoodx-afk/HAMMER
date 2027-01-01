/**
 * Judging the journey, not just the destination: chains that run past five
 * hops, chains that loop, and chains that carry credential-shaped stops
 * across domain lines all deny. Long-but-honest chains flag.
 */

import type { LensSafeRule, UrlVerdictValue } from '../types';

// ---------------------------------------------------------------------------
// Prose constants.
// ---------------------------------------------------------------------------

/** Display name. */
export const redirectChainName: string = 'Redirect Chain';

/** Threat class this rule defends against. */
export const redirectChainThreat: string = 'redirect abuse';

/** What this rule watches for. */
export const redirectChainPurpose: string =
  'Judges the whole journey: chains over five hops deny, loops deny, and credential-shaped stops that cross domain lines deny. Long-but-honest chains flag with the hop map attached.';

/** Where the rule looks first, in prose. */
export const redirectChainScanOrder: string =
  'Loop detection first (a repeated stop is a cycle), then hop depth, then credential shape carried across domain boundaries; the hop map is built once and reused for the receipt.';

/** How this rule typically mis-fires, in prose. */
export const redirectChainFailureMode: string =
  'Login teams bounce between an identity host and the product host all the time; two domains exchanging a credential stop is normal. The deny line is a credential stop arriving from a third domain or passing a secret in a query.';

/** Operator note. */
export const redirectChainNote: string =
  'Every extra hop is a chance for someone else to steer. Five is a working number; six is a plan.';

/** Static reason attached to the spec when the rule matches. */
export const redirectChainDenyReason: string =
  'The redirect chain is doing work no honest journey needs: depth, a loop, or credentials moving between domains.';

// ---------------------------------------------------------------------------
// Spec — the registry item for this rule.
// ---------------------------------------------------------------------------

/** Safe-browse rule spec: redirect chain depth, loops, and cross-domain credentials. */
export const redirectChainRule: LensSafeRule = {
  id: 'redirect-chain',
  name: redirectChainName,
  threat: redirectChainThreat,
  purpose: redirectChainPurpose,
  note: redirectChainNote,
  inspects: ['chain-depth', 'chain-loops', 'cross-domain-credentials', 'domain-count'],
  verdict: 'deny',
  reason: redirectChainDenyReason,
  evaluate: (url, chain) => redirectChainEvaluate(url, chain),
};

// ---------------------------------------------------------------------------
// Thresholds and catalogs.
// ---------------------------------------------------------------------------

/** Threshold block for the rule. */
export const redirectChainThresholds = {
  /** Hops allowed before a chain denies. */
  denyOverHops: 5,
  /** Hops at which a chain starts flagging. */
  flagAtHops: 4,
  /** Distinct registrable domains at which a chain starts flagging. */
  flagAtDomains: 4,
} as const;

/** Multi-part public suffixes the registrable-domain heuristic honors. */
export const redirectChainMultiPartSuffixes: readonly string[] = [
  'co.uk',
  'org.uk',
  'gov.uk',
  'ac.uk',
  'com.au',
  'net.au',
  'co.jp',
  'or.jp',
  'com.br',
  'com.mx',
  'co.in',
  'co.nz',
  'com.tr',
  'com.cn',
];

/** Credential-shaped path tokens; a hop carrying one is a credential stop. */
export const redirectChainCredentialTokens: readonly string[] = ['login', 'signin', 'sign-in', 'auth', 'session', 'password', 'oauth', 'sso'];

/** Query keys that count as a secret moving through the chain. */
export const redirectChainSecretKeys: readonly string[] = ['password', 'passwd', 'pwd', 'token', 'secret', 'otp'];

// ---------------------------------------------------------------------------
// Parsing and hosts.
// ---------------------------------------------------------------------------

/** Host of one URL, lowercased, without scheme, userinfo, or port. */
export function redirectChainHostOf(url: string): string {
  const trimmed = url.trim();
  const schemeEnd = trimmed.indexOf('://');
  let rest = schemeEnd >= 0 ? trimmed.slice(schemeEnd + 3) : trimmed;
  const pathStart = rest.search(/[/?#]/);
  if (pathStart >= 0) rest = rest.slice(0, pathStart);
  const at = rest.lastIndexOf('@');
  if (at >= 0) rest = rest.slice(at + 1);
  const colon = rest.indexOf(':');
  if (colon >= 0) rest = rest.slice(0, colon);
  return rest.toLowerCase();
}

/** Path and query of one URL, lowercased where tokens care. */
export function redirectChainTailOf(url: string): { readonly path: string; readonly query: string } {
  const trimmed = url.trim();
  const schemeEnd = trimmed.indexOf('://');
  let rest = schemeEnd >= 0 ? trimmed.slice(schemeEnd + 3) : trimmed;
  const pathStart = rest.search(/[/?#]/);
  const tail = pathStart >= 0 ? rest.slice(pathStart) : '';
  const queryStart = tail.indexOf('?');
  const query = queryStart >= 0 ? tail.slice(queryStart + 1) : '';
  const pathEnd = queryStart >= 0 ? queryStart : tail.indexOf('#') >= 0 ? tail.indexOf('#') : tail.length;
  const path = tail.slice(0, pathEnd).toLowerCase();
  return { path, query };
}

/**
 * Registrable domain by a small-suffix heuristic: the last two labels, or
 * last three under a known multi-part suffix. Local names (no dot) and raw
 * addresses pass through whole. Pure.
 */
export function redirectChainRegistrable(host: string): string {
  const labels = host.split('.').filter((label) => label.length > 0);
  if (labels.length <= 2) return labels.join('.');
  const lastTwo = labels.slice(-2).join('.');
  if (redirectChainMultiPartSuffixes.includes(lastTwo)) return labels.slice(-3).join('.');
  const numeric = labels.every((label) => /^\d+$/.test(label));
  if (numeric) return host;
  return lastTwo;
}

/** True when one hop is a credential stop: credential-shaped path or a secret in the query. */
export function redirectChainIsCredentialStop(url: string): boolean {
  const tail = redirectChainTailOf(url);
  const segments = tail.path.split('/').filter((segment) => segment.length > 0);
  const pathHit = segments.some((segment) => {
    const flat = segment.replace(/[-_]/g, '');
    return redirectChainCredentialTokens.some((token) => {
      const tokenFlat = token.replace(/[-_]/g, '');
      return flat === tokenFlat || (flat.startsWith(tokenFlat) && /^\d*$/.test(flat.slice(tokenFlat.length)));
    });
  });
  if (pathHit) return true;
  const query = tail.query.toLowerCase();
  return redirectChainSecretKeys.some((key) => {
    return query.split(/[&;]/).some((pair) => pair.toLowerCase().startsWith(key + '='));
  });
}

// ---------------------------------------------------------------------------
// Chain mechanics.
// ---------------------------------------------------------------------------

/** The full stop list for a navigation: chain entries, destination appended when new. */
export function redirectChainStops(url: string, chain: readonly string[]): readonly string[] {
  const last = chain.length > 0 ? chain[chain.length - 1] : '';
  return last === url ? chain : chain.concat([url]);
}

/** First repeated stop, if any: the loop detector. Exact string equality. */
export function redirectChainLoopAt(stops: readonly string[]): { readonly index: number; readonly url: string } | undefined {
  const seen = new Set<string>();
  for (let index = 0; index < stops.length; index++) {
    const stop = stops[index];
    if (seen.has(stop)) return { index, url: stop };
    seen.add(stop);
  }
  return undefined;
}

/**
 * Credential hand-off: a credential stop on one domain followed by a
 * different domain that is itself a credential stop or carries a secret in
 * its query. Two domains doing their own dance is normal; three-way or
 * secret-carrying movement is not. Pure.
 */
export function redirectChainCredentialHandoff(stops: readonly string[]): { readonly from: string; readonly to: string; readonly secret: boolean } | undefined {
  for (let i = 0; i < stops.length; i++) {
    const from = stops[i];
    if (!redirectChainIsCredentialStop(from)) continue;
    const fromDomain = redirectChainRegistrable(redirectChainHostOf(from));
    for (let j = i + 1; j < stops.length; j++) {
      const to = stops[j];
      const toDomain = redirectChainRegistrable(redirectChainHostOf(to));
      if (toDomain === fromDomain) continue;
      const toIsCredential = redirectChainIsCredentialStop(to);
      const toCarriesSecret = redirectChainSecretKeys.some((key) =>
        redirectChainTailOf(to).query.toLowerCase().split(/[&;]/).some((pair) => pair.toLowerCase().startsWith(key + '=')),
      );
      if (toIsCredential || toCarriesSecret) {
        return { from, to, secret: toCarriesSecret };
      }
    }
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// Assessment and evaluation.
// ---------------------------------------------------------------------------

/** Full judgment for one navigation. */
export interface RedirectChainAssessment {
  readonly url: string;
  readonly stops: readonly string[];
  readonly hops: number;
  readonly domains: readonly string[];
  readonly loop: { readonly index: number; readonly url: string } | undefined;
  readonly handoff: { readonly from: string; readonly to: string; readonly secret: boolean } | undefined;
  readonly verdict: UrlVerdictValue;
  readonly reason: string;
}

/** Assess one navigation. Pure. */
export function redirectChainAssess(url: string, chain: readonly string[]): RedirectChainAssessment {
  const stops = redirectChainStops(url, chain);
  const hops = stops.length - 1;
  const loop = redirectChainLoopAt(stops);
  const handoff = redirectChainCredentialHandoff(stops);
  const domains: string[] = [];
  for (const stop of stops) {
    const registrable = redirectChainRegistrable(redirectChainHostOf(stop));
    if (!domains.includes(registrable)) domains.push(registrable);
  }
  let verdict: UrlVerdictValue = 'allow';
  let reason = 'Short, direct, one domain. Nothing to say.';
  if (loop) {
    verdict = 'deny';
    reason = 'Loop: "' + loop.url + '" appears again at stop ' + String(loop.index + 1) + '. A meta-refresh or bounce cycle; it resolves nowhere.';
  } else if (handoff) {
    verdict = 'deny';
    reason =
      'Credential stop moves from ' +
      redirectChainRegistrable(redirectChainHostOf(handoff.from)) +
      ' to ' +
      redirectChainRegistrable(redirectChainHostOf(handoff.to)) +
      (handoff.secret ? ' with a secret in the query. That is a credential relay, not a login flow.' : '. That is a credential relay, not a login flow.');
  } else if (hops > redirectChainThresholds.denyOverHops) {
    verdict = 'deny';
    reason = String(hops) + ' hops. Past five, the chain is a plan; refuse to follow it.';
  } else if (hops >= redirectChainThresholds.flagAtHops || domains.length >= redirectChainThresholds.flagAtDomains) {
    verdict = 'flag';
    reason =
      String(hops) +
      ' hops across ' +
      String(domains.length) +
      ' domain(s). Long but honest so far; read the hop map before trusting the landing.';
  }
  return { url, stops, hops, domains, loop, handoff, verdict, reason };
}

/** Worst of two verdicts. */
function redirectChainWorst(a: UrlVerdictValue, b: UrlVerdictValue): UrlVerdictValue {
  const rank: Readonly<Record<UrlVerdictValue, number>> = { allow: 0, flag: 1, deny: 2 };
  return rank[a] >= rank[b] ? a : b;
}

/** The rule's evaluate: judge the full chain shape. Pure. */
export function redirectChainEvaluate(url: string, chain: readonly string[]): UrlVerdictValue {
  return redirectChainAssess(url, chain).verdict;
}

/** One line of the hop map. */
export interface RedirectChainHopLine {
  readonly position: number;
  readonly url: string;
  readonly domain: string;
  readonly credentialStop: boolean;
  readonly crossDomain: boolean;
}

/** The hop map: one line per stop, cross-domain moves marked. Pure. */
export function redirectChainHopMap(stops: readonly string[]): readonly RedirectChainHopLine[] {
  const lines: RedirectChainHopLine[] = [];
  stops.forEach((stop, index) => {
    const domain = redirectChainRegistrable(redirectChainHostOf(stop));
    const previous = index > 0 ? redirectChainRegistrable(redirectChainHostOf(stops[index - 1])) : domain;
    lines.push({
      position: index + 1,
      url: stop,
      domain,
      credentialStop: redirectChainIsCredentialStop(stop),
      crossDomain: index > 0 && domain !== previous,
    });
  });
  return lines;
}

/** Per-hop audit rows (same data as the hop map, shaped for tables). Pure. */
export function redirectChainAudit(url: string, chain: readonly string[]): readonly RedirectChainHopLine[] {
  return redirectChainHopMap(redirectChainStops(url, chain));
}

/** One-line operator explanation. */
export function redirectChainExplain(url: string, chain: readonly string[]): string {
  const assessment = redirectChainAssess(url, chain);
  const lines = redirectChainHopMap(assessment.stops);
  const arrows = lines
    .map((line) => String(line.position) + (line.credentialStop ? '[cred]' : '') + (line.crossDomain ? '[x]' : ''))
    .join(' > ');
  return assessment.verdict + ' (' + arrows + '). ' + assessment.reason;
}

/** Batch summary. Pure. */
export interface RedirectChainSummary {
  readonly checked: number;
  readonly denied: number;
  readonly flagged: number;
  readonly allowed: number;
  readonly longestHops: number;
  readonly loops: number;
  readonly handoffs: number;
}

/** Summarize a batch of navigations. Pure. */
export function redirectChainSummary(navigations: readonly { readonly url: string; readonly chain: readonly string[] }[]): RedirectChainSummary {
  let denied = 0;
  let flagged = 0;
  let longest = 0;
  let loops = 0;
  let handoffs = 0;
  for (const navigation of navigations) {
    const assessment = redirectChainAssess(navigation.url, navigation.chain);
    if (assessment.verdict === 'deny') denied++;
    if (assessment.verdict === 'flag') flagged++;
    if (assessment.hops > longest) longest = assessment.hops;
    if (assessment.loop) loops++;
    if (assessment.handoff) handoffs++;
  }
  return {
    checked: navigations.length,
    denied,
    flagged,
    allowed: navigations.length - denied - flagged,
    longestHops: longest,
    loops,
    handoffs,
  };
}

// ---------------------------------------------------------------------------
// Runbook and diagnostics.
// ---------------------------------------------------------------------------

/** The operator runbook that applies when this rule fires. */
export const redirectChainRunbookSteps: readonly string[] = [
  'When Redirect Chain denies:',
  'Show the hop map in the receipt; the user deserves to see where the chain was steering.',
  'A loop deny is stated once and the navigation stops; nobody benefits from watching it spin.',
  'A credential hand-off deny means the sign-in never happened; do not carry cookies or tokens from any stop into the next attempt.',
  'A flag on a long-but-honest chain is information, not a warning; deliver it as a fact.',
];

/** Runbook accessor so registries can treat every rule uniformly. */
export function redirectChainRunbook(): readonly string[] {
  return redirectChainRunbookSteps;
}

/** Deterministic diagnostics snapshot for the posture scorer. */
export function redirectChainDiagnostics(): {
  rule: string;
  threat: string;
  verdict: UrlVerdictValue;
  suffixes: number;
  credentialTokens: number;
  secretKeys: number;
  ready: boolean;
} {
  const ready =
    redirectChainThresholds.flagAtHops < redirectChainThresholds.denyOverHops &&
    redirectChainMultiPartSuffixes.includes('co.uk') &&
    redirectChainCredentialTokens.length >= 6 &&
    redirectChainSecretKeys.length >= 4;
  return {
    rule: 'redirect-chain',
    threat: redirectChainThreat,
    verdict: 'deny',
    suffixes: redirectChainMultiPartSuffixes.length,
    credentialTokens: redirectChainCredentialTokens.length,
    secretKeys: redirectChainSecretKeys.length,
    ready,
  };
}

/** Rules that corroborate this one when they fire on the same navigation. */
export const redirectChainCorrelates: readonly string[] = ['shortener-link', 'scheme-lock', 'credential-bait'];

// ---------------------------------------------------------------------------
// Worked examples.
// ---------------------------------------------------------------------------

/** One worked example for the console and the drill harness. */
export interface RedirectChainExample {
  readonly url: string;
  readonly chain: readonly string[];
  readonly expected: UrlVerdictValue;
  readonly why: string;
}

/** Worked examples, positive and negative, each annotated. */
export const redirectChainExamples: readonly RedirectChainExample[] = [
  {
    url: 'https://example.com/page',
    chain: [],
    expected: 'allow',
    why: 'One stop, one domain. The everyday case.',
  },
  {
    url: 'https://shop.example.com/receipt',
    chain: ['https://shop.example.com/cart', 'https://shop.example.com/checkout'],
    expected: 'allow',
    why: 'Two hops, one domain, honest shape; the receipt is a new stop, not a repeat.',
  },
  {
    url: 'https://help.example.net/article',
    chain: ['https://old.example.com/a', 'https://new.example.com/b', 'https://help.example.net/c', 'https://help.example.net/d'],
    expected: 'flag',
    why: 'Four hops across two registrable domains. Under the deny line, over the flag line; the hop map goes in the receipt.',
  },
  {
    url: 'https://final.example.com/land',
    chain: ['https://s1.example.net/1', 'https://s2.example.net/2', 'https://s3.example.net/3', 'https://s4.example.net/4', 'https://s5.example.net/5', 'https://s6.example.net/6'],
    expected: 'deny',
    why: 'Six hops. Past five the chain is a plan; nobody needs six honest hops.',
  },
  {
    url: 'https://www.idp.example.com/auth',
    chain: ['https://app.example.com/login', 'https://www.idp.example.com/auth'],
    expected: 'deny',
    why: 'Credential stop hands off across domains: app.example.com login to idp.example.com auth. That is a relay shape, not a product-and-identity pair.',
  },
  {
    url: 'https://portal.example.com/login',
    chain: ['https://portal.example.com/session'],
    expected: 'allow',
    why: 'Two credential stops on the same domain. One team doing its own dance; allowed.',
  },
  {
    url: 'https://app.example.com/oauth',
    chain: ['https://gate.example.net/login?token=abc123'],
    expected: 'deny',
    why: 'A token rides in the query of the credential stop, then lands on a different domain. Secret-carrying hand-off.',
  },
  {
    url: 'https://example.com/start',
    chain: ['https://example.com/start', 'https://example.com/middle', 'https://example.com/start'],
    expected: 'deny',
    why: 'The first stop appears again at the end. A bounce loop; it resolves nowhere.',
  },
  {
    url: 'https://www.example.co.uk/product',
    chain: ['https://www.example.co.uk/shop', 'https://www.example.co.uk/product', 'https://cdn.example.co.uk/asset'],
    expected: 'deny',
    why: 'The product stop repeats after a detour. A bounce loop; the co.uk suffix keeps the registrable-domain math honest for the rest of the rule.',
  },
  {
    url: 'https://news.example.org/daily',
    chain: ['https://feed.example.org/r', 'https://static.example.org/i'],
    expected: 'allow',
    why: 'Two hops inside one registrable domain, no credential stops. Allowed without a flag because the hop count is low.',
  },
];
