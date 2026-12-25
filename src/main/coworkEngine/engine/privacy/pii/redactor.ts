// ============================================================================
// PII REDACTOR — masking pipeline (privacy pipeline stages 4-5)
// ----------------------------------------------------------------------------
// Takes detector findings and applies the per-kind masking vocabulary, either
// to flat text (`redactText`) or to structured records (`redactRecord`, which
// is additionally key-name-aware so a field literally named `password` is
// redacted by DEFINITION, not by shape detection). `riskTierForFindings`
// maps findings onto the shared 0-3 RiskTier ladder so callers gate on the
// same severity scale the approval machinery uses.
//
// Masking philosophy per kind (data minimization with debuggability):
//   * contact/financial identifiers keep a NON-IDENTIFYING fragment (last 4,
//     country+check digits, birth year) so humans can recognize "the card
//     ending 4242" while the value remains useless for exfiltration;
//   * credentials keep at most a 4-char head — enough to identify WHICH key
//     leaked from a vendor dashboard, never enough to replay it;
//   * private keys, passwords and labeled ids collapse to fixed placeholders.
// ============================================================================

import type { PiiEntityKind, RiskTier } from '../../shared/domainConstants';
import { detectAll, DETECTOR_META } from './detectors';
import type { PiiFinding } from './detectors';

// ---------------------------------------------------------------------------
// Per-kind masking vocabulary
// ---------------------------------------------------------------------------

/**
 * The canonical mask for one value of one kind. Pure and deterministic —
 * detectors.ts imports this to precompute `PiiFinding.masked` so any
 * consumer that drops `value` (see ./scan-ledger.ts) still has the redaction.
 */
export function maskValue(kind: PiiEntityKind, value: string): string {
  switch (kind) {
    case 'email': {
      // Local part first char + '***' + untouched domain: 'jane.doe@x.com' -> 'j***@x.com'.
      const at = value.indexOf('@');
      if (at <= 0) return '***@***';
      return `${value.slice(0, 1)}***${value.slice(at)}`;
    }
    case 'phone': {
      // Keep only the country code head (when present) and the last 3 digits.
      const digits = value.replace(/\D/g, '');
      if (digits.length === 0) return '••••••';
      const ccMatch = /^\+(\d{1,3})/.exec(value);
      const last3 = digits.slice(-3);
      return ccMatch !== null ? `+${ccMatch[1]}••••${last3}` : `••••${last3}`;
    }
    case 'ssn': {
      // '***-**-1234' — last 4 only, the fragment banks still recognize.
      const digits = value.replace(/\D/g, '');
      return `***-**-${digits.slice(-4).padStart(4, '•')}`;
    }
    case 'credit_card': {
      // '**** **** **** 4242' — last 4 only (PCI-DSS display convention).
      const digits = value.replace(/\D/g, '');
      return `**** **** **** ${digits.slice(-4).padStart(4, '•')}`;
    }
    case 'iban': {
      // Keep country + check digits + last 4: 'DE89••••••••••••1300'.
      const compact = value.replace(/ /g, '');
      if (compact.length < 8) return 'IBAN••••';
      return `${compact.slice(0, 4)}••••••••${compact.slice(-4)}`;
    }
    case 'api_key':
    case 'aws_key': {
      // First 4 + '…' + last 2: identifies the key in a vendor dashboard
      // without being replayable.
      if (value.length <= 8) return '[redacted:api_key]';
      return `${value.slice(0, 4)}…${value.slice(-2)}`;
    }
    case 'private_key':
      // Fixed placeholder — no fragment of key material ever survives.
      return '[private-key redacted]';
    case 'bearer_token':
      // First 4 chars only: no tail (bearer tokens have no recognizable suffix).
      return `${value.slice(0, 4)}…`;
    case 'jwt': {
      // First 8 chars (covers the 'eyJhbGci' header prefix) + ellipsis.
      return `${value.slice(0, 8)}…`;
    }
    case 'password':
      return '[redacted:credential]';
    case 'url_with_credentials': {
      // Preserve scheme + host, destroy the userinfo: 'https://***@host/…'.
      const masked = value.replace(/\/\/[^/@]+@/, '//***:***@');
      return masked.includes('***') ? masked : '[redacted:url_credentials]';
    }
    case 'ip_address': {
      // IPv4: keep the last octet only. IPv6 (no dotted quad) -> head + '…'.
      const octets = value.split('.');
      if (octets.length === 4) return `X.X.X.${octets[3]}`;
      return `${value.slice(0, 4)}…`;
    }
    case 'street_address':
      return '[address redacted]';
    case 'date_of_birth': {
      // Keep the birth year only: '1990-••-••'.
      const year = /(?:^|\D)(19|20)\d{2}(?!\d)/.exec(value);
      return year !== null ? `${year[0].replace(/\D/g, '')}-••-••` : '••••-••-••';
    }
    case 'passport_number':
      return '[redacted:passport_number]';
    case 'drivers_license':
      return '[redacted:drivers_license]';
    case 'tax_id':
      return '[redacted:tax_id]';
    case 'medical_record':
      return '[redacted:medical_record]';
    case 'bank_account':
      return '[redacted:bank_account]';
    default: {
      // Exhaustiveness guard: a new PiiEntityKind without a mask policy must
      // fail CLOSED (full placeholder), never leak through unmasked.
      const never: never = kind;
      return `[redacted:${String(never)}]`;
    }
  }
}

// ---------------------------------------------------------------------------
// redactText — flat string redaction
// ---------------------------------------------------------------------------

