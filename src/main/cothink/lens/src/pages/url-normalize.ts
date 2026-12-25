/**
 * Turns whatever a page, a link list, or a person pasted into one comparable
 * address form, and says plainly what it had to fix on the way.
 */

import type { UrlNormalForm } from '../types';

// ---------------------------------------------------------------------------
// Prose constants.
// ---------------------------------------------------------------------------

/** Display name. */
export const urlNormalizeName: string = 'URL Normalizer';

/** What the module is for, in one sentence. */
export const urlNormalizePurpose: string =
  'Turns any input that claims to be an address into one comparable normal form, and records every repair it made along the way.';

/** Operator note. */
export const urlNormalizeNote: string =
  'Normalization is not judgment. A messy URL is not a dangerous URL; the rules in this family decide that. This module only makes addresses comparable.';

/** The scheme assumed when the input names none. */
export const urlNormalizeDefaultScheme: string = 'https';

/** Where normalization stops and judgment begins, in prose. */
export const urlNormalizeScope: string =
  'This module repairs form, never meaning. It does not follow redirects, resolve names, or decide trust; it produces the string the other rules judge.';

/** How issues are reported, so callers can match on stable prefixes. */
export const urlNormalizeIssueFormat: string =
  'Each issue reads "code: sentence." so callers can match on the code prefix and show the sentence to the operator as written.';

/** Why the fragment is kept out of the normalized form, in prose. */
export const urlNormalizeFragmentNote: string =
  'The fragment points at a place inside a page, not at the page. Two addresses that differ only by fragment are the same resource.';

// ---------------------------------------------------------------------------
// Default ports.
// ---------------------------------------------------------------------------

/** One default-port fact: scheme, port, and why dropping it is safe. */
export interface DefaultPortEntry {
  readonly scheme: string;
  readonly port: number;
  readonly note: string;
}

/** Schemes whose default port is dropped during normalization. */
export const DEFAULT_PORTS: readonly DefaultPortEntry[] = [
  { scheme: 'http', port: 80, note: 'Plain web; port 80 is implied by the scheme and adds nothing to comparison.' },
  { scheme: 'https', port: 443, note: 'Encrypted web; port 443 is implied by the scheme.' },
  { scheme: 'ws', port: 80, note: 'Plain socket upgrade; port 80 implied.' },
  { scheme: 'wss', port: 443, note: 'Encrypted socket upgrade; port 443 implied.' },
  { scheme: 'ftp', port: 21, note: 'Legacy transfer; port 21 implied.' },
];

/** Default port for a scheme, or null when the scheme has none recorded. */
export function defaultPortFor(scheme: string): number | null {
  if (scheme === 'http') return 80;
  if (scheme === 'https') return 443;
  if (scheme === 'ws') return 80;
  if (scheme === 'wss') return 443;
  if (scheme === 'ftp') return 21;
  return null;
}

// ---------------------------------------------------------------------------
// Scheme shapes: does the scheme carry a host at all?
// ---------------------------------------------------------------------------

/** How a scheme structures its remainder after the colon. */
export type UrlSchemeShape = 'host' | 'host-optional' | 'none';

/** One scheme-shape fact. */
export interface SchemeShapeEntry {
  readonly scheme: string;
  readonly shape: UrlSchemeShape;
  readonly note: string;
}

/** Known scheme shapes. Unknown schemes are treated as host-shaped, leniently. */
export const SCHEME_SHAPES: readonly SchemeShapeEntry[] = [
  { scheme: 'https', shape: 'host', note: 'Standard web address: authority, path, query.' },
  { scheme: 'http', shape: 'host', note: 'Standard web address without encryption.' },
  { scheme: 'ws', shape: 'host', note: 'Socket address; same authority shape as http.' },
  { scheme: 'wss', shape: 'host', note: 'Encrypted socket address; same authority shape as https.' },
  { scheme: 'ftp', shape: 'host', note: 'Legacy transfer; host and path.' },
  { scheme: 'file', shape: 'host-optional', note: 'Local disk; the host is usually empty and the path is the file.' },
  { scheme: 'mailto', shape: 'none', note: 'An email draft, not a fetch; the remainder is an address.' },
  { scheme: 'tel', shape: 'none', note: 'A phone number; no authority.' },
  { scheme: 'sms', shape: 'none', note: 'A message draft; no authority.' },
  { scheme: 'javascript', shape: 'none', note: 'Code to run in the page, not a resource; no authority.' },
  { scheme: 'vbscript', shape: 'none', note: 'Legacy code scheme; no authority.' },
  { scheme: 'data', shape: 'none', note: 'An inline payload; no authority.' },
  { scheme: 'blob', shape: 'none', note: 'An in-memory object reference; no real authority.' },
  { scheme: 'about', shape: 'none', note: 'A browser-internal target; no authority.' },
  { scheme: 'urn', shape: 'none', note: 'A name, not a locator; no authority.' },
];

