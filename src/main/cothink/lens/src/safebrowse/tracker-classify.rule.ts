/**
 * Sorting the passengers: attribution tags, ad click ids, social share tags,
 * mail campaign markers, pixel and beacon paths, fingerprinting parameters.
 * None of these deny a navigation. The rule notes what it sees, class by
 * class, so the user knows what the page will learn.
 */

import type { LensSafeRule, UrlVerdictValue } from '../types';

// ---------------------------------------------------------------------------
// Prose constants.
// ---------------------------------------------------------------------------

/** Display name. */
export const trackerClassName: string = 'Tracker Classify';

/** Threat class this rule defends against. */
export const trackerClassThreat: string = 'quiet tracking';

/** What this rule watches for. */
export const trackerClassPurpose: string =
  'Classifies tracking passengers by class: attribution tags, ad click ids, social share markers, mail campaign codes, pixel and beacon paths, and fingerprinting parameters. Nothing here denies; everything here gets named.';

/** Where the rule looks first, in prose. */
export const trackerClassScanOrder: string =
  'Pixel and beacon paths first (they phone home about the visit itself), then fingerprint parameters (they profile the machine), then the tag families in the query string.';

/** How this rule typically mis-fires, in prose. */
export const trackerClassFailureMode: string =
  'UTM tags are how campaigns say where a click came from; they are honest metadata. The rule lets them ride and says so. Only beacons and fingerprinting earn a flag.';

/** Operator note. */
export const trackerClassNote: string =
  'A tracked page is not a dangerous page. It is a page that will report the visit somewhere. The note says where.';

/** Static reason attached to the spec when the rule matches. */
export const trackerClassFlagReason: string =
  'The destination carries tracking infrastructure: a beacon path or a fingerprint parameter. Open it with that fact in view.';

// ---------------------------------------------------------------------------
// Spec — the registry item for this rule.
// ---------------------------------------------------------------------------

/** Safe-browse rule spec: tracker classification with allow-but-note semantics. */
export const trackerClassifyRule: LensSafeRule = {
  id: 'tracker-classify',
  name: trackerClassName,
  threat: trackerClassThreat,
  purpose: trackerClassPurpose,
  note: trackerClassNote,
  inspects: ['query-params', 'path-segments', 'chain-hops'],
  verdict: 'flag',
  reason: trackerClassFlagReason,
  evaluate: (url, chain) => trackerClassifyEvaluate(url, chain),
};

// ---------------------------------------------------------------------------
// Query parameter catalog.
// ---------------------------------------------------------------------------

/** What a matched parameter tells the tracker. */
export type TrackerClass = 'attribution' | 'ad-click' | 'social-share' | 'mail-campaign' | 'fingerprint' | 'beacon';

/** One tracking parameter in the query string. */
export interface TrackerParamEntry {
  readonly key: string;
  readonly class: TrackerClass;
  readonly note: string;
}

