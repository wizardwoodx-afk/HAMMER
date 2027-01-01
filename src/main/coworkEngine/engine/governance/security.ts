// Governance hardening utilities — small, pure, security-relevant primitives.
/**
 * Hardening helpers shared across the governance module.
 *
 * These are the "small" functions that prevent "small" vulnerabilities:
 * control-character smuggling (terminal escape injection, log forging),
 * null-byte path tricks, unbounded payloads, and timing-unsafe comparisons.
 * Each is pure, dependency-free (except the injected crypto port), and
 * documented with the attack it stops.
 */

import { ValidationError } from "../shared/errors";
import type { HostCrypto } from "../host/types";

// ---------------------------------------------------------------------------
// Control-character sanitization
// ---------------------------------------------------------------------------

/** Outcome of {@link sanitizeControlChars}. */
export interface SanitizeResult {
  /** The cleaned text (C0 except \n/\t, C1, and bidi controls removed). */
  text: string;
  /** How many characters were removed. */
  removed: number;
}

/**
 * Strip dangerous control and bidi characters from text.
 *
 * Removed classes (with the attacks they enable):
 * - **C0 controls** (U+0000–U+001F) except `\n` (U+000A) and `\t` (U+0009) —
 *   terminal escape sequences, log-line forgery via `\r`, cursor spoofing.
 *   `\r` itself is removed (normalize `\r\n` to `\n` first so Windows text
 *   survives intact).
 * - **C1 controls** (U+0080–U+009F) — the 8-bit cousin of C0, still
 *   interpreted by some terminal emulators.
 * - **Bidi controls** — U+061C (Arabic letter mark), U+200E/U+200F (LRM/RLM),
 *   U+202A–U+202E (embedding/override), U+2066–U+2069 (isolates) — the
 *   Trojan Source attacks: visually reordering text so a reviewed command
 *   reads differently from what executes.
 *
 * Implemented with a charCode loop (no regex) so the character classes are
 * explicit and auditable.
 *
 * @param text - untrusted text (tool output excerpts, log lines, previews)
 * @returns the sanitized text and the removal count
 * @example
 * ```ts
 * sanitizeControlChars("ok\u001b[31mred\u001b[0m");  // { text: "ok[31mred[0m", removed: 4 }
 * sanitizeControlChars("a\r\nb");                    // { text: "a\nb", removed: 1 }
 * ```
 */
export function sanitizeControlChars(text: string): SanitizeResult {
  let out = "";
  let removed = 0;
  const n = text.length;
  for (let i = 0; i < n; i++) {
    const code = text.charCodeAt(i);
    // Normalize CRLF to LF: emit the \n, drop the \r.
    if (code === 13) {
      if (i + 1 < n && text.charCodeAt(i + 1) === 10) {
        removed += 1; // the \r of \r\n
        continue;
      }
      removed += 1; // lone \r — drop entirely
      continue;
    }
    if (code === 10 || code === 9) {
      out += String.fromCharCode(code);
      continue;
    }
    // C0 range (minus \n \t handled above).
    if (code >= 0 && code <= 0x1f) {
      removed += 1;
      continue;
    }
    // DEL and C1 range.
    if (code === 0x7f || (code >= 0x80 && code <= 0x9f)) {
      removed += 1;
      continue;
    }
    // Bidi controls (BMP only — astral pairs fall through as printable).
    if (
      code === 0x061c ||
      code === 0x200e ||
      code === 0x200f ||
      (code >= 0x202a && code <= 0x202e) ||
      (code >= 0x2066 && code <= 0x2069)
    ) {
      removed += 1;
      continue;
    }
    out += String.fromCharCode(code);
  }
  return { text: out, removed };
}

// ---------------------------------------------------------------------------
// Length clamping
// ---------------------------------------------------------------------------

/** Outcome of {@link clampLength}. */
export interface ClampResult {
  /** The (possibly clamped) text with an explicit marker when clipped. */
  text: string;
  /** Whether clipping happened. */
  clipped: boolean;
  /** Original length in UTF-16 code units. */
  originalLength: number;
}

/**
 * Clamp a string to a maximum length with an explicit, labeled marker.
 *
 * Unbounded strings flowing into permission questions, event payloads, or
 * log lines are a denial-of-service vector (one 500 MB tool output would
 * otherwise reach the UI). The marker names WHAT was clamped so a reviewer
 * knows the difference between "short content" and "truncated content".
 *
 * @param text - the text to clamp
 * @param max - maximum characters to keep (must be ≥ 8)
 * @param label - short label for the marker, e.g. `"args preview"`
 * @returns the clamped text plus bookkeeping
 * @example
 * ```ts
 * clampLength("0123456789", 12, "preview"); // { text: "0123456789", clipped: false, … }
 * ```
 */