/** Shape for a scheme; unknown schemes parse as host-shaped, leniently. */
export function schemeShapeFor(scheme: string): UrlSchemeShape {
  for (const entry of SCHEME_SHAPES) {
    if (entry.scheme === scheme) return entry.shape;
  }
  return 'host';
}

// ---------------------------------------------------------------------------
// Issue catalog. Codes are stable; sentences are for humans.
// ---------------------------------------------------------------------------

/** One documented issue the normalizer can record. */
export interface UrlIssueEntry {
  readonly code: string;
  readonly note: string;
}

/** Every issue this module can emit, with the sentence it emits. */
export const URL_ISSUE_CATALOG: readonly UrlIssueEntry[] = [
  { code: 'empty-input', note: 'empty-input: there was nothing to normalize.' },
  { code: 'whitespace-stripped', note: 'whitespace-stripped: interior whitespace was removed; addresses do not contain spaces.' },
  { code: 'backslash-normalized', note: 'backslash-normalized: backslashes became forward slashes.' },
  { code: 'percent-escapes-uppercased', note: 'percent-escapes-uppercased: lowercase percent escapes were uppercased so forms compare equal.' },
  { code: 'no-scheme', note: 'no-scheme: no scheme was given; https was assumed.' },
  { code: 'scheme-lowercased', note: 'scheme-lowercased: the scheme was uppercased in the input; schemes fold to lowercase.' },
  { code: 'authority-marker-missing', note: 'authority-marker-missing: the double slash after the scheme was missing; parsed leniently.' },
  { code: 'scheme-lacks-authority', note: 'scheme-lacks-authority: this scheme carries no host; the remainder was kept as the path.' },
  { code: 'fragment-dropped', note: 'fragment-dropped: the fragment was recorded but left out of the normalized form.' },
  { code: 'userinfo-present', note: 'userinfo-present: credentials sat before the host; they were dropped from the normalized form.' },
  { code: 'host-empty', note: 'host-empty: the host part was missing or empty.' },
  { code: 'ipv6-unclosed', note: 'ipv6-unclosed: a bracketed host never closed.' },
  { code: 'junk-after-ipv6', note: 'junk-after-ipv6: text followed the closing bracket that was neither empty nor a port.' },
  { code: 'port-not-numeric', note: 'port-not-numeric: the port was not a number.' },
  { code: 'port-out-of-range', note: 'port-out-of-range: the port fell outside 0 to 65535.' },
  { code: 'default-port-dropped', note: 'default-port-dropped: the port equals the scheme default and was dropped.' },
  { code: 'host-trailing-dot', note: 'host-trailing-dot: the trailing DNS-root dot was removed.' },
  { code: 'host-lowercased', note: 'host-lowercased: the host was uppercased in the input; hosts fold to lowercase.' },
  { code: 'path-dot-segments', note: 'path-dot-segments: dot segments in the path were resolved.' },
  { code: 'path-double-slash', note: 'path-double-slash: repeated slashes in the path were collapsed.' },
  { code: 'query-reordered', note: 'query-reordered: parameters were sorted by key so forms compare equal.' },
  { code: 'query-empty-pairs', note: 'query-empty-pairs: empty parameter pairs were dropped.' },
];

/** Stable issue codes as a flat list, for callers that check membership. */
export const URL_ISSUE_CODES: readonly string[] = URL_ISSUE_CATALOG.map((entry) => entry.code);

// ---------------------------------------------------------------------------
// Pipeline description, as data.
// ---------------------------------------------------------------------------

/** One documented step of the normalization pipeline. */
export interface UrlNormalizeStep {
  readonly step: string;
  readonly note: string;
}

