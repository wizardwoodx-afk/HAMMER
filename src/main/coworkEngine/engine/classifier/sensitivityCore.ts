/**
 * Classifier module — sensitivity scanning core: shared helpers.
 *
 * Everything the secret/PII detectors share: the {@link Detector} contract,
 * Shannon entropy, Luhn and IBAN mod-97 validators, excerpt MASKING (no
 * secret material ever leaves a detector unmasked — CONVENTIONS §6),
 * placeholder rejection, line/column mapping and base64url decoding for JWT
 * structural validation. All functions are pure.
 */

import type { SensitivityKind, SensitivityMatch, Severity } from "./types";

// ---------------------------------------------------------------------------
// Detector contract
// ---------------------------------------------------------------------------

/** Precomputed scan context shared by every detector run. */
export interface ScanContext {
  /** The (possibly truncated) text under scan. */
  text: string;
  /** Byte/code-unit offsets where each 1-based line starts (index 0 = 0). */
  lineStarts: number[];
  /** Per-detector match cap. */
  maxMatches: number;
}

/**
 * One sensitivity detector. `scan` MUST return masked matches only — use
 * {@link maskedMatchAt} to build them so the invariant is mechanical.
 */
export interface Detector {
  /** Stable identifier (`aws-access-key-id`). */
  id: string;
  /** Human label (`AWS Access Key ID`). */
  label: string;
  /** Family. */
  kind: SensitivityKind;
  /** Severity class of the pattern. */
  severity: Severity;
  /** Run the detector over `text`; `ctx` carries caps and line mapping. */
  scan(text: string, ctx: ScanContext): SensitivityMatch[];
}

// ---------------------------------------------------------------------------
// Severity helpers
// ---------------------------------------------------------------------------

/** Total order over severities (`info` = 0 … `critical` = 4). */
export function severityRank(severity: Severity): number {
  switch (severity) {
    case "info":
      return 0;
    case "low":
      return 1;
    case "medium":
      return 2;
    case "high":
      return 3;
    case "critical":
      return 4;
    default: {
      const never: never = severity;
      throw new Error(`unknown severity: ${String(never)}`);
    }
  }
}

/** The higher of two severities. */
export function maxSeverity(a: Severity, b: Severity): Severity {
  return severityRank(a) >= severityRank(b) ? a : b;
}

// ---------------------------------------------------------------------------
// Entropy & validators
// ---------------------------------------------------------------------------

/**
 * Shannon entropy of a string, in bits per character, over its character
 * frequency distribution. A 40-char random base64 key scores ≈ 5.5;
 * `"aaaaaaaa…"` scores 0.
 */
export function shannonEntropy(value: string): number {
  if (value.length === 0) return 0;
  const freq = new Map<string, number>();
  for (const ch of value) {
    freq.set(ch, (freq.get(ch) ?? 0) + 1);
  }
  let entropy = 0;
  for (const count of freq.values()) {
    const p = count / value.length;
    entropy -= p * Math.log2(p);
  }
  return entropy;
}

/**
 * Luhn checksum validation (ISO/IEC 7812-1) for payment card numbers.
 *
 * @param digits - 13–19 digits, digits only.
 */
export function luhnValid(digits: string): boolean {
  if (!/^\d{13,19}$/.test(digits)) return false;
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (d < 0 || d > 9) return false;
    if (double) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    double = !double;
  }
  return sum % 10 === 0;
}

/** Credit card brand inferred from the Issuer Identification Number. */
export function creditCardBrand(digits: string): string | null {
  const first1 = digits.slice(0, 1);
  const first2 = digits.slice(0, 2);
  const first3 = digits.slice(0, 3);
  const first4 = digits.slice(0, 4);
  const two = Number(first2);
  const four = Number(first4);
  if (first1 === "4") return "visa";
  if (two >= 51 && two <= 55) return "mastercard";
  if (four >= 2221 && four <= 2720) return "mastercard";
  if (two === 34 || two === 37) return "amex";
  if (four === 6011 || first2 === "65" || (first1 === "6" && Number(first3) >= 644 && Number(first3) <= 649)) {
    return "discover";
  }
  if (four >= 3528 && four <= 3589) return "jcb";
  return null;
}

/**
 * IBAN mod-97 validation (ISO 13616): move the first four characters to the
 * end, expand letters to two digits, and require remainder 1.
 *
 * @param iban - Uppercase IBAN candidate.
 */
export function ibanMod97Valid(iban: string): boolean {
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(iban)) return false;
  const rearranged = iban.slice(4) + iban.slice(0, 4);
  let remainder = 0;
  for (const ch of rearranged) {
    const value = ch >= "0" && ch <= "9" ? ch.charCodeAt(0) - 48 : ch.charCodeAt(0) - 55;
    if (value < 0 || value > 35) return false;
    remainder = (remainder * (value >= 10 ? 100 : 10) + value) % 97;
  }
  return remainder === 1;
}

// ---------------------------------------------------------------------------
// Masking & placeholder rejection
// ---------------------------------------------------------------------------

/**
 * Mask a matched value for safe display: at most the first and last few
 * characters survive, the middle collapses to `…`. Short values hide more.
 */
export function maskSecret(value: string): string {
  const len = value.length;
  if (len <= 4) return "…";
  if (len <= 8) return `${value.slice(0, 2)}…${value.slice(-2)}`;
  if (len < 16) return `${value.slice(0, 3)}…${value.slice(-3)}`;
  return `${value.slice(0, 4)}…${value.slice(-4)}`;
}

