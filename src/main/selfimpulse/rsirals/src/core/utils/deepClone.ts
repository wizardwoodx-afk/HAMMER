/**
 * Deep clone via structuredClone with JSON-safety fallback and a
 * prototype-pollution-safe deep merge used by the config layer.
 */

/** Structured deep clone. Falls back to JSON round-trip for non-cloneable-but-JSON values. */
export function deepClone<T>(value: T): T {
  if (value === null || typeof value !== 'object') return value;
  try {
    return structuredClone(value as unknown as object) as T;
  } catch {
    return JSON.parse(JSON.stringify(value)) as T;
  }
}

/**
 * Keys whose plain assignment walks onto a prototype (`__proto__`) or reaches
 * one through `constructor.prototype`. They are never merged into a target.
 */
const UNSAFE_OBJECT_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);

/** True for keys that must never be used as an assignment target segment. */
export function isUnsafeObjectKey(key: string): boolean {
  return UNSAFE_OBJECT_KEYS.has(key);
}

/**
 * Deep merge `patch` into `base`, returning a new object (base untouched).
 * Arrays are replaced wholesale (not concatenated) — layering semantics for
 * config. `undefined` values in patch are ignored. Prototype-reaching keys
 * (`__proto__`, `constructor`, `prototype`) are dropped so untrusted JSON can
 * never pollute Object.prototype.
 */
export function deepMerge<T extends Record<string, unknown>>(base: T, patch: Record<string, unknown>): T {
  return mergeInto(deepClone(base), patch) as T;
}

function mergeInto(target: Record<string, unknown>, patch: Record<string, unknown>): Record<string, unknown> {
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined || isUnsafeObjectKey(key)) continue;
    const existing = target[key];
    if (isPlainObject(existing) && isPlainObject(value)) {
      target[key] = mergeInto(existing as Record<string, unknown>, value);
    } else if (isPlainObject(value)) {
      target[key] = mergeInto({}, value);
    } else {
      target[key] = value;
    }
  }
  return target;
}

/** True for plain objects (not arrays, not class instances). */
export function isPlainObject(v: unknown): v is Record<string, unknown> {
  if (v === null || typeof v !== 'object') return false;
  const proto = Object.getPrototypeOf(v) as object | null;
  return proto === Object.prototype || proto === null;
}

/** Structural deep equality (JSON semantics; order-insensitive for objects). */
export function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== typeof b || a === null || b === null) return false;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    return a.every((x, i) => deepEqual(x, b[i]));
  }
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (typeof a === 'object' && typeof b === 'object') {
    const ka = Object.keys(a as object).sort();
    const kb = Object.keys(b as object).sort();
    if (!deepEqual(ka, kb)) return false;
    return ka.every((k) => deepEqual((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
  }
  return false;
}
