/**
 * Classifier module — PII detectors (personal data family).
 *
 * Every detector validates structure before reporting: credit cards must
 * pass Luhn AND carry a known IIN brand, IBANs must pass mod-97, SSNs must
 * avoid the administratively-invalid combinations, phones must be
 * separator-consistent and non-sequential. Emails are deduplicated and
 * capped — a marketing list should not drown out the secrets report.
 */

import {
  creditCardBrand,
  ibanMod97Valid,
  luhnValid,
  maskedMatchAt,
  type Detector,
  type ScanContext,
} from "./sensitivityCore";
import type { SensitivityMatch } from "./types";

/** Shared collector (mirrors the secrets module's helper). */
function collect(
  ctx: ScanContext,
  re: RegExp,
  extract: (m: RegExpExecArray) => string | null,
): SensitivityMatch[] {
  const out: SensitivityMatch[] = [];
  re.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(ctx.text)) !== null) {
    if (m[0].length === 0) {
      re.lastIndex++;
      continue;
    }
    const value = extract(m);
    if (value !== null && value.length > 0) {
      out.push(maskedMatchAt(ctx, m.index, value));
      if (out.length >= ctx.maxMatches) break;
    }
  }
  re.lastIndex = 0;
  return out;
}

// ---------------------------------------------------------------------------
// Email
// ---------------------------------------------------------------------------

/** Common disposable/doc domains that indicate examples, not real PII. */
const EMAIL_PLACEHOLDER_DOMAINS: ReadonlySet<string> = new Set([
  "example.com", "example.org", "example.net", "test.com", "test.org",
  "domain.com", "email.com", "foo.com", "bar.com", "baz.com", "sample.com",
  "no-reply.com", "noreply.com", "yourcompany.com", "company.com", "acme.com",
]);

/** Sanity TLDs — long "TLDs" like `.database` are usually connection strings. */
const FAKE_TLD_PATTERN = /^(?:com|org|net|edu|gov|io|co|dev|me|info|biz|xyz|app|ai|us|uk|de|fr|jp|cn|ru|br|in|au|ca|nl|se|no|fi|dk|it|es|ch|at|be|cz|pl|pt|gr|ie|il|kr|mx|nz|tr|za)$/;

