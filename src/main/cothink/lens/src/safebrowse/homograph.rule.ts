/**
 * Catches hosts that look like somewhere else: punycode labels, mixed-script
 * labels, invisible characters inside the host, and trailing-dot tricks. The
 * verdict is flag on its own and deny when the shape sits on a login path.
 */

import type { LensSafeRule, UrlVerdictValue } from '../types';

// ---------------------------------------------------------------------------
// Prose constants.
// ---------------------------------------------------------------------------

/** Display name. */
export const homographName: string = 'Homograph Host';

/** Threat class this rule defends against. */
export const homographThreat: string = 'lookalike domain';

/** What this rule watches for. */
export const homographPurpose: string =
  'Catches hosts wearing a disguise: punycode labels, mixed-script labels, invisible characters, and trailing-dot tricks, judged hardest when they sit on a login path.';

/** Where the rule looks first, in prose. */
export const homographScanOrder: string =
  'Invisible characters first, then script mixing per label, then punycode, then dot tricks; the path only changes severity, never detection.';

/** How this rule typically mis-fires, in prose. */
export const homographFailureMode: string =
  'Internationalized domains in a single script are everyday web. The rule judges mixing and mimicry, not foreignness, and it reads characters rather than admiring ASCII wit like rn for m.';

/** Operator note. */
export const homographNote: string =
  'Characters can lie about what they look like. When a host mixes scripts or hides invisible marks, the name you read is not the name you visit.';

/** Static reason attached to the spec when the rule matches. */
export const homographDenyReason: string =
  'The host shows lookalike construction and the path asks for credentials or verification. Names like this are built to be misread.';

// ---------------------------------------------------------------------------
// Spec — the registry item for this rule.
// ---------------------------------------------------------------------------

/** Safe-browse rule spec: homograph host analysis. */
export const homographRule: LensSafeRule = {
  id: 'homograph-host',
  name: homographName,
  threat: homographThreat,
  purpose: homographPurpose,
  note: homographNote,
  inspects: ['host-labels', 'script-mixing', 'invisible-chars', 'punycode', 'path'],
  verdict: 'flag',
  reason: homographDenyReason,
  evaluate: (url, chain) => homographEvaluate(url, chain),
};

// ---------------------------------------------------------------------------
// Script ranges.
// ---------------------------------------------------------------------------

/** One code point range mapped to a script name. Inclusive bounds. */
export interface HomographScriptRange {
  readonly name: string;
  readonly from: number;
  readonly to: number;
  readonly note: string;
}

/**
 * Script ranges the rule needs. Latin-extension ranges normalize to plain
 * latin so accents and fullwidth forms do not fabricate false mixing.
 */
export const homographScriptRanges: readonly HomographScriptRange[] = [
  { name: 'latin', from: 0x0041, to: 0x005a, note: 'ASCII capital letters.' },
  { name: 'latin', from: 0x0061, to: 0x007a, note: 'ASCII small letters.' },
  { name: 'latin', from: 0x00c0, to: 0x00ff, note: 'Latin-1 supplement; accents like é and ñ. Read as plain latin.' },
  { name: 'latin', from: 0x0100, to: 0x017f, note: 'Latin extended-A. Read as plain latin.' },
  { name: 'latin', from: 0x0180, to: 0x024f, note: 'Latin extended-B. Read as plain latin.' },
  { name: 'greek', from: 0x0370, to: 0x03ff, note: 'Greek and Coptic block.' },
  { name: 'greek', from: 0x1f00, to: 0x1fff, note: 'Greek extended; polytonic vowels.' },
  { name: 'cyrillic', from: 0x0400, to: 0x04ff, note: 'Cyrillic core. Source of the classic lookalike letters.' },
  { name: 'cyrillic', from: 0x0500, to: 0x052f, note: 'Cyrillic supplement.' },
  { name: 'armenian', from: 0x0530, to: 0x058f, note: 'Armenian block; several lowercase forms mimic latin.' },
  { name: 'hebrew', from: 0x0590, to: 0x05ff, note: 'Hebrew block.' },
  { name: 'arabic', from: 0x0600, to: 0x06ff, note: 'Arabic block.' },
  { name: 'devanagari', from: 0x0900, to: 0x097f, note: 'Devanagari block.' },
  { name: 'georgian', from: 0x10a0, to: 0x10ff, note: 'Georgian block.' },
  { name: 'thai', from: 0x0e00, to: 0x0e7f, note: 'Thai block.' },
  { name: 'hiragana', from: 0x3040, to: 0x309f, note: 'Hiragana. Mixes with kanji every day in Japanese domains.' },
  { name: 'katakana', from: 0x30a0, to: 0x30ff, note: 'Katakana. Same everyday mixing.' },
  { name: 'han', from: 0x3400, to: 0x4dbf, note: 'CJK extension A.' },
  { name: 'han', from: 0x4e00, to: 0x9fff, note: 'CJK unified ideographs, the kanji core.' },
  { name: 'hangul', from: 0x1100, to: 0x11ff, note: 'Hangul jamo.' },
  { name: 'hangul', from: 0xac00, to: 0xd7af, note: 'Hangul syllables.' },
  { name: 'latin', from: 0xff21, to: 0xff3a, note: 'Fullwidth capital letters. Read as plain latin.' },
  { name: 'latin', from: 0xff41, to: 0xff5a, note: 'Fullwidth small letters. Read as plain latin.' },
];

