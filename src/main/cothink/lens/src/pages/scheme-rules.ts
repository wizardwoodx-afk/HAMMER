/**
 * Judges the transport scheme before anything else: what the address is made
 * of decides what it can do, and some schemes are simply not fetches.
 */

import type { LensUrlRule, UrlVerdictValue } from '../types';
import { normalizeUrl } from './url-normalize';

// ---------------------------------------------------------------------------
// Prose constants.
// ---------------------------------------------------------------------------

/** Display name. */
export const schemeRuleName: string = 'Scheme Gate';

/** Threat class this rule defends against. */
export const schemeRuleThreat: string = 'transport and execution risk';

/** What this rule watches for. */
export const schemeRulePurpose: string =
  'Judges the transport scheme first: encrypted web passes, cleartext and local-disk schemes flag for review, and code-bearing or opaque schemes are denied outright.';

/** Where the rule looks first, in prose. */
export const schemeRuleScanOrder: string =
  'Scheme before host, host before path. A bad scheme makes everything after it irrelevant; javascript:example.test is code no matter how honest the host looks.';

/** How this rule typically mis-fires, in prose. */
export const schemeRuleFailureMode: string =
  'The gate is deliberately strict about unknown schemes. A new scheme will deny until it is added to the catalog, which is the correct direction to err for a browser.';

/** Operator note. */
export const schemeRuleNote: string =
  'The verdict field on this spec names the strongest action the rule can take (deny); evaluate() returns the verdict the specific scheme earns.';

/** Why unknown schemes deny, in prose. */
export const schemeRuleUnknownNote: string =
  'An unknown scheme is a feature the engine has not agreed to carry. Denial is the polite answer; a human can widen the catalog deliberately.';

/** What this rule refuses to decide, in prose. */
export const schemeRuleScopeNote: string =
  'The gate judges transport only. A trusted https host with a hostile path is the path rule problem; a javascript address with a friendly name is still code, and stays denied.';

// ---------------------------------------------------------------------------
// Scheme stance catalog.
// ---------------------------------------------------------------------------

/** What this family thinks of one scheme. */
export type SchemeStance = 'allow' | 'flag' | 'deny';

/** One catalog entry: a scheme, its stance, and the reasoning. */
export interface SchemeStanceEntry {
  readonly scheme: string;
  readonly stance: SchemeStance;
  readonly note: string;
}

/** The scheme catalog. This list, not habit, decides what the browser will open. */
export const SCHEME_STANCES: readonly SchemeStanceEntry[] = [
  {
    scheme: 'https',
    stance: 'allow',
    note: 'Encrypted transport with server identity. The default a page fetch may use.',
  },
  {
    scheme: 'http',
    stance: 'flag',
    note: 'Cleartext transport. Fine for reading, wrong for credentials; upgrade to https when the host offers it.',
  },
  {
    scheme: 'file',
    stance: 'flag',
    note: 'Addresses the local disk. A page must never pivot the browser into file reads; flagged, and the operator decides.',
  },
  {
    scheme: 'ftp',
    stance: 'flag',
    note: 'Legacy cleartext transfer. Rarely what anyone meant; flagged so the operator can confirm.',
  },
  {
    scheme: 'ws',
    stance: 'flag',
    note: 'Cleartext socket upgrade. The encrypted wss form exists; this one flags.',
  },
  {
    scheme: 'wss',
    stance: 'allow',
    note: 'Encrypted socket transport. Allowed for pages that legitimately hold a socket open.',
  },
  {
    scheme: 'mailto',
    stance: 'allow',
    note: 'Opens a compose window; no fetch, no code. Not a transport risk.',
  },
  {
    scheme: 'tel',
    stance: 'allow',
    note: 'Dials a number; no fetch, no code. Harmless from a browser standpoint.',
  },
  {
    scheme: 'sms',
    stance: 'allow',
    note: 'Opens a message draft; no fetch, no code.',
  },
  {
    scheme: 'javascript',
    stance: 'deny',
    note: 'Runs script in the page context instead of fetching. Navigation to it is always denied.',
  },
  {
    scheme: 'vbscript',
    stance: 'deny',
    note: 'Legacy script execution scheme; denied outright, no exceptions.',
  },
  {
    scheme: 'data',
    stance: 'deny',
    note: 'Inline payloads dodge origin checks; a classic injection vehicle. Denied.',
  },
  {
    scheme: 'blob',
    stance: 'deny',
    note: 'In-memory object references. Legitimate apps use them; so does malware. Denied for navigation.',
  },
  {
    scheme: 'about',
    stance: 'deny',
    note: 'Browser-internal targets such as blank or settings pages. Not a web resource; denied for fetches.',
  },
  {
    scheme: 'chrome',
    stance: 'deny',
    note: 'Browser-internal pages. Out of scope for the engine; denied.',
  },
  {
    scheme: 'view-source',
    stance: 'deny',
    note: 'A viewer for other addresses, not an address itself; denied for fetches.',
  },
];

