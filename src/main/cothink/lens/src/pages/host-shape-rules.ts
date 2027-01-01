/**
 * Inspects what a host is made of, not what it claims to be: punycode, mixed
 * scripts, address literals, and other shapes that honest names rarely wear.
 */

import type { LensUrlRule, UrlVerdictValue } from '../types';
import { normalizeUrl, hasUrlIssue } from './url-normalize';

// ---------------------------------------------------------------------------
// Prose constants.
// ---------------------------------------------------------------------------

/** Display name. */
export const hostShapeRuleName: string = 'Host Shape Screen';

/** Threat class this rule defends against. */
export const hostShapeRuleThreat: string = 'lookalike and obfuscation risk';

/** What this rule watches for. */
export const hostShapeRulePurpose: string =
  'Inspects host structure: punycode labels, mixed scripts, confusable letters, address literals, absurd label lengths, and other shapes that honest names rarely wear.';

/** Where the rule looks first, in prose. */
export const hostShapeRuleScanOrder: string =
  'Unicode evidence first, then structure. What characters the host is drawn from outranks how many labels it has.';

/** How this rule typically mis-fires, in prose. */
export const hostShapeRuleFailureMode: string =
  'Intranet hosts and legacy servers use underscores, numeric aliases, and odd label counts. Those earn notes, not blocks; the rule saves its deny for evidence stacking.';

/** Operator note. */
export const hostShapeRuleNote: string =
  'The verdict field names the characteristic action (flag); evaluate() weighs the findings and may return allow, flag, or deny.';

// ---------------------------------------------------------------------------
// Script ranges, for the mixed-script heuristic.
// ---------------------------------------------------------------------------

/** One named script and the code-point ranges it claims. */
export interface ScriptRangeEntry {
  readonly script: string;
  readonly ranges: readonly (readonly [number, number])[];
  readonly note: string;
}

/** Ranges the heuristic knows. Hosts are ASCII after IDNA; these fire when a raw unicode host arrives. */
export const SCRIPT_RANGES: readonly ScriptRangeEntry[] = [
  { script: 'latin', ranges: [[0x41, 0x5a], [0x61, 0x7a], [0xc0, 0xd6], [0xd8, 0xf6], [0xf8, 0x24f]], note: 'The everyday alphabet. Latin alone is unremarkable.' },
  { script: 'greek', ranges: [[0x370, 0x3ff], [0x1f00, 0x1fff]], note: 'Greek letters; omicron next to Latin o is a classic swap.' },
  { script: 'cyrillic', ranges: [[0x400, 0x52f]], note: 'Cyrillic letters; several are pixel-identical to Latin lookalikes.' },
  { script: 'armenian', ranges: [[0x530, 0x58f]], note: 'Armenian letters; seen in pasted IDN hosts.' },
  { script: 'hebrew', ranges: [[0x590, 0x5ff]], note: 'Hebrew letters; right-to-left rendering can reorder what an operator reads.' },
  { script: 'arabic', ranges: [[0x600, 0x6ff]], note: 'Arabic letters; same right-to-left rendering caveat.' },
  { script: 'devanagari', ranges: [[0x900, 0x97f]], note: 'Indic letters; legitimate IDN script, still worth recording.' },
  { script: 'georgian', ranges: [[0x10a0, 0x10ff]], note: 'Georgian letters; mtavruli shapes resemble Latin capitals.' },
  { script: 'thai', ranges: [[0xe00, 0xe7f]], note: 'Thai letters; legitimate IDN script.' },
  { script: 'kana', ranges: [[0x3040, 0x30ff]], note: 'Japanese kana; legitimate IDN script.' },
  { script: 'hangul', ranges: [[0x1100, 0x11ff], [0xac00, 0xd7af]], note: 'Korean syllables; legitimate IDN script.' },
  { script: 'cjk', ranges: [[0x3400, 0x4dbf], [0x4e00, 0x9fff]], note: 'Han ideographs; legitimate IDN script.' },
];

/** Script name for one code point, or null for separators, digits, and ASCII punctuation. */
export function scriptOfCodePoint(code: number): string | null {
  for (const entry of SCRIPT_RANGES) {
    for (const range of entry.ranges) {
      if (code >= range[0] && code <= range[1]) return entry.script;
    }
  }
  if (code < 0x80) {
    const isLetter = (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a);
    return isLetter ? 'latin' : null;
  }
  return 'other';
}

/** Distinct scripts present in a host string, letter characters only. */
export function scriptsInHost(host: string): readonly string[] {
  const found: string[] = [];
  for (const character of host) {
    const code = character.codePointAt(0);
    if (code === undefined) continue;
    const script = scriptOfCodePoint(code);
    if (script === null) continue;
    if (!found.includes(script)) found.push(script);
  }
  return found;
}