/** Email addresses — deduplicated, placeholder-domain filtered, capped at 50. */
const EMAIL_ADDRESS: Detector = {
  id: "email",
  label: "Email address",
  kind: "pii",
  severity: "low",
  scan: (_text, ctx) => {
    const capped: ScanContext = { ...ctx, maxMatches: Math.min(ctx.maxMatches, 50) };
    const seen = new Set<string>();
    return collect(capped, /\b[A-Za-z0-9._%+-]+@([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+)\b/g, (m) => {
      const value = m[0];
      const domain = (m[1] ?? "").toLowerCase();
      const tld = domain.split(".").pop() ?? "";
      if (!FAKE_TLD_PATTERN.test(tld)) return null;
      const mailbox = value.split("@")[0]?.toLowerCase() ?? "";
      if (mailbox.startsWith("noreply") || mailbox.startsWith("no-reply")) return null;
      if (EMAIL_PLACEHOLDER_DOMAINS.has(domain)) return null;
      if (/^(user|test|example|foo|bar|email|name|sample|jdoe|john\.doe)@/.test(mailbox + "@")) return null;
      const key = value.toLowerCase();
      if (seen.has(key)) return null;
      seen.add(key);
      return value;
    });
  },
};

// ---------------------------------------------------------------------------
// Phone numbers
// ---------------------------------------------------------------------------

/** True when the digit run is sequential (1234567) or repeated (0000000). */
function isSequentialOrRepeatedDigits(digits: string): boolean {
  if (/^(\d)\1+$/.test(digits)) return true;
  let ascending = true;
  for (let i = 1; i < digits.length; i++) {
    if (digits.charCodeAt(i) - digits.charCodeAt(i - 1) !== 1) {
      ascending = false;
      break;
    }
  }
  return ascending;
}

/** A date or timestamp ("2026-12-17 113623") is not a phone number. The
 *  regex can split a timestamp across alternations, so the check runs over
 *  the match plus a little surrounding source text. */
function looksLikeDateTime(value: string): boolean {
  return (
    /\b(?:19|20)\d{2}[\s./-]\d{1,2}[\s./-]\d{1,2}\b/.test(value) ||
    /\b\d{1,2}[\s./-]\d{1,2}[\s./-](?:19|20)\d{2}\b/.test(value)
  );
}

/** Phone numbers — E.164 and common US/international formats. */
const PHONE_NUMBER: Detector = {
  id: "phone-number",
  label: "Phone number",
  kind: "pii",
  severity: "low",
  scan: (_text, ctx) =>
    collect(
      ctx,
      /(?:\+\d{1,3}[\s.-]?)?(?:\(\d{2,4}\)[\s.-]?|\d{2,4}[\s.-])\d{3,4}[\s.-]?\d{3,4}\b|\+\d{7,15}\b/g,
      (m) => {
        const raw = m[0].trim();
        const digits = raw.replace(/\D/g, "");
        if (digits.length < 7 || digits.length > 15) return null;
        if (isSequentialOrRepeatedDigits(digits)) return null;
        const around = ctx.text.slice(Math.max(0, m.index - 12), m.index + m[0].length + 12);
        if (looksLikeDateTime(around)) return null;
        // Card-shaped runs belong to the credit-card detector: 4×4 grouping
        // or a Luhn-valid digit string is never a phone number.
        const groups = raw.split(/[\s-]+/).filter(Boolean);
        if (groups.length >= 3 && groups.every((g) => /^\d{3,4}$/.test(g)) && digits.length >= 12) return null;
        if (luhnValid(digits)) return null;
        // Separator consistency: "(212) 555-0100" ok, "212.555-0100" not.
        if (/[\s()]/.test(raw) && /[.-]/.test(raw) && !/^(\+\d[\d\s().-]*)$/.test(raw)) return null;
        const seps = raw.match(/[.-]/g) ?? [];
        if (seps.length > 0 && new Set(seps).size > 1) return null;
        return raw;
      },
    ),
};

// ---------------------------------------------------------------------------
// Payment & financial identifiers
// ---------------------------------------------------------------------------

/** Credit cards — 13–19 digits with ` ` / `-` grouping, Luhn + IIN brand. */
const CREDIT_CARD: Detector = {
  id: "credit-card",
  label: "Credit card number",
  kind: "pii",
  severity: "critical",
  scan: (_text, ctx) =>
    collect(ctx, /\b(\d[\d\s-]{12,25}\d)\b/g, (m) => {
      const raw = (m[1] ?? "").trim();
      // Strip separators, then validate grouping: 4-4-4-4 / 4-6-5 (amex).
      const digits = raw.replace(/[\s-]/g, "");
      if (!/^\d{13,19}$/.test(digits)) return null;
      if (digits.length !== raw.replace(/[^\d]/g, "").length) return null;
      const groups = raw.split(/[\s-]+/).filter(Boolean);
      if (groups.length > 1) {
        const amex = groups.length === 3 && groups[0]?.length === 4 && groups[1]?.length === 6 && groups[2]?.length === 5;
        const uniform = groups.every((g) => g.length === 4) || groups.every((g) => g.length >= 3);
        if (!amex && !uniform) return null;
        if (groups.some((g) => g.length < 3)) return null;
      }
      if (!luhnValid(digits)) return null;
      if (creditCardBrand(digits) === null) return null;
      if (isSequentialOrRepeatedDigits(digits)) return null;
      return raw;
    }),
};

/** IBANs — uppercase, mod-97 validated. */
const IBAN: Detector = {
  id: "iban",
  label: "IBAN",
  kind: "pii",
  severity: "high",
  scan: (_text, ctx) =>
    collect(ctx, /\b([A-Z]{2}\d{2}(?:[ ]?[A-Z0-9]{2,4}){3,8})\b/g, (m) => {
      const compact = (m[1] ?? "").replace(/ /g, "");
      if (compact.length < 15 || compact.length > 34) return null;
      return ibanMod97Valid(compact) ? compact : null;
    }),
};

/** US SSNs with invalid-combination rejection (000/666/9xx area, 00/0000). */
const US_SSN: Detector = {
  id: "us-ssn",
  label: "US Social Security Number",
  kind: "pii",
  severity: "high",
  scan: (_text, ctx) =>
    collect(ctx, /\b(\d{3}-\d{2}-\d{4})\b/g, (m) => {
      const value = m[1] ?? "";
      const area = Number(value.slice(0, 3));
      const group = Number(value.slice(4, 6));
      const serial = Number(value.slice(7));
      if (area === 0 || area === 666 || area >= 900) return null;
      if (group === 0 || serial === 0) return null;
      if (isSequentialOrRepeatedDigits(value.replace(/-/g, ""))) return null;
      return value;
    }),
};

// ---------------------------------------------------------------------------
// Registry slice
// ---------------------------------------------------------------------------

/** All PII detectors in deterministic registry order. */
export const PII_DETECTORS: readonly Detector[] = [
  EMAIL_ADDRESS,
  PHONE_NUMBER,
  CREDIT_CARD,
  IBAN,
  US_SSN,
];
