const SECRET_PATTERNS: readonly { readonly name: string; readonly pattern: RegExp; readonly replacement: string }[] = [
  { name: 'bearer', pattern: /Bearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, replacement: 'Bearer ****' },
  { name: 'api-key-header', pattern: /x-api-key\s*[:=]\s*[A-Za-z0-9._~+/=-]{8,}/gi, replacement: 'x-api-key: ****' },
  { name: 'query-key', pattern: /([?&](?:key|api_key|apikey|token|access_token)=)[A-Za-z0-9._~+/=-]{8,}/gi, replacement: '$1****' },
  { name: 'sk-keys', pattern: /\bsk-[A-Za-z0-9]{8,}\b/g, replacement: 'sk-****' },
  { name: 'anthropic-keys', pattern: /\bsk-ant-[A-Za-z0-9_-]{8,}\b/g, replacement: 'sk-ant-****' },
  { name: 'aws-keys', pattern: /\bAKIA[0-9A-Z]{12,}\b/g, replacement: 'AKIA****' },
  { name: 'github-tokens', pattern: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g, replacement: 'gh_****' },
  { name: 'google-api-keys', pattern: /\bAIza[0-9A-Za-z_-]{20,}\b/g, replacement: 'AIza****' },
];

/** Replace recognized credential shapes with redaction markers. */
export function redactText(text: string): string {
  let output = text;
  for (const rule of SECRET_PATTERNS) {
    output = output.replace(rule.pattern, rule.replacement);
  }
  return output;
}

/** True when a string still contains a shape that looks like a secret. */
export function looksLikeSecret(text: string): boolean {
  return SECRET_PATTERNS.some((rule) => rule.pattern.test(text));
}

/** Redact every string value in a shallow record (dashboards). */
export function redactRecord(record: Readonly<Record<string, string>>): Readonly<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(record)) {
    out[key] = redactText(value);
  }
  return out;
}