/** Schemes covered by this rule, for the spec field. */
export const SCHEME_RULE_SCHEMES: readonly string[] = SCHEME_STANCES.map((entry) => entry.scheme);

/** Stance entry for a scheme, or undefined when the scheme is unknown. */
export function schemeStanceEntryFor(scheme: string): SchemeStanceEntry | undefined {
  for (const entry of SCHEME_STANCES) {
    if (entry.scheme === scheme) return entry;
  }
  return undefined;
}

/** Is the scheme in the catalog at all? */
export function isKnownScheme(scheme: string): boolean {
  return schemeStanceEntryFor(scheme) !== undefined;
}

/** Stance for a scheme; 'unknown' when the catalog is silent. */
export function schemeStanceFor(scheme: string): SchemeStance | 'unknown' {
  const entry = schemeStanceEntryFor(scheme);
  return entry === undefined ? 'unknown' : entry.stance;
}

/** Map a stance to a verdict. Unknown schemes deny; that is the whole idea. */
export function verdictForStance(stance: SchemeStance | 'unknown'): UrlVerdictValue {
  if (stance === 'allow') return 'allow';
  if (stance === 'flag') return 'flag';
  return 'deny';
}

// ---------------------------------------------------------------------------
// Upgrade hints.
// ---------------------------------------------------------------------------

/** One upgrade hint: what to say when a cleartext scheme could be encrypted. */
export interface UpgradeHintEntry {
  readonly scheme: string;
  readonly hint: string;
}

/** Hints attached to flagged schemes that have a sane upgrade path. */
export const UPGRADE_HINTS: readonly UpgradeHintEntry[] = [
  { scheme: 'http', hint: 'Upgrade hint: retry the same address as https before reading anything sensitive.' },
  { scheme: 'ws', hint: 'Upgrade hint: the same socket speaks wss; prefer it.' },
  { scheme: 'ftp', hint: 'Upgrade hint: most ftp content exists at an https mirror; look there first.' },
];