// ---------------------------------------------------------------------------
// Confusable letters.
// ---------------------------------------------------------------------------

/** Cyrillic code points that render nearly or exactly like Latin letters. */
export const CONFUSABLE_CYRILLIC: readonly string[] = [
  '\u0430', // a
  '\u0435', // e
  '\u043e', // o
  '\u0440', // p
  '\u0441', // c
  '\u0443', // y
  '\u0445', // x
  '\u0456', // i
  '\u0458', // j
];

/** Confusable Cyrillic letters found in a host, empty when none. */
export function confusablesInHost(host: string): readonly string[] {
  const found: string[] = [];
  for (const character of CONFUSABLE_CYRILLIC) {
    if (host.includes(character)) found.push(character);
  }
  return found;
}

// ---------------------------------------------------------------------------
// Finding catalog.
// ---------------------------------------------------------------------------

/** One structural finding on a host. */
export interface HostFindingEntry {
  readonly code: string;
  readonly weight: number;
  readonly note: string;
}

/** Weighted findings this rule can produce. Weights stack; thresholds below. */
export const HOST_FINDINGS: readonly HostFindingEntry[] = [
  { code: 'punycode-label', weight: 0.45, note: 'An xn-- label is an internationalized name wearing ASCII; the standard lookalike vehicle.' },
  { code: 'mixed-scripts', weight: 0.45, note: 'The host draws on two or more scripts; one of them is usually pretending to be the other.' },
  { code: 'cyrillic-confusables', weight: 0.3, note: 'Cyrillic letters that read as Latin appear in the host; eyes cannot tell them apart.' },
  { code: 'non-ascii-host', weight: 0.2, note: 'The host reaches the browser in raw unicode rather than punycode; worth recording.' },
  { code: 'ip-literal-host', weight: 0.45, note: 'A raw address instead of a name; no certificate identity to read, no reputation to lean on.' },
  { code: 'numeric-host', weight: 0.45, note: 'A bare integer where a name should be; the integer-address form of an IP literal.' },
  { code: 'long-label', weight: 0.25, note: 'A label stretches past forty characters; padding meant to push the real name off screen.' },
  { code: 'excess-labels', weight: 0.2, note: 'More labels than any honest hierarchy needs; depth is a hiding place.' },
  { code: 'hyphen-heavy', weight: 0.2, note: 'Three or more hyphens; the word salad a lookalike uses to borrow a brand.' },
  { code: 'underscore-in-host', weight: 0.25, note: 'Underscores are not valid in public names; common on intranets, odd on the open web.' },
  { code: 'host-trailing-dot', weight: 0.1, note: 'A trailing dot is legal DNS-root form, but it is rarely typed by a person.' },
];

/** Weight for a finding code, or 0 when unknown. */
export function hostFindingWeight(code: string): number {
  for (const entry of HOST_FINDINGS) {
    if (entry.code === code) return entry.weight;
  }
  return 0;
}

/** One finding instance with its evidence. */
export interface HostFinding {
  readonly code: string;
  readonly weight: number;
  readonly evidence: string;
  readonly note: string;
}

/** Score at which findings flag an address. */
export const HOST_FLAG_SCORE = 0.4;

/** Score at which findings deny an address. */
export const HOST_DENY_SCORE = 0.9;

// ---------------------------------------------------------------------------
// Structural detectors.
// ---------------------------------------------------------------------------

/** Dot-quad IPv4, bracketed IPv6, or a bare IPv6; all are address literals. */
export function isIpLiteralHost(host: string): boolean {
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return true;
  if (host.startsWith('[') && host.endsWith(']')) return true;
  if (host.includes(':')) return true;
  return false;
}

/** A bare integer host of four digits or more; the integer form of an address. */
export function isNumericHost(host: string): boolean {
  return /^\d{4,}$/.test(host);
}

/** Label statistics for a dot-separated host (bracketed IPv6 is exempt). */
export function hostLabelStats(host: string): {
  readonly labels: number;
  readonly longest: number;
  readonly hyphens: number;
  readonly underscores: number;
} {
  if (host.startsWith('[')) {
    return { labels: 1, longest: host.length, hyphens: 0, underscores: 0 };
  }
  const labels = host.split('.');
  let longest = 0;
  let hyphens = 0;
  let underscores = 0;
  for (const label of labels) {
    if (label.length > longest) longest = label.length;
    for (const character of label) {
      if (character === '-') hyphens++;
      if (character === '_') underscores++;
    }
  }
  return { labels: labels.length, longest, hyphens, underscores };
}

/** Longest label past which the rule flags padding. */
export const LONG_LABEL_LIMIT = 40;

/** Label count past which the rule flags depth. */
export const EXCESS_LABEL_LIMIT = 8;

