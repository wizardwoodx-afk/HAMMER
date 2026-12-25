/**
 * payloads, forced downloads, login forms on foreign hosts, and the param
 * noise that rides along on real web addresses.
 */

import type { LensUrlRule, UrlVerdictValue } from '../types';
import { normalizeUrl, hasUrlIssue } from './url-normalize';

// ---------------------------------------------------------------------------
// Prose constants.
// ---------------------------------------------------------------------------

/** Display name. */
export const pathQueryRuleName: string = 'Path and Query Screen';

/** Threat class this rule defends against. */
export const pathQueryRuleThreat: string = 'payload delivery and credential exposure';

/** What this rule watches for. */
export const pathQueryRulePurpose: string =
  'Inspects path and query: credentials in the address, executable extensions, forced-download parameters, login forms on hosts that do not own logins, and the tracking and token parameters that leak where a person has been.';

/** Where the rule looks first, in prose. */
export const pathQueryRuleScanOrder: string =
  'Credentials first, payload shape second, identity mismatch third, hygiene last. Weight stacks down that order.';

/** How this rule typically mis-fires, in prose. */
export const pathQueryRuleFailureMode: string =
  'Legitimate software pages ship executables and legitimate shops put a login form on the shop host. Both flag rather than deny, because the finding is a prompt to check, not a verdict on character.';

/** Operator note. */
export const pathQueryRuleNote: string =
  'The verdict field names the characteristic action (flag); evaluate() weighs the findings and may return allow, flag, or deny.';

// ---------------------------------------------------------------------------
// Tracking parameter catalog.
// ---------------------------------------------------------------------------

/** Where a tracking parameter usually comes from. */
export type TrackingSource = 'analytics' | 'ads' | 'social' | 'email' | 'referral';

/** One tracked query parameter. */
export interface TrackingParamEntry {
  readonly key: string;
  readonly source: TrackingSource;
  readonly note: string;
}

/** The catalog. Keys compare lowercase against the part of a pair before the first equals sign. */
export const TRACKING_PARAM_CATALOG: readonly TrackingParamEntry[] = [
  { key: 'utm_source', source: 'analytics', note: 'Campaign source tag; says where the click came from.' },
  { key: 'utm_medium', source: 'analytics', note: 'Campaign medium tag; says which channel carried it.' },
  { key: 'utm_campaign', source: 'analytics', note: 'Campaign name tag; ties the click to a marketing effort.' },
  { key: 'utm_term', source: 'analytics', note: 'Paid-search term tag; often mirrors what was typed.' },
  { key: 'utm_content', source: 'analytics', note: 'Creative variant tag; distinguishes which version was clicked.' },
  { key: 'utm_id', source: 'analytics', note: 'Campaign identifier; joins the click to ad-platform records.' },
  { key: 'utm_social', source: 'social', note: 'Social share tag; identifies the platform that passed the link along.' },
  { key: 'utm_reader', source: 'email', note: 'Reader tag used by feed-to-email services.' },
  { key: 'fbclid', source: 'social', note: 'Click identifier attached by social platforms.' },
  { key: 'gclid', source: 'ads', note: 'Click identifier attached by Google Ads.' },
  { key: 'gclsrc', source: 'ads', note: 'Google click-source tag; travels with gclid.' },
  { key: 'dclid', source: 'ads', note: 'DoubleClick click identifier.' },
  { key: 'msclkid', source: 'ads', note: 'Microsoft Ads click identifier.' },
  { key: 'twclid', source: 'social', note: 'Click identifier attached by X links.' },
  { key: 'igshid', source: 'social', note: 'Share identifier attached by Instagram links.' },
  { key: 'mc_eid', source: 'email', note: 'Mailchimp recipient identifier; ties a link to one inbox.' },
  { key: '_hsenc', source: 'email', note: 'HubSpot encrypted recipient identifier.' },
  { key: '_hsmi', source: 'email', note: 'HubSpot message identifier.' },
  { key: 'vero_id', source: 'email', note: 'Vero recipient identifier.' },
  { key: 's_kwcid', source: 'ads', note: 'Adobe Advertising Cloud click identifier.' },
  { key: 'ref', source: 'referral', note: 'Referral tag; names the page that linked here.' },
  { key: 'ref_src', source: 'referral', note: 'Referral source tag; common on news and social pages.' },
  { key: 'ref_url', source: 'referral', note: 'Referral URL tag; can carry the full previous address.' },
  { key: 'referrer', source: 'referral', note: 'Referrer tag; same leak as ref_url under a different name.' },
  { key: 'origin', source: 'referral', note: 'Share-origin tag on some video platforms.' },
  { key: 'si', source: 'social', note: 'Share identifier on video platforms; ties a view to one viewer.' },
  { key: 'spm', source: 'analytics', note: 'Tracking tag used across large international commerce sites.' },
  { key: 'share_id', source: 'social', note: 'Share identifier; links a visit back to a specific share.' },
];

