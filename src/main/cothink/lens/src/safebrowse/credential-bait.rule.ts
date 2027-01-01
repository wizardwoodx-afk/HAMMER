/**
 * Login-shaped paths on hosts nobody has listed, secrets riding in query
 * strings, and verify-your-account theater. Legitimate services sit in a
 * catalog; anything else asking for credentials gets denied.
 */

import type { LensSafeRule, UrlVerdictValue } from '../types';

// ---------------------------------------------------------------------------
// Prose constants.
// ---------------------------------------------------------------------------

/** Display name. */
export const credentialBaitName: string = 'Credential Bait';

/** Threat class this rule defends against. */
export const credentialBaitThreat: string = 'credential phishing';

/** What this rule watches for. */
export const credentialBaitPurpose: string =
  'Denies login-shaped and verify-your-account paths on hosts outside the known service catalog, and refuses any URL that carries a secret in its query string.';

/** Where the rule looks first, in prose. */
export const credentialBaitScanOrder: string =
  'Query-string secrets first (they deny regardless of host), then login-shaped paths, then verify-and-recover theater, then the catalog check that decides between allow and deny.';

/** How this rule typically mis-fires, in prose. */
export const credentialBaitFailureMode: string =
  'Small services and company portals are not in any catalog. An account path on an unknown host flags rather than denies when it does not carry full login or verify shape.';

/** Operator note. */
export const credentialBaitNote: string =
  'Real login pages live at real service hosts. A login-shaped path on a host nobody has heard of is bait, and the ask is always the same: your password.';

/** Static reason attached to the spec when the rule matches. */
export const credentialBaitDenyReason: string =
  'A credential-asking page on an unlisted host. Real services do not collect passwords through names like this.';

// ---------------------------------------------------------------------------
// Spec — the registry item for this rule.
// ---------------------------------------------------------------------------

/** Safe-browse rule spec: credential bait detection. */
export const credentialBaitRule: LensSafeRule = {
  id: 'credential-bait',
  name: credentialBaitName,
  threat: credentialBaitThreat,
  purpose: credentialBaitPurpose,
  note: credentialBaitNote,
  inspects: ['path', 'query', 'host-catalog', 'chain-hops'],
  verdict: 'deny',
  reason: credentialBaitDenyReason,
  evaluate: (url, chain) => credentialBaitEvaluate(url, chain),
};

// ---------------------------------------------------------------------------
// Known service catalog.
// ---------------------------------------------------------------------------

/** One service known to host its own login flow, with the host it does it on. */
export interface CredentialBaitServiceEntry {
  readonly host: string;
  readonly service: string;
  readonly note: string;
}

/**
 * The catalog: hosts that legitimately present login, verify, and recovery
 * flows. A host matches when it equals the entry or is a subdomain of it.
 */
export const credentialBaitServices: readonly CredentialBaitServiceEntry[] = [
  { host: 'accounts.google.com', service: 'Google', note: 'Google sign-in lives here and only here.' },
  { host: 'myaccount.google.com', service: 'Google', note: 'Google account management surface.' },
  { host: 'login.microsoftonline.com', service: 'Microsoft', note: 'Microsoft work and personal sign-in.' },
  { host: 'login.live.com', service: 'Microsoft', note: 'Consumer Microsoft account sign-in.' },
  { host: 'signin.aws.amazon.com', service: 'AWS', note: 'AWS console sign-in.' },
  { host: 'portal.azure.com', service: 'Azure', note: 'Azure portal; session establishment happens after Microsoft sign-in.' },
  { host: 'github.com', service: 'GitHub', note: 'GitHub hosts its own login at /login on the main host.' },
  { host: 'gitlab.com', service: 'GitLab', note: 'GitLab main host carries the sign-in flow.' },
  { host: 'bitbucket.org', service: 'Bitbucket', note: 'Bitbucket main host.' },
  { host: 'www.paypal.com', service: 'PayPal', note: 'PayPal sign-in on the www host.' },
  { host: 'www.amazon.com', service: 'Amazon', note: 'Amazon retail sign-in.' },
  { host: 'www.facebook.com', service: 'Facebook', note: 'Facebook main host.' },
  { host: 'www.instagram.com', service: 'Instagram', note: 'Instagram main host.' },
  { host: 'twitter.com', service: 'X (Twitter)', note: 'Legacy host name, still resolves and signs in.' },
  { host: 'x.com', service: 'X (Twitter)', note: 'Current X host.' },
  { host: 'www.linkedin.com', service: 'LinkedIn', note: 'LinkedIn main host.' },
  { host: 'slack.com', service: 'Slack', note: 'Slack workspace sign-in on the main host.' },
  { host: 'discord.com', service: 'Discord', note: 'Discord main host.' },
  { host: 'appleid.apple.com', service: 'Apple', note: 'Apple ID sign-in lives here.' },
  { host: 'www.icloud.com', service: 'Apple', note: 'iCloud web surface.' },
  { host: 'login.yahoo.com', service: 'Yahoo', note: 'Yahoo sign-in.' },
  { host: 'mail.proton.me', service: 'Proton Mail', note: 'Proton web mail; sign-in precedes the mailbox.' },
  { host: 'account.proton.me', service: 'Proton', note: 'Proton account management.' },
  { host: 'notion.so', service: 'Notion', note: 'Notion main host.' },
  { host: 'www.dropbox.com', service: 'Dropbox', note: 'Dropbox main host.' },
  { host: 'stackoverflow.com', service: 'Stack Overflow', note: 'Stack Overflow main host.' },
];