export function clampLength(text: string, max: number, label: string): ClampResult {
  if (!Number.isFinite(max) || max < 8) {
    throw new ValidationError("governance.clamp", `clampLength requires max ≥ 8, got ${max}`, { max });
  }
  if (text.length <= max) {
    return { text, clipped: false, originalLength: text.length };
  }
  const marker = `[…clamped ${label}: ${max} of ${text.length} chars]`;
  return {
    text: `${text.slice(0, max)}${marker}`,
    clipped: true,
    originalLength: text.length,
  };
}

// ---------------------------------------------------------------------------
// Null bytes
// ---------------------------------------------------------------------------

/**
 * Assert a string contains no NUL bytes.
 *
 * NUL bytes truncate C-string-backed syscalls and some parsers: a path like
 * `"safe.txt\0/../../etc/passwd"` can be seen as `"safe.txt"` by one layer
 * and the full string by another. The fs tools call this on every
 * user/model-influenced path BEFORE any host operation.
 *
 * @param str - the string to check
 * @param label - what the string is (for the error message)
 * @throws {ValidationError} code `"governance.null_byte"` when a NUL is present
 */
export function assertNoNullBytes(str: string, label: string): void {
  if (str.includes("\0")) {
    const at = str.indexOf("\0");
    throw new ValidationError("governance.null_byte", `${label} contains a NUL byte at index ${at}`, {
      label,
      index: at,
      length: str.length,
    });
  }
}

// ---------------------------------------------------------------------------
// Bounded JSON parsing
// ---------------------------------------------------------------------------

/** Result of {@link safeJsonParse}. */
export type SafeJsonParseResult =
  | { ok: true; value: unknown }
  | { ok: false; code: "json.too_large" | "json.invalid"; message: string };

/**
 * Parse JSON with a byte budget.
 *
 * Model output and tool output get parsed back into structures in several
 * places; without a budget a hostile 2 GB "JSON" document would be fully
 * materialized before failing. The byte count is exact UTF-8 (computed with
 * a charCode loop — no platform TextEncoder dependency).
 *
 * @param text - candidate JSON text
 * @param maxBytes - maximum allowed UTF-8 size in bytes
 * @returns the parsed value or a typed failure
 * @example
 * ```ts
 * safeJsonParse('{"a":1}', 1024); // { ok: true, value: { a: 1 } }
 * safeJsonParse("{", 1024);        // { ok: false, code: "json.invalid", … }
 * ```
 */
export function safeJsonParse(text: string, maxBytes: number): SafeJsonParseResult {
  const bytes = utf8ByteLength(text);
  if (bytes > maxBytes) {
    return {
      ok: false,
      code: "json.too_large",
      message: `JSON input is ${bytes} bytes, exceeding the ${maxBytes}-byte budget`,
    };
  }
  try {
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch (e) {
    return {
      ok: false,
      code: "json.invalid",
      message: e instanceof Error ? e.message : "JSON.parse failed",
    };
  }
}

/**
 * Exact UTF-8 byte length of a string (charCode loop; astral pairs counted
 * as 4 bytes via surrogate detection).
 *
 * @param text - the string to measure
 * @returns byte length when encoded as UTF-8
 */
export function utf8ByteLength(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff) {
      // High surrogate: count the pair as one 4-byte code point.
      bytes += 4;
      i += 1; // skip the low surrogate
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

// ---------------------------------------------------------------------------
// Constant-time comparison
// ---------------------------------------------------------------------------

/**
 * Compare two strings in constant time RELATIVE TO THEIR CONTENT.
 *
 * Delegates to `host.crypto.timingSafeEqual` (CONVENTIONS §6: never compare
 * tokens or hashes with `===`). The LENGTH check leaks only the lengths —
 * acceptable and unavoidable in practice: the comparison time may reveal
 * `a.length`, but never which bytes matched. Documented so reviewers do not
 * "fix" it by hashing to equal lengths (the host port already does the right
 * thing for equal-length inputs).
 *
 * @param a - first string (e.g. a presented token)
 * @param b - second string (e.g. a stored hash)
 * @param crypto - injected crypto port
 * @returns whether the strings are equal
 */
export function constantTimeEquals(a: string, b: string, crypto: HostCrypto): boolean {
  if (a.length !== b.length) return false; // length leak: documented, accepted
  return crypto.timingSafeEqual(a, b);
}

// ---------------------------------------------------------------------------
// Placeholder sniffing (used by redaction to avoid double-redacting)
// ---------------------------------------------------------------------------

/**
 * True when a string is (or contains) a redaction placeholder
 * (`«RED:<kind>:<seq>»`).
 *
 * The redactor needs this to skip already-redacted text on re-passes — a
 * placeholder must never be re-scanned and partially matched.
 *
 * @param text - text to test
 * @returns whether the whole string is a single placeholder
 */
export function isRedactionPlaceholder(text: string): boolean {
  return /^«RED:[A-Za-z0-9_]+:\d+»$/.test(text);
}