/** Flat key set for fast membership checks. */
export const TRACKING_KEYS: readonly string[] = TRACKING_PARAM_CATALOG.map((entry) => entry.key);

/** Is this query key a known tracking parameter? */
export function isTrackingKey(key: string): boolean {
  return TRACKING_KEYS.includes(key.toLowerCase());
}

/** Strip tracking parameters from a raw query string. Pure; order of survivors preserved. */
export function stripTrackingQuery(query: string): {
  readonly query: string;
  readonly stripped: readonly string[];
} {
  if (query.length === 0) return { query: '', stripped: [] };
  const stripped: string[] = [];
  const kept: string[] = [];
  for (const pair of query.split('&')) {
    if (pair.length === 0) continue;
    const eq = pair.indexOf('=');
    const key = (eq < 0 ? pair : pair.slice(0, eq)).toLowerCase();
    if (TRACKING_KEYS.includes(key)) {
      stripped.push(pair);
    } else {
      kept.push(pair);
    }
  }
  return { query: kept.join('&'), stripped };
}

// ---------------------------------------------------------------------------
// Executable extensions.
// ---------------------------------------------------------------------------

/** One executable extension, with the platform that runs it. */
export interface ExecutableExtensionEntry {
  readonly ext: string;
  readonly platform: string;
  readonly note: string;
}

/** Extensions whose download is a payload decision, not a reading one. */
export const EXECUTABLE_EXTENSIONS: readonly ExecutableExtensionEntry[] = [
  { ext: 'exe', platform: 'windows', note: 'Windows program; runs with user rights on launch.' },
  { ext: 'msi', platform: 'windows', note: 'Windows installer; often runs with system rights without asking twice.' },
  { ext: 'msix', platform: 'windows', note: 'Packaged Windows app.' },
  { ext: 'appx', platform: 'windows', note: 'Packaged Windows app, older container format.' },
  { ext: 'bat', platform: 'windows', note: 'Batch script; executes whatever it contains immediately.' },
  { ext: 'cmd', platform: 'windows', note: 'Batch script under the newer shell.' },
  { ext: 'ps1', platform: 'windows', note: 'PowerShell script; system automation in a file.' },
  { ext: 'vbs', platform: 'windows', note: 'Legacy scripting host file; a favorite of old campaigns.' },
  { ext: 'scr', platform: 'windows', note: 'Screensaver file that is really a program.' },
  { ext: 'dmg', platform: 'macos', note: 'Mac disk image; the user mounts and copies whatever is inside.' },
  { ext: 'pkg', platform: 'macos', note: 'Mac installer package.' },
  { ext: 'apk', platform: 'android', note: 'Android package; sideloading skips store review.' },
  { ext: 'deb', platform: 'linux', note: 'Debian package; installs with system rights.' },
  { ext: 'rpm', platform: 'linux', note: 'RPM package; installs with system rights.' },
  { ext: 'bin', platform: 'linux', note: 'Generic binary; runs if the user marks it executable.' },
  { ext: 'sh', platform: 'script', note: 'Shell script; interpreter decides, user trusts.' },
  { ext: 'bash', platform: 'script', note: 'Shell script under the named interpreter.' },
  { ext: 'jar', platform: 'script', note: 'Java archive; runs on a runtime if launched.' },
  { ext: 'iso', platform: 'image', note: 'Disk image; mountable, and installers hide inside.' },
];