/** Hyphen count past which the rule flags word salad. */
export const HYPHEN_HEAVY_LIMIT = 3;

// ---------------------------------------------------------------------------
// Findings for one host.
// ---------------------------------------------------------------------------

/** Findings for a host string, with evidence. Pure. */
export function hostShapeFindingsForHost(host: string, issues: readonly string[]): readonly HostFinding[] {
  const findings: HostFinding[] = [];
  const push = (code: string, evidence: string): void => {
    const weight = hostFindingWeight(code);
    const catalogNote = HOST_FINDINGS.find((entry) => entry.code === code);
    findings.push({ code, weight, evidence, note: catalogNote === undefined ? code : catalogNote.note });
  };

  // Punycode: any label starting with the xn-- prefix.
  const punyLabel = host.split('.').find((label) => label.toLowerCase().startsWith('xn--'));
  if (punyLabel !== undefined) push('punycode-label', punyLabel);

  // Scripts present.
  const scripts = scriptsInHost(host);
  if (scripts.length >= 2) push('mixed-scripts', scripts.join('+'));
  else if (scripts.length === 1 && scripts[0] !== 'latin') push('non-ascii-host', scripts[0]);

  // Confusable letters.
  const confusables = confusablesInHost(host);
  if (confusables.length > 0) push('cyrillic-confusables', confusables.join(' '));

  // Address literals and numeric aliases.
  if (isIpLiteralHost(host)) push('ip-literal-host', host);
  else if (isNumericHost(host)) push('numeric-host', host);

  // Label structure.
  if (!host.startsWith('[')) {
    const stats = hostLabelStats(host);
    if (stats.longest > LONG_LABEL_LIMIT) push('long-label', 'longest ' + String(stats.longest) + ' chars');
    if (stats.labels > EXCESS_LABEL_LIMIT) push('excess-labels', String(stats.labels) + ' labels');
    if (stats.hyphens >= HYPHEN_HEAVY_LIMIT) push('hyphen-heavy', String(stats.hyphens) + ' hyphens');
    if (stats.underscores > 0) push('underscore-in-host', String(stats.underscores) + ' underscore(s)');
  }

  // Repairs the normalizer already noticed.
  if (hasUrlIssueStructural(issues, 'host-trailing-dot')) push('host-trailing-dot', 'trailing dot removed during normalization');

  return findings;
}