/** Script pairs that mix legitimately; a label whose scripts fit inside one of these is not flagged. */
export const homographAllowedMixes: readonly (readonly string[])[] = [
  ['han', 'hiragana', 'katakana'],
  ['han', 'hangul'],
  ['hiragana', 'katakana'],
];

// ---------------------------------------------------------------------------
// Confusables and invisibles.
// ---------------------------------------------------------------------------

/** One character that visually mimics a latin one. */
export interface HomographConfusable {
  readonly char: string;
  readonly latinDouble: string;
  readonly script: string;
  readonly note: string;
}

/**
 * Confusable catalog. These only count when the same label also carries plain
 * latin letters; that is the classic swap into a brand name. A label written
 * entirely in one of these scripts is ordinary internationalized web.
 */
export const homographConfusables: readonly HomographConfusable[] = [
  { char: 'а', latinDouble: 'a', script: 'cyrillic', note: 'Cyrillic a; indistinguishable from latin a in most fonts.' },
  { char: 'е', latinDouble: 'e', script: 'cyrillic', note: 'Cyrillic ie.' },
  { char: 'о', latinDouble: 'o', script: 'cyrillic', note: 'Cyrillic o.' },
  { char: 'р', latinDouble: 'p', script: 'cyrillic', note: 'Cyrillic er.' },
  { char: 'с', latinDouble: 'c', script: 'cyrillic', note: 'Cyrillic es.' },
  { char: 'у', latinDouble: 'y', script: 'cyrillic', note: 'Cyrillic u.' },
  { char: 'х', latinDouble: 'x', script: 'cyrillic', note: 'Cyrillic ha.' },
  { char: 'і', latinDouble: 'i', script: 'cyrillic', note: 'Cyrillic dotted i; no dot in most renderings.' },
  { char: 'ѕ', latinDouble: 's', script: 'cyrillic', note: 'Cyrillic dze.' },
  { char: 'ԁ', latinDouble: 'd', script: 'cyrillic', note: 'Cyrillic kort de.' },
  { char: 'ο', latinDouble: 'o', script: 'greek', note: 'Greek omicron.' },
  { char: 'α', latinDouble: 'a', script: 'greek', note: 'Greek alpha.' },
  { char: 'ε', latinDouble: 'e', script: 'greek', note: 'Greek epsilon.' },
  { char: 'ι', latinDouble: 'i', script: 'greek', note: 'Greek iota.' },
  { char: 'κ', latinDouble: 'k', script: 'greek', note: 'Greek kappa.' },
  { char: 'ρ', latinDouble: 'p', script: 'greek', note: 'Greek rho.' },
  { char: 'τ', latinDouble: 't', script: 'greek', note: 'Greek tau.' },
  { char: 'ν', latinDouble: 'v', script: 'greek', note: 'Greek nu.' },
  { char: 'χ', latinDouble: 'x', script: 'greek', note: 'Greek chi.' },
  { char: 'ј', latinDouble: 'j', script: 'cyrillic', note: 'Cyrillic je; a straight-backed j with no hook.' },
];

/** One invisible or formatting character that can hide inside a host. */
export interface HomographInvisible {
  readonly char: string;
  readonly name: string;
  readonly note: string;
}