/** The pipeline in order; normalizeUrl follows exactly this sequence. */
export const NORMALIZE_STEPS: readonly UrlNormalizeStep[] = [
  { step: 'trim', note: 'Leading and trailing whitespace go first; interior whitespace is a repair, not a given.' },
  { step: 'scheme', note: 'Detect the scheme or assume https for a bare host.' },
  { step: 'authority', note: 'Split userinfo, host, and port; credentials leave the form and land in issues.' },
  { step: 'host', note: 'Lowercase, strip the trailing dot, validate the port, drop default ports.' },
  { step: 'path', note: 'Resolve dot segments, collapse repeated slashes, guarantee the leading slash.' },
  { step: 'query', note: 'Sort parameters by key; drop empty pairs.' },
  { step: 'fragment', note: 'Record the fragment but keep it out of the normalized form.' },
  { step: 'reassemble', note: 'Rebuild the address from the clean parts, in one fixed order.' },
];

// ---------------------------------------------------------------------------
// Small pure helpers.
// ---------------------------------------------------------------------------

/** Uppercase every percent escape; returns the string and whether it changed. */
export function uppercasePercentEscapes(input: string): { readonly text: string; readonly changed: boolean } {
  const text = input.replace(/%([0-9a-fA-F]{2})/g, (_whole: string, hex: string) => '%' + hex.toUpperCase());
  return { text, changed: text !== input };
}

/** Resolve RFC-style dot segments in a path. Absolute paths stay absolute. */
export function removePathDotSegments(path: string): string {
  if (path.length === 0) return '';
  const absolute = path.startsWith('/');
  const endsWithSlash = path.endsWith('/') || path.endsWith('/.') || path.endsWith('/..');
  const segments = path.split('/');
  const out: string[] = [];
  for (const segment of segments) {
    if (segment === '.') continue;
    if (segment === '..') {
      if (out.length > 0 && out[out.length - 1] !== '..') out.pop();
      continue;
    }
    out.push(segment);
  }
  let joined = out.join('/');
  if (absolute && !joined.startsWith('/')) joined = '/' + joined;
  if (endsWithSlash && !joined.endsWith('/')) joined = joined + '/';
  return joined;
}

/** Sort query parameters by key. Stable: equal keys keep their input order. */
export function sortQueryPairs(query: string): {
  readonly query: string;
  readonly reordered: boolean;
  readonly droppedEmptyPairs: number;
} {
  if (query.length === 0) return { query: '', reordered: false, droppedEmptyPairs: 0 };
  const pairs = query.split('&');
  const kept = pairs.filter((pair) => pair.length > 0);
  const droppedEmptyPairs = pairs.length - kept.length;
  const keyed = kept.map((pair) => {
    const eq = pair.indexOf('=');
    return eq < 0 ? { key: pair, rest: '' } : { key: pair.slice(0, eq), rest: pair.slice(eq) };
  });
  const sorted = [...keyed].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  const queryOut = sorted.map((entry) => entry.key + entry.rest).join('&');
  let reordered = false;
  if (droppedEmptyPairs > 0) reordered = true;
  for (let index = 0; index < kept.length; index++) {
    if (kept[index] !== sorted[index].key + sorted[index].rest) {
      reordered = true;
      break;
    }
  }
  return { query: queryOut, reordered, droppedEmptyPairs };
}

/** Split an authority into userinfo, host, and port. Pure string work. */
export function splitAuthority(authority: string): {
  readonly userinfo: string;
  readonly host: string;
  readonly port: string;
  readonly issues: readonly string[];
} {
  const issues: string[] = [];
  let rest = authority;
  let userinfo = '';
  const at = rest.lastIndexOf('@');
  if (at >= 0) {
    userinfo = rest.slice(0, at);
    rest = rest.slice(at + 1);
    issues.push('userinfo-present: credentials sat before the host; they were dropped from the normalized form.');
  }
  let host = '';
  let port = '';
  if (rest.startsWith('[')) {
    const close = rest.indexOf(']');
    if (close < 0) {
      return { userinfo, host: rest.toLowerCase(), port: '', issues: [...issues, 'ipv6-unclosed: a bracketed host never closed.'] };
    }
    host = rest.slice(0, close + 1).toLowerCase();
    const after = rest.slice(close + 1);
    if (after.startsWith(':')) {
      port = after.slice(1);
    } else if (after.length > 0) {
      issues.push('junk-after-ipv6: text followed the closing bracket that was neither empty nor a port; it was dropped.');
    }
  } else {
    const colon = rest.lastIndexOf(':');
    if (colon >= 0) {
      host = rest.slice(0, colon);
      port = rest.slice(colon + 1);
    } else {
      host = rest;
    }
  }
  return { userinfo, host, port, issues };
}

