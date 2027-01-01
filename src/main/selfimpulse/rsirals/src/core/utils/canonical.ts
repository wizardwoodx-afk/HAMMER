/**
 * Stable JSON canonicalization (RFC 8785 jcs-lite).
 * Produces byte-stable representations for hashing skill payloads,
 * audit events and patches so that semantically equal objects hash equal.
 */

/**
 * Canonicalize a JSON-compatible value: object keys sorted lexicographically,
 * numbers normalized, no whitespace. Rejects non-JSON values (undefined,
 * functions, BigInt) with a TypeError rather than silently dropping them.
 */
export function canonicalize(value: unknown): string {
  return writeValue(value);
}

function writeValue(v: unknown): string {
  if (v === null) return 'null';
  const t = typeof v;
  if (t === 'boolean') return v ? 'true' : 'false';
  if (t === 'number') return writeNumber(v as number);
  if (t === 'string') return JSON.stringify(v as string);
  if (t === 'bigint') throw new TypeError('BigInt is not JSON-canonicalizable');
  if (t === 'undefined' || t === 'function') throw new TypeError(`cannot canonicalize ${t}`);
  if (Array.isArray(v)) return '[' + v.map(writeValue).join(',') + ']';
  if (t === 'object') {
    const obj = v as Record<string, unknown>;
    const keys = Object.keys(obj).sort();
    return '{' + keys.map((k) => `${JSON.stringify(k)}:${writeValue(obj[k])}`).join(',') + '}';
  }
  throw new TypeError(`cannot canonicalize value of type ${t}`);
}

/** ES6 number-to-string is already the shortest round-trip form; normalize specials. */
function writeNumber(n: number): string {
  if (Number.isNaN(n) || !Number.isFinite(n)) throw new TypeError('non-finite numbers are not canonicalizable');
  if (n === 0) return '0';
  return String(n);
}

/** Convenience: hash of the canonical form via the supplied hash function. */
export function canonicalHash(value: unknown, hashFn: (s: string) => string): string {
  return hashFn(canonicalize(value));
}