/** Placeholder markers that disqualify generic secret-looking values. */
const PLACEHOLDER_MARKERS: readonly string[] = [
  "example", "sample", "dummy", "placeholder", "changeme", "change_me", "change-me",
  "your_", "your-", "yourapi", "yourkey", "yourtoken", "insert_", "xxx", "xxxx",
  "todo", "fixme", "redacted", "notareal", "fake", "test_key", "testkey", "testkey",
  "notreal", "1234567890", "abcdefgh", "qwerty", "letmein", "password", "secret",
];

/**
 * True when a generic-looking secret value is actually a placeholder /
 * example / template. Substring matching over lowercased value plus
 * structural template checks (`<…>`, `${…}`, `{{…}}`).
 */
export function isPlaceholderValue(value: string): boolean {
  const lower = value.toLowerCase();
  if (/^<[^>]*>$/.test(value)) return true;
  if (value.includes("${") || value.includes("{{") || value.includes("%s") || value.includes("%(")) return true;
  if (/^(.)\1+$/.test(value)) return true; // aaaaaaaa
  if (/^\d+$/.test(value)) return true; // pure digits
  for (const marker of PLACEHOLDER_MARKERS) {
    if (lower.includes(marker)) return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// Line/column mapping
// ---------------------------------------------------------------------------

/** Precompute the code-unit offset of every line start (index 0 → 0). */
export function buildLineIndex(text: string): number[] {
  const starts = [0];
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) starts.push(i + 1);
  }
  return starts;
}

/**
 * Locate a match index as 1-based `{line, column}` via binary search over
 * the precomputed line starts. Deterministic and allocation-light.
 */
export function locateMatch(lineStarts: number[], index: number): { line: number; column: number } {
  let lo = 0;
  let hi = lineStarts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if ((lineStarts[mid] ?? 0) <= index) lo = mid;
    else hi = mid - 1;
  }
  const start = lineStarts[lo] ?? 0;
  return { line: lo + 1, column: index - start + 1 };
}

/**
 * Build a MASKED {@link SensitivityMatch} for `value` at `index`.
 * The single entry point detectors use — masking cannot be forgotten.
 */
export function maskedMatchAt(ctx: ScanContext, index: number, value: string): SensitivityMatch {
  const { line, column } = locateMatch(ctx.lineStarts, index);
  return { line, column, excerpt: maskSecret(value) };
}

// ---------------------------------------------------------------------------
// Base64url / JSON helpers (JWT structural validation)
// ---------------------------------------------------------------------------

/** Decode a base64url string to text; null on invalid characters. */
export function base64UrlDecode(value: string): string | null {
  if (value.length === 0) return null;
  let bits = 0;
  let accumulator = 0;
  const bytes: number[] = [];
  for (const ch of value) {
    const code = ch.charCodeAt(0);
    let digit: number;
    if (code >= 65 && code <= 90) digit = code - 65; // A-Z
    else if (code >= 97 && code <= 122) digit = code - 97 + 26; // a-z
    else if (code >= 48 && code <= 57) digit = code - 48 + 52; // 0-9
    else if (ch === "-" || ch === "_") digit = 62;
    else return null; // invalid character (incl. `=` padding mid-run)
    accumulator = (accumulator << 6) | digit;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((accumulator >> bits) & 0xff);
    }
  }
  // Reconstruct text from bytes with a lenient UTF-8 walk.
  let out = "";
  let i = 0;
  while (i < bytes.length) {
    const b0 = bytes[i]!;
    if (b0 < 0x80) {
      out += String.fromCharCode(b0);
      i++;
    } else if (b0 >= 0xc2 && b0 <= 0xdf && i + 1 < bytes.length) {
      out += String.fromCharCode(((b0 & 0x1f) << 6) | (bytes[i + 1]! & 0x3f));
      i += 2;
    } else if (b0 >= 0xe0 && b0 <= 0xef && i + 2 < bytes.length) {
      out += String.fromCharCode(((b0 & 0x0f) << 12) | ((bytes[i + 1]! & 0x3f) << 6) | (bytes[i + 2]! & 0x3f));
      i += 3;
    } else if (b0 >= 0xf0 && b0 <= 0xf4 && i + 3 < bytes.length) {
      const cp =
        ((b0 & 0x07) << 18) |
        ((bytes[i + 1]! & 0x3f) << 12) |
        ((bytes[i + 2]! & 0x3f) << 6) |
        (bytes[i + 3]! & 0x3f);
      out += String.fromCodePoint(cp);
      i += 4;
    } else {
      out += "\uFFFD";
      i++;
    }
  }
  return out;
}

/** JSON.parse that cannot throw; returns undefined on failure. */
export function parseJsonSafe(value: string): unknown {
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return undefined;
  }
}

/** True when a decoded JWT header/payload pair is structurally plausible. */
export function looksLikeJwtParts(header: unknown, payload: unknown): boolean {
  if (header === null || typeof header !== "object" || Array.isArray(header)) return false;
  if (payload === null || typeof payload !== "object" || Array.isArray(payload)) return false;
  const headerRecord = header as Record<string, unknown>;
  const payloadRecord = payload as Record<string, unknown>;
  const hasHeaderSignal =
    (typeof headerRecord["alg"] === "string" && (headerRecord["alg"] as string).length <= 8) ||
    headerRecord["typ"] === "JWT";
  const claimKeys = ["iss", "sub", "aud", "exp", "iat", "nbf", "jti", "email", "name", "role", "scope"];
  const hasClaim = claimKeys.some((k) => payloadRecord[k] !== undefined);
  return hasHeaderSignal && hasClaim;
}