/** Query parameter catalog, keyed exactly (case-insensitive match at runtime). */
export const trackerParamCatalog: readonly TrackerParamEntry[] = [
  { key: 'utm_source', class: 'attribution', note: 'Says which site sent the click. Honest metadata.' },
  { key: 'utm_medium', class: 'attribution', note: 'Says which channel: email, social, search.' },
  { key: 'utm_campaign', class: 'attribution', note: 'Names the campaign the link belongs to.' },
  { key: 'utm_term', class: 'attribution', note: 'Search keyword that produced the click.' },
  { key: 'utm_content', class: 'attribution', note: 'Distinguishes two links to the same page.' },
  { key: 'utm_id', class: 'attribution', note: 'Campaign id for analytics tooling.' },
  { key: 'pk_campaign', class: 'attribution', note: 'Self-hosted analytics campaign tag.' },
  { key: 'pk_kwd', class: 'attribution', note: 'Self-hosted analytics keyword tag.' },
  { key: 'mtm_campaign', class: 'attribution', note: 'Matomo campaign tag.' },
  { key: 'gclid', class: 'ad-click', note: 'Search-ad click id. Ties the visit to a paid ad impression.' },
  { key: 'dclid', class: 'ad-click', note: 'Display-ad click id.' },
  { key: 'gbraid', class: 'ad-click', note: 'iOS web-to-app ad click id.' },
  { key: 'wbraid', class: 'ad-click', note: 'iOS app-to-web ad click id.' },
  { key: 'msclkid', class: 'ad-click', note: 'Microsoft ad click id.' },
  { key: 'yclid', class: 'ad-click', note: 'Yahoo ad click id.' },
  { key: 's_kwcid', class: 'ad-click', note: 'Marketplace ad click id.' },
  { key: 'fbclid', class: 'social-share', note: 'Social platform click tag. Ties the click to the account that shared or followed it.' },
  { key: 'twclid', class: 'social-share', note: 'Another platform click tag; same story.' },
  { key: 'igshid', class: 'social-share', note: 'Share id from a photo platform; follows the sharer.' },
  { key: 'mc_cid', class: 'mail-campaign', note: 'Mail campaign id. Ties the open and click to one subscriber.' },
  { key: 'mc_eid', class: 'mail-campaign', note: 'Mail subscriber id; the most personal of the tags.' },
  { key: '_hsenc', class: 'mail-campaign', note: 'Marketing-suite tracking envelope.' },
  { key: '_hsmi', class: 'mail-campaign', note: 'Marketing-suite mail id.' },
  { key: 'vero_id', class: 'mail-campaign', note: 'Mail-platform subscriber marker.' },
];

/** Lowercased lookup built once at module load. Deterministic. */
const trackerParamByKey: Readonly<Record<string, TrackerParamEntry>> = (() => {
  const table: Record<string, TrackerParamEntry> = {};
  for (const entry of trackerParamCatalog) table[entry.key] = entry;
  return table;
})();

// ---------------------------------------------------------------------------
// Path and fingerprint catalogs.
// ---------------------------------------------------------------------------

/** One pixel or beacon path segment. */
export interface TrackerPathEntry {
  readonly segment: string;
  readonly note: string;
}

/**
 * Pixel and beacon path segments. Matched against any path segment, equality
 * only, so /history never reads as a beacon and /pixel never passes as a page.
 */
export const trackerPathCatalog: readonly TrackerPathEntry[] = [
  { segment: 'pixel', note: 'A tracking pixel endpoint; usually requested as an invisible image.' },
  { segment: '1x1', note: 'The one-by-one transparent gif family; a beacon by geometry.' },
  { segment: 'beacon', note: 'Says beacon in the path. That is what it is.' },
  { segment: 'collect', note: 'Analytics collect endpoints; the page reports the visit.' },
  { segment: 'track', note: 'Tracking endpoint.' },
  { segment: 'tracking', note: 'Tracking endpoint, spelled out.' },
  { segment: 'impression', note: 'Impression counting; the visit was measured the moment it rendered.' },
  { segment: 'imp', note: 'Impression counter, abbreviated.' },
  { segment: 'telemetry', note: 'Telemetry sink; the page reports usage facts.' },
  { segment: 'analytics', note: 'Analytics endpoint on the path.' },
  { segment: 'open', note: 'Mail-open beacons are served from paths like this; the fact you looked is the payload.' },
  { segment: 'log', note: 'Generic logging endpoint; matched exactly, so /catalog stays clean.' },
  { segment: 'event', note: 'Event-reporting endpoint; interaction facts go here.' },
];