export interface RedactTextOptions {
  /** Restrict redaction to these kinds (default: all detected kinds). */
  readonly kinds?: ReadonlyArray<PiiEntityKind>;
  /** Never redact these kinds, even when listed in `kinds`. */
  readonly preserve?: ReadonlyArray<PiiEntityKind>;
}

export interface RedactTextResult {
  readonly redacted: string;
  readonly findings: PiiFinding[];
  readonly countByKind: Record<string, number>;
}

/**
 * Detect and mask PII in a flat string. Replacements are applied from the
 * LAST finding backwards so earlier character offsets stay valid while mask
 * lengths differ from the originals. Returns the sanitized copy — the input
 * string is never mutated (strings are immutable, but the contract holds for
 * callers passing object fields too).
 */
export function redactText(text: string, opts?: RedactTextOptions): RedactTextResult {
  if (typeof text !== 'string' || text.length === 0) {
    return { redacted: text, findings: [], countByKind: {} };
  }
  const wanted = opts?.kinds;
  const preserved = opts?.preserve ?? [];
  const findings = detectAll(text).filter(
    (f) => (wanted === undefined || wanted.includes(f.kind)) && !preserved.includes(f.kind),
  );
  const countByKind: Record<string, number> = {};
  let redacted = text;
  // Reverse order: later spans are replaced first so earlier offsets hold.
  for (let i = findings.length - 1; i >= 0; i--) {
    const finding = findings[i];
    if (finding === undefined) continue;
    redacted = redacted.slice(0, finding.start) + finding.masked + redacted.slice(finding.end);
    countByKind[finding.kind] = (countByKind[finding.kind] ?? 0) + 1;
  }
  return { redacted, findings, countByKind };
}

// ---------------------------------------------------------------------------
// redactRecord — key-name-aware deep walk over structured values
// ---------------------------------------------------------------------------

/**
 * Keys whose VALUE is a secret by definition. Normalized (lowercased,
 * non-alphanumerics stripped) before comparison so 'api_key', 'apiKey' and
 * 'API-KEY' all hit, while 'idempotencyKey', 'keyboard' or 'keyword' do not.
 * Complements the pattern-based detectors: shape detection can miss a
 * rotated/random secret, but a field literally named `password` never
 * survives this walk.
 */
const SENSITIVE_KEY_NAMES: ReadonlySet<string> = new Set([
  'token',
  'secret',
  'password',
  'credential',
  'credentials',
  'apikey',
  'privatekey',
  'accesstoken',
  'refreshtoken',
  'authheader',
  'passwd',
]);

function normalizeKey(key: string): string {
  return key.toLowerCase().replace(/[^a-z0-9]/g, '');
}

function isSensitiveKey(key: string): boolean {
  return SENSITIVE_KEY_NAMES.has(normalizeKey(key));
}

export interface RedactRecordResult {
  readonly redacted: Record<string, unknown>;
  readonly findings: PiiFinding[];
}

function redactUnknown(value: unknown, opts: RedactTextOptions | undefined, findings: PiiFinding[]): unknown {
  if (typeof value === 'string') {
    const result = redactText(value, opts);
    findings.push(...result.findings);
    return result.redacted;
  }
  if (Array.isArray(value)) {
    return value.map((element) => redactUnknown(element, opts, findings));
  }
  if (typeof value === 'object' && value !== null) {
    const source = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(source)) {
      const inner = source[key];
      if (isSensitiveKey(key)) {
        // Key-name rule: the whole value goes, whatever its shape.
        out[key] = `[redacted:${key}]`;
        continue;
      }
      out[key] = redactUnknown(inner, opts, findings);
    }
    return out;
  }
  // Numbers, booleans, null: no string surface to redact — pass through.
  return value;
}

/**
 * Deep-walk a record and return a SANITIZED COPY: sensitive key names are
 * wholesale-replaced, string values run through redactText, arrays are
 * mapped, nested objects recursed, non-strings passed through unchanged.
 * The input object is never mutated (callers may keep rendering the
 * original until the sanitized copy is committed).
 */
export function redactRecord(
  obj: Record<string, unknown>,
  opts?: RedactTextOptions,
): RedactRecordResult {
  const findings: PiiFinding[] = [];
  const redacted = redactUnknown(obj, opts, findings) as Record<string, unknown>;
  return { redacted, findings };
}

// ---------------------------------------------------------------------------
// Risk tiering
// ---------------------------------------------------------------------------

/**
 * Map findings onto the shared 0-3 risk ladder using kind severity:
 *   0 — no findings,
 *   1 — only low-severity kinds (ip_address),
 *   2 — at least one medium-severity kind,
 *   3 — at least one high-severity kind (ssn, credit_card, iban,
 *       bank_account, private_key, api_key, aws_key, password, jwt,
 *       bearer_token, url_with_credentials).
 * High severity short-circuits — one leaked private key is tier 3 no
 * matter how many emails surround it.
 */
export function riskTierForFindings(findings: ReadonlyArray<PiiFinding>): RiskTier {
  let tier: RiskTier = 0;
  for (const finding of findings) {
    const severity = DETECTOR_META[finding.kind].severity;
    if (severity === 'high') return 3;
    if (severity === 'medium') tier = 2;
    else if (tier < 1) tier = 1;
  }
  return tier;
}

// ============================================================================
// FROZEN SURFACE — redactor namespace (BUILD-GUIDE §2.3)
// ============================================================================

export const redactor = {
  maskValue,
  redactText,
  redactRecord,
  riskTierForFindings,
} as const;
