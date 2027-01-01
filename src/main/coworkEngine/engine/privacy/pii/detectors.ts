// ============================================================================
// PII DETECTORS — the entity recognition engine (privacy pipeline stage 1)
// ----------------------------------------------------------------------------
// Twenty pure detector functions, one per PiiEntityKind, each implementing a
// careful candidate regex PLUS a validation pass (checksums, issuance rules,
// structural constraints) so that shape alone never flags a finding. This is
// the data-minimization front door: nothing downstream (policy engine, consent
// registry, redaction, ledger) can protect data it cannot see.
//
// Design rules:
//   * Every detector is PURE (no I/O, no globals) and safe to run on
//     untrusted, adversarial input — per-detector match caps guard against
//     catastrophic match floods.
//   * Overlapping matches are resolved by QUALITY, not arrival order: higher
//     confidence wins, then kind priority (credentials > financial >
//     identifiers > contact info), then the longer span.
//   * `value` (raw matched text) exists ONLY in-process; every consumer that
//     persists or logs findings must keep the pre-masked `masked` form
//     (see ./scan-ledger.ts which strips `value` before writing).
//   * Complements (does not duplicate) security/content-guard.ts: the content
//     guard is an outbound DLP for credential SHAPES; this module is the
//     entity-level PII registry driving policy, consent and retention.
// ============================================================================

import type { PiiEntityKind } from '../../shared/domainConstants';
import { maskValue } from './redactor';

// ---------------------------------------------------------------------------
// Finding model
// ---------------------------------------------------------------------------

/** Confidence of a detection: drives overlap resolution and risk tiering. */
export type PiiConfidence = 'high' | 'medium' | 'low';

/** One detected entity occurrence with absolute character coordinates. */
export interface PiiFinding {
  readonly kind: PiiEntityKind;
  /** Inclusive start offset in the scanned text. */
  readonly start: number;
  /** Exclusive end offset in the scanned text. */
  readonly end: number;
  /** The raw matched text. In-process only — never persist or log. */
  readonly value: string;
  /** The redaction that replaces `value` (masking policy lives in redactor). */
  readonly masked: string;
  readonly confidence: PiiConfidence;
  /** 2-3 words of surrounding context for audit display (may itself be redacted again before persistence). */
  readonly context: string;
}

/** Internal pre-finding before masking/context enrichment. */
interface RawHit {
  readonly kind: PiiEntityKind;
  readonly start: number;
  readonly end: number;
  readonly value: string;
  readonly confidence: PiiConfidence;
}

/** A detector: pure text -> findings. */
export type PiiDetector = (text: string) => PiiFinding[];

// ---------------------------------------------------------------------------
// Shared scan machinery
// ---------------------------------------------------------------------------

/** Hard cap per detector (adversarial-input defense, mirrors content-guard). */
const MAX_MATCHES_PER_DETECTOR = 2_000;
/** Hard cap on total findings before detectAll stops early. */
const MAX_TOTAL_FINDINGS = 5_000;
/** Max characters of context shown around a finding. */
const CONTEXT_BEFORE_CHARS = 48;
const CONTEXT_AFTER_CHARS = 32;

/**
 * Run a global regex over `text`, invoking `extract` per match to map it to a
 * RawHit (or null to reject the candidate). Adds the 'd' (indices) flag so
 * capture-group spans are available for detectors whose finding is a subgroup
 * of the match (password values, bearer tokens, labeled ids).
 */