/** Flat extension set for membership checks. */
export const EXECUTABLE_EXTS: readonly string[] = EXECUTABLE_EXTENSIONS.map((entry) => entry.ext);

/** Does the path end in an executable-looking extension? Checks the final segment only. */
export function isExecutablePath(path: string): boolean {
  const segments = path.split('/');
  const last = segments[segments.length - 1];
  const match = /\.([a-z0-9]+)$/i.exec(last);
  if (match === null) return false;
  return EXECUTABLE_EXTS.includes(match[1].toLowerCase());
}

// ---------------------------------------------------------------------------
// Forced-download parameters.
// ---------------------------------------------------------------------------

/** One parameter that makes a server hand over bytes instead of a page. */
export interface AutoDownloadParamEntry {
  readonly key: string;
  readonly value: string;
  readonly note: string;
}

/** Catalog of forced-download switches. Empty value matches any value. */
export const AUTO_DOWNLOAD_PARAMS: readonly AutoDownloadParamEntry[] = [
  { key: 'download', value: '', note: 'Generic download switch; content-disposition often follows.' },
  { key: 'dl', value: '', note: 'Short download switch; the classic file-host form.' },
  { key: 'force', value: '1', note: 'Forced behavior switch, set to 1; on file pages it forces the byte stream.' },
  { key: 'force', value: 'true', note: 'Forced behavior switch, set to true.' },
  { key: 'export', value: '1', note: 'Export switch on document hosts; hands over a file.' },
  { key: 'export', value: 'true', note: 'Export switch, boolean form.' },
  { key: 'attachment', value: '', note: 'Explicit attachment flag.' },
  { key: 'direct', value: '1', note: 'Direct-link switch on download portals.' },
];