/** Issue-code match for the raw issue strings this family shares. */
function hasUrlIssueStructural(issues: readonly string[], code: string): boolean {
  for (const issue of issues) {
    if (issue === code || issue.startsWith(code + ':')) return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// Scan, evaluate, explain.
// ---------------------------------------------------------------------------

/** The detailed result of one host-shape scan. */
export interface HostShapeScan {
  readonly host: string;
  readonly findings: readonly HostFinding[];
  readonly score: number;
  readonly verdict: UrlVerdictValue;
  readonly reason: string;
}

/** Full scan of one address against host shape. Pure. */
export function hostShapeScan(url: string): HostShapeScan {
  const norm = normalizeUrl(url);
  if (!norm.ok) {
    return {
      host: '',
      findings: [],
      score: 0,
      verdict: 'deny',
      reason: 'The address did not parse; there is no host to inspect and nothing is assumed in its favor.',
    };
  }
  if (norm.host.length === 0) {
    return {
      host: '',
      findings: [],
      score: 0,
      verdict: 'allow',
      reason: 'This scheme carries no host; host shape has nothing to judge.',
    };
  }
  const findings = hostShapeFindingsForHost(norm.host, norm.issues);
  const rawScore = findings.reduce((sum, finding) => sum + finding.weight, 0);
  const score = Math.min(1, Math.round(rawScore * 100) / 100);
  let verdict: UrlVerdictValue = 'allow';
  if (score >= HOST_DENY_SCORE) verdict = 'deny';
  else if (score >= HOST_FLAG_SCORE) verdict = 'flag';
  const reason =
    findings.length === 0
      ? 'Host shape is plain ASCII with an ordinary label structure; nothing structural to weigh.'
      : String(findings.length) + ' structural finding(s): ' + findings.map((finding) => finding.code).join(', ') + '; combined weight ' + score.toFixed(2) + '.';
  return { host: norm.host, findings, score, verdict, reason };
}

/** The rule entry point the family registry calls. Pure. */
export function hostShapeRuleEvaluate(url: string): UrlVerdictValue {
  return hostShapeScan(url).verdict;
}

/** One-line operator explanation of the verdict for one address. */
export function hostShapeExplain(url: string): string {
  const scan = hostShapeScan(url);
  const band = scan.verdict === 'allow' ? 'Allowed' : scan.verdict === 'flag' ? 'Flagged' : 'Denied';
  return band + ' by ' + hostShapeRuleName + ' (host ' + (scan.host.length === 0 ? 'none' : scan.host) + '): ' + scan.reason;
}

// ---------------------------------------------------------------------------
// The rule spec.
// ---------------------------------------------------------------------------

/** Registry spec for this rule. */
export const hostShapeRule: LensUrlRule = {
  id: 'host-shape',
  name: hostShapeRuleName,
  threat: hostShapeRuleThreat,
  purpose: hostShapeRulePurpose,
  note: hostShapeRuleNote,
  schemes: ['https', 'http', 'ws', 'wss', 'ftp', 'file'],
  hostPatterns: ['*'],
  pathPatterns: [],
  verdict: 'flag',
  evaluate: hostShapeRuleEvaluate,
};

// ---------------------------------------------------------------------------
// Worked examples, positive and negative, each annotated.
// ---------------------------------------------------------------------------

/** One worked example for the host shape screen. */
export interface HostShapeExample {
  readonly url: string;
  readonly expected: UrlVerdictValue;
  readonly why: string;
}

/** Examples the console and the drill harness render; expectations are exact. */
export const hostShapeExamples: readonly HostShapeExample[] = [
  {
    url: 'https://example.test/docs',
    expected: 'allow',
    why: 'Plain ASCII, three labels, ordinary lengths. The most common shape on the web, correctly unremarkable.',
  },
  {
    url: 'https://xn--80ak6aa92e.test/',
    expected: 'flag',
    why: 'A punycode label alone reaches the flag line; the decoded name is invisible to a human reading the address bar.',
  },
  {
    url: 'https://p\u0430ypal.test/login',
    expected: 'flag',
    why: 'Mixed scripts plus a confusable Cyrillic letter: 0.45 + 0.3. The name reads as a brand it is not.',
  },
  {
    url: 'https://p\u0430ypal-secure-account-login.test/',
    expected: 'deny',
    why: 'Mixed scripts, confusables, and hyphen-heavy word salad stack to 0.95; evidence stacking is what deny is for.',
  },
  {
    url: 'https://192.168.1.10/admin',
    expected: 'flag',
    why: 'A raw address where a name should be. Common on intranets, which is why it flags for a human rather than denying.',
  },
  {
    url: 'https://[2001:db8::1]:8443/status',
    expected: 'flag',
    why: 'Bracketed IPv6 is still an address literal; the label checks are exempt but the literal finding stands.',
  },
  {
    url: 'https://9876543210/',
    expected: 'flag',
    why: 'A bare integer host is the integer-address form of an IP literal; no name, no identity to check.',
  },
  {
    url: 'https://api-v2.staging.example.test/',
    expected: 'allow',
    why: 'Two hyphens stay under the word-salad line; internal naming conventions earn no finding at all.',
  },
  {
    url: 'https://my_host.test/',
    expected: 'allow',
    why: 'An underscore is invalid on the public web at 0.25 weight; below the flag line, recorded as a note for intranet realism.',
  },
  {
    url: 'https://shop.example.test./catalog',
    expected: 'allow',
    why: 'The trailing DNS-root dot is legal and normalized away; the finding records it at 0.1 and the verdict stays allow.',
  },
];

// ---------------------------------------------------------------------------
// Correlates and diagnostics.
// ---------------------------------------------------------------------------

/** Rules that corroborate this one when they fire on the same address. */
export const hostShapeRuleCorrelates: readonly string[] = [
  'scheme',
  'path-query',
];

/** What a flag from this rule usually means, for the operator runbook. */
export const hostShapeRuleRunbookSteps: readonly string[] = [
  'When the host shape screen flags an address:',
  'Decode any punycode label before showing the address to the user; the decoded name is the evidence.',
  'An IP literal flag on a documented intranet host is expected; the site packs can carry an allowlist note.',
  'A deny from stacked findings is the rule saying the name is dressed up; show the finding list, not just the score.',
];

/** Deterministic diagnostics snapshot for the family posture scorer. */
export function hostShapeRuleDiagnostics(): {
  readonly rule: string;
  readonly threat: string;
  readonly findings: number;
  readonly scripts: number;
  readonly flagScore: number;
  readonly denyScore: number;
  readonly ready: boolean;
} {
  const ready =
    HOST_FLAG_SCORE < HOST_DENY_SCORE &&
    HOST_FINDINGS.every((entry) => entry.weight > 0 && entry.note.length > 0) &&
    scriptOfCodePoint(0x0430) === 'cyrillic';
  return {
    rule: hostShapeRule.id,
    threat: hostShapeRuleThreat,
    findings: HOST_FINDINGS.length,
    scripts: SCRIPT_RANGES.length,
    flagScore: HOST_FLAG_SCORE,
    denyScore: HOST_DENY_SCORE,
    ready,
  };
}
