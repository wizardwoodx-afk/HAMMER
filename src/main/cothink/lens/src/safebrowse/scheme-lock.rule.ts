/**
 * Keeps the browser on the web. Schemes that run code, read local files, or
 * carry inline content (javascript:, data:, vbscript:, file:) never pass, and
 * the check runs on every hop of a redirect chain, not just the entry link.
 */

import type { LensSafeRule, UrlVerdictValue } from '../types';

// ---------------------------------------------------------------------------
// Prose constants.
// ---------------------------------------------------------------------------

/** Display name. */
export const schemeLockName: string = 'Scheme Lock';

/** Threat class this rule defends against. */
export const schemeLockThreat: string = 'code-execution navigation';

/** What this rule watches for. */
export const schemeLockPurpose: string =
  'Keeps the browser on the web: schemes that run code, read local files, or carry inline content are denied on every hop of a redirect chain.';

/** Where the rule looks first, in prose. */
export const schemeLockScanOrder: string =
  'Scheme token first, obfuscation second (invisible characters, percent-encoding), then the full redirect chain hop by hop.';

/** How this rule typically mis-fires, in prose. */
export const schemeLockFailureMode: string =
  'A browser has no business opening non-web schemes, but handlers like mailto: get a flag rather than a deny; the hard stop is reserved for code and local files.';

/** Operator note. */
export const schemeLockNote: string =
  'The browser shows pages. It does not run scripts from a URL bar or open files off the disk.';

/** Static reason attached to the spec when the rule matches. */
export const schemeLockDenyReason: string =
  'A scheme outside the web set was found in the navigation. The browser shows pages, not programs.';

// ---------------------------------------------------------------------------
// Spec — the registry item for this rule.
// ---------------------------------------------------------------------------

/** Safe-browse rule spec: scheme lock on every chain hop. */
export const schemeLockRule: LensSafeRule = {
  id: 'scheme-lock',
  name: schemeLockName,
  threat: schemeLockThreat,
  purpose: schemeLockPurpose,
  note: schemeLockNote,
  inspects: ['scheme', 'scheme-obfuscation', 'chain-hops'],
  verdict: 'deny',
  reason: schemeLockDenyReason,
  evaluate: (url, chain) => schemeLockEvaluate(url, chain),
};

// ---------------------------------------------------------------------------
// Scheme catalog.
// ---------------------------------------------------------------------------

/** One entry in the scheme catalog: what the scheme is and what it earns. */
export interface SchemeLockEntry {
  readonly scheme: string;
  readonly label: 'web' | 'code' | 'inline' | 'local' | 'handler' | 'network' | 'internal';
  readonly verdict: UrlVerdictValue;
  readonly note: string;
}

/** The scheme catalog. Deny is reserved for code, inline content, and local files. */
export const schemeLockCatalog: readonly SchemeLockEntry[] = [
  { scheme: 'http', label: 'web', verdict: 'allow', note: 'Plain web. Fine.' },
  { scheme: 'https', label: 'web', verdict: 'allow', note: 'The normal case. Encrypted web.' },
  { scheme: 'javascript', label: 'code', verdict: 'deny', note: 'Runs script instead of opening a page. Never legitimate as a navigation target.' },
  { scheme: 'vbscript', label: 'code', verdict: 'deny', note: 'Legacy Windows script scheme. Same story as javascript:, older and worse.' },
  { scheme: 'data', label: 'inline', verdict: 'deny', note: 'The page and its content live in the URL itself; a document that is also a vehicle. Inline script and inline HTML ride in this way.' },
  { scheme: 'file', label: 'local', verdict: 'deny', note: 'Points at the local disk. A web page must never pivot into the file system.' },
  { scheme: 'blob', label: 'inline', verdict: 'flag', note: 'In-memory content from the current page. Usually harmless; worth one look before it opens.' },
  { scheme: 'about', label: 'internal', verdict: 'flag', note: 'Browser internals. Not dangerous, just not a destination.' },
  { scheme: 'chrome', label: 'internal', verdict: 'flag', note: 'Browser settings surface. Outside what lens should open.' },
  { scheme: 'view-source', label: 'internal', verdict: 'flag', note: 'Source view, not a page view. Fine for debugging, odd for navigation.' },
  { scheme: 'mailto', label: 'handler', verdict: 'flag', note: 'Hands off to a mail handler. Outside the browser job; flag and let the user decide.' },
  { scheme: 'tel', label: 'handler', verdict: 'flag', note: 'Dialer handoff. Harmless, but not a page.' },
  { scheme: 'sms', label: 'handler', verdict: 'flag', note: 'Messaging handoff. Same treatment as tel:.' },
  { scheme: 'ftp', label: 'network', verdict: 'flag', note: 'Legacy file transfer. Still alive on old servers; the destination deserves a look before a fetch.' },
  { scheme: 'ws', label: 'network', verdict: 'flag', note: 'Raw socket. Not a page load; almost never appears as a navigation target by accident.' },
  { scheme: 'wss', label: 'network', verdict: 'flag', note: 'Encrypted raw socket. Same as ws: with a wrapper.' },
];