/** Fingerprinting parameters. These profile the device, not the click. */
export const trackerFingerprintKeys: readonly TrackerParamEntry[] = [
  { key: 'fp', class: 'fingerprint', note: 'Compact fingerprint value; profiles the machine, not the click.' },
  { key: 'fingerprint', class: 'fingerprint', note: 'Named for what it is.' },
  { key: 'device_id', class: 'fingerprint', note: 'Stable device identifier in the open.' },
  { key: 'deviceid', class: 'fingerprint', note: 'Same identifier, camel-case spelling.' },
  { key: 'visitor_id', class: 'fingerprint', note: 'Visitor id; links visits across sessions.' },
  { key: 'visitorid', class: 'fingerprint', note: 'Same visitor id, compact spelling.' },
  { key: 'session_rec', class: 'fingerprint', note: 'Session-replay marker; interactions may be recorded.' },
  { key: 'uid2', class: 'fingerprint', note: 'Ad-industry identity token; links the device to a person.' },
];

/** Fingerprint lookup built once. Deterministic. */
const trackerFingerprintByKey: Readonly<Record<string, TrackerParamEntry>> = (() => {
  const table: Record<string, TrackerParamEntry> = {};
  for (const entry of trackerFingerprintKeys) table[entry.key] = entry;
  return table;
})();

// ---------------------------------------------------------------------------
// Parsing.
// ---------------------------------------------------------------------------

/** Parsed pieces this rule needs. */
export interface TrackerParts {
  readonly ok: boolean;
  readonly host: string;
  readonly path: string;
  readonly query: string;
}

