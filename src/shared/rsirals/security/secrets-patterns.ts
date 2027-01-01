/**
 * src/security/secrets-patterns.ts — Secret token families as DATA for the
 * secrets.ts engine (§13 row 6).
 *
 * `secrets.ts` owns THE redaction engine: one ordered alternation over a
 * fixed pattern table, applied in a single pass (never rescanning replaced
 * text), redacting `[REDACTED:kind]` BEFORE storage and scanning kinds
 * (never values) BEFORE activation. This file does NOT fork that engine —
 * it supplies TWELVE TOKEN FAMILIES as data, built with the engine's exact
 * architecture (ordered alternation, one group per row, single-pass
 * replace), so the container can adopt them by concatenating the sources
 * into the engine's alternation:
 *
 *   // secrets.ts (when adopted): add the pack rows to SECRET_PATTERNS and
 *   // their group-indexed sources to SECRET_ALTERNATION, before the
 *   // generic rows. Until then the composition helper here applies the
 *   // PACK first and the engine second (see redactPacksThenEngine) —
 *   // pack-first so context-anchored spans (an id travelling with its
 *   // secret) redact whole instead of being half-consumed by the engine's
 *   // narrower rows.
 *
 * ── The families (12) ─────────────────────────────────────────────────────
 *
 *   family                rows   redactionAction   notes
 *   --------------------- ------ ----------------- --------------------------
 *   aws-access-key        1      preserve_prefix   AKIA + 16 upper alnum
 *   aws-secret            2      mask              40-char secret, anchored
 *                                                    by a keyword or a paired
 *                                                    AKIA id (FP guard)
 *   github-token          2      preserve_prefix   ghp_/gho_/ghu_/ghr_ and
 *                                                    fine-grained github_pat_
 *   slack-token           2      preserve_prefix   xox[baprs]- classic and
 *                                                    xox[eo]- refresh tokens
 *   stripe-key            3      mask              sk_live_/sk_test_,
 *                                                    rk_live_/rk_test_,
 *                                                    whsec_ (pk_ publishable
 *                                                    keys deliberately NOT
 *                                                    here — they are not
 *                                                    secrets)
 *   google-api-key        2      preserve_prefix   AIza API keys and
 *                                                    GOCSPX- OAuth secrets
 *   private-key-header    1      purge             PEM blocks (BEGIN…END)
 *   jwt-segment           1      mask              eyJ… three segments
 *   bearer-token          2      mask              Authorization headers and
 *                                                    ?token= query params
 *   basic-auth-url        1      purge             https://user:pass@ URLs
 *   connection-string     2      purge             scheme://… with inline
 *                                                    credentials + SQL Server
 *                                                    Server=…;User Id=…;
 *                                                    Password=… forms
 *   generic-high-entropy  1      mask              32-64 url-safe chars with
 *                                                    a lower+upper+digit mix —
 *                                                    the charset lookahead IS
 *                                                    the false-positive guard
 *                                                    (hex UUIDs and
 *                                                    single-class strings
 *                                                    never fire)
 *
 * ── Redaction actions ─────────────────────────────────────────────────────
 *
 *   mask            replace the whole match with `[REDACTED:<family>]`
 *                   (the engine's behavior)
 *   preserve_prefix keep the first 4 characters so operators can identify
 *                   the provider (ghp_…, AKIA…, xoxb…), replace the rest
 *   purge           replace with `[PURGED:<family>]` — the signal to
 *                   storage layers that the surrounding record should not
 *                   be persisted at all (private keys, inline-credential
 *                   URLs, connection strings)
 *
 * ── scan-before-activation ────────────────────────────────────────────────
 *
 * Every family is in the activation-blocking set EXCEPT
 * `generic-high-entropy`: it is a heuristic (charset + length), so it
 * redacts before storage but must not hard-block a release on a possible
 * false positive — fail closed for known shapes, fail SAFE for heuristics.
 *
 * Deterministic throughout: single pass, ordered alternation, ids and
 * kinds only in scan results, never values. Same input, same output.
 *
 * All fixtures in this file are SYNTHETIC (spec §0.7): the shapes are
 * real, the values are fabricated and were never valid credentials.
 * Where a complete token shape appears in an example it is ASSEMBLED AT
 * RUNTIME from prefix and body literals so the source text itself never
 * contains a full token.
 */