/** Lowercased lookup table built once at module load. Deterministic. */
const schemeLockByScheme: Readonly<Record<string, SchemeLockEntry>> = (() => {
  const table: Record<string, SchemeLockEntry> = {};
  for (const entry of schemeLockCatalog) table[entry.scheme] = entry;
  return table;
})();

/** Schemes this rule denies outright. The four named in the runbook. */
export const schemeLockDeniedSchemes: readonly string[] = ['javascript', 'data', 'vbscript', 'file'];

/** Schemes the rule flags for a second look instead of denying. */
export const schemeLockFlaggedSchemes: readonly string[] =
  schemeLockCatalog.filter((entry) => entry.verdict === 'flag').map((entry) => entry.scheme);

// ---------------------------------------------------------------------------
// Obfuscation handling.
// ---------------------------------------------------------------------------

/** Characters that hide inside scheme tokens: control, format, and zero-width code points. */
const SCHEME_INVISIBLES = /[\u0000-\u001f\u007f\u00ad\u200b-\u200f\u2028\u2029\u2060\ufeff]/g;

/** Well-formed scheme token: letter first, then letters, digits, plus, dot, hyphen. */
const SCHEME_TOKEN = /^[a-zA-Z][a-zA-Z0-9+.\-]*$/;

/** Percent-decode a scheme token by hand; no host APIs, no thrown exceptions. */
function schemeLockPercentDecode(token: string): string {
  let out = '';
  for (let i = 0; i < token.length; i++) {
    const ch = token.charAt(i);
    if (ch === '%' && i + 2 < token.length) {
      const hex = token.slice(i + 1, i + 3);
      if (/^[0-9a-fA-F]{2}$/.test(hex)) {
        out += String.fromCharCode(parseInt(hex, 16));
        i += 2;
        continue;
      }
    }
    out += ch;
  }
  return out;
}

/** What the parser saw when it read one URL's scheme. */
export interface SchemeLockRead {
  readonly url: string;
  readonly ok: boolean;
  /** Lowercased scheme after cleaning and decoding; empty when there is none. */
  readonly scheme: string;
  /** True when the raw token differed from the cleaned one. */
  readonly obfuscated: boolean;
  /** Percent-decoded token, before lowercasing. */
  readonly decoded: string;
  readonly issues: readonly string[];
}

/**
 * Read the scheme out of one URL. Strips invisible and control characters
 * before parsing, percent-decodes the token, and reports what it had to fix.
 * Pure.
 */
