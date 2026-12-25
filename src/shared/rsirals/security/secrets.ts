/**
 * src/security/secrets.ts — Secret redaction and scanning (§13 row 6).
 *
 * Threat (§13 row 6): secret leakage into traces, cases or skills.
 * Defence, in this order:
 *
 *   1. REDACT BEFORE STORAGE — every trace writer, case compiler and
 *      skill serializer passes free text through `redact()` first; the
 *      stored form never contains the raw token.
 *   2. SCAN BEFORE ACTIVATION — `scanForSecrets()` runs over candidate
 *      skill code before a release is signed; a hit blocks activation
 *      and the report contains the KINDS found, never the values.
 *
 * ── The pattern table (10 kinds) ───────────────────────────────────────────
 *
 *   Kind            Shape
 *   --------------- ------------------------------------------------------
 *   private_key     -----BEGIN ... PRIVATE KEY----- ... -----END ...-----
 *   aws_key         AKIA + 16 upper-case alphanumerics
 *   github_token    ghp_ + 20+ url-safe characters
 *   api_key         sk- + 16+ alphanumerics (openai-style)
 *   bearer_token    "Bearer <token>" authorization header form
 *   jwt             three base64url segments starting eyJ
 *   google_key      AIza + 33+ url-safe characters
 *   slack_token     xox[baprs]- + 10+ url-safe characters
 *   conn_string     postgres://user:pass@host (credentials inline)
 *   credential      password= / secret: / token: / api_key: assignments
 *
 * All shapes are matched by ONE ordered alternation applied in a single
 * pass: the scanner never rescans replaced text, so redaction is
 * idempotent (`redact(redact(x)) === redact(x)`) and an assignment like
 * `api_key=sk-...` is consumed whole instead of double-redacted.
 * Everything is deterministic: same input, same output, always.
 */

/** The kinds of secret the table recognizes. */
export type SecretKind =
  | 'private_key'
  | 'aws_key'
  | 'github_token'
  | 'api_key'
  | 'bearer_token'
  | 'jwt'
  | 'google_key'
  | 'slack_token'
  | 'conn_string'
  | 'credential';

/** One row of the secret pattern table. */
export interface SecretPattern {
  readonly kind: SecretKind;
  /** Which alternation group (1-based) carries this kind. */
  readonly group: number;
  readonly description: string;
}

/** The pattern table, in alternation order (order is normative). */
export const SECRET_PATTERNS: readonly SecretPattern[] = [
  { kind: 'private_key', group: 1, description: 'PEM private key blocks' },
  { kind: 'aws_key', group: 2, description: 'AWS access key ids (AKIA...)' },
  { kind: 'github_token', group: 3, description: 'GitHub personal access tokens (ghp_...)' },
  { kind: 'api_key', group: 4, description: 'openai-style api keys (sk-...)' },
  { kind: 'bearer_token', group: 5, description: 'bearer authorization headers' },
  { kind: 'jwt', group: 6, description: 'JSON web tokens (eyJ...)' },
  { kind: 'google_key', group: 7, description: 'Google API keys (AIza...)' },
  { kind: 'slack_token', group: 8, description: 'Slack bot/user tokens (xoxb-...)' },
  { kind: 'conn_string', group: 9, description: 'database connection strings with inline credentials' },
  { kind: 'credential', group: 10, description: 'password= / secret: / token: / api_key= assignments' },
];

/** The replacement marker shape: `[REDACTED:kind]`. */
export function redactionMarker(kind: SecretKind): string {
  return `[REDACTED:${kind}]`;
}

