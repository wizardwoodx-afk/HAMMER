/**
 * Object path utilities: nested get/set/flatten/unflatten and pick/omit.
 * Used by the config layer, telemetry labels and patch targeting.
 */
import { isUnsafeObjectKey } from './deepClone.js';

/** Guard: prototype-reaching path segments are never traversed for writes. */
function assertSafeSegment(seg: string, path: string): void {
  if (isUnsafeObjectKey(seg)) {
    throw new TypeError(`unsafe object path segment '${seg}' in '${path}'`);
  }
}

/** Read a nested value by dotted path; undefined when absent. */
export function getPath(obj: unknown, path: string): unknown {
  let cursor: unknown = obj;
  for (const seg of path.split('.')) {
    if (cursor === null || typeof cursor !== 'object') return undefined;
    cursor = (cursor as Record<string, unknown>)[seg];
  }
  return cursor;
}

/** Set a nested value by dotted path, creating intermediate objects. */
export function setPath(obj: Record<string, unknown>, path: string, value: unknown): void {
  const segs = path.split('.');
  let cursor = obj;
  for (let i = 0; i < segs.length - 1; i++) {
    const seg = segs[i]!;
    assertSafeSegment(seg, path);
    if (typeof cursor[seg] !== 'object' || cursor[seg] === null || Array.isArray(cursor[seg])) {
      cursor[seg] = {};
    }
    cursor = cursor[seg] as Record<string, unknown>;
  }
  const last = segs[segs.length - 1]!;
  assertSafeSegment(last, path);
  cursor[last] = value;
}

/** Delete a nested key by dotted path; returns true when removed. */
export function deletePath(obj: Record<string, unknown>, path: string): boolean {
  const segs = path.split('.');
  let cursor: Record<string, unknown> | undefined = obj;
  for (let i = 0; i < segs.length - 1; i++) {
    assertSafeSegment(segs[i]!, path);
    const next = cursor![segs[i]!];
    if (next === null || typeof next !== 'object' || Array.isArray(next)) return false;
    cursor = next as Record<string, unknown>;
  }
  const last = segs[segs.length - 1]!;
  assertSafeSegment(last, path);
  if (cursor === undefined || !(last in cursor)) return false;
  delete cursor[last];
  return true;
}

/** Flatten a nested object into dotted keys (arrays indexed numerically). */
export function flatten(obj: Record<string, unknown>, prefix = ''): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v !== null && typeof v === 'object' && !Array.isArray(v)) {
      Object.assign(out, flatten(v as Record<string, unknown>, key));
    } else if (Array.isArray(v)) {
      v.forEach((item, i) => {
        const ik = `${key}.${i}`;
        if (item !== null && typeof item === 'object' && !Array.isArray(item)) {
          Object.assign(out, flatten(item as Record<string, unknown>, ik));
        } else {
          out[ik] = item;
        }
      });
    } else {
      out[key] = v;
    }
  }
  return out;
}

/** Inverse of `flatten`: expand dotted keys into nested objects. */
export function unflatten(flat: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(flat)) {
    setPath(out, k, v);
  }
  return out;
}

/** Shallow pick of keys (missing keys skipped). */
export function pick<T extends Record<string, unknown>>(obj: T, keys: readonly string[]): Partial<T> {
  const out: Record<string, unknown> = {};
  for (const k of keys) if (k in obj) out[k] = obj[k];
  return out as Partial<T>;
}

/** Shallow omit of keys. */
export function omit<T extends Record<string, unknown>>(obj: T, keys: readonly string[]): Omit<T, string> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) if (!keys.includes(k)) out[k] = v;
  return out as Omit<T, string>;
}

/** Invert a string->string map. */
export function invert(map: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(map).map(([k, v]) => [v, k]));
}

/** Group array items by a key function. */
export function groupBy<T, K extends string>(items: readonly T[], keyFn: (item: T) => K): Record<K, T[]> {
  const out = {} as Record<K, T[]>;
  for (const item of items) {
    const k = keyFn(item);
    /* An own-property test, not `out[k] ??= []`: for k = '__proto__' the read
     * returns Object.prototype, and pushing onto it pollutes every object in
     * the process. defineProperty keeps the key as ordinary data. */
    if (Object.prototype.hasOwnProperty.call(out, k)) {
      (out[k] as T[]).push(item);
    } else {
      Object.defineProperty(out, k, { value: [item], enumerable: true, writable: true, configurable: true });
    }
  }
  return out;
}