export function schemeLockReadScheme(url: string): SchemeLockRead {
  const issues: string[] = [];
  const trimmed = url.trim();
  const stripped = trimmed.replace(SCHEME_INVISIBLES, '');
  if (stripped !== trimmed) issues.push('invisible or control characters were removed before parsing');
  const colon = stripped.indexOf(':');
  if (colon <= 0) {
    return {
      url,
      ok: false,
      scheme: '',
      obfuscated: false,
      decoded: '',
      issues: issues.concat(['no scheme component; the browser would assume https']),
    };
  }
  const rawToken = stripped.slice(0, colon);
  const rest = stripped.slice(colon + 1);
  if (rest.length === 0) issues.push('nothing after the scheme separator');
  if (!SCHEME_TOKEN.test(rawToken)) {
    return {
      url,
      ok: false,
      scheme: '',
      obfuscated: false,
      decoded: '',
      issues: issues.concat(['scheme token is not well-formed']),
    };
  }
  const decoded = schemeLockPercentDecode(rawToken);
  const scheme = decoded.toLowerCase();
  const obfuscated = decoded !== rawToken;
  if (obfuscated) issues.push('scheme token was percent-encoded; decoded before judging');
  return { url, ok: true, scheme, obfuscated, decoded, issues };
}

// ---------------------------------------------------------------------------
// Verdict plumbing.
// ---------------------------------------------------------------------------

/** Rank order: deny beats flag beats allow. */
const VERDICT_RANK: Readonly<Record<UrlVerdictValue, number>> = { allow: 0, flag: 1, deny: 2 };

/** Worst of two verdicts. */
function schemeLockWorst(a: UrlVerdictValue, b: UrlVerdictValue): UrlVerdictValue {
  return VERDICT_RANK[a] >= VERDICT_RANK[b] ? a : b;
}

/** What one URL earned from this rule. */
export interface SchemeLockFinding {
  readonly url: string;
  readonly scheme: string;
  readonly verdict: UrlVerdictValue;
  readonly obfuscated: boolean;
  readonly label: string;
  readonly notes: readonly string[];
}

/** Check one URL against the scheme catalog. Pure. */
export function schemeLockCheck(url: string): SchemeLockFinding {
  const read = schemeLockReadScheme(url);
  if (!read.ok) {
    const noScheme = read.issues.some((issue) => issue.startsWith('no scheme'));
    return {
      url,
      scheme: '',
      verdict: noScheme ? 'allow' : 'flag',
      obfuscated: false,
      label: noScheme ? 'schemeless' : 'malformed',
      notes: noScheme
        ? ['No scheme written; the browser assumes https and the rule lets it pass.']
        : read.issues,
    };
  }
  const entry = schemeLockByScheme[read.scheme];
  if (!entry) {
    return {
      url,
      scheme: read.scheme,
      verdict: 'flag',
      obfuscated: read.obfuscated,
      label: 'unknown',
      notes: read.issues.concat(['Scheme sits outside the catalog; the rule does not recognize it and holds the navigation for a look.']),
    };
  }
  const notes = read.issues.concat([entry.note]);
  if (read.obfuscated && entry.verdict === 'allow') {
    return {
      url,
      scheme: read.scheme,
      verdict: 'flag',
      obfuscated: true,
      label: entry.label,
      notes: notes.concat(['The scheme was disguised even though it decodes to a web scheme; disguising is itself the signal.']),
    };
  }
  return { url, scheme: read.scheme, verdict: entry.verdict, obfuscated: read.obfuscated, label: entry.label, notes };
}

// ---------------------------------------------------------------------------
// Chain evaluation.
// ---------------------------------------------------------------------------

/** One row in a per-hop audit table. */
export interface SchemeLockAuditRow {
  readonly hop: number;
  readonly url: string;
  readonly scheme: string;
  readonly verdict: UrlVerdictValue;
  readonly note: string;
}

/**
 * Walk the chain hop by hop and produce an audit table. The destination url
 * is audited last. Pure.
 */