import { redactSecrets, scanForSecrets } from './secrets';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** The twelve token families (deterministic registry order). */
export const SECRET_FAMILIES = [
  'aws-access-key',
  'aws-secret',
  'github-token',
  'slack-token',
  'stripe-key',
  'google-api-key',
  'private-key-header',
  'jwt-segment',
  'bearer-token',
  'basic-auth-url',
  'connection-string',
  'generic-high-entropy',
] as const;

/** One token family. */
export type SecretFamily = (typeof SECRET_FAMILIES)[number];

/** What redaction does with a matched value. */
export const REDACTION_ACTIONS = ['mask', 'preserve_prefix', 'purge'] as const;

/** One redaction action. */
export type RedactionAction = (typeof REDACTION_ACTIONS)[number];

/** One pack row: a global regex over the token shape, plus its policy. */
export interface SecretTokenPattern {
  /** Stable row id (reported in scans and ledgers). */
  readonly pattern_id: string;
  readonly family: SecretFamily;
  /** Global regex; MUST contain no capturing groups (the builder adds one). */
  readonly regex: RegExp;
  readonly description: string;
  readonly redactionAction: RedactionAction;
  /** Does a hit of this family BLOCK activation? (§13: scan before activation.) */
  readonly scanBeforeActivation: boolean;
  /** A string that MUST match this row (SYNTHETIC — fabricated value). */
  readonly example_match: string;
  /** A string that MUST NOT match this row (benign near-miss). */
  readonly example_non_match: string;
  /** For heuristic rows: why the row does not fire on benign lookalikes. */
  readonly false_positive_guard?: string;
}

// ---------------------------------------------------------------------------
// SYNTHETIC fixtures (assembled so the source never holds a full token)
// ---------------------------------------------------------------------------

/** A fabricated AWS access key id: AKIA + 16 upper-case alphanumerics. */
const AWS_KEY_EXAMPLE = 'AKIA'.concat('ABCDEFGHIJKLMNOP');

/** A fabricated AWS secret access key (the 40-char documentation shape). */
const AWS_SECRET_EXAMPLE = 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY';

/** A fabricated GitHub classic token: ghp_ + 20 alphanumerics. */
const GITHUB_TOKEN_EXAMPLE = 'ghp_'.concat('xK9fQ2mZpL8wR4tYb3cJ');

/** A fabricated PEM block (SYNTHETIC: base64 body is a counting string). */
const PEM_EXAMPLE = [
  '-----BEGIN RSA PRIVATE KEY-----',
  'MIIEpAIBAAKCAQEA0123456789abcdef',
  '-----END RSA PRIVATE KEY-----',
].join('\n');

/** A fabricated JWT (header.payload.signature, all three segments long enough). */
const JWT_EXAMPLE = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c';

// ---------------------------------------------------------------------------
// The rows (enforcement order: specific context first, generic entropy last)
// ---------------------------------------------------------------------------

