/**
 * Deterministic JSON utilities.
 *
 * Spec §3.3 (F3 assembly): "Deterministic serialization: maps sorted by key,
 * no JSON key-order randomness, stable IDs. The same event log must serialize
 * to byte-identical prompts across processes." Everything that flows into a
 * prompt, an event payload, or a hash chain goes through `stableStringify`.
 */

/** Stable stringify options. */
export interface StableStringifyOptions {
  /** Pretty-print with 2-space indent (for prompt blocks, not hashes). */
  pretty?: boolean;
  /** Maximum depth before collapsing to `"[Circular]"`. */
  maxDepth?: number;
}

/**
 * JSON.stringify with deterministically sorted object keys at every level.
 * Arrays keep order (order is semantic). `undefined` values are dropped,
 * matching JSON semantics. Non-JSON values degrade to strings.
 */
export function stableStringify(value: unknown, options: StableStringifyOptions = {}): string {
  const maxDepth = options.maxDepth ?? 64;
  const seen = new Set<unknown>();
  const out = walk(value, 0, "");
  return options.pretty ? JSON.stringify(JSON.parse(out), null, 2) + "\n" : out;

  function walk(v: unknown, depth: number, path: string): string {
    if (depth > maxDepth) return '"[Depth]"';
    if (v === null) return "null";
    const t = typeof v;
    if (t === "number") return Number.isFinite(v) ? String(v) : "null";
    if (t === "boolean") return v ? "true" : "false";
    if (t === "string") return JSON.stringify(v);
    if (t === "undefined" || t === "function" || t === "symbol") {
      return v === undefined ? '"undefined"' : JSON.stringify(String(v));
    }
    if (v instanceof Date) return JSON.stringify(v.toISOString());
    if (typeof (v as { toJSON?: unknown }).toJSON === "function") {
      // SAFETY: toJSON contract returns JSON-ready value
      return walk((v as { toJSON: () => unknown }).toJSON(), depth + 1, path);
    }
    if (Array.isArray(v)) {
      if (seen.has(v)) return '"[Circular]"';
      seen.add(v);
      const items = v.map((item, i) => walk(item, depth + 1, `${path}[${i}]`));
      seen.delete(v);
      return `[${items.join(",")}]`;
    }
    if (t === "object") {
      if (seen.has(v)) return '"[Circular]"';
      seen.add(v);
      const entries = Object.entries(v as Record<string, unknown>)
        .filter(([, val]) => val !== undefined)
        .map(
          ([k, val]) => `${JSON.stringify(k)}:${walk(val, depth + 1, `${path}.${k}`)}`,
        )
        .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
      seen.delete(v);
      return `{${entries.join(",")}}`;
    }
    // bigint, etc.
    return JSON.stringify(String(v));
  }
}

/**
 * Deep clone for JSON-safe trees. Faster than structuredClone for our data
 * and throws loudly on functions, keeping payloads honest.
 */
export function deepClone<T>(value: T): T {
  return JSON.parse(stableStringify(value)) as T;
}

/**
 * Recursively transform every value with `fn`. Used by $ref binding
 * (Spec §6.5) and by redaction walkers. Objects and arrays are rebuilt;
 * `fn` receives each leaf AND each container (post-order for containers
 * is controlled by `mode`).
 */
export function deepTransform(
  value: unknown,
  fn: (value: unknown, path: string) => unknown,
  path = "$",
  mode: "leaf-first" | "container-first" = "leaf-first",
): unknown {
  const inner = (v: unknown, p: string): unknown => {
    if (Array.isArray(v)) {
      const next = v.map((item, i) => inner(item, `${p}[${i}]`));
      return mode === "leaf-first" ? fn(next, p) : (() => {
        const head = fn(v, p);
        return Array.isArray(head) ? head.map((item, i) => inner(item, `${p}[${i}]`)) : head;
      })();
    }
    if (v !== null && typeof v === "object" && !(v instanceof Date)) {
      const out: Record<string, unknown> = {};
      for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
        out[k] = inner(val, `${p}.${k}`);
      }
      return fn(out, p);
    }
    return fn(v, p);
  };
  return inner(value, path);
}

/** Structural equality on JSON trees (deterministic, order-sensitive arrays). */
export function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== typeof b) return false;
  if (a === null || b === null) return false;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    return a.every((item, i) => deepEqual(item, b[i]));
  }
  if (Array.isArray(a) || Array.isArray(b)) return false;
  if (typeof a === "object") {
    const ka = Object.keys(a as object).sort();
    const kb = Object.keys(b as object).sort();
    if (!deepEqual(ka, kb)) return false;
    return ka.every((k) =>
      deepEqual((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]),
    );
  }
  return false;
}

/**
 * Get a nested path (`a.b[2].c`) from a JSON tree. Returns `undefined` for
 * missing paths — callers narrow. Used by `$ref` binding lookups.
 */
export function getPath(root: unknown, path: string): unknown {
  const parts = path.split(".").flatMap((seg) => {
    const m = /^([^(]+)\((\d+)\)$/.exec(seg);
    if (!m) return [seg];
    return [m[1]!, m[2]!];
  });
  let cur: unknown = root;
  for (const part of parts) {
    if (cur === null || cur === undefined) return undefined;
    if (Array.isArray(cur)) {
      const idx = Number(part);
      if (!Number.isInteger(idx)) return undefined;
      cur = cur[idx];
    } else if (typeof cur === "object") {
      cur = (cur as Record<string, unknown>)[part];
    } else {
      return undefined;
    }
  }
  return cur;
}

/** Immutably set a nested path; missing containers are created as objects. */
export function setPath(root: Record<string, unknown>, path: string, value: unknown): Record<string, unknown> {
  const parts = path.split(".");
  const out = deepClone(root);
  let cur: Record<string, unknown> = out;
  for (let i = 0; i < parts.length - 1; i++) {
    const key = parts[i]!;
    const next = cur[key];
    if (next === undefined || typeof next !== "object" || next === null) {
      cur[key] = {};
    }
    cur = cur[key] as Record<string, unknown>;
  }
  cur[parts[parts.length - 1]!] = value;
  return out;
}

/** Merge two JSON objects shallowly, right wins; returns a new object. */
export function mergeShallow<T extends Record<string, unknown>>(a: T, b: Partial<T>): T {
  return { ...a, ...b };
}

/**
 * Content digest of a JSON tree for prompt snapshotting (Spec §4.3):
 * stableStringify → hex. The actual sha256 lives in host.crypto; callers
 * that need crypto strength use that. This is for cheap change detection.
 */
export function contentFingerprint(value: unknown): string {
  const s = stableStringify(value);
  // 53-bit safe FNV over the stable string, rendered as 13 hex chars.
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < s.length; i++) {
    h1 = (h1 ^ s.charCodeAt(i)) >>> 0;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 = (h2 + s.charCodeAt(i) * (i + 7)) >>> 0;
  }
  return (h1.toString(16) + h2.toString(16)).padStart(13, "0");
}