// One ordered alternation: group index → kind. The credential assignment
// alternative comes LAST so specific token shapes win when they start the
// match at the same position as a bare assignment keyword would.
const SECRET_ALTERNATION = new RegExp(
  [
    /(-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----)/.source,
    /\b(AKIA[0-9A-Z]{16})\b/.source,
    /\b(ghp_[A-Za-z0-9]{20,})\b/.source,
    /\b(sk-[A-Za-z0-9][A-Za-z0-9-]{15,})\b/.source,
    /\b(Bearer\s+[A-Za-z0-9\-._~+/]{16,})/.source,
    /\b(eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{8,})\b/.source,
    /\b(AIza[0-9A-Za-z_-]{33,})\b/.source,
    /\b(xox[baprs]-[A-Za-z0-9-]{10,})\b/.source,
    /((?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|amqp):\/\/[^\s"'<>]{4,})/i.source,
    /((?<![A-Za-z0-9])(?:password|passwd|pwd|api[_-]?key|secret|token|access[_-]?key)\s*[:=]\s*["']?[^\s"'&,;{}]{4,})/.source,
  ].join('|'),
  'gi',
);

/** Which kind a match is, given its captured groups. */
function kindOfMatch(groups: readonly (string | undefined)[]): SecretKind | null {
  for (const pattern of SECRET_PATTERNS) {
    if (groups[pattern.group - 1] !== undefined) {
      return pattern.kind;
    }
  }
  return null;
}

/** The result of a secret scan: kinds only, never values. */
export interface SecretScanResult {
  readonly detected: boolean;
  /** The distinct kinds found, in order of first appearance. */
  readonly patterns: readonly string[];
}

/**
 * Scan for secrets WITHOUT redacting. Returns the kinds found — the
 * values never leave this function, so the report itself cannot leak
 * (the activation pipeline may log it freely).
 */
export function scanForSecrets(content: string): SecretScanResult {
  const kinds: string[] = [];
  for (const match of content.matchAll(SECRET_ALTERNATION)) {
    const kind = kindOfMatch(match.slice(1));
    if (kind !== null && !kinds.includes(kind)) {
      kinds.push(kind);
    }
  }
  return { detected: kinds.length > 0, patterns: kinds };
}

/**
 * Redact every secret shape in free text, BEFORE storage. Each match is
 * replaced by `[REDACTED:kind]`; the raw value never survives.
 *
 * Single pass, ordered alternation, deterministic and idempotent.
 */
export function redactSecrets(content: string): string {
  return content.replace(SECRET_ALTERNATION, (...args: unknown[]) => {
    const groups = (args.slice(1, -2) as (string | undefined)[]);
    const kind = kindOfMatch(groups);
    return kind === null ? String(args[0]) : redactionMarker(kind);
  });
}

/** Convenience alias matching the SecurityService contract name. */
export const redact = redactSecrets;

/**
 * Redact every string inside a record, preserving structure — the case
 * compiler and trace writers store OBJECTS, not just blobs, so the
 * redaction walk must reach nested strings before anything is stored.
 * Arrays and plain objects are walked depth-first; other values pass
 * through untouched; the result is a NEW structure (input never
 * mutated). Deterministic by construction (key order is preserved).
 */
export function redactRecord<T>(value: T): T {
  if (typeof value === 'string') {
    return redactSecrets(value) as unknown as T;
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactRecord(item)) as unknown as T;
  }
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, inner] of Object.entries(value as Record<string, unknown>)) {
      out[key] = redactRecord(inner);
    }
    return out as unknown as T;
  }
  return value;
}

/** True when a value contains no detectable secret shape (post-redaction audit). */
export function valueIsClean(value: unknown): boolean {
  return !scanForSecrets(flattenForScan(value)).detected;
}

/** Flatten any value to a scannable string (bounded depth, key order kept). */
function flattenForScan(value: unknown, depth = 0): string {
  if (depth > 6) {
    return '';
  }
  if (typeof value === 'string') {
    return value;
  }
  if (value === null || typeof value !== 'object') {
    return String(value);
  }
  if (Array.isArray(value)) {
    return value.map((item) => flattenForScan(item, depth + 1)).join(' ');
  }
  return Object.entries(value as Record<string, unknown>)
    .map(([key, inner]) => `${key} ${flattenForScan(inner, depth + 1)}`)
    .join(' ');
}

/**
 * The activation gate check (scan BEFORE activation, §13 row 6): given
 * candidate skill code or a release manifest blob, decide whether it may
 * be signed and activated. A hit blocks activation — fail closed (I10
 * posture) — and the reason lists kinds, not values.
 */
export function activationSecretGate(content: string): { readonly ok: boolean; readonly reason: string; readonly scan: SecretScanResult } {
  const scan = scanForSecrets(content);
  const ok = !scan.detected;
  const reason = ok
    ? 'no secret patterns found'
    : `activation blocked: secret shapes found [${scan.patterns.join(', ')}] — redact before signing`;
  return { ok, reason, scan };
}