/** Invisible catalog: characters that occupy space in the string and none on screen. */
export const homographInvisibles: readonly HomographInvisible[] = [
  { char: '\u200b', name: 'zero-width space', note: 'Breaks the label apart invisibly; a paste-and-render trick.' },
  { char: '\u200c', name: 'zero-width non-joiner', note: 'Invisible separator; never legitimate in a host name.' },
  { char: '\u200d', name: 'zero-width joiner', note: 'Steganography carrier; also breaks tokenizers.' },
  { char: '\u200e', name: 'left-to-right mark', note: 'Direction mark; can reorder how a name reads.' },
  { char: '\u200f', name: 'right-to-left mark', note: 'Direction mark; the bidi mirror trick lives here.' },
  { char: '\u2060', name: 'word joiner', note: 'Invisible glue; same family as the zero-width marks.' },
  { char: '\u00ad', name: 'soft hyphen', note: 'Hyphen that renders as nothing; classic in PDFs and now in hosts.' },
  { char: '\ufeff', name: 'byte order mark', note: 'A file header caught wearing a character costume.' },
];

// ---------------------------------------------------------------------------
// Weights and thresholds.
// ---------------------------------------------------------------------------

/** Verdict weights for each finding class. Purely local scoring, for ranking and explanation. */
export const homographWeights = {
  punycodeLabel: 0.45,
  mixedScriptLabel: 0.4,
  mixedWithLatinLookalikeScript: 0.1,
  confusableChar: 0.15,
  confusableCap: 0.45,
  invisibleChar: 0.3,
  invisibleCap: 0.6,
  dotTrick: 0.25,
  maxScore: 1,
} as const;

/** Path tokens that turn a flagged host into a denied one. */
export const homographLoginTokens: readonly string[] = [
  'login',
  'signin',
  'sign-in',
  'signon',
  'auth',
  'account',
  'password',
  'verify',
  'session',
  'security',
  'reset',
];

// ---------------------------------------------------------------------------
// Parsing.
// ---------------------------------------------------------------------------

/** Host and path pulled out of one URL, lowercased where it matters. */
export interface HomographParts {
  readonly ok: boolean;
  readonly scheme: string;
  readonly host: string;
  readonly path: string;
  readonly issues: readonly string[];
}

