/**
 * Migration-safe merge of layered config sources.
 * Merges are shallow-per-section with deep object merge; arrays are replaced
 * (declared semantics). Every merge records a provenance entry so errors can
 * point at the offending layer.
 */
import { deepMerge } from '../utils/deepClone.js';

export type ConfigSourceName = 'defaults' | 'file' | 'env' | 'cli';

export interface LayerProvenance {
  source: ConfigSourceName;
  /** Top-level keys this layer provided. */
  keys: string[];
  /** Optional origin label (file path, env prefix). */
  origin?: string;
}

/** Merge `patch` over `base`, tracking provenance. */
export function mergeLayer(
  base: Record<string, unknown>,
  patch: Record<string, unknown> | undefined,
  provenance: LayerProvenance,
  trail: LayerProvenance[],
): Record<string, unknown> {
  if (!patch || Object.keys(patch).length === 0) {
    trail.push(provenance);
    return base;
  }
  trail.push({ ...provenance, keys: Object.keys(patch) });
  return deepMerge(base, patch);
}

/**
 * Map environment variables (prefix + `__` as section separator) into a
 * nested patch object. Example with prefix RSIRALS_:
 *   RSIRALS_L2__GRPO__LEARNING_RATE=0.001 -> { l2: { grpo: { learningRate: 0.001 } } }
 * Values are kept as strings; JSON literals (numbers, booleans, arrays,
 * objects) are parsed when they look like JSON.
 */
export function envToPatch(env: Record<string, string | undefined>, prefix = 'RSIRALS_'): Record<string, unknown> {
  const patch: Record<string, unknown> = {};
  for (const [key, raw] of Object.entries(env)) {
    if (!key.startsWith(prefix) || raw === undefined) continue;
    const path = key.slice(prefix.length)
      .toLowerCase()
      .split('__')
      .map((seg) => seg.replace(/_+([a-z0-9])/g, (_, c) => c.toUpperCase()))
      .filter((seg) => seg.length > 0);
    if (path.length === 0) continue;
    const value = coerceValue(raw);
    let cursor = patch;
    for (let i = 0; i < path.length - 1; i++) {
      const seg = path[i]!;
      if (typeof cursor[seg] !== 'object' || cursor[seg] === null || Array.isArray(cursor[seg])) {
        cursor[seg] = {};
      }
      cursor = cursor[seg] as Record<string, unknown>;
    }
    cursor[path[path.length - 1]!] = value;
  }
  return patch;
}

/** Parse CLI-style key=value pairs (dot-path keys) into a nested patch. */
export function cliToPatch(pairs: readonly string[]): Record<string, unknown> {
  const patch: Record<string, unknown> = {};
  for (const pair of pairs) {
    const eq = pair.indexOf('=');
    if (eq < 0) continue;
    const path = pair.slice(0, eq).split('.').filter((s) => s.length > 0);
    const raw = pair.slice(eq + 1);
    if (path.length === 0) continue;
    const value = coerceValue(raw);
    let cursor = patch;
    for (let i = 0; i < path.length - 1; i++) {
      const seg = path[i]!;
      if (typeof cursor[seg] !== 'object' || cursor[seg] === null || Array.isArray(cursor[seg])) {
        cursor[seg] = {};
      }
      cursor = cursor[seg] as Record<string, unknown>;
    }
    cursor[path[path.length - 1]!] = value;
  }
  return patch;
}

/** Coerce a raw string into JSON primitives when unambiguous. */
function coerceValue(raw: string): unknown {
  const trimmed = raw.trim();
  if (trimmed === 'true') return true;
  if (trimmed === 'false') return false;
  if (trimmed === 'null') return null;
  if (/^-?\d+$/.test(trimmed) && trimmed.length < 16) return Number(trimmed);
  if (/^-?\d*\.\d+(e-?\d+)?$/i.test(trimmed)) return Number(trimmed);
  if (/^\[.*\]$|^\{.*\}$/.test(trimmed)) {
    try {
      return JSON.parse(trimmed);
    } catch {
      return raw; // keep the string; schema validation will complain precisely
    }
  }
  return raw;
}