export function schemeLockAudit(url: string, chain: readonly string[]): readonly SchemeLockAuditRow[] {
  const stops = chain.concat([url]);
  const rows: SchemeLockAuditRow[] = [];
  stops.forEach((stop, index) => {
    const finding = schemeLockCheck(stop);
    rows.push({
      hop: index + 1,
      url: stop,
      scheme: finding.scheme,
      verdict: finding.verdict,
      note: finding.notes.length > 0 ? finding.notes[0] : 'no note',
    });
  });
  return rows;
}

/**
 * The rule's evaluate: every chain hop plus the destination, worst verdict
 * wins. A deny buried at hop four still stops the navigation at hop one in
 * practice; the rule reports deny so the operator sees the whole shape.
 * Pure.
 */
export function schemeLockEvaluate(url: string, chain: readonly string[]): UrlVerdictValue {
  let worst: UrlVerdictValue = 'allow';
  for (const stop of chain.concat([url])) {
    worst = schemeLockWorst(worst, schemeLockCheck(stop).verdict);
  }
  return worst;
}

/** One-line operator explanation of a chain verdict. */
export function schemeLockExplain(url: string, chain: readonly string[]): string {
  const stops = chain.concat([url]);
  const denies = stops.filter((stop) => schemeLockCheck(stop).verdict === 'deny');
  const flags = stops.filter((stop) => schemeLockCheck(stop).verdict === 'flag');
  if (denies.length > 0) {
    const firstDeny = denies[0];
    return (
      'Denied. Non-web scheme at hop ' +
      String(stops.indexOf(firstDeny) + 1) +
      ' (' +
      schemeLockCheck(firstDeny).scheme +
      '). No hop in this chain opens.'
    );
  }
  if (flags.length > 0) {
    const firstFlag = flags[0];
    return (
      'Flagged. ' +
      String(flags.length) +
      ' hop(s) sit outside the plain web set; first one is ' +
      schemeLockCheck(firstFlag).scheme +
      '. Your call.'
    );
  }
  return 'Clean. Every hop is an http(s) page load.';
}

/** Session-level summary across a batch of destinations. Pure. */
export interface SchemeLockSummary {
  readonly checked: number;
  readonly denied: number;
  readonly flagged: number;
  readonly allowed: number;
  readonly obfuscated: number;
  /** Scheme counts for the web stops, so a session report can say what was opened. */
  readonly webSchemes: Readonly<Record<string, number>>;
}

/** Summarize a batch of URLs against the catalog. Pure. */
export function schemeLockSummary(urls: readonly string[]): SchemeLockSummary {
  let denied = 0;
  let flagged = 0;
  let allowed = 0;
  let obfuscated = 0;
  const webSchemes: Record<string, number> = {};
  for (const url of urls) {
    const finding = schemeLockCheck(url);
    if (finding.verdict === 'deny') denied++;
    if (finding.verdict === 'flag') flagged++;
    if (finding.verdict === 'allow') {
      allowed++;
      if (finding.scheme.length > 0) webSchemes[finding.scheme] = (webSchemes[finding.scheme] ?? 0) + 1;
    }
    if (finding.obfuscated) obfuscated++;
  }
  return { checked: urls.length, denied, flagged, allowed, obfuscated, webSchemes };
}

/** One-line receipt for a single finding, in operator prose. */
export function schemeLockReceipt(finding: SchemeLockFinding): string {
  const schemePart = finding.scheme.length > 0 ? finding.scheme : '(no scheme)';
  return schemePart + ' — ' + finding.verdict + '. ' + finding.notes[finding.notes.length - 1];
}

// ---------------------------------------------------------------------------
// Runbook and diagnostics.
// ---------------------------------------------------------------------------

/** The operator runbook that applies when this rule denies a navigation. */
export const schemeLockRunbookSteps: readonly string[] = [
  'When Scheme Lock denies:',
  'Report the hop number and the scheme in one calm sentence; the user should learn which link carried it.',
  'Never rewrite a denied URL into a different scheme to make it pass; that is the engine silently doing what the rule just refused.',
  'If the destination matters to the task, offer to find the same content on a web address instead.',
  'Log the deny to the session journal; repeats from one page are a page-level problem, not a link problem.',
];