// ---------------------------------------------------------------------------
// The normalizer.
// ---------------------------------------------------------------------------

/** A malformed-address result: nothing judged, nothing guessed. */
function malformedUrl(raw: string, issues: readonly string[]): UrlNormalForm {
  return {
    ok: false,
    scheme: '',
    host: '',
    port: '',
    path: '',
    query: '',
    fragment: '',
    normalized: raw.trim(),
    issues,
  };
}

/**
 * Normalize one URL string into the UrlNormalForm the family shares.
 * Pure: same input, same output, every time.
 */
export function normalizeUrl(input: string): UrlNormalForm {
  const issues: string[] = [];
  let work = input.trim();
  if (work.length === 0) {
    return malformedUrl(input, ['empty-input: there was nothing to normalize.']);
  }
  if (/\s/.test(work)) {
    work = work.replace(/\s+/g, '');
    issues.push('whitespace-stripped: interior whitespace was removed; addresses do not contain spaces.');
  }
  if (work.includes('\\')) {
    work = work.replace(/\\/g, '/');
    issues.push('backslash-normalized: backslashes became forward slashes.');
  }
  if (/%[0-9a-f][0-9a-f]/.test(work)) {
    work = work.replace(/%([0-9a-fA-F]{2})/g, (_whole: string, hex: string) => '%' + hex.toUpperCase());
    issues.push('percent-escapes-uppercased: lowercase percent escapes were uppercased so forms compare equal.');
  }

  // Scheme.
  const schemeMatch = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(work);
  let scheme = '';
  let rest = '';
  if (schemeMatch === null) {
    scheme = urlNormalizeDefaultScheme;
    rest = work.startsWith('//') ? work.slice(2) : work;
    issues.push('no-scheme: no scheme was given; https was assumed.');
  } else {
    const rawScheme = schemeMatch[1];
    scheme = rawScheme.toLowerCase();
    if (rawScheme !== scheme) {
      issues.push('scheme-lowercased: the scheme was uppercased in the input; schemes fold to lowercase.');
    }
    rest = work.slice(schemeMatch[0].length);
  }

  const shape = schemeShapeFor(scheme);
  if (shape === 'none') {
    issues.push('scheme-lacks-authority: this scheme carries no host; the remainder was kept as the path.');
    return {
      ok: true,
      scheme,
      host: '',
      port: '',
      path: rest,
      query: '',
      fragment: '',
      normalized: scheme + ':' + rest,
      issues,
    };
  }

  // Fragment first: it can contain '?' that belongs to a heading anchor, not the query.
  let fragment = '';
  const hash = rest.indexOf('#');
  if (hash >= 0) {
    fragment = rest.slice(hash + 1);
    rest = rest.slice(0, hash);
    issues.push('fragment-dropped: the fragment was recorded but left out of the normalized form.');
  }

  // Query.
  let queryRaw = '';
  const question = rest.indexOf('?');
  if (question >= 0) {
    queryRaw = rest.slice(question + 1);
    rest = rest.slice(0, question);
  }

  // Authority and path.
  let authority = rest;
  let path = '';
  if (rest.startsWith('//')) {
    rest = rest.slice(2);
    authority = rest;
    const slash = rest.indexOf('/');
    if (slash >= 0) {
      authority = rest.slice(0, slash);
      path = rest.slice(slash);
    }
  } else {
    if (schemeMatch !== null) {
      issues.push('authority-marker-missing: the double slash after the scheme was missing; parsed leniently.');
    }
    const slash = rest.indexOf('/');
    if (slash >= 0) {
      authority = rest.slice(0, slash);
      path = rest.slice(slash);
    } else {
      authority = rest;
    }
  }

  // Userinfo, host, port.
  const authorityParts = splitAuthority(authority);
  issues.push(...authorityParts.issues);
  let host = authorityParts.host;
  let port = authorityParts.port;
  if (host.length === 0 && shape === 'host') {
    return malformedUrl(input, [...issues, 'host-empty: the host part was missing or empty.']);
  }
  if (port.length > 0) {
    if (!/^\d+$/.test(port)) {
      return malformedUrl(input, [...issues, 'port-not-numeric: the port was not a number.']);
    }
    const portNumber = Number(port);
    if (portNumber > 65535) {
      return malformedUrl(input, [...issues, 'port-out-of-range: the port fell outside 0 to 65535.']);
    }
    const defaultPort = defaultPortFor(scheme);
    if (defaultPort !== null && portNumber === defaultPort) {
      port = '';
      issues.push('default-port-dropped: the port equals the scheme default and was dropped.');
    }
  }

  // Host shaping.
  const lowered = host.toLowerCase();
  if (lowered !== host) {
    issues.push('host-lowercased: the host was uppercased in the input; hosts fold to lowercase.');
  }
  host = lowered;
  if (!host.startsWith('[') && host.endsWith('.')) {
    host = host.slice(0, -1);
    issues.push('host-trailing-dot: the trailing DNS-root dot was removed.');
  }

  // Path shaping.
  if (path.length === 0) path = '/';
  if (path.includes('//')) {
    path = path.replace(/\/{2,}/g, '/');
    issues.push('path-double-slash: repeated slashes in the path were collapsed.');
  }
  const beforeDots = path;
  path = removePathDotSegments(path);
  if (path !== beforeDots) {
    issues.push('path-dot-segments: dot segments in the path were resolved.');
  }

  // Query shaping.
  let query = '';
  if (queryRaw.length > 0) {
    const shaped = sortQueryPairs(queryRaw);
    query = shaped.query;
    if (shaped.droppedEmptyPairs > 0) {
      issues.push('query-empty-pairs: empty parameter pairs were dropped.');
    }
    if (shaped.reordered) {
      issues.push('query-reordered: parameters were sorted by key so forms compare equal.');
    }
  }

  const normalized = scheme + '://' + host + (port.length > 0 ? ':' + port : '') + path + (query.length > 0 ? '?' + query : '');
  return {
    ok: true,
    scheme,
    host,
    port,
    path,
    query,
    fragment,
    normalized,
    issues,
  };
}

