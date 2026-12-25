/**
 * Redaction for logs, events, and tool outputs (blueprint §5.2 "No secrets
 * in renderer, logs, prompts, crash reports, or exported task capsules").
 *
 * Redaction is pattern-based and conservative: it over-redacts rather than
 * risking leaks. It is defense in depth — producers must already avoid
 * embedding secrets.
 */

import type { RedactionLevel } from "@co-think/contracts";

export interface RedactionPattern {
  readonly label: string;
  readonly pattern: RegExp;
  readonly replacement: string;
}

const BASE_PATTERNS: readonly RedactionPattern[] = [
  { label: "bearer-token", pattern: /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/giu, replacement: "Bearer <redacted>" },
  { label: "api-key", pattern: /\b(?:sk|pk)-[A-Za-z0-9_-]{16,}\b/giu, replacement: "<redacted-key>" },
  { label: "github-token", pattern: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{16,}\b/giu, replacement: "<redacted-token>" },
  { label: "github-pat", pattern: /\bgithub_pat_[A-Za-z0-9_]{16,}\b/giu, replacement: "<redacted-token>" },
  { label: "slack-token", pattern: /\bxox[abpor]-[A-Za-z0-9-]{10,}\b/giu, replacement: "<redacted-token>" },
  { label: "aws-key", pattern: /\bAKIA[0-9A-Z]{16}\b/giu, replacement: "<redacted-aws-key>" },
  { label: "password-kv", pattern: /\b(password|passwd|pwd|secret|token|api[_-]?key)\s*[:=]\s*\S{6,}/giu, replacement: "$1: <redacted>" },
  { label: "private-key-block", pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/giu, replacement: "<redacted-private-key>" },
  { label: "jwt", pattern: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/giu, replacement: "<redacted-jwt>" },
  { label: "url-credentials", pattern: /\b[a-z][a-z0-9+.-]*:\/\/[^/\s:@]+:[^/\s:@]+@/giu, replacement: "<redacted-scheme>://" },
];

const STANDARD_PATTERNS: readonly RedactionPattern[] = [
  { label: "email", pattern: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/giu, replacement: "<email>" },
  { label: "phone", pattern: /\+?\d[\d\s().-]{8,}\d/giu, replacement: "<phone>" },
  { label: "sha-digest", pattern: /\b[0-9a-f]{64}\b/giu, replacement: "<digest>" },
];

const STRICT_PATTERNS: readonly RedactionPattern[] = [
  { label: "long-number", pattern: /\b(?:\d[ -]*?){12,19}\b/giu, replacement: "<number-sequence>" },
  { label: "abs-path", pattern: /(?:\/|\\)[A-Za-z0-9._~@:/\\-]{8,}/giu, replacement: "<path>" },
];

function patternsForLevel(level: RedactionLevel): readonly RedactionPattern[] {
  switch (level) {
    case "none":
      return [];
    case "minimal":
      return BASE_PATTERNS;
    case "standard":
      return [...BASE_PATTERNS, ...STANDARD_PATTERNS];
    case "strict":
      return [...BASE_PATTERNS, ...STANDARD_PATTERNS, ...STRICT_PATTERNS];
  }
}

export function redactText(text: string, level: RedactionLevel = "standard"): string {
  if (level === "none") {
    return text;
  }
  let out = text;
  for (const { pattern, replacement } of patternsForLevel(level)) {
    out = out.replace(pattern, replacement);
  }
  return out;
}

export function redactMaybeText(text: string | null | undefined, level: RedactionLevel = "standard"): string | null {
  if (text === null || text === undefined) {
    return null;
  }
  return redactText(text, level);
}

/**
 * Deep redaction of JSON-safe structures: strings inside objects and arrays
 * are scrubbed; structure and non-string values are preserved.
 */
export function redactValue<T>(value: T, level: RedactionLevel = "standard", depth = 0): T {
  if (depth > 16) {
    return value;
  }
  if (typeof value === "string") {
    return redactText(value, level) as unknown as T;
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactValue(item, level, depth + 1)) as unknown as T;
  }
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, member] of Object.entries(value as Record<string, unknown>)) {
      out[key] = redactValue(member, level, depth + 1);
    }
    return out as unknown as T;
  }
  return value;
}

export function redactJson(json: string, level: RedactionLevel = "standard"): string {
  try {
    const parsed: unknown = JSON.parse(json);
    return JSON.stringify(redactValue(parsed, level));
  } catch {
    return redactText(json, level);
  }
}

/** Keys whose values are always dropped entirely at "standard" and above. */
const DROP_KEYS = new Set([
  "apikey",
  "api_key",
  "apiKey",
  "secret",
  "password",
  "authorization",
  "cookie",
  "set-cookie",
  "x-api-key",
  "token",
]);

export function redactRecord(
  record: Record<string, unknown>,
  level: RedactionLevel = "standard",
  depth = 0,
): Record<string, unknown> {
  if (depth > 8) {
    return { omitted: true };
  }
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(record)) {
    if (level !== "none" && DROP_KEYS.has(key.toLowerCase())) {
      out[key] = "<redacted>";
      continue;
    }
    if (value !== null && typeof value === "object" && !Array.isArray(value)) {
      out[key] = redactRecord(value as Record<string, unknown>, level, depth + 1);
      continue;
    }
    out[key] = redactValue(value, level, depth + 1);
  }
  return out;
}

export function containsSecretPattern(text: string): boolean {
  return BASE_PATTERNS.some(({ pattern }) => pattern.test(text));
}