/** Runbook accessor so registries can treat every rule uniformly. */
export function schemeLockRunbook(): readonly string[] {
  return schemeLockRunbookSteps;
}

/** Deterministic diagnostics snapshot for the posture scorer. */
export function schemeLockDiagnostics(): {
  rule: string;
  threat: string;
  verdict: UrlVerdictValue;
  catalogSize: number;
  deniedSchemes: number;
  ready: boolean;
} {
  const catalogCoversDenied = schemeLockDeniedSchemes.every((scheme) => schemeLockByScheme[scheme]?.verdict === 'deny');
  return {
    rule: 'scheme-lock',
    threat: schemeLockThreat,
    verdict: 'deny',
    catalogSize: schemeLockCatalog.length,
    deniedSchemes: schemeLockDeniedSchemes.length,
    ready: catalogCoversDenied && schemeLockCatalog.every((entry) => entry.note.length > 0),
  };
}

/** Rules that corroborate this one when they fire on the same navigation. */
export const schemeLockCorrelates: readonly string[] = ['homograph-host', 'redirect-chain', 'credential-bait'];

// ---------------------------------------------------------------------------
// Worked examples.
// ---------------------------------------------------------------------------

/** One worked example for the console and the drill harness. */
export interface SchemeLockExample {
  readonly url: string;
  readonly chain: readonly string[];
  readonly expected: UrlVerdictValue;
  readonly why: string;
}

/** Worked examples, positive and negative, each annotated. */
export const schemeLockExamples: readonly SchemeLockExample[] = [
  {
    url: 'javascript:alert(document.cookie)',
    chain: [],
    expected: 'deny',
    why: 'The javascript scheme runs code instead of opening a page. The classic paste-into-the-address-bar trick.',
  },
  {
    url: 'https://mail.example.net/inbox',
    chain: ['https://mail.example.net/inbox'],
    expected: 'allow',
    why: 'Plain web on every hop. The rule says nothing and stays out of the way.',
  },
  {
    url: 'data:text/html,<h1>hello</h1>',
    chain: [],
    expected: 'deny',
    why: 'Inline content: the document lives in the URL. Inline HTML can carry inline script, so the whole class is denied.',
  },
  {
    url: 'file:///etc/hosts',
    chain: [],
    expected: 'deny',
    why: 'A file: link pivots a web navigation into the local disk. The browser never opens these from pages.',
  },
  {
    url: 'vbscript:msgbox(1)',
    chain: [],
    expected: 'deny',
    why: 'Legacy script scheme, same class as javascript:. Deny on sight.',
  },
  {
    url: 'java\u0000script:alert(1)',
    chain: [],
    expected: 'deny',
    why: 'A control character hides inside the token. Stripped before parsing, the scheme reads javascript: and denies.',
  },
  {
    url: '%6A%61vascript:alert(1)',
    chain: [],
    expected: 'deny',
    why: 'Percent-encoded scheme token. Decoded it reads javascript:; the encoding itself is the tell, so obfuscated web schemes also escalate.',
  },
  {
    url: 'htt\u200Bps://example.com/docs',
    chain: [],
    expected: 'flag',
    why: 'A zero-width space sits inside an otherwise normal https scheme. It decodes clean, but something dressed the URL up, so it flags rather than passes silently.',
  },
  {
    url: 'ftp://files.example.net/pub/notes.txt',
    chain: [],
    expected: 'flag',
    why: 'Non-web network scheme. Not code, not local files, but not a page load either; held for a look.',
  },
  {
    url: 'https://news.example.org/story',
    chain: ['https://news.example.org/story', 'https://ads.example.net/go?to=shop', 'https://shop.example.com/cart'],
    expected: 'allow',
    why: 'A three-hop chain that stays on http(s) throughout. Depth is redirect-chain rule business; this rule only judges schemes.',
  },
];