// ---------------------------------------------------------------------------
// Convenience views over the normal form.
// ---------------------------------------------------------------------------

/** Extract the stable code of each issue string. */
export function urlIssueCodes(form: UrlNormalForm): readonly string[] {
  return form.issues.map((issue) => {
    const colon = issue.indexOf(':');
    return colon < 0 ? issue : issue.slice(0, colon);
  });
}

/** Does this normal form carry an issue with the given code? */
export function hasUrlIssue(form: UrlNormalForm, code: string): boolean {
  return urlIssueCodes(form).includes(code);
}

/** Do two addresses name the same resource once normalized? */
export function sameResource(a: string, b: string): boolean {
  const left = normalizeUrl(a);
  const right = normalizeUrl(b);
  if (!left.ok || !right.ok) return false;
  return left.normalized === right.normalized;
}

/** Normalize a list of addresses, order preserved. */
export function normalizeUrlList(inputs: readonly string[]): readonly UrlNormalForm[] {
  return inputs.map((input) => normalizeUrl(input));
}

/** Deduplicate addresses by their normalized form; first occurrence wins. */
export function dedupeNormalized(inputs: readonly string[]): readonly string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const input of inputs) {
    const form = normalizeUrl(input);
    const key = form.ok ? form.normalized : input.trim();
    if (key.length === 0) continue;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(key);
  }
  return out;
}

/** One-line prose summary of a normal form, for logs and the reader pane. */
export function urlNormalizeBrief(form: UrlNormalForm): string {
  if (!form.ok) return 'Unusable address: ' + form.issues.join(' ');
  const repairs = form.issues.length === 0 ? 'no repairs needed' : String(form.issues.length) + ' repair(s): ' + urlIssueCodes(form).join(', ');
  return form.normalized + ' (' + repairs + ')';
}