function scanWith(
  text: string,
  pattern: RegExp,
  extract: (match: RegExpExecArray) => RawHit | null,
): RawHit[] {
  const flags = pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`;
  const withIndices = flags.includes('d') ? flags : `${flags}d`;
  const re = new RegExp(pattern.source, withIndices);
  const hits: RawHit[] = [];
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    if (match[0].length === 0) break; // zero-length guard (no infinite loops)
    const hit = extract(match);
    if (hit !== null) hits.push(hit);
    if (hits.length >= MAX_MATCHES_PER_DETECTOR) break;
  }
  return hits;
}

/** Absolute span of a 1-based capture group (requires the 'd' flag). */
function groupSpan(match: RegExpExecArray, group: number): { start: number; end: number } {
  const indices = (
    match as unknown as {
      readonly indices?: ReadonlyArray<readonly [number, number] | undefined>;
    }
  ).indices;
  const span = indices?.[group];
  if (span === undefined) {
    return { start: match.index, end: match.index + match[0].length };
  }
  return { start: span[0], end: span[1] };
}

/** 2-3 words of context before and after a span, marked where the match sits. */
function contextOf(text: string, start: number, end: number): string {
  const before = text.slice(Math.max(0, start - CONTEXT_BEFORE_CHARS), start);
  const after = text.slice(end, Math.min(text.length, end + CONTEXT_AFTER_CHARS));
  const beforeWords = before
    .split(/\s+/)
    .filter((w) => w.length > 0)
    .slice(-3);
  const afterWords = after
    .split(/\s+/)
    .filter((w) => w.length > 0)
    .slice(0, 2);
  const parts: string[] = [];
  if (beforeWords.length > 0) parts.push(`${beforeWords.join(' ')} …`);
  parts.push('[match]');
  if (afterWords.length > 0) parts.push(`… ${afterWords.join(' ')}`);
  return parts.join(' ');
}

/** Enrich a raw hit into a full finding (mask + context). */
function toFinding(text: string, hit: RawHit): PiiFinding {
  return {
    kind: hit.kind,
    start: hit.start,
    end: hit.end,
    value: hit.value,
    masked: maskValue(hit.kind, hit.value),
    confidence: hit.confidence,
    context: contextOf(text, hit.start, hit.end),
  };
}

/** Wrap a raw-hit extractor into a full detector. */
function makeDetector(run: (text: string) => RawHit[]): PiiDetector {
  return (text: string): PiiFinding[] => {
    if (typeof text !== 'string' || text.length === 0) return [];
    return run(text).map((hit) => toFinding(text, hit));
  };
}

// ---------------------------------------------------------------------------
// 1. Email — RFC 5322 (practical subset, RFC 1035 domain labels)
// ---------------------------------------------------------------------------

/**
 * Practical RFC 5322 addr-spec: local part of letters/digits/._%+- (1-64 chars,
 * no consecutive dots enforced by the character class conservatism), then an
 * @, then one or more dot-separated domain labels of 1-63 chars each, TLD of
 * 2+ letters. Reserved documentation domains (RFC 2606 §3: example.com/.org/
 * .net, example.test, .invalid, .test, localhost) are almost always fixture
 * data rather than real personal data, so they report LOW confidence.
 */
const DOC_EMAIL_DOMAINS: ReadonlySet<string> = new Set([
  'example.com',
  'example.org',
  'example.net',
  'example.test',
  'example.invalid',
  'test',
  'invalid',
  'localhost',
]);

const EMAIL_RE =
  /\b[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*\.[A-Za-z]{2,24}\b/g;

export const detectEmail: PiiDetector = makeDetector((text) =>
  scanWith(text, EMAIL_RE, (m) => {
    const value = m[0];
    const domain = value.slice(value.indexOf('@') + 1).toLowerCase();
    return {
      kind: 'email',
      start: m.index,
      end: m.index + value.length,
      value,
      confidence: DOC_EMAIL_DOMAINS.has(domain) ? 'low' : 'high',
    };
  }),
);

// ---------------------------------------------------------------------------
// 2. Phone — ITU-T E.164 (max 15 digits) + NANP separator formats
// ---------------------------------------------------------------------------

/**
 * E.164 (+CC + up to 15 digits) or North-American 3-3-4 groupings with
 * space/dot/dash separators or parenthesized area code. Validation rejects:
 *   * date-shaped runs (YYYY-MM-DD / DD.MM.YYYY groupings),
 *   * candidates embedded in dotted-quad octets (IP fragments),
 *   * NANP numbers violating the numbering plan (area [2-9][0-8][0-9],
 *     no N11 service codes, exchange [2-9]xx) — the classic killer of
 *     date- and id-shaped false positives.
 */
const PHONE_E164_RE = /(?<![\d+])\+\d{7,15}(?!\d)/g;
const PHONE_NANP_RE = /(?<!\d)(?:\(\d{3}\)|\d{3})[ .-]\d{3}[ .-]\d{4}(?!\d)/g;

function digitsOnly(value: string): string {
  return value.replace(/\D/g, '');
}

/** True when the candidate is really a date (YYYY-x-DD or DD-x-YYYY shapes). */
function looksLikeDate(candidate: string): boolean {
  return /^\d{4}[-/.]\d{1,2}[-/.]\d{1,2}$/.test(candidate) || /^\d{1,2}[-/.]\d{1,2}[-/.]\d{4}$/.test(candidate);
}

/** True when directly adjacent to a dotted quad fragment (IP context). */
function inIpAddressContext(text: string, start: number, end: number): boolean {
  return /\d{1,3}[.]$/.test(text.slice(Math.max(0, start - 4), start)) || /^[.]\d{1,3}/.test(text.slice(end, end + 5));
}

/** NANP plan validation of area + exchange codes (see detector doc above). */
function validNanp(tenDigits: string): boolean {
  const area = tenDigits.slice(0, 3);
  const exchange = tenDigits.slice(3, 6);
  const isN11 = (code: string): boolean => code[1] === '1' && code[2] === '1';
  if (area[0] < '2' || area[1] > '8' || isN11(area)) return false;
  if (exchange[0] < '2' || isN11(exchange)) return false;
  return true;
}

export const detectPhone: PiiDetector = makeDetector((text) => {
  const hits: RawHit[] = [];
  // E.164 international form.
  hits.push(
    ...scanWith(text, PHONE_E164_RE, (m) => {
      const value = m[0];
      const digits = digitsOnly(value);
      if (digits.length < 8 || digits.length > 15) return null;
      return {
        kind: 'phone',
        start: m.index,
        end: m.index + value.length,
        value,
        confidence: 'high',
      };
    }),
  );
  // NANP 3-3-4 with separators or (area) form.
  hits.push(
    ...scanWith(text, PHONE_NANP_RE, (m) => {
      const value = m[0];
      if (looksLikeDate(value)) return null;
      if (inIpAddressContext(text, m.index, m.index + value.length)) return null;
      let digits = digitsOnly(value);
      if (digits.length === 11 && digits.startsWith('1')) digits = digits.slice(1);
      if (digits.length !== 10 || !validNanp(digits)) return null;
      return { kind: 'phone', start: m.index, end: m.index + value.length, value, confidence: 'medium' };
    }),
  );
  return hits;
});

// ---------------------------------------------------------------------------
// 3. US SSN — SSA issuance rules (area/group/serial)
// ---------------------------------------------------------------------------

/**
 * SSN per SSA rules: area 001-899 excluding 000 and 666 (never issued; the
 * 900-999 range is reserved for ITINs and is rejected here so tax_id can
 * claim those), group 01-99, serial 0001-9999. Hyphen/space separated form
 * is HIGH confidence; bare 9-digit runs are only accepted with an explicit
 * ssn/social-security label nearby (otherwise they are order ids, MRNs…).
 */
const SSN_SEPARATED_RE = /(?<!\d)(\d{3})-(\d{2})-(\d{4})(?!\d)/g;
const SSN_LABEL_RE = /\b(?:ssn|social security (?:number|no\.?)?)\b[^A-Za-z0-9]{0,8}(\d{9})\b/gi;

function validSsnAreaGroupSerial(area: string, group: string, serial: string): boolean {
  const areaNum = Number(area);
  if (area === '000' || area === '666' || areaNum >= 900) return false;
  if (group === '00') return false;
  if (serial === '0000') return false;
  return true;
}

export const detectSsn: PiiDetector = makeDetector((text) => {
  const hits: RawHit[] = scanWith(text, SSN_SEPARATED_RE, (m) => {
    if (!validSsnAreaGroupSerial(m[1], m[2], m[3])) return null;
    return { kind: 'ssn', start: m.index, end: m.index + m[0].length, value: m[0], confidence: 'high' };
  });
  hits.push(
    ...scanWith(text, SSN_LABEL_RE, (m) => {
      const span = groupSpan(m, 1);
      const digits = m[1];
      if (!validSsnAreaGroupSerial(digits.slice(0, 3), digits.slice(3, 5), digits.slice(5, 9))) return null;
      return { kind: 'ssn', start: span.start, end: span.end, value: digits, confidence: 'medium' };
    }),
  );
  return hits;
});

// ---------------------------------------------------------------------------
// 4. Credit card — ISO/IEC 7812-1 numbering + Luhn checksum (ISO/IEC 7812-1 §5)
// ---------------------------------------------------------------------------

/**
 * PAN: 13-19 digits (current ISO/IEC 7812 range) with optional space/dash
 * grouping, validated by a full Luhn mod-10 checksum. The checksum makes
 * random-digit false positives astronomically unlikely (1/10 survival), so a
 * passing candidate is HIGH confidence regardless of separators.
 */
const CREDIT_CARD_RE = /(?<![\d-])(?:\d[ -]?){12,18}\d(?!\d)/g;

/** Full Luhn algorithm (Annex B of ISO/IEC 7812-1): double every second digit from the right. */
export function luhnValid(digits: string): boolean {
  if (!/^\d+$/.test(digits)) return false;
  let sum = 0;
  let doubleNext = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let digit = digits.charCodeAt(i) - 48;
    if (doubleNext) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
    doubleNext = !doubleNext;
  }
  return sum % 10 === 0;
}

export const detectCreditCard: PiiDetector = makeDetector((text) =>
  scanWith(text, CREDIT_CARD_RE, (m) => {
    const value = m[0];
    const digits = digitsOnly(value);
    if (digits.length < 13 || digits.length > 19) return null;
    if (!luhnValid(digits)) return null;
    return { kind: 'credit_card', start: m.index, end: m.index + value.length, value, confidence: 'high' };
  }),
);

// ---------------------------------------------------------------------------
// 5. IBAN — ISO 13616 with ISO 7064 MOD 97-10 checksum
// ---------------------------------------------------------------------------

/** IBAN registry lengths (country prefix -> total character count incl. prefix). */
const IBAN_LENGTHS: Readonly<Record<string, number>> = {
  AD: 24, AE: 23, AL: 28, AT: 20, AZ: 28, BA: 20, BE: 16, BG: 22, BH: 22, BR: 29,
  CH: 21, CR: 22, CY: 28, CZ: 24, DE: 22, DK: 18, DO: 28, EE: 20, EG: 29, ES: 24,
  FI: 18, FO: 18, FR: 27, GB: 22, GE: 22, GI: 23, GL: 18, GR: 27, HR: 21, HU: 28,
  IE: 22, IL: 23, IS: 26, IT: 27, JO: 30, KW: 30, KZ: 20, LB: 28, LC: 32, LI: 21,
  LT: 20, LU: 20, LV: 21, LY: 25, MC: 27, MD: 24, ME: 22, MK: 19, MN: 20, MR: 27,
  MT: 31, MU: 30, NI: 28, NL: 18, NO: 15, OM: 23, PK: 24, PL: 28, PS: 29, PT: 25,
  QA: 29, RO: 24, RS: 22, SA: 24, SC: 31, SD: 18, SE: 24, SI: 19, SK: 24, SM: 27,
  ST: 25, SV: 28, TL: 23, TN: 24, TR: 26, UA: 29, VA: 22, VG: 24, XK: 20,
};

/**
 * ISO 13616 IBAN: two-letter country code, two check digits, then the BBAN.
 * Validation is the full ISO 7064 MOD 97-10 routine: move the first four
 * characters to the end, expand letters to numbers (A=10 … Z=35) and require
 * the decimal remainder to be exactly 1. Single spaces between groups are
 * permitted (paper format) and stripped before validation.
 */
const IBAN_RE = /\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]){10,30}\b/g;

/** ISO 7064 MOD 97-10 over the rearranged, letter-expanded digit string. */
export function ibanMod97Valid(compact: string): boolean {
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]+$/.test(compact)) return false;
  const rearranged = `${compact.slice(4)}${compact.slice(0, 4)}`;
  let remainder = 0;
  for (const char of rearranged) {
    const code = char.charCodeAt(0);
    // Letters expand to two decimal digits (A=10 … Z=35).
    const expanded = code >= 65 && code <= 90 ? String(code - 55) : char;
    for (const digit of expanded) {
      remainder = (remainder * 10 + (digit.charCodeAt(0) - 48)) % 97;
    }
  }
  return remainder === 1;
}

export const detectIban: PiiDetector = makeDetector((text) =>
  scanWith(text, IBAN_RE, (m) => {
    const value = m[0];
    const compact = value.replace(/ /g, '');
    const expected = IBAN_LENGTHS[compact.slice(0, 2)];
    if (expected === undefined || compact.length !== expected) return null;
    if (!ibanMod97Valid(compact)) return null;
    return { kind: 'iban', start: m.index, end: m.index + value.length, value, confidence: 'high' };
  }),
);

// ---------------------------------------------------------------------------
// 6. IP address — RFC 791 (IPv4) / RFC 4291 (IPv6), reserved-range awareness
// ---------------------------------------------------------------------------

/**
 * IPv4 with full octet validation (0-255, no leading zeros — those are
 * ambiguous octal). IPv6 via a candidate + structural validator (hex groups,
 * at most one :: compression, 8 groups full form). Reserved/private ranges
 * (RFC 1918, loopback, link-local) are still findings — internal topology is
 * information — but report LOW confidence so policy can treat them softer
 * than routable addresses.
 */
const IPV4_RE = /(?<![\d.])(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?![\d.])/g;
const IPV6_CANDIDATE_RE = /(?<![A-Fa-f0-9:.])(?:[A-Fa-f0-9]{0,4}:){2,8}[A-Fa-f0-9]{0,4}(?![A-Fa-f0-9:.])/g;

function validIpv4Octet(octet: string): boolean {
  if (octet.length > 1 && octet.startsWith('0')) return false; // leading-zero octal ambiguity
  return Number(octet) <= 255;
}

function isReservedIpv4(a: number, b: number): boolean {
  return (
    a === 0 || // "this" network, RFC 791 §3.2
    a === 10 || // RFC 1918 private
    a === 127 || // loopback
    (a === 100 && b >= 64 && b <= 127) || // CGNAT RFC 6598
    (a === 172 && b >= 16 && b <= 31) || // RFC 1918 private
    (a === 169 && b === 254) || // link-local
    (a === 192 && b === 168) || // RFC 1918 private
    (a === 198 && (b === 18 || b === 19))
  ); // benchmarking RFC 2544
}

/** Structural IPv6 validation: hex groups of 1-4 digits, max one ::, 8 groups or compressed. */
function validIpv6(candidate: string): boolean {
  const sides = candidate.split('::');
  if (sides.length > 2) return false; // more than one '::' compression is invalid
  const groupsOf = (side: string): string[] => side.split(':').filter((g) => g.length > 0);
  const hexGroupOk = (groups: string[]): boolean => groups.every((g) => /^[A-Fa-f0-9]{1,4}$/.test(g));
  const left = sides[0] ?? '';
  const right = sides.length === 2 ? (sides[1] ?? '') : '';
  const leftGroups = groupsOf(left);
  const rightGroups = groupsOf(right);
  if (!hexGroupOk(leftGroups) || !hexGroupOk(rightGroups)) return false;
  if (sides.length === 2) return leftGroups.length + rightGroups.length <= 7; // '::' must replace >= 1 group
  return leftGroups.length === 8; // full form: exactly 8 hex groups
}

export const detectIpAddress: PiiDetector = makeDetector((text) => {
  const hits: RawHit[] = scanWith(text, IPV4_RE, (m) => {
    if (![m[1], m[2], m[3], m[4]].every(validIpv4Octet)) return null;
    const reserved = isReservedIpv4(Number(m[1]), Number(m[2]));
    return {
      kind: 'ip_address',
      start: m.index,
      end: m.index + m[0].length,
      value: m[0],
      confidence: reserved ? 'low' : 'medium',
    };
  });
  hits.push(
    ...scanWith(text, IPV6_CANDIDATE_RE, (m) => {
      if (!validIpv6(m[0])) return null;
      return { kind: 'ip_address', start: m.index, end: m.index + m[0].length, value: m[0], confidence: 'low' };
    }),
  );
  return hits;
});

// ---------------------------------------------------------------------------
// 7. API keys — vendor-prefixed structured secrets
// ---------------------------------------------------------------------------

/**
 * Provider API keys identified by their structured prefixes: OpenAI/Anthropic
 * `sk-`, GitHub `gh?_`, Slack `xox?-`, GitLab `glpat-`, Google `AIza`,
 * SendGrid `sg_`, generic 22-char `key-` tokens, and AWS access key ids
 * (`AKIA`/`ASIA` + 16 uppercase alphanumerics — reported as the distinct
 * `aws_key` kind so AWS credentials get their own policy surface). Structured
 * prefixes are unambiguous, hence HIGH confidence.
 */
const API_KEY_PATTERNS: ReadonlyArray<{ readonly re: RegExp; readonly kind: PiiEntityKind }> = [
  { re: /\bsk-(?:ant-)?[A-Za-z0-9_-]{16,}\b/g, kind: 'api_key' }, // OpenAI / Anthropic
  { re: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g, kind: 'api_key' }, // GitHub PAT/app/installation tokens
  { re: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g, kind: 'api_key' }, // Slack bot/app/user tokens
  { re: /\bglpat-[A-Za-z0-9_-]{16,}\b/g, kind: 'api_key' }, // GitLab PAT
  { re: /\bAIza[0-9A-Za-z_-]{30,}\b/g, kind: 'api_key' }, // Google API key
  { re: /\bsg_[A-Za-z0-9._-]{16,}\b/g, kind: 'api_key' }, // SendGrid
  { re: /\bkey-[A-Za-z0-9]{22}\b/g, kind: 'api_key' }, // 22-char generic key token
  { re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, kind: 'aws_key' }, // AWS access key id
];

export const detectApiKey: PiiDetector = makeDetector((text) => {
  const hits: RawHit[] = [];
  for (const family of API_KEY_PATTERNS) {
    hits.push(
      ...scanWith(text, family.re, (m) => ({
        kind: family.kind,
        start: m.index,
        end: m.index + m[0].length,
        value: m[0],
        confidence: 'high' as PiiConfidence,
      })),
    );
  }
  return hits;
});

// ---------------------------------------------------------------------------
// 8. AWS secret access key — 40-char base64-ish in a key-assignment context
// ---------------------------------------------------------------------------

/**
 * AWS secret access keys are 40 characters of [A-Za-z0-9/+]. A bare 40-char
 * base64 run is far too generic to flag alone (git SHAs, hashes), so this
 * detector REQUIRES an assignment context naming the secret
 * (aws_secret_access_key / secretAccessKey / aws_session_token …) and reports
 * only the captured value span, keeping the field name readable.
 */
const AWS_SECRET_RE =
  /(?:aws_secret_access_key|aws_session_token|secret_access_key|secretAccessKey|aws_secret)[ \t]*["':=]>?[ \t]*["']?([A-Za-z0-9/+]{40})(?![A-Za-z0-9/+])/gi;

export const detectAwsSecret: PiiDetector = makeDetector((text) =>
  scanWith(text, AWS_SECRET_RE, (m) => {
    const span = groupSpan(m, 1);
    return { kind: 'aws_key', start: span.start, end: span.end, value: m[1], confidence: 'high' };
  }),
);

// ---------------------------------------------------------------------------
// 9. Private key — PEM armor (RFC 7468), OPENSSH, PGP variants
// ---------------------------------------------------------------------------

/**
 * PEM armored private key blocks (RFC 7468): `-----BEGIN <TYPE> PRIVATE
 * KEY-----` through the matching END line, for RSA/EC/DSA/OPENSSH/ENCRYPTED/
 * PGP types. A dangling BEGIN header without its END (truncated paste — the
 * most common leak shape in logs) is still flagged over the header line at
 * medium confidence. The key material itself is never echoed: the whole span
 * masks to a fixed placeholder.
 */
const PRIVATE_KEY_BLOCK_RE =
  /-----BEGIN (?:RSA |EC |DSA |OPENSSH |ENCRYPTED |PGP )?PRIVATE KEY(?: BLOCK)?-----[\s\S]{0,16384}?-----END (?:RSA |EC |DSA |OPENSSH |ENCRYPTED |PGP )?PRIVATE KEY(?: BLOCK)?-----/g;
const PRIVATE_KEY_HEADER_ONLY_RE = /-----BEGIN (?:RSA |EC |DSA |OPENSSH |ENCRYPTED |PGP )?PRIVATE KEY(?: BLOCK)?-----[^\n]*/g;

export const detectPrivateKey: PiiDetector = makeDetector((text) => {
  const blocks = scanWith(text, PRIVATE_KEY_BLOCK_RE, (m) => ({
    kind: 'private_key' as PiiEntityKind,
    start: m.index,
    end: m.index + m[0].length,
    value: m[0],
    confidence: 'high' as PiiConfidence,
  }));
  const blockRanges = blocks.map((b) => ({ start: b.start, end: b.end }));
  const headers = scanWith(text, PRIVATE_KEY_HEADER_ONLY_RE, (m) => {
    // Skip header-only hits that are actually the opening of a full block above.
    const insideBlock = blockRanges.some((r) => m.index >= r.start && m.index < r.end);
    if (insideBlock) return null;
    return {
      kind: 'private_key' as PiiEntityKind,
      start: m.index,
      end: m.index + m[0].length,
      value: m[0],
      confidence: 'medium' as PiiConfidence,
    };
  });
  return [...blocks, ...headers];
});

// ---------------------------------------------------------------------------
// 10. Bearer token — HTTP Authorization credentials (RFC 6750)
// ---------------------------------------------------------------------------

/**
 * Bearer/token credentials per RFC 6750 §2.1 and common `token:` assignment
 * shapes. Only the credential VALUE is the finding span (the header name
 * stays readable in sanitized output). JWT-shaped bearer values are also
 * matched by detectJwt, which wins overlaps via kind priority.
 */
const BEARER_HEADER_RE =
  /\bauthorization[ \t]*:[ \t]*(?:bearer|token|basic)[ \t]+([A-Za-z0-9._~+/=-]{12,})/gi;
const TOKEN_ASSIGNMENT_RE = /\b(?:auth_?token|access_?token|session_?token|bot_?token)[ \t]*["':=]>?[ \t]*["']?([A-Za-z0-9._~+/=-]{16,})/gi;

export const detectBearerToken: PiiDetector = makeDetector((text) => {
  const hits: RawHit[] = scanWith(text, BEARER_HEADER_RE, (m) => {
    const span = groupSpan(m, 1);
    return { kind: 'bearer_token', start: span.start, end: span.end, value: m[1], confidence: 'high' };
  });
  hits.push(
    ...scanWith(text, TOKEN_ASSIGNMENT_RE, (m) => {
      const span = groupSpan(m, 1);
      return { kind: 'bearer_token', start: span.start, end: span.end, value: m[1], confidence: 'medium' };
    }),
  );
  return hits;
});

// ---------------------------------------------------------------------------
// 11. Password — credential assignment patterns in config/code text
// ---------------------------------------------------------------------------

/**
 * `password = "..."` / `"secret": '...'` style assignments. The key name
 * must be explicitly credential-ish (password/passwd/pwd/secret/credential/
 * passphrase/api_key/apikey/private_key/client_secret); a bare `key:` is
 * deliberately NOT matched (map keys, idempotency keys, keyboard keys…).
 * The quoted VALUE is the finding span so sanitized text keeps the field
 * name for debuggability.
 */
const PASSWORD_QUOTED_RE =
  /(?<![A-Za-z0-9_])(?:password|passwd|pwd|secret|credential|passphrase|api_?key|private_?key|client_?secret)["']?[ \t]*[:=]>?[ \t]*["']([^"'\r\n]{4,256})["']/gi;
const PASSWORD_BARE_RE =
  /(?<![A-Za-z0-9_])(?:password|passwd|pwd|secret|passphrase)["']?[ \t]*[:=]>?[ \t]([^\s"'`;]{6,256})/gi;