/** Parse one URL into host and path without host APIs. Pure. */
export function homographParse(url: string): HomographParts {
  const issues: string[] = [];
  const trimmed = url.trim();
  const schemeEnd = trimmed.indexOf('://');
  let rest = trimmed;
  let scheme = '';
  if (schemeEnd >= 0) {
    scheme = trimmed.slice(0, schemeEnd).toLowerCase();
    rest = trimmed.slice(schemeEnd + 3);
  } else {
    issues.push('no scheme written; host analysis continues regardless');
  }
  let hostPart = rest;
  let path = '';
  const pathStart = rest.search(/[/?#]/);
  if (pathStart >= 0) {
    hostPart = rest.slice(0, pathStart);
    path = rest.slice(pathStart);
  }
  const at = hostPart.lastIndexOf('@');
  if (at >= 0) {
    issues.push('userinfo component before the host; the real destination is after the @');
    hostPart = hostPart.slice(at + 1);
  }
  const port = hostPart.indexOf(':');
  if (port >= 0) hostPart = hostPart.slice(0, port);
  const host = hostPart.toLowerCase();
  if (host.length === 0) issues.push('empty host');
  const pathLower = path.toLowerCase();
  return { ok: host.length > 0, scheme, host, path: pathLower, issues };
}

/** Script classification for one character. Pure. */
export function homographScriptOfChar(ch: string): string {
  const code = ch.charCodeAt(0);
  if (code >= 0x30 && code <= 0x39) return 'digit';
  if (code === 0x2d || code === 0x2e || code === 0x5f || code === 0x7e) return 'punct';
  for (const range of homographScriptRanges) {
    if (code >= range.from && code <= range.to) return range.name;
  }
  for (const invisible of homographInvisibles) {
    if (invisible.char === ch) return 'invisible';
  }
  return 'other';
}

/** Split a host into labels, keeping empty labels as a signal. Pure. */
export function homographLabels(host: string): readonly string[] {
  return host.split('.');
}

/**
 * The scripts present in one label, digits and punctuation excluded and
 * latin-extension folded into latin. Pure.
 */
export function homographLabelScripts(label: string): readonly string[] {
  const found: string[] = [];
  for (const ch of Array.from(label)) {
    const script = homographScriptOfChar(ch);
    if (script === 'digit' || script === 'punct' || script === 'invisible' || script === 'other') continue;
    if (!found.includes(script)) found.push(script);
  }
  return found;
}

// ---------------------------------------------------------------------------
// Findings.
// ---------------------------------------------------------------------------

/** One thing the rule found, with the weight it contributes. */
export interface HomographFinding {
  readonly kind: 'punycode' | 'mixed-script' | 'confusable' | 'invisible' | 'dot-trick';
  readonly where: string;
  readonly detail: string;
  readonly weight: number;
}

/** Punycode labels in the host: xn-- prefixes that decode into non-latin renderings. */
export function homographPunycodeFindings(host: string): readonly HomographFinding[] {
  const findings: HomographFinding[] = [];
  homographLabels(host).forEach((label, index) => {
    if (label.startsWith('xn--')) {
      findings.push({
        kind: 'punycode',
        where: 'label ' + String(index + 1),
        detail: 'Label "' + label + '" is punycode; it renders as a name this panel cannot see.',
        weight: homographWeights.punycodeLabel,
      });
    }
  });
  return findings;
}

/** Mixed-script labels: more than one script in one label outside the allowed pairs. */
export function homographMixedScriptFindings(host: string): readonly HomographFinding[] {
  const findings: HomographFinding[] = [];
  homographLabels(host).forEach((label, index) => {
    const scripts = homographLabelScripts(label);
    if (scripts.length < 2) return;
    const sorted = scripts.slice().sort();
    const allowed = homographAllowedMixes.some((mix) => {
      const mixSorted = mix.slice().sort();
      return mixSorted.length === sorted.length && mixSorted.every((name, i) => name === sorted[i]);
    });
    if (allowed) return;
    const spicy = scripts.includes('cyrillic') || scripts.includes('greek');
    findings.push({
      kind: 'mixed-script',
      where: 'label ' + String(index + 1) + ' ("' + label + '")',
      detail: 'Mixes ' + scripts.join(' with ') + '.' + (spicy ? ' Latin with a lookalike script is the classic brand swap.' : ''),
      weight: homographWeights.mixedScriptLabel + (spicy ? homographWeights.mixedWithLatinLookalikeScript : 0),
    });
  });
  return findings;
}

/** Confusable characters inside labels that also carry plain latin letters. */
export function homographConfusableFindings(host: string): readonly HomographFinding[] {
  const findings: HomographFinding[] = [];
  let weightSoFar = 0;
  homographLabels(host).forEach((label, index) => {
    const scripts = homographLabelScripts(label);
    if (!scripts.includes('latin')) return;
    for (const ch of Array.from(label)) {
      const hit = homographConfusables.find((entry) => entry.char === ch);
      if (!hit) continue;
      if (weightSoFar >= homographWeights.confusableCap) break;
      weightSoFar += homographWeights.confusableChar;
      findings.push({
        kind: 'confusable',
        where: 'label ' + String(index + 1) + ' ("' + label + '")',
        detail: '"' + ch + '" is ' + hit.script + ' ' + hit.note + ' It reads as latin "' + hit.latinDouble + '".',
        weight: homographWeights.confusableChar,
      });
    }
  });
  return findings;
}

/** Invisible characters anywhere in the host. */
export function homographInvisibleFindings(host: string): readonly HomographFinding[] {
  const findings: HomographFinding[] = [];
  let weightSoFar = 0;
  for (const ch of Array.from(host)) {
    const hit = homographInvisibles.find((entry) => entry.char === ch);
    if (!hit) continue;
    if (weightSoFar >= homographWeights.invisibleCap) break;
    weightSoFar += homographWeights.invisibleChar;
    findings.push({
      kind: 'invisible',
      where: 'host',
      detail: hit.name + ' found. ' + hit.note,
      weight: homographWeights.invisibleChar,
    });
  }
  return findings;
}

/** Trailing-dot and double-dot tricks in the host. */
export function homographDotTrickFindings(host: string): readonly HomographFinding[] {
  const findings: HomographFinding[] = [];
  if (host.endsWith('.')) {
    findings.push({
      kind: 'dot-trick',
      where: 'host tail',
      detail: 'Host ends in a dot. Resolver trivia for some tools, a quiet difference for a person reading it.',
      weight: homographWeights.dotTrick,
    });
  }
  if (host.includes('..')) {
    findings.push({
      kind: 'dot-trick',
      where: 'host',
      detail: 'Empty label inside the host (double dot). No honest registrar issues names like this.',
      weight: homographWeights.dotTrick,
    });
  }
  return findings;
}

/** True when the path asks for credentials, verification, or account control. */
export function homographIsLoginPath(path: string): boolean {
  return homographLoginTokens.some((token) => path.includes(token));
}

// ---------------------------------------------------------------------------
// Assessment and evaluation.
// ---------------------------------------------------------------------------

/** Full judgment for one URL. */
export interface HomographAssessment {
  readonly url: string;
  readonly host: string;
  readonly findings: readonly HomographFinding[];
  readonly score: number;
  readonly loginPath: boolean;
  readonly verdict: UrlVerdictValue;
  readonly notes: readonly string[];
}

/** Assess one URL: findings, score, and verdict. Pure. */
export function homographAssess(url: string): HomographAssessment {
  const parts = homographParse(url);
  const findings: HomographFinding[] = [];
  if (parts.ok) {
    findings.push(...homographInvisibleFindings(parts.host));
    findings.push(...homographMixedScriptFindings(parts.host));
    findings.push(...homographConfusableFindings(parts.host));
    findings.push(...homographPunycodeFindings(parts.host));
    findings.push(...homographDotTrickFindings(parts.host));
  }
  const rawScore = findings.reduce((sum, finding) => sum + finding.weight, 0);
  const score = Math.min(homographWeights.maxScore, Math.round(rawScore * 100) / 100);
  const loginPath = parts.ok && homographIsLoginPath(parts.path);
  let verdict: UrlVerdictValue = 'allow';
  if (findings.length > 0) verdict = loginPath ? 'deny' : 'flag';
  const notes: string[] = parts.issues.slice();
  if (findings.length === 0 && parts.ok && homographLabelScripts(parts.host).some((s) => s !== 'latin')) {
    notes.push('Single-script internationalized host. Everyday web; noted, not flagged.');
  }
  return { url, host: parts.host, findings, score, loginPath, verdict, notes };
}

/** Worst of two verdicts. */
function homographWorst(a: UrlVerdictValue, b: UrlVerdictValue): UrlVerdictValue {
  const rank: Readonly<Record<UrlVerdictValue, number>> = { allow: 0, flag: 1, deny: 2 };
  return rank[a] >= rank[b] ? a : b;
}

/** One row in the per-hop audit. */
export interface HomographAuditRow {
  readonly hop: number;
  readonly url: string;
  readonly host: string;
  readonly findings: number;
  readonly score: number;
  readonly verdict: UrlVerdictValue;
}

/** Audit every hop of a chain. Pure. */
export function homographAudit(url: string, chain: readonly string[]): readonly HomographAuditRow[] {
  const rows: HomographAuditRow[] = [];
  chain.concat([url]).forEach((stop, index) => {
    const assessment = homographAssess(stop);
    rows.push({
      hop: index + 1,
      url: stop,
      host: assessment.host,
      findings: assessment.findings.length,
      score: assessment.score,
      verdict: assessment.verdict,
    });
  });
  return rows;
}

/** The rule's evaluate: worst verdict across every hop. Pure. */
export function homographEvaluate(url: string, chain: readonly string[]): UrlVerdictValue {
  let worst: UrlVerdictValue = 'allow';
  for (const stop of chain.concat([url])) {
    worst = homographWorst(worst, homographAssess(stop).verdict);
  }
  return worst;
}

/** One-line operator explanation. */
export function homographExplain(url: string, chain: readonly string[]): string {
  const stops = chain.concat([url]);
  let worst: HomographAssessment | undefined;
  for (const stop of stops) {
    const assessment = homographAssess(stop);
    if (assessment.verdict !== 'allow') {
      if (!worst || rankOf(assessment.verdict) > rankOf(worst.verdict)) worst = assessment;
    }
  }
  if (!worst) return 'Clean. Every host reads as what it is.';
  return (
    worst.verdict +
    ' at "' +
    worst.host +
    '": ' +
    worst.findings.map((finding) => finding.kind).join(', ') +
    (worst.loginPath ? '. Login-shaped path sharpens it.' : '.')
  );
}

function rankOf(verdict: UrlVerdictValue): number {
  const rank: Readonly<Record<UrlVerdictValue, number>> = { allow: 0, flag: 1, deny: 2 };
  return rank[verdict];
}

/** Batch summary across a set of destinations. Pure. */
export interface HomographSummary {
  readonly checked: number;
  readonly denied: number;
  readonly flagged: number;
  readonly allowed: number;
  readonly worstScore: number;
  readonly kindsSeen: readonly string[];
}

/** Summarize a batch of URLs. Pure. */
export function homographSummary(urls: readonly string[]): HomographSummary {
  let denied = 0;
  let flagged = 0;
  let worstScore = 0;
  const kinds = new Set<string>();
  for (const url of urls) {
    const assessment = homographAssess(url);
    if (assessment.verdict === 'deny') denied++;
    if (assessment.verdict === 'flag') flagged++;
    if (assessment.score > worstScore) worstScore = assessment.score;
    for (const finding of assessment.findings) kinds.add(finding.kind);
  }
  return {
    checked: urls.length,
    denied,
    flagged,
    allowed: urls.length - denied - flagged,
    worstScore,
    kindsSeen: Array.from(kinds).sort(),
  };
}

// ---------------------------------------------------------------------------
// Runbook and diagnostics.
// ---------------------------------------------------------------------------

/** The operator runbook that applies when this rule fires. */
export const homographRunbookSteps: readonly string[] = [
  'When Homograph Host flags or denies:',
  'Show the user the real host, character by character if needed; the whole point is that the rendered name lies.',
  'A deny on a login path is stated once, calmly, with the destination named; no second chances through a different hop.',
  'Punycode alone with a plain path gets a flag and a note, not a lecture.',
  'Single-script internationalized domains never get flagged; respect ordinary non-latin web.',
];

/** Runbook accessor so registries can treat every rule uniformly. */
export function homographRunbook(): readonly string[] {
  return homographRunbookSteps;
}

/** Deterministic diagnostics snapshot for the posture scorer. */
export function homographDiagnostics(): {
  rule: string;
  threat: string;
  verdict: UrlVerdictValue;
  scriptRanges: number;
  confusables: number;
  invisibles: number;
  ready: boolean;
} {
  const ready =
    homographScriptRanges.length > 0 &&
    homographConfusables.length > 0 &&
    homographInvisibles.length > 0 &&
    homographLoginTokens.includes('login');
  return {
    rule: 'homograph-host',
    threat: homographThreat,
    verdict: 'flag',
    scriptRanges: homographScriptRanges.length,
    confusables: homographConfusables.length,
    invisibles: homographInvisibles.length,
    ready,
  };
}

/** Rules that corroborate this one when they fire on the same navigation. */
export const homographCorrelates: readonly string[] = ['scheme-lock', 'credential-bait', 'redirect-chain'];

// ---------------------------------------------------------------------------
// Worked examples.
// ---------------------------------------------------------------------------

/** One worked example for the console and the drill harness. */
export interface HomographExample {
  readonly url: string;
  readonly chain: readonly string[];
  readonly expected: UrlVerdictValue;
  readonly why: string;
}

/** Worked examples, positive and negative, each annotated. */
export const homographExamples: readonly HomographExample[] = [
  {
    url: 'https://аpple.example.com/account',
    chain: [],
    expected: 'deny',
    why: 'The first letter is Cyrillic а, not latin a. Mixed-script label plus an account path lands as deny.',
  },
  {
    url: 'https://example.com/docs',
    chain: [],
    expected: 'allow',
    why: 'Plain ascii host on a plain path. Nothing to see.',
  },
  {
    url: 'https://xn--pple-43d.example.com/login',
    chain: [],
    expected: 'deny',
    why: 'Punycode label on a login path. The rendered name could be anything; the rule refuses to guess.',
  },
  {
    url: 'https://ex\u200bample.com/reset-password',
    chain: [],
    expected: 'deny',
    why: 'Zero-width space inside the host plus a password reset path. Invisible characters never belong in a host.',
  },
  {
    url: 'https://gооgle.example.com/signin',
    chain: [],
    expected: 'deny',
    why: 'Two Cyrillic о letters inside a brand-shaped name, on a signin path. Textbook swap.',
  },
  {
    url: 'https://пример.рф/guide',
    chain: [],
    expected: 'allow',
    why: 'An entirely Cyrillic host, one script throughout, ordinary path. Internationalized web is normal web.',
  },
  {
    url: 'https://example.com.',
    chain: [],
    expected: 'flag',
    why: 'Trailing dot. Resolvers shrug; readers see a slightly wrong name.',
  },
  {
    url: 'https://café.example.com/menu',
    chain: [],
    expected: 'allow',
    why: 'The accent is latin-extension, which folds into plain latin. No mixing, no findings.',
  },
  {
    url: 'https://vаlidate.example.com/auth',
    chain: [],
    expected: 'deny',
    why: 'Cyrillic а inside an otherwise latin word, on an auth path.',
  },
  {
    url: 'https://shop.example.com/cart',
    chain: ['https://news.example.com/daily', 'https://xn--80ak6aa92e.com/next'],
    expected: 'flag',
    why: 'The destination is clean but hop three is punycode on a plain path. Flag, no deny: nothing credential-shaped is in play.',
  },
];
