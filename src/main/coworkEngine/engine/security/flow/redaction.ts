/**
 * Deterministic, label-aware redaction over the shared pattern catalog.
 *
 * Detection reuses the governance redaction catalog (its regexes and
 * validators) rather than maintaining a second set here. This module selects
 * which catalog entries fire for a given trust label, applies an absolute path
 * rule the catalog does not cover, and returns the rewritten text plus the
 * ordered ids of the rules that changed something.
 *
 * The posture is monotone in the lattice: the less trusted the label, the more
 * rules fire. Trust never buys a wider egress surface.
 *   trusted_user_input  credential shapes only; the user may deliberately type
 *                       their own identifiers, but tokens never egress;
 *   app_derived         plus public IPv4;
 *   sandbox_output      plus email and phone;
 *   document_content    plus card numbers and absolute file paths;
 *   connector_content   full set;
 *   web_content         full set;
 *   model_output        full set — generated text is the leak carrier.
 *
 * Pure: no I/O, no clock, no storage, no module context.
 */

import {
  REDACTION_PATTERNS,
  type RedactionPattern,
} from '../../governance/redact';
import { LABEL_TRUST_ORDER, type TrustLabel } from './labels';

export { luhnValid as luhnCheck } from '../../governance/redact';

/** JSON shape accepted by the recursive scrubber. */
export type JsonValue =
  | string
  | number
  | boolean
  | null
  | JsonValue[]
  | { [key: string]: JsonValue };

export interface RedactionRule {
  /** Stable id, collected into `applied` for auditability. */
  readonly id: string;
  /** Human-readable label for surfaces. */
  readonly label: string;
  /** Match pattern; must be global so every occurrence is rewritten. */
  readonly pattern: RegExp;
  /** Literal replacement token. */
  readonly replacement: string;
  /** Optional validator: false keeps the original text. */
  readonly validate?: (matched: string) => boolean;
  /** Optional keep-filter: true keeps the original text. */
  readonly keep?: (matched: string, opts: RedactOptions) => boolean;
}

export interface RedactOptions {
  /** Extra caller-supplied rules, applied after the selected ones. */
  readonly extra?: readonly RedactionRule[];
  /** Email domains that must NOT be redacted. */
  readonly keepDomains?: readonly string[];
  /**
   * Filesystem roots safe to mention in absolute paths. Paths inside any of
   * them are kept; with no roots, no absolute path is considered safe.
   */
  readonly allowedRoots?: readonly string[];
}

/** Replacement token per catalog kind. Unmapped kinds fail closed. */
const KIND_REPLACEMENTS: Readonly<Record<string, string>> = {
  private_key: '[PRIVATE_KEY]',
  connection_string: '[CONNECTION_STRING]',
  jwt: '[JWT]',
  github_token: '[API_KEY]',
  github_classic_token: '[API_KEY]',
  slack_token: '[API_KEY]',
  aws_access_key: '[API_KEY]',
  aws_secret_key: '[API_KEY]',
  google_api_key: '[API_KEY]',
  anthropic_api_key: '[API_KEY]',
  openai_api_key: '[API_KEY]',
  bearer_token: '[BEARER_TOKEN]',
  ipv4: '[IP]',
  credit_card: '[CARD]',
  email: '[EMAIL]',
  phone: '[PHONE]',
  secret_like: '[SECRET]',
};

const DEFAULT_REPLACEMENT = '[REDACTED]';

/** Keep-filter for email domains, mirroring the catalog's email entry. */
function emailKeep(matched: string, opts: RedactOptions): boolean {
  const domain = matched.slice(matched.lastIndexOf('@') + 1).toLowerCase();
  return opts.keepDomains?.includes(domain) === true;
}

function ruleFromPattern(pattern: RedactionPattern): RedactionRule {
  return {
    id: pattern.id,
    label: pattern.kind,
    pattern: pattern.regex,
    replacement: KIND_REPLACEMENTS[pattern.kind] ?? DEFAULT_REPLACEMENT,
    ...(pattern.validate !== undefined ? { validate: pattern.validate } : {}),
    ...(pattern.id === 'email' ? { keep: emailKeep } : {}),
  };
}

/** The catalog entries wrapped as redaction rules, in catalog order. */
const CATALOG_RULES: readonly RedactionRule[] = REDACTION_PATTERNS.map(ruleFromPattern);

/** Normalize a path for prefix checks; null for relative or escaping paths. */
export function normalizePath(p: string): string | null {
  if (p.length === 0) {
    return null;
  }
  const unified = p.replace(/\\/g, '/');
  if (!unified.startsWith('/')) {
    return null;
  }
  const segments: string[] = [];
  for (const raw of unified.split('/')) {
    if (raw === '' || raw === '.') {
      continue;
    }
    if (raw === '..') {
      if (segments.length === 0) {
        return null;
      }
      segments.pop();
      continue;
    }
    segments.push(raw);
  }
  return `/${segments.join('/')}`;
}