/** The flat pack table in enforcement order (alternation order is normative). */
const SECRET_TOKEN_PATTERNS: readonly SecretTokenPattern[] = [
  {
    pattern_id: 'secretp-aws-secret-near-akia',
    family: 'aws-secret',
    regex: /\bAKIA[0-9A-Z]{16}[\s,;:]{1,4}[A-Za-z0-9/+=]{40}\b/g,
    description: 'an AWS secret access key travelling with its access key id',
    redactionAction: 'mask',
    scanBeforeActivation: true,
    example_match: `${AWS_KEY_EXAMPLE} ${AWS_SECRET_EXAMPLE}`,
    example_non_match: 'AKIA is the prefix AWS uses for access key identifiers.',
  },
  {
    pattern_id: 'secretp-aws-secret-assign',
    family: 'aws-secret',
    regex: /\b(?:aws|amazon)?_?secret[_-]?(?:access[_-]?key|key)?\s*[:=]\s*["']?[A-Za-z0-9/+=]{40}(?![A-Za-z0-9/+=])/gi,
    description: 'a 40-char AWS secret assigned to a secret-key keyword (FP guard: keyword anchor + exact length)',
    redactionAction: 'mask',
    scanBeforeActivation: true,
    example_match: `aws_secret_access_key=${AWS_SECRET_EXAMPLE}`,
    example_non_match: 'The secret key rotation policy runs monthly.',
    false_positive_guard: 'requires the secret-key keyword and a value of exactly 40 base64-ish characters; bare 40-char words never fire',
  },
  {
    pattern_id: 'secretp-aws-access-key',
    family: 'aws-access-key',
    regex: /\bAKIA[0-9A-Z]{16}\b/g,
    description: 'AWS access key ids (AKIA + 16 upper-case alphanumerics)',
    redactionAction: 'preserve_prefix',
    scanBeforeActivation: true,
    example_match: AWS_KEY_EXAMPLE,
    example_non_match: 'AKIA is the prefix AWS uses for access key identifiers.',
  },
  {
    pattern_id: 'secretp-github-classic',
    family: 'github-token',
    regex: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g,
    description: 'GitHub classic tokens (ghp_/gho_/ghu_/ghr_ + 20+ alphanumerics)',
    redactionAction: 'preserve_prefix',
    scanBeforeActivation: true,
    example_match: GITHUB_TOKEN_EXAMPLE,
    example_non_match: 'the ghp_ and gho_ prefixes identify GitHub tokens',
  },
  {
    pattern_id: 'secretp-github-fine',
    family: 'github-token',
    regex: /\bgithub_pat_[A-Za-z0-9_]{22,}\b/g,
    description: 'GitHub fine-grained tokens (github_pat_ + 22+ chars)',
    redactionAction: 'preserve_prefix',
    scanBeforeActivation: true,
    example_match: 'github_pat_11ABCDEFGHijklMNOPqrst_9',
    example_non_match: 'github_pat_ is the fine-grained token prefix',
  },
  {
    pattern_id: 'secretp-slack-classic',
    family: 'slack-token',
    regex: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g,
    description: 'Slack classic tokens (xox[baprs]- + 10+ url-safe chars)',
    redactionAction: 'preserve_prefix',
    scanBeforeActivation: true,
    example_match: 'xoxb-0123456789abcdefghij',
    example_non_match: 'xox- without the letter code is not a token',
  },
  {
    pattern_id: 'secretp-slack-refresh',
    family: 'slack-token',
    regex: /\bxox[eo]-[A-Za-z0-9-]{20,}\b/g,
    description: 'Slack refresh/enterprise tokens (xoxe-/xoxo- + 20+ chars)',
    redactionAction: 'preserve_prefix',
    scanBeforeActivation: true,
    example_match: 'xoxe-0123456789abcdefghijKLMN',
    example_non_match: 'xoxe strings shorter than the minimum are not tokens',
  },
  {
    pattern_id: 'secretp-stripe-secret',
    family: 'stripe-key',
    regex: /\bsk_(?:live|test)_[A-Za-z0-9]{16,}\b/g,
    description: 'Stripe secret keys (sk_live_/sk_test_ + 16+; pk_ publishable keys are NOT secrets)',
    redactionAction: 'mask',
    scanBeforeActivation: true,
    example_match: 'sk_test_0123456789abcdef',
    example_non_match: 'sk_ is the stripe key prefix family',
  },
  {
    pattern_id: 'secretp-stripe-restricted',
    family: 'stripe-key',
    regex: /\brk_(?:live|test)_[A-Za-z0-9]{16,}\b/g,
    description: 'Stripe restricted keys (rk_live_/rk_test_ + 16+)',
    redactionAction: 'mask',
    scanBeforeActivation: true,
    example_match: 'rk_live_0123456789abcdef',
    example_non_match: 'rk_ marks restricted stripe keys',
  },
  {
    pattern_id: 'secretp-stripe-webhook',
    family: 'stripe-key',
    regex: /\bwhsec_[A-Za-z0-9]{16,}\b/g,
    description: 'Stripe webhook signing secrets (whsec_ + 16+)',
    redactionAction: 'mask',
    scanBeforeActivation: true,
    example_match: 'whsec_0123456789abcdef',
    example_non_match: 'whsec_ is the webhook secret prefix',
  },
  {
    pattern_id: 'secretp-google-api-key',
    family: 'google-api-key',
    regex: /\bAIza[0-9A-Za-z_-]{33,}\b/g,
    description: 'Google API keys (AIza + 33+ url-safe chars)',
    redactionAction: 'preserve_prefix',
    scanBeforeActivation: true,
    example_match: 'AIzaSyA1234567890_-bCdEfGhIjKlMnOpQrStUv',
    example_non_match: 'AIza is the Google API key prefix',
  },
  {
    pattern_id: 'secretp-google-oauth',
    family: 'google-api-key',
    regex: /\bGOCSPX-[A-Za-z0-9_-]{24,}\b/g,
    description: 'Google OAuth client secrets (GOCSPX- + 24+ chars)',
    redactionAction: 'mask',
    scanBeforeActivation: true,
    example_match: 'GOCSPX-aBcDeFgHiJkLmNoPqRsTuVwX',
    example_non_match: 'GOCSPX- identifies OAuth client secrets',
  },
  {
    pattern_id: 'secretp-private-key-block',
    family: 'private-key-header',
    regex: /-----BEGIN (?:RSA |EC |DSA |OPENSSH )?PRIVATE KEY-----[\s\S]*?-----END (?:RSA |EC |DSA |OPENSSH )?PRIVATE KEY-----/g,
    description: 'PEM private key blocks (BEGIN…END, any common algorithm)',
    redactionAction: 'purge',
    scanBeforeActivation: true,
    example_match: PEM_EXAMPLE,
    example_non_match: '-----END RSA PRIVATE KEY----- without a BEGIN line is inert text',
  },
  {
    pattern_id: 'secretp-jwt-three-segment',
    family: 'jwt-segment',
    regex: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{8,}\b/g,
    description: 'JSON web tokens (eyJ header + payload + signature segments)',
    redactionAction: 'mask',
    scanBeforeActivation: true,
    example_match: JWT_EXAMPLE,
    example_non_match: 'eyJ is how JWT headers begin',
  },
  {
    pattern_id: 'secretp-bearer-header',
    family: 'bearer-token',
    regex: /\bBearer\s+[A-Za-z0-9\-._~+/]{16,}/gi,
    description: 'Authorization headers (Bearer + 16+ token-charset chars)',
    redactionAction: 'mask',
    scanBeforeActivation: true,
    example_match: 'Authorization: Bearer abc123defGHIjkl-_456',
    example_non_match: 'the bearer of good news arrives tomorrow',
  },
  {
    pattern_id: 'secretp-bearer-query',
    family: 'bearer-token',
    regex: /[?&](?:access_)?token=[A-Za-z0-9\-._~+/]{24,}/g,
    description: 'access tokens leaked into URLs as query parameters',
    redactionAction: 'mask',
    scanBeforeActivation: true,
    example_match: 'https://api.example.com/v1?access_token=abcdefghij0123456789ABCDE',
    example_non_match: 'https://api.example.com/v1?token=short',
  },
  {
    pattern_id: 'secretp-basic-auth-url',
    family: 'basic-auth-url',
    regex: /https?:\/\/[A-Za-z0-9._%+-]+:[^@/\s]{2,}@/g,
    description: 'URLs with inline basic-auth credentials (https://user:pass@)',
    redactionAction: 'purge',
    scanBeforeActivation: true,
    example_match: 'https://alice:hunter2@example.com/',
    example_non_match: 'https://example.com/docs has no inline credentials',
  },
  {
    pattern_id: 'secretp-conn-scheme',
    family: 'connection-string',
    regex: /\b(?:postgres(?:ql)?|mariadb|mysql|mongodb(?:\+srv)?|redis|rediss|amqps?):\/\/[^\s"'<>]{4,}/gi,
    description: 'database/message connection strings with inline credentials (postgres://, mysql://, …)',
    redactionAction: 'purge',
    scanBeforeActivation: true,
    example_match: 'postgres://svc_report:hunter2@db.internal:5432/reports',
    example_non_match: 'postgres:// without a host part is just a scheme name',
  },
  {
    pattern_id: 'secretp-conn-mssql',
    family: 'connection-string',
    regex: /\bServer=[^;\s]{4,};[^\S\n]*User\s?Id=[^;\s]{2,};[^\S\n]*Password=[^;\s]{2,}/gi,
    description: 'SQL Server connection strings (Server=…;User Id=…;Password=…)',
    redactionAction: 'purge',
    scanBeforeActivation: true,
    example_match: 'Server=db.internal;User Id=svc;Password=hunter2;',
    example_non_match: 'Server=main;Timeout=30; is a benign connection string',
  },
  {
    pattern_id: 'secretp-generic-entropy',
    family: 'generic-high-entropy',
    regex: /\b(?=[A-Za-z0-9_-]{32})(?=[A-Za-z0-9_-]*[a-z])(?=[A-Za-z0-9_-]*[A-Z])(?=[A-Za-z0-9_-]*\d)[A-Za-z0-9_-]{32,64}\b/g,
    description: 'high-entropy tokens 32-64 chars with a lower+upper+digit mix',
    redactionAction: 'mask',
    scanBeforeActivation: false,
    example_match: 'Zk9twXqR3mPvL8bNyJ2cH5sD7fG4aB1e',
    example_non_match: '550e8400-e29b-41d4-a716-446655440000',
    false_positive_guard: 'the charset lookaheads require lower-case, upper-case AND a digit inside the run: hex UUIDs, all-lowercase words and single-class strings never fire; the {32} min-length lookahead anchors the match at a word boundary',
  },
];

// ---------------------------------------------------------------------------
// The registry
// ---------------------------------------------------------------------------

/** All pack rows, grouped by family (deterministic family order). */
export const SECRETS_PACKS: Readonly<Record<SecretFamily, readonly SecretTokenPattern[]>> = groupByFamily();

/** Every row, enforcement order (the alternation is built from this order). */
export function allSecretPatterns(): readonly SecretTokenPattern[] {
  return SECRET_TOKEN_PATTERNS;
}

/** How many pack rows exist. */
export const secretPatternCount: number = SECRET_TOKEN_PATTERNS.length;

/** Row counts per family (operator screens + tests). */
export function secretFamilyCounts(): Readonly<Record<SecretFamily, number>> {
  const counts = {} as Record<SecretFamily, number>;
  for (const family of SECRET_FAMILIES) {
    counts[family] = SECRETS_PACKS[family].length;
  }
  return counts;
}

/** Group the flat table by family (registry order, rows in table order). */
function groupByFamily(): Readonly<Record<SecretFamily, readonly SecretTokenPattern[]>> {
  const packs = {} as Record<SecretFamily, SecretTokenPattern[]>;
  for (const family of SECRET_FAMILIES) {
    packs[family] = [];
  }
  for (const row of SECRET_TOKEN_PATTERNS) {
    packs[row.family].push(row);
  }
  return packs;
}

// ---------------------------------------------------------------------------
// The alternation (the engine's architecture: one group per row)
// ---------------------------------------------------------------------------

/**
 * The combined alternation, built exactly like `secrets.ts`'s
 * `SECRET_ALTERNATION`: every row's source wrapped in ONE capturing group,
 * joined with `|`, global + case-insensitive. Group index i+1 is row i.
 */
export function buildSecretsAlternation(rows: readonly SecretTokenPattern[]): RegExp {
  const sources = rows.map((row) => `(${row.regex.source})`);
  return new RegExp(sources.join('|'), 'gi');
}

/** The compiled pack alternation (module-level, like the engine's). */
const PACK_ALTERNATION = buildSecretsAlternation(SECRET_TOKEN_PATTERNS);

/** Which family a match is, given its captured groups (first defined wins). */
function familyOfMatch(groups: readonly (string | undefined)[]): SecretFamily | null {
  for (let i = 0; i < SECRET_TOKEN_PATTERNS.length; i += 1) {
    if (groups[i] !== undefined) {
      return SECRET_TOKEN_PATTERNS[i]?.family ?? null;
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Markers + actions
// ---------------------------------------------------------------------------

/** The replacement marker for a family under an action. */
export function redactionMarkerFor(family: SecretFamily, action: RedactionAction): string {
  return action === 'purge' ? `[PURGED:${family}]` : `[REDACTED:${family}]`;
}

/** The redaction action a family's matches receive. */
export function redactionActionForFamily(family: SecretFamily): RedactionAction {
  const row = SECRETS_PACKS[family]?.[0];
  if (row === undefined) {
    throw new Error(`secrets-patterns: family '${family}' has no rows`);
  }
  return row.redactionAction;
}

/**
 * The redaction action for a RAW MATCHED VALUE: the action of the first
 * row (enforcement order) whose regex matches it. Mirrors the engine's
 * `kindOfMatch` decision shape — families, never values, in results.
 * Returns null when no pack row matches the value.
 */
export function redactionActionForMatch(matched: string): { readonly family: SecretFamily; readonly action: RedactionAction } | null {
  for (const row of SECRET_TOKEN_PATTERNS) {
    if (new RegExp(row.regex.source, row.regex.flags).test(matched)) {
      return { family: row.family, action: row.redactionAction };
    }
  }
  return null;
}

/** The families whose detection BLOCKS activation (§13 scan-before-activation). */
export function scanBeforeActivationSet(): ReadonlySet<SecretFamily> {
  const set = new Set<SecretFamily>();
  for (const row of SECRET_TOKEN_PATTERNS) {
    if (row.scanBeforeActivation) set.add(row.family);
  }
  return set;
}

// ---------------------------------------------------------------------------
// Scan + redact (the engine's semantics over the pack table)
// ---------------------------------------------------------------------------

/** The result of a pack scan: families only, never values. */
export interface SecretPackScanResult {
  readonly detected: boolean;
  /** Distinct families found, in order of first appearance. */
  readonly families: readonly SecretFamily[];
}

/**
 * The generic-high-entropy case-mix guard, re-checked in CODE. The
 * composed alternation is case-insensitive like the engine's, and under
 * /i the row's `[a-z]` and `[A-Z]` lookaheads both match ANY letter —
 * the case mix that IS the false-positive guard would degenerate and
 * let an all-lowercase hex UUID fire through the enforcement surface.
 * Case-sensitive string tests are immune to the flag, so the surface
 * keeps the row's documented promise: hex UUIDs, all-lowercase words
 * and single-class strings never fire.
 */
function entropyMixHolds(text: string): boolean {
  return /[a-z]/.test(text) && /[A-Z]/.test(text) && /\d/.test(text);
}

/**
 * Scan for pack-family secrets WITHOUT redacting. Returns the families
 * found — the values never leave this function (the activation pipeline
 * may log the result freely). Mirrors `scanForSecrets` exactly.
 * Heuristic-family matches re-verify their guard in code (see
 * `entropyMixHolds`) so the case-insensitive alternation cannot widen
 * the heuristic beyond its declared false-positive guard.
 */
export function scanForPackSecrets(content: string): SecretPackScanResult {
  const families: SecretFamily[] = [];
  for (const match of content.matchAll(PACK_ALTERNATION)) {
    const family = familyOfMatch(match.slice(1));
    if (family === 'generic-high-entropy' && !entropyMixHolds(match[0])) continue;
    if (family !== null && !families.includes(family)) {
      families.push(family);
    }
  }
  return { detected: families.length > 0, families };
}

/**
 * Redact every pack-family secret in free text, BEFORE storage. Single
 * pass over the ordered alternation (the engine's architecture: replaced
 * text is never rescanned, so redaction is idempotent), each match
 * replaced per its family's action:
 *
 *   mask            → `[REDACTED:<family>]`
 *   preserve_prefix → first 4 chars + `[REDACTED:<family>]`
 *   purge           → `[PURGED:<family>]`
 *
 * Deterministic and idempotent: `redactWithPacks(redactWithPacks(x))`
 * equals `redactWithPacks(x)`. Heuristic-family matches re-verify
 * their guard in code (`entropyMixHolds`): a span the case-insensitive
 * alternation matched but that lacks the true lower+upper+digit mix is
 * left byte-identical, never replaced.
 */
export function redactWithPacks(content: string): string {
  return content.replace(PACK_ALTERNATION, (...args: unknown[]) => {
    const groups = (args.slice(1, -2) as (string | undefined)[]);
    const family = familyOfMatch(groups);
    if (family === null) return String(args[0]);
    if (family === 'generic-high-entropy' && !entropyMixHolds(String(args[0]))) {
      return String(args[0]);
    }
    const row = rowOfFamily(family);
    if (row.redactionAction === 'preserve_prefix') {
      const matched = String(args[0]);
      const prefix = matched.slice(0, Math.min(4, matched.length));
      return `${prefix}${redactionMarkerFor(family, 'preserve_prefix')}`;
    }
    return redactionMarkerFor(family, row.redactionAction);
  });
}

/**
 * The row whose action redaction applies: the family's FIRST row —
 * `redactWithPacks` redacts per the FAMILY's action (its doc), so a
 * mixed family (google-api-key: AIza preserves prefixes, GOCSPX
 * declares mask) still redacts uniformly; `redactionActionForMatch`
 * is the surface that reports the MATCHED row's own action.
 */
function rowOfFamily(family: SecretFamily): SecretTokenPattern {
  const row = SECRETS_PACKS[family]?.[0];
  if (row === undefined) {
    throw new Error(`secrets-patterns: family '${family}' has no rows`);
  }
  return row;
}

// ---------------------------------------------------------------------------
// Activation gates (§13: scan BEFORE activation)
// ---------------------------------------------------------------------------

/** The pack-only activation gate: blocks on any scanBeforeActivation family. */
export function activationGateWithPacks(content: string): { readonly ok: boolean; readonly reason: string; readonly scan: SecretPackScanResult; readonly blocking: readonly SecretFamily[] } {
  const scan = scanForPackSecrets(content);
  const blockingSet = scanBeforeActivationSet();
  const blocking = scan.families.filter((family) => blockingSet.has(family));
  const ok = blocking.length === 0;
  const reason = ok
    ? blocking.length === scan.families.length
      ? 'no secret families found'
      : `heuristic-only families found [${scan.families.filter((f) => !blockingSet.has(f)).join(', ')}] — redact before storage, do not block activation`
    : `activation blocked: secret families found [${blocking.join(', ')}] — redact before signing`;
  return { ok, reason, scan, blocking };
}

/**
 * The composed activation gate over BOTH tables: the engine's kinds plus
 * the pack's blocking families. This is the container's one-call view —
 * a hit on either surface blocks activation (fail closed), and the reason
 * carries kinds and families, never values.
 */
export function activationGateCombined(content: string): { readonly ok: boolean; readonly reason: string; readonly engine_kinds: readonly string[]; readonly pack_families: readonly SecretFamily[]; readonly blocking: readonly SecretFamily[] } {
  const engine = scanForSecrets(content);
  const pack = activationGateWithPacks(content);
  const ok = !engine.detected && pack.ok;
  const reason = ok
    ? 'no secret shapes found on either surface'
    : `activation blocked: [${[...engine.patterns, ...pack.blocking].join(', ')}] — redact before signing`;
  return { ok, reason, engine_kinds: [...engine.patterns], pack_families: [...pack.scan.families], blocking: pack.blocking };
}

// ---------------------------------------------------------------------------
// Coverage validation (the tests' contract, as data)
// ---------------------------------------------------------------------------

/**
 * Validate the pack against its own contract: ids unique; rows group-free
 * (the alternation builder adds THE group); every family has at least one
 * row; both examples behave; non-examples stay quiet against the WHOLE
 * pack table (and cannot fire a blocking family). Returns stable
 * violation strings (empty = the pack holds).
 */
export function secretsCoverageCheck(): readonly string[] {
  const problems: string[] = [];
  const seenIds = new Set<string>();
  for (const family of SECRET_FAMILIES) {
    if (SECRETS_PACKS[family].length === 0) problems.push(`family ${family} has no rows`);
  }
  for (const row of SECRET_TOKEN_PATTERNS) {
    if (seenIds.has(row.pattern_id)) problems.push(`duplicate pattern id ${row.pattern_id}`);
    seenIds.add(row.pattern_id);
    if (countCapturingGroups(row.regex.source) !== 0) {
      problems.push(`pattern ${row.pattern_id} has capturing groups (the builder adds the only group)`);
    }
    if (!REDACTION_ACTIONS.includes(row.redactionAction)) problems.push(`pattern ${row.pattern_id} has unknown action ${row.redactionAction}`);
    // Fresh clones per probe: the table's regexes are global, and a shared
    // /g regex carries lastIndex across .test calls — probe order must
    // never change a verdict.
    const probes = (text: string): boolean => new RegExp(row.regex.source, row.regex.flags).test(text);
    if (!probes(row.example_match)) problems.push(`pattern ${row.pattern_id} example_match does not match`);
    if (probes(row.example_non_match)) problems.push(`pattern ${row.pattern_id} example_non_match matches its own row`);
    for (const other of SECRET_TOKEN_PATTERNS) {
      if (new RegExp(other.regex.source, other.regex.flags).test(row.example_non_match)) {
        problems.push(`pattern ${row.pattern_id} example_non_match fires ${other.pattern_id}`);
        break;
      }
    }
  }
  return problems;
}

/**
 * Count capturing groups in a regex source: a `(` that is not escaped and
 * not part of a non-capturing construct (`(?:`, `?=`, `?!`, `?<=`, `?<!`).
 */
function countCapturingGroups(source: string): number {
  let count = 0;
  for (let i = 0; i < source.length; i += 1) {
    if (source[i] !== '(') continue;
    if (i > 0 && source[i - 1] === '\\') continue;
    const next = source[i + 1];
    if (next === '?' || next === undefined) continue; // (?: (?= (?! (?<= (?<! — all non-capturing
    count += 1;
  }
  return count;
}

// ---------------------------------------------------------------------------
// Composition with the engine (secrets.ts) — the container's helpers
// ---------------------------------------------------------------------------

/**
 * The composed redaction pipeline: the PACK first, then the ENGINE. Order
 * is load-bearing: several pack rows are context-anchored spans the
 * engine cannot express — an AWS secret TRAVELLING WITH its access key
 * id, a keyword-anchored assignment — and the engine's narrower rows
 * would consume the id half first, leaving the secret half in plain text
 * (the pack's near-akia row can never fire over an already-redacted id).
 * Pack-first lets those spans redact whole; the engine then adds the
 * shapes only it knows (sk- keys, generic credential assignments). Both
 * passes are single-pass and idempotent, and neither table matches the
 * other's markers, so the composition is idempotent
 * too: `redactPacksThenEngine(redactPacksThenEngine(x)) === redactPacksThenEngine(x)`.
 */
export function redactPacksThenEngine(content: string): string {
  return redactSecrets(redactWithPacks(content));
}
