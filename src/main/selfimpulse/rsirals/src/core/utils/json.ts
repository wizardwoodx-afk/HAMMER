/**
 * Typed JSON parse/stringify helpers. Every Store reads JSONL through these
 * so malformed lines surface as TypedJsonError, not silent garbage.
 */
import { ZodType } from 'zod';
import { ValidationError } from '../errors/index.js';

/** Parse a JSON string; throws a SyntaxError subclass with line context. */
export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    throw new ValidationError(`invalid JSON: ${msg}`, { raw: text.slice(0, 200) });
  }
}

/** Parse and Zod-validate in one step; throws ValidationError with issues. */
export function parseJsonAs<T>(text: string, schema: ZodType<T>): T {
  const raw = parseJson(text);
  const result = schema.safeParse(raw);
  if (!result.success) {
    throw new ValidationError(`schema validation failed: ${result.error.issues.map(i => `${i.path.join('.')}: ${i.message}`).join('; ')}`, {
      raw: text.slice(0, 200),
      issues: result.error.issues.map((i) => ({ path: i.path.map(String), message: i.message, code: i.code })),
    });
  }
  return result.data;
}

/** Parse a value (already an object) against a schema. */
export function parseAs<T>(value: unknown, schema: ZodType<T>): T {
  const result = schema.safeParse(value);
  if (!result.success) {
    throw new ValidationError(`schema validation failed: ${result.error.issues.map(i => `${i.path.join('.')}: ${i.message}`).join('; ')}`, {
      issues: result.error.issues.map((i) => ({ path: i.path.map(String), message: i.message, code: i.code })),
    });
  }
  return result.data;
}

/**
 * Parse a JSONL buffer into records, skipping blank lines. Returns
 * per-line results so partial-file corruption is recoverable.
 */
export function parseJsonl(text: string): Array<{ line: number; ok: true; value: unknown } | { line: number; ok: false; error: string }> {
  const out: Array<{ line: number; ok: true; value: unknown } | { line: number; ok: false; error: string }> = [];
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!.trim();
    if (line === '') continue;
    try {
      out.push({ line: i + 1, ok: true, value: JSON.parse(line) });
    } catch (e) {
      out.push({ line: i + 1, ok: false, error: e instanceof Error ? e.message : String(e) });
    }
  }
  return out;
}

/** Serialize to a JSONL line (single line, no trailing newline). */
export function toJsonLine(value: unknown): string {
  return JSON.stringify(value);
}

/** Safely stringify, returning a fallback on circular structures. */
export function safeStringify(value: unknown, fallback = '"[unserializable]"'): string {
  try {
    return JSON.stringify(value) ?? fallback;
  } catch {
    return fallback;
  }
}
