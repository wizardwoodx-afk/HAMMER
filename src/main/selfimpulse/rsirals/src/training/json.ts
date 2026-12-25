/**
 * Stable JSON serialization for dataset artifacts: key-sorted, no wall-clock,
 * pretty-printed with two-space indent. Byte-identical output for
 * structurally equal values — the property that makes regeneration from the
 * same seed produce byte-identical dataset files (manifest.json included).
 */
import { canonicalize } from '../core/utils/canonical.js';

/** Pretty, key-sorted JSON (canonical key order, fixed indent; undefined
 *  properties are omitted exactly like JSON.stringify). */
export function stableStringify(value: unknown, indent = 2): string {
  return pretty(value, 0, indent);
}

/** JSONL payload: one compact canonical record per line, trailing newline. */
export function stableJsonl(records: readonly unknown[]): string {
  if (records.length === 0) return '';
  return records.map((r) => canonicalize(r)).join('\n') + '\n';
}

function pretty(value: unknown, depth: number, indent: number): string {
  const pad = ' '.repeat(depth * indent);
  if (value === null) return 'null';
  const t = typeof value;
  if (t === 'boolean') return value ? 'true' : 'false';
  if (t === 'number') {
    if (!Number.isFinite(value)) throw new TypeError('non-finite numbers are not serializable');
    return String(value);
  }
  if (t === 'string') return JSON.stringify(value);
  if (t === 'bigint') throw new TypeError('BigInt is not serializable here');
  if (Array.isArray(value)) {
    if (value.length === 0) return '[]';
    const items = value.map((v) => pretty(v, depth + 1, indent)).join(',\n' + ' '.repeat((depth + 1) * indent));
    return `[\n${' '.repeat((depth + 1) * indent)}${items}\n${pad}]`;
  }
  if (t === 'object') {
    const obj = value as Record<string, unknown>;
    // Mirror JSON.stringify: undefined-valued properties are omitted.
    const keys = Object.keys(obj).sort().filter((k) => obj[k] !== undefined);
    if (keys.length === 0) return '{}';
    const entries = keys
      .map((k) => `${JSON.stringify(k)}: ${pretty(obj[k], depth + 1, indent)}`)
      .join(',\n' + ' '.repeat((depth + 1) * indent));
    return `{\n${' '.repeat((depth + 1) * indent)}${entries}\n${pad}}`;
  }
  throw new TypeError(`cannot serialize value of type ${t}`);
}