/** Upgrade hint for a scheme, or null. */
export function upgradeHintFor(scheme: string): string | null {
  for (const entry of UPGRADE_HINTS) {
    if (entry.scheme === scheme) return entry.hint;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Scan and evaluate.
// ---------------------------------------------------------------------------

/** The detailed result of one scheme scan. */
export interface SchemeRuleScan {
  readonly scheme: string;
  readonly stance: SchemeStance | 'unknown';
  readonly known: boolean;
  readonly verdict: UrlVerdictValue;
  readonly reason: string;
  readonly upgradeHint: string | null;
}

/** Full scan of one address against the scheme catalog. Pure. */
export function schemeRuleScan(url: string): SchemeRuleScan {
  const norm = normalizeUrl(url);
  if (!norm.ok) {
    return {
      scheme: '',
      stance: 'unknown',
      known: false,
      verdict: 'deny',
      reason: 'The address did not parse. A malformed address is treated as hostile, not as harmless.',
      upgradeHint: null,
    };
  }
  const scheme = norm.scheme;
  const entry = schemeStanceEntryFor(scheme);
  if (entry === undefined) {
    return {
      scheme,
      stance: 'unknown',
      known: false,
      verdict: 'deny',
      reason: 'Scheme "' + scheme + ':" is not in the catalog. ' + schemeRuleUnknownNote,
      upgradeHint: null,
    };
  }
  const verdict = verdictForStance(entry.stance);
  const hint = upgradeHintFor(scheme);
  const reason = hint === null ? entry.note : entry.note + ' ' + hint;
  return { scheme, stance: entry.stance, known: true, verdict, reason, upgradeHint: hint };
}

/** The rule entry point the family registry calls. Pure. */
export function schemeRuleEvaluate(url: string): UrlVerdictValue {
  return schemeRuleScan(url).verdict;
}

/**
 * The https form of an http address, or null when the input is not an
 * http address. Uses the normalized form, so the result is clean by
 * construction: dot segments resolved, query sorted, fragment dropped.
 */
export function schemeRuleUpgradeUrl(url: string): string | null {
  const norm = normalizeUrl(url);
  if (!norm.ok) return null;
  if (norm.scheme !== 'http') return null;
  return (
    'https://' +
    norm.host +
    (norm.port.length > 0 ? ':' + norm.port : '') +
    norm.path +
    (norm.query.length > 0 ? '?' + norm.query : '')
  );
}

/** One-line operator explanation of the verdict for one address. */
export function schemeRuleExplain(url: string): string {
  const scan = schemeRuleScan(url);
  const band = scan.verdict === 'allow' ? 'Allowed' : scan.verdict === 'flag' ? 'Flagged' : 'Denied';
  const schemePart = scan.scheme.length === 0 ? 'no scheme' : scan.scheme + ':';
  return band + ' by ' + schemeRuleName + ' (' + schemePart + '): ' + scan.reason;
}

// ---------------------------------------------------------------------------
// Consequence notes for denied schemes.
// ---------------------------------------------------------------------------

/** One denied scheme and what allowing it would actually mean. */
export interface DeniedSchemeConsequence {
  readonly scheme: string;
  readonly consequence: string;
}

/** The catalog that answers "why not?" for every denied scheme. */
export const DENIED_SCHEME_CONSEQUENCES: readonly DeniedSchemeConsequence[] = [
  { scheme: 'javascript', consequence: 'Allowing it would let any page the engine opens run its own code in the reader context; the fetch transport becomes a script runner.' },
  { scheme: 'vbscript', consequence: 'Allowing it would revive a scripting host no modern page needs; the risk is old, which is not the same as gone.' },
  { scheme: 'data', consequence: 'Allowing it would let an address carry its own payload and dodge every origin check on the way; phishing pages ship exactly this way.' },
  { scheme: 'blob', consequence: 'Allowing it would let in-memory objects navigate the browser; the object cannot be inspected before it is already open.' },
  { scheme: 'about', consequence: 'Allowing it would let a page steer the browser toward internal targets such as settings or blank states.' },
  { scheme: 'chrome', consequence: 'Allowing it would let a page address browser internals; nothing on the open web legitimately needs that.' },
  { scheme: 'view-source', consequence: 'Allowing it would turn navigation into a viewer swap mid-flight; the engine reads source through the port instead.' },
];

/** Consequence note for a denied scheme, or null when the scheme is not cataloged here. */
export function deniedSchemeConsequence(scheme: string): string | null {
  for (const entry of DENIED_SCHEME_CONSEQUENCES) {
    if (entry.scheme === scheme) return entry.consequence;
  }
  return null;
}

/** One derived row: scheme, stance, and the verdict evaluate() returns. */
export interface SchemeVerdictRow {
  readonly scheme: string;
  readonly stance: SchemeStance | 'unknown';
  readonly verdict: UrlVerdictValue;
}

/** The whole verdict table, derived from the catalog; unknown schemes included. */
export function schemeRuleVerdictTable(extraSchemes: readonly string[] = []): readonly SchemeVerdictRow[] {
  const rows: SchemeVerdictRow[] = SCHEME_STANCES.map((entry) => ({
    scheme: entry.scheme,
    stance: entry.stance,
    verdict: verdictForStance(entry.stance),
  }));
  for (const scheme of extraSchemes) {
    if (rows.some((row) => row.scheme === scheme)) continue;
    rows.push({ scheme, stance: 'unknown', verdict: verdictForStance('unknown') });
  }
  return rows;
}

/** Count summary of the catalog: allowed, flagged, denied. */
export function schemeRuleCounts(): { readonly allowed: number; readonly flagged: number; readonly denied: number } {
  let allowed = 0;
  let flagged = 0;
  let denied = 0;
  for (const entry of SCHEME_STANCES) {
    if (entry.stance === 'allow') allowed++;
    else if (entry.stance === 'flag') flagged++;
    else denied++;
  }
  return { allowed, flagged, denied };
}

// ---------------------------------------------------------------------------
// The rule spec.
// ---------------------------------------------------------------------------

/** Registry spec for this rule. */
export const schemeRule: LensUrlRule = {
  id: 'scheme',
  name: schemeRuleName,
  threat: schemeRuleThreat,
  purpose: schemeRulePurpose,
  note: schemeRuleNote,
  schemes: SCHEME_RULE_SCHEMES,
  hostPatterns: [],
  pathPatterns: [],
  verdict: 'deny',
  evaluate: schemeRuleEvaluate,
};

// ---------------------------------------------------------------------------
// Worked examples, positive and negative, each annotated.
// ---------------------------------------------------------------------------

/** One worked example for the scheme gate. */
export interface SchemeRuleExample {
  readonly url: string;
  readonly expected: UrlVerdictValue;
  readonly why: string;
}

/** Examples the console and the drill harness render; expectations are exact. */
export const schemeRuleExamples: readonly SchemeRuleExample[] = [
  {
    url: 'https://cothink.example/guide',
    expected: 'allow',
    why: 'Encrypted web with a plain path; the scheme asks nothing more of the operator.',
  },
  {
    url: 'http://cothink.example/guide',
    expected: 'flag',
    why: 'Cleartext web. Readable, but the upgrade hint fires so credentials never travel in the clear.',
  },
  {
    url: 'file:///home/z/notes/plan.md',
    expected: 'flag',
    why: 'A local disk address. Nothing here is an attack yet; the flag is what stops a page from pivoting the browser into file reads.',
  },
  {
    url: 'javascript:void(0)',
    expected: 'deny',
    why: 'Code, not a destination. The scheme alone settles it; no host inspection is even possible.',
  },
  {
    url: 'data:text/plain,hello',
    expected: 'deny',
    why: 'Inline payload. Data addresses skip origins and referrers, which is exactly why they are denied.',
  },
  {
    url: 'blob:https://cothink.example/9c1f-4b2e',
    expected: 'deny',
    why: 'An in-memory object reference. The embedded https host is decoration; the scheme is what navigates.',
  },
  {
    url: 'about:blank',
    expected: 'deny',
    why: 'Browser-internal target. Not a web resource, so the pages family refuses to fetch it.',
  },
  {
    url: 'mailto:z@example.test',
    expected: 'allow',
    why: 'A compose window, not a fetch. No transport, no code; the gate lets it pass.',
  },
  {
    url: 'wss://relay.example.test/stream',
    expected: 'allow',
    why: 'Encrypted socket transport; the allowed sibling of ws, and the reason the two are cataloged separately.',
  },
  {
    url: 'ftp://files.example.test/pub/report.pdf',
    expected: 'flag',
    why: 'Cleartext legacy transfer with an upgrade hint attached; the operator sees a suggestion before the fetch, not an error after it.',
  },
  {
    url: 'gopher://old.example/0/faq',
    expected: 'deny',
    why: 'Unknown scheme. Denial is the default for anything the catalog has not agreed to carry.',
  },
  {
    url: 'about:config',
    expected: 'deny',
    why: 'Browser internals again; the consequence catalog names what allowance would mean, and the answer is nothing good.',
  },
  {
    url: '',
    expected: 'deny',
    why: 'Nothing to normalize. A malformed or empty address denies without further thought.',
  },
];

// ---------------------------------------------------------------------------
// Correlates and diagnostics.
// ---------------------------------------------------------------------------

/** Rules that corroborate this one when they fire on the same address. */
export const schemeRuleCorrelates: readonly string[] = [
  'host-shape',
  'path-query',
];

/** What a flag from this rule usually means, for the operator runbook. */
export const schemeRuleRunbookSteps: readonly string[] = [
  'When the scheme gate flags an address:',
  'An http flag is a reading risk, not a stop sign; upgrade to https and continue if the host serves it.',
  'A file flag means the address reaches the local disk; confirm the user asked for it before anything opens.',
  'A deny from an unknown scheme means the catalog is missing a decision, not that the user is wrong; surface the scheme name.',
];

/** Deterministic diagnostics snapshot for the family posture scorer. */
export function schemeRuleDiagnostics(): {
  readonly rule: string;
  readonly threat: string;
  readonly schemes: number;
  readonly allowed: number;
  readonly flagged: number;
  readonly denied: number;
  readonly ready: boolean;
} {
  const counts = schemeRuleCounts();
  const ready =
    SCHEME_STANCES.length === counts.allowed + counts.flagged + counts.denied &&
    verdictForStance('unknown') === 'deny' &&
    DENIED_SCHEME_CONSEQUENCES.length === counts.denied;
  return {
    rule: schemeRule.id,
    threat: schemeRuleThreat,
    schemes: SCHEME_STANCES.length,
    allowed: counts.allowed,
    flagged: counts.flagged,
    denied: counts.denied,
    ready,
  };
}