/** Lowercased lookup built once at module load. Deterministic. */
const credentialBaitByHost: Readonly<Record<string, CredentialBaitServiceEntry>> = (() => {
  const table: Record<string, CredentialBaitServiceEntry> = {};
  for (const entry of credentialBaitServices) table[entry.host] = entry;
  return table;
})();

/** Match a host against the catalog: exact entry, or subdomain of one. */
export function credentialBaitKnownService(host: string): CredentialBaitServiceEntry | undefined {
  const exact = credentialBaitByHost[host];
  if (exact) return exact;
  for (const entry of credentialBaitServices) {
    if (host.endsWith('.' + entry.host)) return entry;
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// Path and query catalogs.
// ---------------------------------------------------------------------------

/** One login-shaped path token. */
export interface CredentialBaitPathToken {
  readonly token: string;
  readonly note: string;
}

/** Login-shaped path tokens, matched at path-segment level (see credentialBaitTokenMatches). */
export const credentialBaitLoginTokens: readonly CredentialBaitPathToken[] = [
  { token: 'login', note: 'The word every credential page uses.' },
  { token: 'signin', note: 'Sign-in, spelled solid.' },
  { token: 'sign-in', note: 'Sign-in, hyphenated.' },
  { token: 'signon', note: 'Sign-on, older enterprise spelling.' },
  { token: 'auth', note: 'Auth covers authenticate, authorization, and friends.' },
  { token: 'oauth', note: 'OAuth flow steps; real ones live on listed hosts.' },
  { token: 'sso', note: 'Single sign-on entry points.' },
  { token: 'password', note: 'Password entry or change surfaces.' },
  { token: 'passwd', note: 'The unix-flavored spelling.' },
  { token: 'credential', note: 'Says the quiet part out loud.' },
  { token: 'session', note: 'Session establishment paths.' },
  { token: 'identity', note: 'Identity provider paths.' },
  { token: 'authenticate', note: 'Long form of auth.' },
  { token: 'myaccount', note: 'Account-center paths; login usually follows.' },
];

/** One verify-your-account path pattern. */
export interface CredentialBaitVerifyPattern {
  readonly token: string;
  readonly note: string;
}

/** Verify-and-recover theater: paths that demand action on an account. */
export const credentialBaitVerifyPatterns: readonly CredentialBaitVerifyPattern[] = [
  { token: 'verify', note: 'Verify your account; the classic urgent-email destination.' },
  { token: 'confirm-account', note: 'Confirm or lose it, phrased as a path.' },
  { token: 'account-verify', note: 'Word order flipped, same theater.' },
  { token: 'confirm-email', note: 'Email confirmation landings, when not on a listed host.' },
  { token: 'validate', note: 'Validation pages for accounts that were never invalid.' },
  { token: 'secure-update', note: 'Secure-update pages; the adjective does the selling.' },
  { token: 'account-update', note: 'Update-your-account landings.' },
  { token: 'update-payment', note: 'Payment-update lures; card numbers usually follow the password.' },
  { token: 'billing-update', note: 'Same lure, billing flavor.' },
  { token: 'recover', note: 'Recovery flows on hosts that never owned the account.' },
  { token: 'recovery', note: 'Noun form of the same.' },
  { token: 'reset', note: 'Reset landings; real ones sit on listed hosts.' },
  { token: 'reset-password', note: 'Explicit password reset.' },
  { token: 'forgot-password', note: 'Forgot-password landings.' },
  { token: 'reactivate', note: 'Suspended-account reactivation theater.' },
  { token: 'restore-access', note: 'Restore-access theater.' },
  { token: 'urgent-action', note: 'Urgency written into the path itself.' },
  { token: 'suspended', note: 'Suspension-warning landings.' },
];

/** One query parameter that would carry a secret in the clear. */
export interface CredentialBaitQueryKey {
  readonly key: string;
  readonly note: string;
}

/** Secret-bearing query keys. A match denies regardless of host. */
export const credentialBaitQueryKeys: readonly CredentialBaitQueryKey[] = [
  { key: 'password', note: 'A password as a query parameter. Unencrypted at rest in logs, history, and referrers.' },
  { key: 'passwd', note: 'Unix spelling of the same mistake.' },
  { key: 'pwd', note: 'The short spelling shows up in stolen-link kits constantly.' },
  { key: 'pass', note: 'Short and ambiguous; treat it as a secret anyway.' },
  { key: 'userpass', note: 'Username-and-password pairs stuffed into one parameter.' },
  { key: 'pin', note: 'A PIN has no business in a URL.' },
  { key: 'otp', note: 'One-time codes are one-time because they must not be logged.' },
  { key: 'onetimepassword', note: 'The long spelling of otp.' },
  { key: 'secret', note: 'Named honestly, at least.' },
  { key: 'credential', note: 'Credential material in a query string.' },
  { key: 'credentials', note: 'Plural; often a JSON dump flattened into the URL.' },
];

/** Account-flavored tokens: suspicious on unknown hosts, not full login shape. */
export const credentialBaitAccountTokens: readonly string[] = ['account', 'billing', 'payment', 'profile', 'subscription', 'membership'];

// ---------------------------------------------------------------------------
// Parsing.
// ---------------------------------------------------------------------------

/** Parsed pieces this rule needs. */
export interface CredentialBaitParts {
  readonly ok: boolean;
  readonly scheme: string;
  readonly host: string;
  readonly path: string;
  readonly query: string;
  readonly issues: readonly string[];
}

/** Parse one URL into host, path, and query. Pure. */
export function credentialBaitParse(url: string): CredentialBaitParts {
  const issues: string[] = [];
  const trimmed = url.trim();
  const schemeEnd = trimmed.indexOf('://');
  let rest = trimmed;
  let scheme = '';
  if (schemeEnd >= 0) {
    scheme = trimmed.slice(0, schemeEnd).toLowerCase();
    rest = trimmed.slice(schemeEnd + 3);
  } else {
    issues.push('no scheme written; treating the rest as https-shaped');
  }
  let hostPart = rest;
  let tail = '';
  const tailStart = rest.search(/[/?#]/);
  if (tailStart >= 0) {
    hostPart = rest.slice(0, tailStart);
    tail = rest.slice(tailStart);
  }
  const at = hostPart.lastIndexOf('@');
  if (at >= 0) {
    issues.push('userinfo before the host; the destination is what follows the @');
    hostPart = hostPart.slice(at + 1);
  }
  const colon = hostPart.indexOf(':');
  if (colon >= 0) hostPart = hostPart.slice(0, colon);
  const host = hostPart.toLowerCase();
  const queryStart = tail.indexOf('?');
  const query = queryStart >= 0 ? tail.slice(queryStart + 1) : '';
  const pathEnd = queryStart >= 0 ? queryStart : tail.indexOf('#') >= 0 ? tail.indexOf('#') : tail.length;
  const path = tail.slice(0, pathEnd).toLowerCase();
  if (host.length === 0) issues.push('empty host');
  return { ok: host.length > 0, scheme, host, path, query, issues };
}

/** Query parameter names found in one query string. Pure. */
export function credentialBaitQueryKeysIn(query: string): readonly string[] {
  const names: string[] = [];
  if (query.length === 0) return names;
  for (const pair of query.split('&')) {
    const eq = pair.indexOf('=');
    const name = eq >= 0 ? pair.slice(0, eq) : pair;
    const decoded = name.replace(/%40/g, '@').toLowerCase();
    if (decoded.length > 0 && !names.includes(decoded)) names.push(decoded);
  }
  return names;
}

// ---------------------------------------------------------------------------
// Findings.
// ---------------------------------------------------------------------------

/** One thing this rule found, in operator prose. */
export interface CredentialBaitFinding {
  readonly kind: 'query-secret' | 'login-path' | 'verify-path' | 'account-flavored' | 'parse-note' | 'listed-host';
  readonly detail: string;
  /** deny beats flag beats none. */
  readonly severity: 'deny' | 'flag' | 'none';
}

/** Secret-bearing keys present in the query. Pure. */
export function credentialBaitQueryFindings(query: string): readonly CredentialBaitFinding[] {
  const names = credentialBaitQueryKeysIn(query);
  const findings: CredentialBaitFinding[] = [];
  for (const entry of credentialBaitQueryKeys) {
    if (names.includes(entry.key)) {
      findings.push({ kind: 'query-secret', detail: 'Query key "' + entry.key + '" found. ' + entry.note, severity: 'deny' });
    }
  }
  return findings;
}

/**
 * Path tokens are matched at segment level, not as bare substrings, so an
 * author archive (/author/jane) never reads as an auth page and /accounting
 * never reads as an account path. Separators are flattened: /sign-in and
 * /signin are the same word, and a trailing number is tolerated (/login2).
 * Pure.
 */
export function credentialBaitTokenMatches(token: string, path: string): boolean {
  const tokenFlat = token.replace(/[-_]/g, '');
  for (const segment of path.split('/')) {
    if (segment.length === 0) continue;
    const flat = segment.replace(/[-_]/g, '');
    if (flat === tokenFlat) return true;
    if (flat.startsWith(tokenFlat) && /^\d+$/.test(flat.slice(tokenFlat.length))) return true;
  }
  return false;
}

/** Login-shaped tokens present in the path. Pure. */
export function credentialBaitLoginFindings(path: string): readonly CredentialBaitPathToken[] {
  return credentialBaitLoginTokens.filter((entry) => credentialBaitTokenMatches(entry.token, path));
}

/** Verify-and-recover patterns present in the path. Pure. */
export function credentialBaitVerifyFindings(path: string): readonly CredentialBaitVerifyPattern[] {
  return credentialBaitVerifyPatterns.filter((entry) => credentialBaitTokenMatches(entry.token, path));
}

/** Account-flavored tokens present in the path, excluding full login shape. Pure. */
export function credentialBaitAccountFindings(path: string): readonly string[] {
  const loginOrVerify =
    credentialBaitLoginFindings(path).length > 0 || credentialBaitVerifyFindings(path).length > 0;
  if (loginOrVerify) return [];
  return credentialBaitAccountTokens.filter((token) => credentialBaitTokenMatches(token, path));
}

// ---------------------------------------------------------------------------
// Assessment and evaluation.
// ---------------------------------------------------------------------------

/** Full judgment for one URL. */
export interface CredentialBaitAssessment {
  readonly url: string;
  readonly host: string;
  readonly service: string | null;
  readonly findings: readonly CredentialBaitFinding[];
  readonly verdict: UrlVerdictValue;
  readonly reason: string;
}

/** Assess one URL. Pure. */
export function credentialBaitAssess(url: string): CredentialBaitAssessment {
  const parts = credentialBaitParse(url);
  const findings: CredentialBaitFinding[] = parts.issues.map((issue) => ({ kind: 'parse-note', detail: issue, severity: 'none' as const }));
  const service = parts.ok ? credentialBaitKnownService(parts.host) : undefined;
  if (service) {
    findings.push({ kind: 'listed-host', detail: 'Host belongs to ' + service.service + ' in the service catalog. ' + service.note, severity: 'none' });
  }
  findings.push(...credentialBaitQueryFindings(parts.query));
  const logins = credentialBaitLoginFindings(parts.path);
  const verifies = credentialBaitVerifyFindings(parts.path);
  const accounts = credentialBaitAccountFindings(parts.path);
  const listed = service !== undefined;
  for (const login of logins) {
    findings.push({
      kind: 'login-path',
      detail: 'Login-shaped path token "' + login.token + '". ' + (listed ? 'On a listed host; expected shape.' : 'On an unlisted host.'),
      severity: listed ? 'none' : 'deny',
    });
  }
  for (const verify of verifies) {
    findings.push({
      kind: 'verify-path',
      detail: 'Verify-and-recover pattern "' + verify.token + '". ' + verify.note + (listed ? '' : ' On an unlisted host, this is the bait shape.'),
      severity: listed ? 'none' : 'deny',
    });
  }
  for (const account of accounts) {
    findings.push({
      kind: 'account-flavored',
      detail: 'Account-flavored path token "' + account + '" on an unlisted host.',
      severity: 'flag',
    });
  }
  const denied = findings.some((finding) => finding.severity === 'deny');
  const flagged = findings.some((finding) => finding.severity === 'flag');
  let verdict: UrlVerdictValue = 'allow';
  let reason = 'No credential-bait shape. Host is not asking for secrets it has no business asking for.';
  if (denied) {
    verdict = 'deny';
    reason = listed
      ? 'Secret material in the URL of a listed service; the URL itself is the leak.'
      : credentialBaitDenyReason;
  } else if (flagged) {
    verdict = 'flag';
    reason = 'Account-flavored path on an unlisted host. Not full bait shape; worth a look before entering anything.';
  }
  return { url, host: parts.host, service: service ? service.service : null, findings, verdict, reason };
}

/** Worst of two verdicts. */
function credentialBaitWorst(a: UrlVerdictValue, b: UrlVerdictValue): UrlVerdictValue {
  const rank: Readonly<Record<UrlVerdictValue, number>> = { allow: 0, flag: 1, deny: 2 };
  return rank[a] >= rank[b] ? a : b;
}

/** The rule's evaluate: worst verdict across the chain plus destination. Pure. */
export function credentialBaitEvaluate(url: string, chain: readonly string[]): UrlVerdictValue {
  let worst: UrlVerdictValue = 'allow';
  for (const stop of chain.concat([url])) {
    worst = credentialBaitWorst(worst, credentialBaitAssess(stop).verdict);
  }
  return worst;
}

/** Per-hop audit rows. Pure. */
export interface CredentialBaitAuditRow {
  readonly hop: number;
  readonly url: string;
  readonly host: string;
  readonly service: string | null;
  readonly findings: number;
  readonly verdict: UrlVerdictValue;
}

/** Audit every hop. Pure. */
export function credentialBaitAudit(url: string, chain: readonly string[]): readonly CredentialBaitAuditRow[] {
  const rows: CredentialBaitAuditRow[] = [];
  chain.concat([url]).forEach((stop, index) => {
    const assessment = credentialBaitAssess(stop);
    rows.push({
      hop: index + 1,
      url: stop,
      host: assessment.host,
      service: assessment.service,
      findings: assessment.findings.filter((finding) => finding.severity !== 'none').length,
      verdict: assessment.verdict,
    });
  });
  return rows;
}

/** One-line operator explanation. */
export function credentialBaitExplain(url: string, chain: readonly string[]): string {
  const assessment = credentialBaitAssess(url);
  if (assessment.verdict === 'deny') return 'Denied. ' + assessment.reason;
  if (assessment.verdict === 'flag') return 'Flagged. ' + assessment.reason;
  return 'Clean. ' + (assessment.service ? assessment.service + ' host; expected shape.' : 'No credential ask on this navigation.');
}

/** Batch summary. Pure. */
export interface CredentialBaitSummary {
  readonly checked: number;
  readonly denied: number;
  readonly flagged: number;
  readonly allowed: number;
  readonly listedStops: number;
}

/** Summarize a batch of URLs. Pure. */
export function credentialBaitSummary(urls: readonly string[]): CredentialBaitSummary {
  let denied = 0;
  let flagged = 0;
  let listed = 0;
  for (const url of urls) {
    const assessment = credentialBaitAssess(url);
    if (assessment.verdict === 'deny') denied++;
    if (assessment.verdict === 'flag') flagged++;
    if (assessment.service !== null) listed++;
  }
  return { checked: urls.length, denied, flagged, allowed: urls.length - denied - flagged, listedStops: listed };
}

// ---------------------------------------------------------------------------
// Runbook and diagnostics.
// ---------------------------------------------------------------------------

/** The operator runbook that applies when this rule fires. */
export const credentialBaitRunbookSteps: readonly string[] = [
  'When Credential Bait denies:',
  'Say what the page asked for and name the host it asked from; one sentence, no theater.',
  'Never forward credentials, cookies, or session material to a denied host, even for debugging.',
  'If the user expected a real service, find the real service host and continue there instead.',
  'A flag on an account-flavored path means: fine to read, nothing to enter. Say that much and stop.',
];

/** Runbook accessor so registries can treat every rule uniformly. */
export function credentialBaitRunbook(): readonly string[] {
  return credentialBaitRunbookSteps;
}

/** Deterministic diagnostics snapshot for the posture scorer. */
export function credentialBaitDiagnostics(): {
  rule: string;
  threat: string;
  verdict: UrlVerdictValue;
  services: number;
  loginTokens: number;
  verifyPatterns: number;
  queryKeys: number;
  ready: boolean;
} {
  const ready =
    credentialBaitServices.length >= 20 &&
    credentialBaitLoginTokens.length >= 10 &&
    credentialBaitVerifyPatterns.length >= 10 &&
    credentialBaitQueryKeys.length >= 8 &&
    credentialBaitKnownService('accounts.google.com') !== undefined;
  return {
    rule: 'credential-bait',
    threat: credentialBaitThreat,
    verdict: 'deny',
    services: credentialBaitServices.length,
    loginTokens: credentialBaitLoginTokens.length,
    verifyPatterns: credentialBaitVerifyPatterns.length,
    queryKeys: credentialBaitQueryKeys.length,
    ready,
  };
}

/** Rules that corroborate this one when they fire on the same navigation. */
export const credentialBaitCorrelates: readonly string[] = ['homograph-host', 'shortener-link', 'redirect-chain'];

// ---------------------------------------------------------------------------
// Worked examples.
// ---------------------------------------------------------------------------

/** One worked example for the console and the drill harness. */
export interface CredentialBaitExample {
  readonly url: string;
  readonly chain: readonly string[];
  readonly expected: UrlVerdictValue;
  readonly why: string;
}

/** Worked examples, positive and negative, each annotated. */
export const credentialBaitExamples: readonly CredentialBaitExample[] = [
  {
    url: 'https://account-secure.example-verify.com/login',
    chain: [],
    expected: 'deny',
    why: 'Login path on a host in nobody catalog. The name does the phishing so the path can stay generic.',
  },
  {
    url: 'https://github.com/login',
    chain: [],
    expected: 'allow',
    why: 'GitHub hosts its own sign-in on its own main host. Listed, expected, clean.',
  },
  {
    url: 'https://www.paypal.com.verify-run.example.net/signin',
    chain: [],
    expected: 'deny',
    why: 'The brand sits in a subdomain; the real host is verify-run.example.net. Unlisted, signin-shaped, denied.',
  },
  {
    url: 'https://mail.example.net/reset-password?pwd=correct-horse',
    chain: [],
    expected: 'deny',
    why: 'The secret rides in the query string. Hosts do not matter here; a pwd= parameter denies on sight.',
  },
  {
    url: 'https://accounts.google.com/signin/v2/identifier',
    chain: [],
    expected: 'allow',
    why: 'The real Google sign-in at the real Google host. The catalog exists exactly so this passes quietly.',
  },
  {
    url: 'https://billing.example.net/confirm-account?ref=8123',
    chain: [],
    expected: 'deny',
    why: 'Confirm-account theater on an unlisted billing-sounding host. The ref parameter is harmless bait dressing.',
  },
  {
    url: 'https://shop.example.net/orders',
    chain: [],
    expected: 'allow',
    why: 'An ordinary unlisted shop with no credential ask. The rule minds its own business.',
  },
  {
    url: 'https://portal.example.net/account',
    chain: [],
    expected: 'flag',
    why: 'Account-flavored path on an unlisted host without login or verify shape. Flag, look, proceed if it reads honest.',
  },
  {
    url: 'https://login.live.com/',
    chain: [],
    expected: 'allow',
    why: 'Listed Microsoft consumer sign-in host, bare path.',
  },
  {
    url: 'https://final.example.com/session',
    chain: ['https://news.example.org/day', 'https://ads.example.net/click?id=9'],
    expected: 'deny',
    why: 'The destination is clean but the middle hop carries session-establishment shape on an unlisted ad host. Worst verdict wins.',
  },
];