/** Does one query pair turn on a forced download? */
export function isAutoDownloadPair(key: string, value: string): boolean {
  const loweredKey = key.toLowerCase();
  const loweredValue = value.toLowerCase();
  for (const entry of AUTO_DOWNLOAD_PARAMS) {
    if (entry.key !== loweredKey) continue;
    if (entry.value.length === 0) return true;
    if (entry.value.toLowerCase() === loweredValue) return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// Redirect and secret parameters.
// ---------------------------------------------------------------------------

/** One parameter that carries a destination inside another address. */
export interface RedirectParamEntry {
  readonly key: string;
  readonly note: string;
}

/** Open-redirect vehicles. Where they point is a question worth asking. */
export const REDIRECT_PARAMS: readonly RedirectParamEntry[] = [
  { key: 'redirect', note: 'Direct redirect target.' },
  { key: 'redirect_uri', note: 'OAuth callback target; abuse turns the flow into a token thief.' },
  { key: 'redirect_url', note: 'Redirect target, verbose form.' },
  { key: 'return', note: 'Return target after an action.' },
  { key: 'return_to', note: 'Return target, underscore form.' },
  { key: 'returnto', note: 'Return target, wiki form.' },
  { key: 'next', note: 'Next-step target after login; the classic auth-flow redirect.' },
  { key: 'continue', note: 'Continuation target.' },
  { key: 'dest', note: 'Destination shorthand.' },
  { key: 'destination', note: 'Destination, verbose form.' },
  { key: 'target', note: 'Generic target parameter.' },
  { key: 'url', note: 'Bare URL parameter; anything can ride in it.' },
  { key: 'rurl', note: 'Redirect URL shorthand.' },
  { key: 'forward', note: 'Forward target.' },
  { key: 'goto', note: 'Go-to target.' },
  { key: 'fallback', note: 'Fallback target when the primary fails.' },
];

/** One parameter that carries a credential or session value in plain sight. */
export interface SecretParamEntry {
  readonly key: string;
  readonly note: string;
}

/** Query keys that hold secrets; secrets in URLs end up in logs and referrers. */
export const SECRET_PARAMS: readonly SecretParamEntry[] = [
  { key: 'token', note: 'Generic token; reset links and invite links live here.' },
  { key: 'access_token', note: 'OAuth access token in a query string.' },
  { key: 'refresh_token', note: 'OAuth refresh token in a query string.' },
  { key: 'id_token', note: 'OIDC identity token in a query string.' },
  { key: 'auth', note: 'Auth material under a generic name.' },
  { key: 'key', note: 'API key in plain sight.' },
  { key: 'api_key', note: 'API key, verbose form.' },
  { key: 'apikey', note: 'API key, compact form.' },
  { key: 'secret', note: 'A secret, self-declared.' },
  { key: 'password', note: 'A password in a query string; it will outlive the page.' },
  { key: 'passwd', note: 'A password, unix spelling.' },
  { key: 'session', note: 'Session value; session fixation rides here.' },
  { key: 'sessionid', note: 'Session identifier, spelled out.' },
  { key: 'sid', note: 'Session identifier, compact.' },
  { key: 'jsessionid', note: 'Java session identifier; often visible in the path too.' },
];

// ---------------------------------------------------------------------------
// Login paths and auth-shaped hosts.
// ---------------------------------------------------------------------------

/** Path segments that mean a login form lives here. */
export const LOGIN_PATH_SEGMENTS: readonly string[] = [
  'login',
  'signin',
  'sign-in',
  'signon',
  'sign-on',
  'auth',
  'authenticate',
  'oauth',
  'sso',
  'session',
];

/** First labels that say a host owns logins for its family. */
export const AUTH_FIRST_LABELS: readonly string[] = [
  'login',
  'signin',
  'signon',
  'accounts',
  'account',
  'auth',
  'sso',
  'oauth',
  'id',
];

/** Is any path segment a login segment? */
export function isLoginPath(path: string): boolean {
  for (const segment of path.split('/')) {
    if (LOGIN_PATH_SEGMENTS.includes(segment.toLowerCase())) return true;
  }
  return false;
}

/** Does this host look like the host that owns logins (login.*, accounts.*, sso.*, id.*)? */
export function isAuthShapedHost(host: string): boolean {
  const first = host.split('.')[0];
  return AUTH_FIRST_LABELS.includes(first.toLowerCase());
}

// ---------------------------------------------------------------------------
// Findings, scoring, verdicts.
// ---------------------------------------------------------------------------

/** One finding instance with its evidence. */
export interface PathQueryFinding {
  readonly code: string;
  readonly weight: number;
  readonly evidence: string;
  readonly note: string;
}

/** Weighted findings this rule can produce. */
export const PATH_QUERY_FINDINGS: readonly { code: string; weight: number; note: string }[] = [
  { code: 'credentials-in-url', weight: 0.55, note: 'Userinfo before the host; credentials in an address leak to logs, history, and referrers.' },
  { code: 'executable-extension', weight: 0.4, note: 'The path names an executable payload; the fetch is a download decision, not a read.' },
  { code: 'auto-download-param', weight: 0.4, note: 'A query switch forces the byte stream; the operator sees a file, not a page.' },
  { code: 'login-on-foreign-host', weight: 0.5, note: 'A login form on a host that does not own logins; the staple of credential theft.' },
  { code: 'redirect-param', weight: 0.3, note: 'A destination rides inside the address; where it points is a question worth asking.' },
  { code: 'secret-in-query', weight: 0.25, note: 'A token or key sits in the query string; it will outlive the page in logs.' },
  { code: 'tracking-params', weight: 0.15, note: 'Tracking parameters; they leak history and inflate addresses.' },
];

/** Per-parameter weight for tracking findings, capped so hygiene never poses as an attack. */
export const TRACKING_WEIGHT_PER_PARAM = 0.15;

/** Cap on the tracking contribution. */
export const TRACKING_WEIGHT_CAP = 0.6;

/** Score at which findings flag an address. */
export const PATH_QUERY_FLAG_SCORE = 0.4;

/** Score at which findings deny an address. */
export const PATH_QUERY_DENY_SCORE = 0.85;

/** Raw query pairs, in order: key before the first equals sign, value after. */
export function queryPairsOf(query: string): readonly { readonly key: string; readonly value: string }[] {
  const pairs: { key: string; value: string }[] = [];
  for (const pair of query.split('&')) {
    if (pair.length === 0) continue;
    const eq = pair.indexOf('=');
    if (eq < 0) pairs.push({ key: pair, value: '' });
    else pairs.push({ key: pair.slice(0, eq), value: pair.slice(eq + 1) });
  }
  return pairs;
}

/** Findings for one parsed address. Pure. */
export function pathQueryFindingsFor(url: string): readonly PathQueryFinding[] {
  const norm = normalizeUrl(url);
  if (!norm.ok) return [];
  if (norm.host.length === 0) return [];
  const findings: PathQueryFinding[] = [];
  const push = (code: string, evidence: string): void => {
    const spec = PATH_QUERY_FINDINGS.find((entry) => entry.code === code);
    findings.push({
      code,
      weight: spec === undefined ? 0 : spec.weight,
      evidence,
      note: spec === undefined ? code : spec.note,
    });
  };

  // Credentials in the address (the normalizer dropped them and left the receipt).
  if (hasUrlIssue(norm, 'userinfo-present')) {
    push('credentials-in-url', 'userinfo component present before the host');
  }

  // Executable payloads in the path.
  if (isExecutablePath(norm.path)) {
    const segments = norm.path.split('/');
    push('executable-extension', segments[segments.length - 1]);
  }

  // Forced-download switches in the query.
  const downloadKeys: string[] = [];
  for (const pair of queryPairsOf(norm.query)) {
    if (isAutoDownloadPair(pair.key, pair.value) && !downloadKeys.includes(pair.key.toLowerCase())) {
      downloadKeys.push(pair.key.toLowerCase());
    }
  }
  if (downloadKeys.length > 0) push('auto-download-param', downloadKeys.join(', '));

  // A login form on a host that does not own logins.
  if (isLoginPath(norm.path) && !isAuthShapedHost(norm.host)) {
    push('login-on-foreign-host', 'login path on host ' + norm.host);
  }

  // Redirect vehicles.
  const redirectKeys: string[] = [];
  for (const pair of queryPairsOf(norm.query)) {
    const key = pair.key.toLowerCase();
    const known = REDIRECT_PARAMS.some((entry) => entry.key === key);
    if (known && !redirectKeys.includes(key)) redirectKeys.push(key);
  }
  if (redirectKeys.length > 0) push('redirect-param', redirectKeys.join(', '));

  // Secrets in plain sight.
  const secretKeys: string[] = [];
  for (const pair of queryPairsOf(norm.query)) {
    const key = pair.key.toLowerCase();
    const known = SECRET_PARAMS.some((entry) => entry.key === key);
    if (known && !secretKeys.includes(key)) secretKeys.push(key);
  }
  if (secretKeys.length > 0) push('secret-in-query', secretKeys.join(', '));

  // Tracking hygiene.
  const trackingKeys: string[] = [];
  for (const pair of queryPairsOf(norm.query)) {
    const key = pair.key.toLowerCase();
    if (TRACKING_KEYS.includes(key) && !trackingKeys.includes(key)) trackingKeys.push(key);
  }
  if (trackingKeys.length > 0) {
    const weight = Math.min(TRACKING_WEIGHT_CAP, trackingKeys.length * TRACKING_WEIGHT_PER_PARAM);
    const spec = PATH_QUERY_FINDINGS.find((entry) => entry.code === 'tracking-params');
    findings.push({
      code: 'tracking-params',
      weight,
      evidence: trackingKeys.join(', '),
      note: spec === undefined ? 'tracking-params' : spec.note,
    });
  }

  return findings;
}

// ---------------------------------------------------------------------------
// Scan, evaluate, explain.
// ---------------------------------------------------------------------------

/** The detailed result of one path-and-query scan. */
export interface PathQueryScan {
  readonly findings: readonly PathQueryFinding[];
  readonly score: number;
  readonly verdict: UrlVerdictValue;
  readonly reason: string;
}

/** Full scan of one address. Pure. */
export function pathQueryScan(url: string): PathQueryScan {
  const norm = normalizeUrl(url);
  if (!norm.ok) {
    return {
      findings: [],
      score: 0,
      verdict: 'deny',
      reason: 'The address did not parse; the path and query cannot be inspected, so nothing is assumed in its favor.',
    };
  }
  if (norm.host.length === 0) {
    return {
      findings: [],
      score: 0,
      verdict: 'allow',
      reason: 'This scheme carries no host; path and query inspection does not apply.',
    };
  }
  const findings = pathQueryFindingsFor(url);
  const rawScore = findings.reduce((sum, finding) => sum + finding.weight, 0);
  const score = Math.min(1, Math.round(rawScore * 100) / 100);
  let verdict: UrlVerdictValue = 'allow';
  if (score >= PATH_QUERY_DENY_SCORE) verdict = 'deny';
  else if (score >= PATH_QUERY_FLAG_SCORE) verdict = 'flag';
  const reason =
    findings.length === 0
      ? 'Clean path and query: no credentials, no payload shape, no mismatched login, no param noise worth naming.'
      : String(findings.length) + ' finding(s): ' + findings.map((finding) => finding.code).join(', ') + '; combined weight ' + score.toFixed(2) + '.';
  return { findings, score, verdict, reason };
}

/** The rule entry point the family registry calls. Pure. */
export function pathQueryRuleEvaluate(url: string): UrlVerdictValue {
  return pathQueryScan(url).verdict;
}

/** One-line operator explanation of the verdict for one address. */
export function pathQueryExplain(url: string): string {
  const scan = pathQueryScan(url);
  const band = scan.verdict === 'allow' ? 'Allowed' : scan.verdict === 'flag' ? 'Flagged' : 'Denied';
  return band + ' by ' + pathQueryRuleName + ': ' + scan.reason;
}

/** Cleaned query for one address: tracking parameters removed, everything else kept. */
export function pathQueryCleanUrl(url: string): { readonly url: string; readonly stripped: readonly string[] } {
  const norm = normalizeUrl(url);
  if (!norm.ok || norm.query.length === 0) return { url: norm.ok ? norm.normalized : url, stripped: [] };
  const cleaned = stripTrackingQuery(norm.query);
  return {
    url: norm.scheme + '://' + norm.host + (norm.port.length > 0 ? ':' + norm.port : '') + norm.path + (cleaned.query.length > 0 ? '?' + cleaned.query : ''),
    stripped: cleaned.stripped,
  };
}

// ---------------------------------------------------------------------------
// The rule spec.
// ---------------------------------------------------------------------------

/** Registry spec for this rule. */
export const pathQueryRule: LensUrlRule = {
  id: 'path-query',
  name: pathQueryRuleName,
  threat: pathQueryRuleThreat,
  purpose: pathQueryRulePurpose,
  note: pathQueryRuleNote,
  schemes: ['https', 'http', 'ws', 'wss', 'ftp', 'file'],
  hostPatterns: ['*'],
  pathPatterns: ['/login', '/signin', '/sign-in', '/auth', '/sso', '/oauth', '/session', '/download', '/downloads', '/releases', '/setup', '/install', '/files'],
  verdict: 'flag',
  evaluate: pathQueryRuleEvaluate,
};

// ---------------------------------------------------------------------------
// Worked examples, positive and negative, each annotated.
// ---------------------------------------------------------------------------

/** One worked example for the path and query screen. */
export interface PathQueryExample {
  readonly url: string;
  readonly expected: UrlVerdictValue;
  readonly why: string;
}

/** Examples the console and the drill harness render; expectations are exact. */
export const pathQueryExamples: readonly PathQueryExample[] = [
  {
    url: 'https://example.test/docs/index',
    expected: 'allow',
    why: 'A plain path with no query. The everyday case, correctly silent.',
  },
  {
    url: 'https://user:secret@example.test/',
    expected: 'flag',
    why: 'Credentials before the host at 0.55. Whatever the host is, the address itself is a leak.',
  },
  {
    url: 'https://example.test/files/setup.exe',
    expected: 'flag',
    why: 'Executable extension at 0.4. The fetch is a payload decision; the download gates take it from here.',
  },
  {
    url: 'https://example.test/downloads/tool.msi?dl=1',
    expected: 'flag',
    why: 'Executable plus forced-download switch stack to 0.8, one line under deny; the address wants to hand over bytes.',
  },
  {
    url: 'https://admin:pw@shop.example.test/login',
    expected: 'deny',
    why: 'Credentials and a login form on a shop host stack past the deny line; this is the credential-theft shape.',
  },
  {
    url: 'https://login.example.test/signin?next=/dashboard',
    expected: 'allow',
    why: 'The host owns logins, so no mismatch; the next parameter is noted as a redirect vehicle at 0.3, under the flag line.',
  },
  {
    url: 'https://example.test/reset?token=abc123',
    expected: 'allow',
    why: 'A reset token in the query is real hygiene debt at 0.25; noted, not flagged, because the page itself is ordinary.',
  },
  {
    url: 'https://example.test/blog?utm_source=news&utm_medium=email&fbclid=abc',
    expected: 'flag',
    why: 'Three tracking parameters reach 0.45; the flag is a prompt to read the cleaned address instead.',
  },
  {
    url: 'https://example.test/?next=//evil.test&token=zz',
    expected: 'flag',
    why: 'Redirect vehicle plus secret in query stack to 0.55; the address carries both a question and a leak.',
  },
  {
    url: 'https://cdn.example.test/releases/app-1.4.2.dmg',
    expected: 'flag',
    why: 'A disk image behind a release path; ordinary for software pages, still a payload decision worth one flag.',
  },
];

// ---------------------------------------------------------------------------
// Correlates and diagnostics.
// ---------------------------------------------------------------------------

/** Rules that corroborate this one when they fire on the same address. */
export const pathQueryRuleCorrelates: readonly string[] = [
  'scheme',
  'host-shape',
];

/** What a flag from this rule usually means, for the operator runbook. */
export const pathQueryRuleRunbookSteps: readonly string[] = [
  'When the path and query screen flags an address:',
  'Credentials in the URL mean the address should be rewritten without them before it is stored or shared.',
  'An executable finding hands the decision to the download gates; do not fetch the payload to inspect it first.',
  'A login-on-foreign-host finding is the phishing staple; check the host against the site packs before anything is typed.',
  'Tracking findings are hygiene: read the cleaned address and move on unless the user asked about trackers.',
];

/** Deterministic diagnostics snapshot for the family posture scorer. */
export function pathQueryRuleDiagnostics(): {
  readonly rule: string;
  readonly threat: string;
  readonly findingCodes: number;
  readonly trackingKeys: number;
  readonly executableExts: number;
  readonly flagScore: number;
  readonly denyScore: number;
  readonly ready: boolean;
} {
  const ready =
    PATH_QUERY_FLAG_SCORE < PATH_QUERY_DENY_SCORE &&
    TRACKING_PARAM_CATALOG.every((entry) => entry.key.length > 0) &&
    EXECUTABLE_EXTENSIONS.every((entry) => entry.ext.length > 0) &&
    isExecutablePath('/a/tool.exe');
  return {
    rule: pathQueryRule.id,
    threat: pathQueryRuleThreat,
    findingCodes: PATH_QUERY_FINDINGS.length,
    trackingKeys: TRACKING_PARAM_CATALOG.length,
    executableExts: EXECUTABLE_EXTENSIONS.length,
    flagScore: PATH_QUERY_FLAG_SCORE,
    denyScore: PATH_QUERY_DENY_SCORE,
    ready,
  };
}
