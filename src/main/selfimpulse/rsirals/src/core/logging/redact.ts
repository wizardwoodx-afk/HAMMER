/**
 * PII redaction hook for log records. Applies configurable pattern-based
 * masking (emails, API keys, bearer tokens, phone numbers) plus explicit
 * key-based suppression before any sink writes a record.
 */

export interface RedactionRule {
  /** Key names whose values are always masked when present. */
  keys: string[];
  /** Regexes applied recursively to strings; matches replaced by `replacement`. */
  patterns: Array<{ regex: RegExp; replacement: string; label: string }>;
}

/** Default rules: common secret and PII shapes. */
export const DEFAULT_REDACTION_RULES: RedactionRule = {
  keys: ['password', 'token', 'secret', 'apiKey', 'api_key', 'authorization', 'cookie', 'sessionId'],
  patterns: [
    { regex: /\b[\w.+-]+@[\w-]+\.[\w.]{2,}\b/g, replacement: '[EMAIL]', label: 'email' },
    { regex: /\b(?:sk|pk|rk)-[A-Za-z0-9_-]{16,}\b/g, replacement: '[API_KEY]', label: 'api_key' },
    { regex: /\bBearer\s+[A-Za-z0-9._-]{10,}\b/gi, replacement: 'Bearer [REDACTED]', label: 'bearer' },
    { regex: /\b(?:\d[ -]?){9,14}\b/g, replacement: '[PHONE]', label: 'phone' },
    { regex: /\b\d{3}-\d{2}-\d{4}\b/g, replacement: '[SSN]', label: 'ssn' },
  ],
};

/** True if a key should be wholly masked (case-insensitive contains). */
function isSensitiveKey(key: string, keys: string[]): boolean {
  const lower = key.toLowerCase();
  return keys.some((k) => lower === k.toLowerCase() || lower.endsWith(k.toLowerCase()));
}

/** Recursively redact a log value; returns a new structure (input untouched). */
export function redactValue(value: unknown, rules: RedactionRule = DEFAULT_REDACTION_RULES, depth = 0): unknown {
  if (depth > 12) return '[DEPTH_LIMIT]';
  if (value === null || typeof value !== 'object') {
    return typeof value === 'string' ? redactString(value, rules) : value;
  }
  if (Array.isArray(value)) return value.map((v) => redactValue(v, rules, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (isSensitiveKey(k, rules.keys) && v !== null && v !== undefined) {
      out[k] = typeof v === 'string' ? '[REDACTED]' : '[REDACTED_OBJECT]';
    } else {
      out[k] = redactValue(v, rules, depth + 1);
    }
  }
  return out;
}

/** Apply regex patterns to a string. */
export function redactString(s: string, rules: RedactionRule = DEFAULT_REDACTION_RULES): string {
  let out = s;
  for (const p of rules.patterns) {
    out = out.replace(p.regex, p.replacement);
  }
  return out;
}

/** Compile a custom ruleset from env-ish input (key list + regex strings). */
export function rulesFromSpec(spec: {
  keys?: string[];
  patterns?: Array<{ label: string; regex: string; replacement?: string; flags?: string }>;
}): RedactionRule {
  return {
    keys: spec.keys ?? DEFAULT_REDACTION_RULES.keys,
    patterns: (spec.patterns ?? []).map((p) => ({
      regex: new RegExp(p.regex, p.flags ?? 'g'),
      replacement: p.replacement ?? `[${p.label.toUpperCase()}]`,
      label: p.label,
    })),
  };
}