/** Parse one URL into host, path, and query. Pure. */
export function trackerClassifyParse(url: string): TrackerParts {
  const trimmed = url.trim();
  const schemeEnd = trimmed.indexOf('://');
  const rest = schemeEnd >= 0 ? trimmed.slice(schemeEnd + 3) : trimmed;
  const pathStart = rest.search(/[/?#]/);
  let hostPart = pathStart >= 0 ? rest.slice(0, pathStart) : rest;
  const tail = pathStart >= 0 ? rest.slice(pathStart) : '';
  const at = hostPart.lastIndexOf('@');
  if (at >= 0) hostPart = hostPart.slice(at + 1);
  const colon = hostPart.indexOf(':');
  if (colon >= 0) hostPart = hostPart.slice(0, colon);
  const queryStart = tail.indexOf('?');
  const hashStart = tail.indexOf('#');
  const query = queryStart >= 0 ? tail.slice(queryStart + 1, hashStart >= 0 ? hashStart : undefined) : '';
  const pathEnd = queryStart >= 0 ? queryStart : hashStart >= 0 ? hashStart : tail.length;
  const path = tail.slice(0, pathEnd).toLowerCase();
  return { ok: hostPart.length > 0, host: hostPart.toLowerCase(), path, query };
}

/** Query pairs as (name, value) tuples, decoded lightly. Pure. */
export function trackerQueryPairs(query: string): readonly (readonly [string, string])[] {
  const pairs: (readonly [string, string])[] = [];
  if (query.length === 0) return pairs;
  for (const raw of query.split('&')) {
    if (raw.length === 0) continue;
    const eq = raw.indexOf('=');
    const name = (eq >= 0 ? raw.slice(0, eq) : raw).toLowerCase();
    const value = eq >= 0 ? raw.slice(eq + 1) : '';
    if (name.length > 0) pairs.push([name, value]);
  }
  return pairs;
}

// ---------------------------------------------------------------------------
// Findings and class notes.
// ---------------------------------------------------------------------------

/** One tracking passenger found on the URL. */
export interface TrackerFinding {
  readonly where: string;
  readonly key: string;
  readonly entry: TrackerParamEntry;
}

/** Parameters from the catalog present in the query. Pure. */
export function trackerParamFindings(query: string): readonly TrackerFinding[] {
  const findings: TrackerFinding[] = [];
  for (const [name] of trackerQueryPairs(query)) {
    const entry = trackerParamByKey[name] ?? trackerFingerprintByKey[name];
    if (entry) findings.push({ where: 'query', key: name, entry });
  }
  return findings;
}

/** Path segments that match the beacon catalog. Pure. */
export function trackerPathFindings(path: string): readonly TrackerPathEntry[] {
  if (path.length === 0) return [];
  const segments = path.split('/').filter((segment) => segment.length > 0);
  return trackerPathCatalog.filter((entry) => segments.includes(entry.segment));
}

/** The distinct tracker classes present on one URL, in stable order. Pure. */
export function trackerClasses(url: string): readonly TrackerClass[] {
  const classes: TrackerClass[] = [];
  const push = (entry: TrackerParamEntry | undefined) => {
    if (entry && !classes.includes(entry.class)) classes.push(entry.class);
  };
  const parts = trackerClassifyParse(url);
  for (const finding of trackerParamFindings(parts.query)) push(finding.entry);
  if (trackerPathFindings(parts.path).length > 0 && !classes.includes('beacon')) classes.push('beacon');
  return classes;
}

/** Class notes in operator prose, one line per class found. Pure. */
export function trackerClassNotes(url: string): readonly string[] {
  const notes: string[] = [];
  for (const trackerClass of trackerClasses(url)) {
    if (trackerClass === 'attribution') notes.push('Attribution tags ride along; they say how the link was shared, not what it does.');
    if (trackerClass === 'ad-click') notes.push('An ad click id ties this visit to a paid impression.');
    if (trackerClass === 'social-share') notes.push('A share tag ties this click to the account that posted or followed it.');
    if (trackerClass === 'mail-campaign') notes.push('A mail campaign marker ties this visit back to one subscriber; often you.');
    if (trackerClass === 'fingerprint') notes.push('A fingerprint parameter profiles the machine, not the click.');
    if (trackerClass === 'beacon') notes.push('A beacon path means the page reports the visit somewhere, on render.');
  }
  return notes;
}

// ---------------------------------------------------------------------------
// Assessment, stripping, evaluation.
// ---------------------------------------------------------------------------

/** Full judgment for one URL. */
export interface TrackerAssessment {
  readonly url: string;
  readonly findings: readonly TrackerFinding[];
  readonly beaconPaths: readonly TrackerPathEntry[];
  readonly classes: readonly TrackerClass[];
  readonly verdict: UrlVerdictValue;
  readonly reason: string;
}

/** Assess one URL. Beacons and fingerprinting flag; tags ride with a note. Pure. */
export function trackerClassifyAssess(url: string): TrackerAssessment {
  const parts = trackerClassifyParse(url);
  const findings = trackerParamFindings(parts.query);
  const beaconPaths = trackerPathFindings(parts.path);
  const hasBeacon = beaconPaths.length > 0;
  const hasFingerprint = findings.some((finding) => finding.entry.class === 'fingerprint');
  const classes: TrackerClass[] = [];
  for (const finding of findings) if (!classes.includes(finding.entry.class)) classes.push(finding.entry.class);
  if (hasBeacon && !classes.includes('beacon')) classes.push('beacon');
  let verdict: UrlVerdictValue = 'allow';
  let reason = 'No tracking passengers on this navigation.';
  if (hasBeacon || hasFingerprint) {
    verdict = 'flag';
    reason = hasBeacon && hasFingerprint
      ? 'Beacon path and a fingerprint parameter together. The page measures the visit and the machine. Open with that in view.'
      : hasBeacon
        ? 'Beacon path present (' + beaconPaths[0].segment + '). The page reports the visit somewhere. Open with that in view.'
        : 'Fingerprint parameter present (' + findings.find((finding) => finding.entry.class === 'fingerprint')?.key + '). The page profiles the device. Open with that in view.';
  } else if (findings.length > 0) {
    reason =
      String(findings.length) +
      ' tag parameter(s) present, attribution-class. They ride along; the notes say what each tells its tracker.';
  }
  return { url, findings, beaconPaths, classes, verdict, reason };
}

/**
 * Rewrite a URL without its tracking passengers. Attribution, ad, social,
 * mail, and fingerprint parameters drop; everything else keeps its position.
 * Pure.
 */
export function trackerClassifyStrip(url: string): string {
  const trimmed = url.trim();
  const queryStart = trimmed.indexOf('?');
  if (queryStart < 0) return trimmed;
  const hashStart = trimmed.indexOf('#', queryStart);
  const query = trimmed.slice(queryStart + 1, hashStart >= 0 ? hashStart : undefined);
  const kept: string[] = [];
  for (const [name, value] of trackerQueryPairs(query)) {
    const entry = trackerParamByKey[name] ?? trackerFingerprintByKey[name];
    if (!entry) kept.push(value.length > 0 ? name + '=' + value : name);
  }
  const head = trimmed.slice(0, queryStart);
  const tail = hashStart >= 0 ? trimmed.slice(hashStart) : '';
  const queryPart = kept.length > 0 ? '?' + kept.join('&') : '';
  return head + queryPart + tail;
}

/** Worst of two verdicts. */
function trackerWorst(a: UrlVerdictValue, b: UrlVerdictValue): UrlVerdictValue {
  const rank: Readonly<Record<UrlVerdictValue, number>> = { allow: 0, flag: 1, deny: 2 };
  return rank[a] >= rank[b] ? a : b;
}

/** The rule's evaluate: worst verdict across the chain plus destination. Pure. */
export function trackerClassifyEvaluate(url: string, chain: readonly string[]): UrlVerdictValue {
  let worst: UrlVerdictValue = 'allow';
  for (const stop of chain.concat([url])) {
    worst = trackerWorst(worst, trackerClassifyAssess(stop).verdict);
  }
  return worst;
}

/** Per-hop audit rows. Pure. */
export interface TrackerAuditRow {
  readonly hop: number;
  readonly url: string;
  readonly tags: number;
  readonly beacons: number;
  readonly classes: readonly string[];
  readonly verdict: UrlVerdictValue;
}

/** Audit every hop. Pure. */
export function trackerClassifyAudit(url: string, chain: readonly string[]): readonly TrackerAuditRow[] {
  const rows: TrackerAuditRow[] = [];
  chain.concat([url]).forEach((stop, index) => {
    const assessment = trackerClassifyAssess(stop);
    rows.push({
      hop: index + 1,
      url: stop,
      tags: assessment.findings.length,
      beacons: assessment.beaconPaths.length,
      classes: assessment.classes,
      verdict: assessment.verdict,
    });
  });
  return rows;
}

/** One-line operator explanation. */
export function trackerClassifyExplain(url: string, chain: readonly string[]): string {
  const assessment = trackerClassifyAssess(url);
  const notes = trackerClassNotes(url);
  if (assessment.verdict === 'allow' && notes.length === 0) return 'Clean. No tracking passengers.';
  const head = assessment.verdict === 'flag' ? 'Flagged. ' : 'Fine. ';
  return head + notes.join(' ');
}

/** Batch summary. Pure. */
export interface TrackerSummary {
  readonly checked: number;
  readonly flagged: number;
  readonly noted: number;
  readonly clean: number;
  readonly classesSeen: readonly string[];
}

/** Summarize a batch of URLs. Pure. */
export function trackerClassifySummary(urls: readonly string[]): TrackerSummary {
  let flagged = 0;
  let noted = 0;
  const classes = new Set<string>();
  for (const url of urls) {
    const assessment = trackerClassifyAssess(url);
    if (assessment.verdict === 'flag') flagged++;
    if (assessment.verdict === 'allow' && assessment.classes.length > 0) noted++;
    for (const trackerClass of assessment.classes) classes.add(trackerClass);
  }
  return {
    checked: urls.length,
    flagged,
    noted,
    clean: urls.length - flagged - noted,
    classesSeen: Array.from(classes).sort(),
  };
}

// ---------------------------------------------------------------------------
// Runbook and diagnostics.
// ---------------------------------------------------------------------------

/** The operator runbook that applies when this rule fires. */
export const trackerClassifyRunbookSteps: readonly string[] = [
  'When Tracker Classify flags:',
  'Read the class notes aloud in the receipt; the user decides with facts, not adjectives.',
  'Offer the stripped URL for anything the user is about to sign in to; tags leak referrers to the next hop.',
  'Attribution tags never block a navigation and never raise an alarm; they are metadata, honestly labeled.',
  'Beacons on a page the user owns are their own analytics; say so instead of scolding.',
];

/** Runbook accessor so registries can treat every rule uniformly. */
export function trackerClassifyRunbook(): readonly string[] {
  return trackerClassifyRunbookSteps;
}

/** Deterministic diagnostics snapshot for the posture scorer. */
export function trackerClassifyDiagnostics(): {
  rule: string;
  threat: string;
  verdict: UrlVerdictValue;
  params: number;
  beacons: number;
  fingerprints: number;
  ready: boolean;
} {
  const ready =
    trackerParamCatalog.length >= 20 &&
    trackerPathCatalog.length >= 10 &&
    trackerFingerprintKeys.length >= 6 &&
    trackerParamByKey['utm_source'] !== undefined;
  return {
    rule: 'tracker-classify',
    threat: trackerClassThreat,
    verdict: 'flag',
    params: trackerParamCatalog.length,
    beacons: trackerPathCatalog.length,
    fingerprints: trackerFingerprintKeys.length,
    ready,
  };
}

/** Rules that corroborate this one when they fire on the same navigation. */
export const trackerClassifyCorrelates: readonly string[] = ['redirect-chain', 'credential-bait', 'shortener-link'];

// ---------------------------------------------------------------------------
// Worked examples.
// ---------------------------------------------------------------------------

/** One worked example for the console and the drill harness. */
export interface TrackerExample {
  readonly url: string;
  readonly chain: readonly string[];
  readonly expected: UrlVerdictValue;
  readonly why: string;
}

/** Worked examples, positive and negative, each annotated. */
export const trackerClassifyExamples: readonly TrackerExample[] = [
  {
    url: 'https://example.org/post?utm_source=newsletter&utm_medium=email',
    chain: [],
    expected: 'allow',
    why: 'Attribution tags only. The link says where it came from; that is honest metadata and it rides with a note.',
  },
  {
    url: 'https://shop.example.net/item/42',
    chain: [],
    expected: 'allow',
    why: 'No passengers at all.',
  },
  {
    url: 'https://example.com/pixel?id=8',
    chain: [],
    expected: 'flag',
    why: 'A pixel path. The visit itself is the payload; the note names the behavior.',
  },
  {
    url: 'https://news.example.net/article?p=7&device_id=a1b2c3',
    chain: [],
    expected: 'flag',
    why: 'A device identifier rides in the query. That profiles the machine, not the click.',
  },
  {
    url: 'https://search.example.com/results?q=lens&gclid=EAIaIQ',
    chain: [],
    expected: 'allow',
    why: 'An ad click id tags the visit. Attribution class; the note says the visit ties to a paid ad.',
  },
  {
    url: 'https://mail.example.org/view?mc_eid=99120',
    chain: [],
    expected: 'allow',
    why: 'A mail subscriber marker. The most personal tag; the note says it points back at one subscriber.',
  },
  {
    url: 'https://app.example.io/dashboard?_hsenc=xyz&fp=8f3a',
    chain: [],
    expected: 'flag',
    why: 'Mail envelope plus a compact fingerprint value. The fingerprint drives the flag.',
  },
  {
    url: 'https://cdn.example.net/assets/analytics.js',
    chain: [],
    expected: 'allow',
    why: 'The word analytics appears in a longer segment, not as its own segment. Exact segment matching keeps asset names clean.',
  },
  {
    url: 'https://example.com/collect?utm_campaign=spring',
    chain: [],
    expected: 'flag',
    why: 'Collect endpoint with a campaign tag on top. The beacon drives the flag; the tag rides.',
  },
  {
    url: 'https://example.org/post',
    chain: ['https://t.example.org/redirect?fbclid=Q2x', 'https://example.org/post?igshid=sh9'],
    expected: 'allow',
    why: 'Share tags from two platforms across the chain. Attribution class, so no flag; the audit table shows both hops noted.',
  },
];