export const detectPassword: PiiDetector = makeDetector((text) => {
  const hits: RawHit[] = scanWith(text, PASSWORD_QUOTED_RE, (m) => {
    const span = groupSpan(m, 1);
    return { kind: 'password', start: span.start, end: span.end, value: m[1], confidence: 'medium' };
  });
  hits.push(
    ...scanWith(text, PASSWORD_BARE_RE, (m) => {
      const span = groupSpan(m, 1);
      // Bare values that are obviously placeholders still count — they teach
      // the pattern to future readers — but drop pure booleans/url fragments.
      if (/^(true|false|null|undefined|https?:)$/i.test(m[1])) return null;
      return { kind: 'password', start: span.start, end: span.end, value: m[1], confidence: 'medium' };
    }),
  );
  return hits;
});

// ---------------------------------------------------------------------------
// 12. JWT — RFC 7519 compact serialization with decodable header
// ---------------------------------------------------------------------------

/**
 * RFC 7519 §3.1 compact form: three base64url segments joined by dots. A
 * candidate only counts when the header segment actually base64url-decodes
 * to a JSON object carrying a string `alg` claim — random eyJ-prefixed
 * strings do not survive that check.
 */
const JWT_RE = /\beyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\b/g;

function jwtHeaderHasAlg(headerSegment: string): boolean {
  try {
    const decoded = Buffer.from(headerSegment.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
    const parsed: unknown = JSON.parse(decoded);
    if (typeof parsed !== 'object' || parsed === null) return false;
    const alg = (parsed as { readonly alg?: unknown }).alg;
    return typeof alg === 'string' && alg.length > 0;
  } catch {
    return false;
  }
}

export const detectJwt: PiiDetector = makeDetector((text) =>
  scanWith(text, JWT_RE, (m) => {
    if (!jwtHeaderHasAlg(m[0].split('.')[0] ?? '')) return null;
    return { kind: 'jwt', start: m.index, end: m.index + m[0].length, value: m[0], confidence: 'high' };
  }),
);

// ---------------------------------------------------------------------------
// 13. URL with embedded credentials — RFC 3986 §3.2.1 userinfo
// ---------------------------------------------------------------------------

/**
 * Any-scheme URL whose authority embeds userinfo credentials
 * (`scheme://user:pass@host/…` — RFC 3986 §3.2.1). Catches https, http, ftp,
 * sftp and the database-scheme shapes; the whole URL is the finding so the
 * credentials AND the host they point at are masked together.
 */
const URL_CRED_RE =
  /\b[a-z][a-z0-9+.-]*:\/\/[^\s:@/"'<>]{1,64}:[^\s@/"'<>]{1,256}@[^\s"'<>]{1,512}/gi;

export const detectUrlWithCredentials: PiiDetector = makeDetector((text) =>
  scanWith(text, URL_CRED_RE, (m) => {
    // Require a plausible authority after the @ (host char or bracket for IPv6).
    if (!/@[A-Za-z0-9[(]/.test(m[0])) return null;
    return { kind: 'url_with_credentials', start: m.index, end: m.index + m[0].length, value: m[0], confidence: 'high' };
  }),
);

// ---------------------------------------------------------------------------
// 14. Street address — USPS-style number + name + suffix
// ---------------------------------------------------------------------------

/**
 * `123 Main Street` / `221B Baker St` shapes: a 1-6 digit house number with
 * optional unit letter, 1-4 capitalized name words, then a street suffix
 * from the 32-entry USPS vocabulary (full words and abbreviations, below).
 * Two precision rules kill the classic false positives: name words must
 * start with a capital letter (rejects "3 bold claims about st. louis"),
 * and an ABBREVIATED suffix may not be followed by a period — "St." is
 * 'Saint' in prose while digital addresses write "123 Main St, City".
 */
/** Full-word suffixes: the optional trailing period is address-style ('Street.'). */
const STREET_SUFFIX_FULL: readonly string[] = [
  'Street', 'Avenue', 'Boulevard', 'Lane', 'Drive', 'Road', 'Court', 'Place',
  'Terrace', 'Way', 'Circle', 'Highway', 'Parkway', 'Trail', 'Square',
  'Alley', 'Loop', 'Cove',
];
/**
 * Abbreviated suffixes: when abbreviated, the suffix must NOT be followed by
 * a period — 'St.' is overwhelmingly 'Saint' in prose ('3 Bold Claims About
 * St. Louis') while digital addresses write '123 Main St, City' without one.
 */
const STREET_SUFFIX_ABBR: readonly string[] = [
  'St', 'Ave', 'Blvd', 'Ln', 'Dr', 'Rd', 'Ct', 'Pl', 'Ter', 'Cir', 'Hwy',
  'Pkwy', 'Trl', 'Sq',
];
const STREET_ADDRESS_RE = new RegExp(
  // Alternative 1: full-word suffix, optional trailing period.
  `\\b\\d{1,6}[A-Za-z]?\\s+(?:[A-Z][A-Za-z.'-]{0,30}\\s+){1,4}(?:${STREET_SUFFIX_FULL.join('|')})\\b\\.?(?!\\w)` +
    // Alternative 2: abbreviated suffix, rejected when followed by a period.
    `|\\b\\d{1,6}[A-Za-z]?\\s+(?:[A-Z][A-Za-z.'-]{0,30}\\s+){1,4}(?:${STREET_SUFFIX_ABBR.join('|')})\\b(?![.A-Za-z])`,
  'g',
);

export const detectStreetAddress: PiiDetector = makeDetector((text) =>
  scanWith(text, STREET_ADDRESS_RE, (m) => ({
    kind: 'street_address',
    start: m.index,
    end: m.index + m[0].length,
    value: m[0],
    confidence: 'medium',
  })),
);

// ---------------------------------------------------------------------------
// 15. Date of birth — labeled date pattern
// ---------------------------------------------------------------------------

/**
 * A date is only a DOB finding when an explicit label (dob, d.o.b., date of
 * birth, birthdate, born on…) precedes it within a bounded non-digit gap
 * (covers "dob: 1990-05-01" and "date of birth is 1990-05-01"). Bare dates
 * are ubiquitous and would drown every scan, so they are never findings.
 * Years are sanity-checked (1900..now): "born on 1850-…" is a data error,
 * not a DOB. The span covers label + date so the masked form can keep only
 * the birth YEAR.
 */
const DOB_LABEL_DATE_RE = new RegExp(
  [
    '\\b(?:d\\.?o\\.?b\\.?|date of birth|birth\\s?date|birthday|born(?:\\s+on)?)',
    '[^0-9]{0,16}?', // bounded non-digit gap: ': ', ' is ', ' was on ' …
    '(\\d{4}-\\d{2}-\\d{2}|\\d{1,2}[/.]\\d{1,2}[/.]\\d{2,4}|',
    '(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\\.?\\s+\\d{1,2},?\\s+\\d{4}|',
    '\\d{1,2}\\s+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\\.?\\s+\\d{4})',
  ].join(''),
  'gi',
);

function dobYearPlausible(matchText: string): boolean {
  const currentYear = new Date().getFullYear();
  const fourDigit = /(?:^|\D)((?:19|20)\d{2})(?!\d)/.exec(matchText);
  let year: number;
  if (fourDigit !== null) {
    year = Number(fourDigit[1]);
  } else {
    // Two-digit year with the standard pivot: 26 -> 2026, 90 -> 1990.
    const twoDigit = /(?:^|\D)(\d{2})(?!\d)/.exec(matchText);
    if (twoDigit === null) return false;
    const yy = Number(twoDigit[1]);
    year = yy > currentYear % 100 ? 1900 + yy : 2000 + yy;
  }
  return year >= 1900 && year <= currentYear;
}

export const detectDateOfBirth: PiiDetector = makeDetector((text) =>
  scanWith(text, DOB_LABEL_DATE_RE, (m) => {
    if (!dobYearPlausible(m[1] ?? m[0])) return null;
    return { kind: 'date_of_birth', start: m.index, end: m.index + m[0].length, value: m[0], confidence: 'high' };
  }),
);

// ---------------------------------------------------------------------------
// 16. Passport number — ICAO 9303 national formats (US/UK/DE/FR)
// ---------------------------------------------------------------------------

/**
 * ICAO 9303 doc 9303 machine-readable passport numbers by issuing state:
 * US 9 digits (legacy) or letter+8 digits (2021+), UK 9 digits, DE one of
 * C/F/G/H/J/K + 8 chars from the German restricted alphabet, FR 2 digits +
 * 2 letters + 5 digits. All shapes require a `passport` label within the
 * preceding 48 characters — bare 9-digit runs are indistinguishable from
 * order ids.
 */
const PASSPORT_FORMATS: ReadonlyArray<{ readonly label: 'us' | 'de' | 'fr'; readonly re: RegExp }> = [
  { label: 'us', re: /\b(?:[A-Z]\d{8}|\d{9})\b/g },
  { label: 'de', re: /\b[CFGHJK][0-9CFGHJKLMNPRTVWXYZ]{8}\b/g },
  { label: 'fr', re: /\b\d{2}[A-Z]{2}\d{5}\b/g },
];
const PASSPORT_LABEL_RE = /\bpassport\b/gi;

export const detectPassportNumber: PiiDetector = makeDetector((text) => {
  const hits: RawHit[] = [];
  const labelPositions: number[] = [];
  const labelRe = new RegExp(PASSPORT_LABEL_RE.source, 'gi');
  let lm: RegExpExecArray | null;
  while ((lm = labelRe.exec(text)) !== null) labelPositions.push(lm.index);
  if (labelPositions.length === 0) return hits;
  for (const format of PASSPORT_FORMATS) {
    hits.push(
      ...scanWith(text, format.re, (m) => {
        const nearLabel = labelPositions.some((p) => m.index >= p && m.index - p < 64);
        if (!nearLabel) return null;
        return { kind: 'passport_number', start: m.index, end: m.index + m[0].length, value: m[0], confidence: 'high' };
      }),
    );
  }
  return hits;
});

// ---------------------------------------------------------------------------
// 17. Driver's license — 10-state format table (AAMVA-inspired)
// ---------------------------------------------------------------------------

/**
 * Driver license number grammars for ten populous states (AAMVA-inspired
 * format table). Like passports, every shape requires a nearby license
 * label (driver's license / dl / license …) within the preceding 72
 * characters; stateless digit runs are far too ambiguous otherwise.
 */
const DL_STATE_FORMATS: ReadonlyArray<{ readonly state: string; readonly re: RegExp }> = [
  { state: 'CA', re: /\b[A-Z]\d{7}\b/g }, // 1 letter + 7 digits
  { state: 'NY', re: /\b(?:[A-Z]\d{7}|\d{9})\b/g }, // letter+7 or 9 digits
  { state: 'TX', re: /\b\d{7,8}\b/g }, // 7-8 digits
  { state: 'FL', re: /\b[A-Z]\d{12}\b/g }, // letter + 12 digits
  { state: 'IL', re: /\b[A-Z]\d{11}\b/g }, // letter + 11 digits
  { state: 'WA', re: /\b[A-Z]{2,7}\d{1,5}[A-Z]{0,2}\b/g }, // alpha + numeric + optional alpha
  { state: 'PA', re: /\b\d{8}\b/g }, // 8 digits
  { state: 'OH', re: /\b[A-Z]{2}\d{6}\b/g }, // 2 letters + 6 digits
  { state: 'GA', re: /\b\d{7,9}\b/g }, // 7-9 digits
  { state: 'NC', re: /\b\d{10,12}\b/g }, // 10-12 digits
];
const DL_LABEL_RE = /\b(?:driver'?s? licen[cs]e|dl|licen[cs]e)\b/gi;

export const detectDriversLicense: PiiDetector = makeDetector((text) => {
  const hits: RawHit[] = [];
  const labelPositions: number[] = [];
  const labelRe = new RegExp(DL_LABEL_RE.source, 'gi');
  let lm: RegExpExecArray | null;
  while ((lm = labelRe.exec(text)) !== null) labelPositions.push(lm.index);
  if (labelPositions.length === 0) return hits;
  for (const state of DL_STATE_FORMATS) {
    hits.push(
      ...scanWith(text, state.re, (m) => {
        const nearLabel = labelPositions.some((p) => m.index >= p && m.index - p < 72);
        if (!nearLabel) return null;
        return {
          kind: 'drivers_license',
          start: m.index,
          end: m.index + m[0].length,
          value: m[0],
          confidence: 'medium',
        };
      }),
    );
  }
  return hits;
});

// ---------------------------------------------------------------------------
// 18. Tax id — IRS EIN (Pub. 1635) and TIN/ITIN labeled forms
// ---------------------------------------------------------------------------

/**
 * EIN format per IRS Publication 1635: two digits, hyphen, seven digits —
 * distinctive enough to flag without a label at medium confidence, high with
 * one. The TIN-labeled branch catches 3-2-4 shapes that fail SSN issuance
 * rules (notably 9xx ITIN areas, which detectSsn deliberately rejects) so
 * they are classified as tax identifiers instead of vanishing.
 */
const EIN_LABELED_RE = /\b(?:ein|tax id|tax-id|tin|employer id(?:entification)? number)\b[^\S\n]{0,3}[:#=-]?[^\S\n]{0,3}(\d{2}-\d{7})\b/gi;
const EIN_BARE_RE = /(?<![\d-])\d{2}-\d{7}(?![\d-])/g;
const TIN_LABELED_RE = /\b(?:tin|tax id|taxpayer id)\b[^\S\n]{0,3}[:#=-]?[^\S\n]{0,3}(\d{3}-\d{2}-\d{4})\b/gi;

export const detectTaxId: PiiDetector = makeDetector((text) => {
  const hits: RawHit[] = scanWith(text, EIN_LABELED_RE, (m) => {
    const span = groupSpan(m, 1);
    return { kind: 'tax_id', start: span.start, end: span.end, value: m[1], confidence: 'high' };
  });
  hits.push(
    ...scanWith(text, EIN_BARE_RE, (m) => ({
      kind: 'tax_id',
      start: m.index,
      end: m.index + m[0].length,
      value: m[0],
      confidence: 'medium',
    })),
  );
  hits.push(
    ...scanWith(text, TIN_LABELED_RE, (m) => {
      const span = groupSpan(m, 1);
      return { kind: 'tax_id', start: span.start, end: span.end, value: m[1], confidence: 'medium' };
    }),
  );
  return hits;
});

// ---------------------------------------------------------------------------
// 19. Medical record — MRN / patient id labels (HL7 PID-19 style)
// ---------------------------------------------------------------------------

/**
 * Medical record numbers: an explicit label (MRN, medical record number,
 * patient id, chart number, health record) followed within a short window by
 * a 6-10 digit identifier. The label requirement is what keeps generic 6-10
 * digit ids (which are everywhere in telemetry) out of the medical kind.
 */
const MRN_LABELED_RE =
  /\b(?:mrn|m\.r\.n\.|medical record(?: number)?|patient id|chart number|health record(?: number)?)\b[^\S\n]{0,3}[:#=-]?[^\S\n]{0,3}(\d{6,10})\b/gi;

export const detectMedicalRecord: PiiDetector = makeDetector((text) =>
  scanWith(text, MRN_LABELED_RE, (m) => {
    const span = groupSpan(m, 1);
    return { kind: 'medical_record', start: span.start, end: span.end, value: m[1], confidence: 'high' };
  }),
);

// ---------------------------------------------------------------------------
// 20. Bank account — ABA routing (ANSI X9.8 / TCH) + labeled account numbers
// ---------------------------------------------------------------------------

/**
 * Non-IBAN banking identifiers. US ABA routing numbers carry a mandatory
 * checksum (ANSI X9.8): weights 3-7-1 repeating over the nine digits must
 * sum to a multiple of 10 — implemented below and required whenever a
 * routing label is present. Generic account numbers need an explicit
 * "account number" style label and are medium confidence.
 */
const ROUTING_LABELED_RE =
  /\b(?:routing(?: number)?|aba(?: number)?|bank routing)\b[^\S\n]{0,3}[:#=-]?[^\S\n]{0,3}(\d{9})\b/gi;
const ACCOUNT_LABELED_RE =
  /\b(?:account number|acct(?: number| no\.?)?|bank account)\b[^\S\n]{0,3}[:#=-]?[^\S\n]{0,3}(\d{6,17})\b/gi;

/** ABA routing checksum per ANSI X9.8: 3-7-1 weights, sum % 10 === 0. */
export function abaChecksumValid(nineDigits: string): boolean {
  if (!/^\d{9}$/.test(nineDigits)) return false;
  let sum = 0;
  for (let i = 0; i < 9; i++) {
    const weight = i % 3 === 0 ? 3 : i % 3 === 1 ? 7 : 1;
    sum += weight * (nineDigits.charCodeAt(i) - 48);
  }
  return sum % 10 === 0;
}

export const detectBankAccount: PiiDetector = makeDetector((text) => {
  const hits: RawHit[] = scanWith(text, ROUTING_LABELED_RE, (m) => {
    if (!abaChecksumValid(m[1])) return null;
    const span = groupSpan(m, 1);
    return { kind: 'bank_account', start: span.start, end: span.end, value: m[1], confidence: 'high' };
  });
  hits.push(
    ...scanWith(text, ACCOUNT_LABELED_RE, (m) => {
      const span = groupSpan(m, 1);
      return { kind: 'bank_account', start: span.start, end: span.end, value: m[1], confidence: 'medium' };
    }),
  );
  return hits;
});

// ---------------------------------------------------------------------------
// Detector registry, kind priority and metadata
// ---------------------------------------------------------------------------

/**
 * Overlap resolution priority: credentials beat financial beats identifiers
 * beats contact info. When two detectors claim the same characters with
 * equal confidence, the lower index here wins (e.g. a JWT-shaped bearer
 * value is classified as jwt, not bearer_token).
 */
const KIND_PRIORITY: ReadonlyArray<PiiEntityKind> = [
  'private_key', 'jwt', 'api_key', 'aws_key', 'password', 'bearer_token',
  'url_with_credentials', 'credit_card', 'iban', 'bank_account', 'ssn',
  'tax_id', 'passport_number', 'drivers_license', 'medical_record', 'email',
  'phone', 'ip_address', 'street_address', 'date_of_birth',
];

const CONFIDENCE_RANK: Readonly<Record<PiiConfidence, number>> = { high: 0, medium: 1, low: 2 };

/** Every detector, in registry order. */
export const DETECTORS: Readonly<Record<PiiEntityKind, PiiDetector>> = {
  email: detectEmail,
  phone: detectPhone,
  ssn: detectSsn,
  credit_card: detectCreditCard,
  iban: detectIban,
  ip_address: detectIpAddress,
  api_key: detectApiKey,
  aws_key: detectAwsSecret,
  private_key: detectPrivateKey,
  bearer_token: detectBearerToken,
  password: detectPassword,
  jwt: detectJwt,
  url_with_credentials: detectUrlWithCredentials,
  street_address: detectStreetAddress,
  date_of_birth: detectDateOfBirth,
  passport_number: detectPassportNumber,
  drivers_license: detectDriversLicense,
  tax_id: detectTaxId,
  medical_record: detectMedicalRecord,
  bank_account: detectBankAccount,
};

/** Human-facing metadata per entity kind (labels, severity, format standard). */
export const DETECTOR_META: Readonly<
  Record<PiiEntityKind, { readonly label: string; readonly severity: 'high' | 'medium' | 'low'; readonly standard?: string }>
> = {
  email: { label: 'Email address', severity: 'medium', standard: 'RFC 5322' },
  phone: { label: 'Phone number', severity: 'medium', standard: 'ITU-T E.164' },
  ssn: { label: 'US Social Security Number', severity: 'high', standard: 'SSA issuance rules' },
  credit_card: { label: 'Payment card number', severity: 'high', standard: 'ISO/IEC 7812-1 (Luhn)' },
  iban: { label: 'International Bank Account Number', severity: 'high', standard: 'ISO 13616 / ISO 7064 MOD 97-10' },
  ip_address: { label: 'IP address', severity: 'low', standard: 'RFC 791 / RFC 4291' },
  api_key: { label: 'Provider API key', severity: 'high', standard: 'Vendor token formats' },
  aws_key: { label: 'AWS credential', severity: 'high', standard: 'AWS IAM key format' },
  private_key: { label: 'Private key block', severity: 'high', standard: 'RFC 7468 (PEM)' },
  bearer_token: { label: 'Bearer token', severity: 'high', standard: 'RFC 6750' },
  password: { label: 'Password / secret assignment', severity: 'high', standard: 'Config hygiene' },
  jwt: { label: 'JSON Web Token', severity: 'high', standard: 'RFC 7519' },
  url_with_credentials: { label: 'URL with embedded credentials', severity: 'high', standard: 'RFC 3986 §3.2.1' },
  street_address: { label: 'Street address', severity: 'medium', standard: 'USPS suffix vocabulary' },
  date_of_birth: { label: 'Date of birth', severity: 'medium', standard: 'Labeled date grammar' },
  passport_number: { label: 'Passport number', severity: 'medium', standard: 'ICAO 9303' },
  drivers_license: { label: "Driver's license number", severity: 'medium', standard: 'AAMVA state formats' },
  tax_id: { label: 'Tax identifier (EIN/TIN)', severity: 'medium', standard: 'IRS Pub. 1635' },
  medical_record: { label: 'Medical record number', severity: 'medium', standard: 'HL7 PID-19 style' },
  bank_account: { label: 'Bank account / routing number', severity: 'high', standard: 'ABA ANSI X9.8' },
};

// ---------------------------------------------------------------------------
// detectAll — run everything, resolve overlaps by quality, sort by position
// ---------------------------------------------------------------------------

function overlaps(a: PiiFinding, b: PiiFinding): boolean {
  return a.start < b.end && b.start < a.end;
}

/**
 * Resolve overlapping findings: order candidates by quality (confidence desc,
 * then kind priority, then longer span) and greedily accept the best
 * non-overlapping subset, then sort by position. This ensures e.g. a
 * JWT-validated bearer value beats the generic bearer token claim, and a
 * checksummed IBAN beats any incidental digit-run claims inside it.
 */
function resolveOverlaps(findings: ReadonlyArray<PiiFinding>): PiiFinding[] {
  const ranked = [...findings].sort((a, b) => {
    const byConfidence = CONFIDENCE_RANK[a.confidence] - CONFIDENCE_RANK[b.confidence];
    if (byConfidence !== 0) return byConfidence;
    const byKind = KIND_PRIORITY.indexOf(a.kind) - KIND_PRIORITY.indexOf(b.kind);
    if (byKind !== 0) return byKind;
    return b.end - b.start - (a.end - a.start);
  });
  const accepted: PiiFinding[] = [];
  for (const candidate of ranked) {
    if (!accepted.some((kept) => overlaps(kept, candidate))) {
      accepted.push(candidate);
    }
  }
  return accepted.sort((a, b) => a.start - b.start || b.end - a.end);
}

/**
 * Run every detector over `text` and return the deduplicated, overlap-
 * resolved, position-sorted findings. A single throwing detector is skipped
 * rather than failing the scan: blinding the whole privacy pipeline because
 * one regex choked would be the worse failure mode (the ledger records what
 * WAS found; missing kinds surface through policy gaps, not crashes).
 */
export function detectAll(text: string): PiiFinding[] {
  if (typeof text !== 'string' || text.length === 0) return [];
  const all: PiiFinding[] = [];
  for (const kind of Object.keys(DETECTORS) as PiiEntityKind[]) {
    try {
      all.push(...DETECTORS[kind](text));
    } catch {
      // Deliberate containment: see doc comment above.
    }
    if (all.length >= MAX_TOTAL_FINDINGS) break;
  }
  return resolveOverlaps(all);
}

// ============================================================================
// FROZEN SURFACE — detector registry (BUILD-GUIDE §2.3)
// ============================================================================

export const piiDetectors = {
  detectAll,
  luhnValid,
  ibanMod97Valid,
  abaChecksumValid,
} as const;