/** True when `child` equals `root` or lives underneath it, both normalized. */
export function pathWithinRoot(child: string, root: string): boolean {
  const c = normalizePath(child);
  const r = normalizePath(root);
  if (c === null || r === null) {
    return false;
  }
  if (r === '/') {
    return true;
  }
  return c === r || c.startsWith(`${r}/`);
}

/** Absolute paths outside the caller's allowed roots. The catalog has no path entry. */
const FILE_PATH_RULE: RedactionRule = {
  id: 'file-path-external',
  label: 'absolute file path outside allowed roots',
  pattern:
    /(?:[A-Za-z]:\\(?:[^\s"'`|<>:*?\\]+\\)*[^\s"'`|<>:*?\\]+)|(?:\/(?:home|Users|root|etc|var|tmp|opt|usr|mnt|media|srv|private|Library)\/[^\s"'`\\]+)/g,
  replacement: '[FILE_PATH]',
  keep: (matched, opts) => {
    const roots = opts.allowedRoots;
    if (roots === undefined || roots.length === 0) {
      return false;
    }
    return roots.some((root) => pathWithinRoot(matched, root));
  },
};

/** Every selectable rule id, for the posture self-check. */
export const REDACTION_RULE_IDS: readonly string[] = Object.freeze([
  ...CATALOG_RULES.map((rule) => rule.id),
  FILE_PATH_RULE.id,
]);

const CREDENTIAL_IDS: readonly string[] = [
  'private_key',
  'connection_string',
  'jwt',
  'github_token',
  'github_classic_token',
  'slack_token',
  'aws_access_key',
  'aws_secret_key',
  'google_api_key',
  'anthropic_api_key',
  'openai_api_key',
  'bearer_token',
];

/**
 * Which rule ids fire per label. Rows only add rules as trust decreases; the
 * last four rows are equal because no further rule is selectable. The
 * catalog's entropy heuristic is deliberately excluded: label-aware redaction
 * needs stable, explainable rule ids, and a broad heuristic would over-redact
 * ordinary long identifiers in prose.
 */
export const LABEL_REDACTION_POSTURES: Readonly<Record<TrustLabel, readonly string[]>> = {
  trusted_user_input: [...CREDENTIAL_IDS],
  app_derived: [...CREDENTIAL_IDS, 'ipv4'],
  sandbox_output: [...CREDENTIAL_IDS, 'ipv4', 'email', 'phone'],
  document_content: [...CREDENTIAL_IDS, 'ipv4', 'email', 'phone', 'credit_card', 'file-path-external'],
  connector_content: [...CREDENTIAL_IDS, 'ipv4', 'email', 'phone', 'credit_card', 'file-path-external'],
  web_content: [...CREDENTIAL_IDS, 'ipv4', 'email', 'phone', 'credit_card', 'file-path-external'],
  model_output: [...CREDENTIAL_IDS, 'ipv4', 'email', 'phone', 'credit_card', 'file-path-external'],
};

/**
 * Rules selected by the label's posture, in catalog order with the path rule
 * last. An unknown label fails closed to the full set, never to none.
 */
export function redactionRulesForLabel(label: TrustLabel): readonly RedactionRule[] {
  const posture = LABEL_REDACTION_POSTURES[label] ?? LABEL_REDACTION_POSTURES.model_output;
  const wanted = new Set<string>(posture);
  const rules = CATALOG_RULES.filter((rule) => wanted.has(rule.id));
  if (wanted.has(FILE_PATH_RULE.id)) {
    rules.push(FILE_PATH_RULE);
  }
  return rules;
}

interface RawHit {
  readonly start: number;
  readonly end: number;
  readonly ruleIndex: number;
}

/** Apply a rule list with catalog-style overlap resolution (earlier rule wins). */
function applyRules(
  text: string,
  rules: readonly RedactionRule[],
  opts: RedactOptions,
): { text: string; applied: string[] } {
  const found: RawHit[] = [];
  for (let ruleIndex = 0; ruleIndex < rules.length; ruleIndex += 1) {
    const rule = rules[ruleIndex]!;
    for (const match of text.matchAll(rule.pattern)) {
      const raw = match[0];
      if (raw.length === 0) {
        continue;
      }
      if (rule.validate !== undefined && !rule.validate(raw)) {
        continue;
      }
      if (rule.keep !== undefined && rule.keep(raw, opts)) {
        continue;
      }
      const start = match.index ?? 0;
      found.push({ start, end: start + raw.length, ruleIndex });
    }
  }

  found.sort(
    (a, b) => a.ruleIndex - b.ruleIndex || a.start - b.start || b.end - a.end,
  );
  const chosen: RawHit[] = [];
  const overlaps = (a: RawHit, b: RawHit): boolean => a.start < b.end && b.start < a.end;
  for (const hit of found) {
    if (chosen.some((kept) => overlaps(kept, hit))) {
      continue;
    }
    chosen.push(hit);
  }
  chosen.sort((a, b) => a.start - b.start);

  const segments: string[] = [];
  const applied: string[] = [];
  let cursor = 0;
  for (const hit of chosen) {
    const rule = rules[hit.ruleIndex]!;
    segments.push(text.slice(cursor, hit.start), rule.replacement);
    if (!applied.includes(rule.id)) {
      applied.push(rule.id);
    }
    cursor = hit.end;
  }
  segments.push(text.slice(cursor));
  return { text: segments.join(''), applied };
}

function mergeApplied(target: string[], nested: readonly string[]): void {
  for (const id of nested) {
    if (!target.includes(id)) {
      target.push(id);
    }
  }
}

const REDACT_JSON_MAX_DEPTH = 12;
const REDACTION_DEPTH_MARKER = '[REDACTION_DEPTH_LIMIT]';

function applyRulesJson(
  value: JsonValue,
  rules: readonly RedactionRule[],
  opts: RedactOptions,
  depth: number,
): { value: JsonValue; applied: string[] } {
  if (depth > REDACT_JSON_MAX_DEPTH) {
    return { value: REDACTION_DEPTH_MARKER, applied: [] };
  }
  if (typeof value === 'string') {
    const result = applyRules(value, rules, opts);
    return { value: result.text, applied: result.applied };
  }
  if (Array.isArray(value)) {
    const applied: string[] = [];
    const out: JsonValue[] = value.map((item) => {
      const scrubbed = applyRulesJson(item, rules, opts, depth + 1);
      mergeApplied(applied, scrubbed.applied);
      return scrubbed.value;
    });
    return { value: out, applied };
  }
  if (typeof value === 'object' && value !== null) {
    const applied: string[] = [];
    const out: { [key: string]: JsonValue } = {};
    for (const [key, nested] of Object.entries(value)) {
      const scrubbed = applyRulesJson(nested, rules, opts, depth + 1);
      out[key] = scrubbed.value;
      mergeApplied(applied, scrubbed.applied);
    }
    return { value: out, applied };
  }
  return { value, applied: [] };
}

function rulesWithExtras(label: TrustLabel, opts?: RedactOptions): readonly RedactionRule[] {
  const selected = redactionRulesForLabel(label);
  return opts?.extra === undefined ? selected : [...selected, ...opts.extra];
}

/** Rewrite text with the label's posture plus any extra rules. */
export function redactTextForLabel(
  text: string,
  label: TrustLabel,
  opts?: RedactOptions,
): { text: string; applied: string[]; label: TrustLabel } {
  const result = applyRules(text, rulesWithExtras(label, opts), opts ?? {});
  return { text: result.text, applied: result.applied, label };
}

/** Rewrite every string in a JSON value with the label's posture. */
export function redactJsonForLabel(
  value: JsonValue,
  label: TrustLabel,
  opts?: RedactOptions,
): { value: JsonValue; applied: string[]; label: TrustLabel } {
  const result = applyRulesJson(value, rulesWithExtras(label, opts), opts ?? {}, 0);
  return { value: result.value, applied: result.applied, label };
}

/** Strictest posture, for callers that have no label to supply. */
export function redactText(
  text: string,
  opts?: RedactOptions,
): { text: string; applied: string[] } {
  const result = applyRules(text, rulesWithExtras('model_output', opts), opts ?? {});
  return { text: result.text, applied: result.applied };
}

/** Strictest posture applied recursively to a JSON value. */
export function redactJson(
  value: JsonValue,
  opts?: RedactOptions,
): { value: JsonValue; applied: string[] } {
  const result = applyRulesJson(value, rulesWithExtras('model_output', opts), opts ?? {}, 0);
  return { value: result.value, applied: result.applied };
}

/**
 * Posture self-check: every label has a row, every id is selectable, and each
 * row is a superset of its more-trusted neighbor. An empty list means trust
 * can never buy a wider egress surface. This verifies, it never repairs.
 */
export function redactionPostureIssues(): readonly string[] {
  const issues: string[] = [];
  const ids = new Set<string>(REDACTION_RULE_IDS);
  let previous: readonly string[] | undefined;
  for (const label of LABEL_TRUST_ORDER) {
    const posture = LABEL_REDACTION_POSTURES[label];
    if (posture === undefined) {
      issues.push(`label "${label}" has no redaction posture row`);
      continue;
    }
    for (const id of posture) {
      if (!ids.has(id)) {
        issues.push(`posture for "${label}" references unknown rule id "${id}"`);
      }
    }
    if (previous !== undefined) {
      const currentSet = new Set<string>(posture);
      for (const id of previous) {
        if (!currentSet.has(id)) {
          issues.push(
            `posture for "${label}" drops rule "${id}" that its more-trusted neighbor carries`,
          );
        }
      }
    }
    previous = posture;
  }
  return issues;
}