// ---------------------------------------------------------------------------
// Worked examples, positive and negative, each annotated.
// ---------------------------------------------------------------------------

/** One worked example for the normalizer. */
export interface UrlNormalizeExample {
  readonly input: string;
  readonly ok: boolean;
  readonly expectedNormalized: string;
  readonly expectedIssues: readonly string[];
  readonly why: string;
}

/** Examples the console and the drill harness render; expectations are exact. */
export const urlNormalizeExamples: readonly UrlNormalizeExample[] = [
  {
    input: 'HTTPS://Example.COM:443/a/./b/../c?z=1&y=2#top',
    ok: true,
    expectedNormalized: 'https://example.com/a/c?y=2&z=1',
    expectedIssues: ['scheme-lowercased', 'host-lowercased', 'default-port-dropped', 'path-dot-segments', 'query-reordered', 'fragment-dropped'],
    why: 'Every cosmetic mess at once: scheme case, host case, implied port, dot segments, unsorted query, and a fragment that names a place in the page, not the page.',
  },
  {
    input: 'example.test/docs',
    ok: true,
    expectedNormalized: 'https://example.test/docs',
    expectedIssues: ['no-scheme'],
    why: 'A bare host with no scheme gets https assumed; that is the default a person almost always means.',
  },
  {
    input: 'http://example.test:80/',
    ok: true,
    expectedNormalized: 'http://example.test/',
    expectedIssues: ['default-port-dropped'],
    why: 'Port 80 is what http means already; keeping it would split one resource into two strings.',
  },
  {
    input: '//cdn.example.test/lib.js',
    ok: true,
    expectedNormalized: 'https://cdn.example.test/lib.js',
    expectedIssues: ['no-scheme'],
    why: 'Protocol-relative form inherits https as the assumed scheme rather than being rejected.',
  },
  {
    input: 'admin:pw@shop.test/login',
    ok: true,
    expectedNormalized: 'https://shop.test/login',
    expectedIssues: ['no-scheme', 'userinfo-present'],
    why: 'Credentials before the host parse cleanly, but they never survive into the normalized form; the issue record is the receipt.',
  },
  {
    input: 'https://example.test/dir//double/',
    ok: true,
    expectedNormalized: 'https://example.test/dir/double/',
    expectedIssues: ['path-double-slash'],
    why: 'Repeated slashes are server noise; one canonical path per resource.',
  },
  {
    input: 'https://example.test/up/../down',
    ok: true,
    expectedNormalized: 'https://example.test/down',
    expectedIssues: ['path-dot-segments'],
    why: 'Dot segments resolve the way a filesystem would; the server never sees them.',
  },
  {
    input: 'https://example.test:99999/',
    ok: false,
    expectedNormalized: 'https://example.test:99999/',
    expectedIssues: ['port-out-of-range'],
    why: 'A port above 65535 cannot exist; the normalizer refuses rather than guess.',
  },
  {
    input: 'https://',
    ok: false,
    expectedNormalized: 'https://',
    expectedIssues: ['host-empty'],
    why: 'A scheme with no host names nothing; refusal beats a made-up address.',
  },
  {
    input: 'mailto:z@example.test',
    ok: true,
    expectedNormalized: 'mailto:z@example.test',
    expectedIssues: ['scheme-lacks-authority'],
    why: 'Non-fetch schemes have no host to shape; the remainder passes through as the path and the rule family judges the scheme itself.',
  },
];

// ---------------------------------------------------------------------------
// Diagnostics.
// ---------------------------------------------------------------------------

/** Deterministic diagnostics snapshot for the family posture scorer. */
export function urlNormalizeDiagnostics(): {
  readonly module: string;
  readonly steps: number;
  readonly issueCodes: number;
  readonly defaultScheme: string;
  readonly ready: boolean;
} {
  const ready =
    NORMALIZE_STEPS.length === 8 &&
    URL_ISSUE_CATALOG.every((entry) => entry.code.length > 0 && entry.note.startsWith(entry.code)) &&
    defaultPortFor('https') === 443;
  return {
    module: 'url-normalize',
    steps: NORMALIZE_STEPS.length,
    issueCodes: URL_ISSUE_CATALOG.length,
    defaultScheme: urlNormalizeDefaultScheme,
    ready,
  };
}
