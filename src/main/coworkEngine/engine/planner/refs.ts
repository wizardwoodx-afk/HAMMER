// planner/refs.ts — $ref scanning, parsing and stripping utilities.

/**
 * `$ref` placeholder utilities for the planner (Spec §6.5 — the ReWOO trick).
 *
 * Plans contain unknowns ("the invoice id that step 3 will fetch"). The
 * planner writes them as `$`-refs like `$s3.result.invoiceId`; the executor
 * binds them from dependency results at dispatch time. This file gives the
 * planner and validator the three primitives they need:
 *
 * 1. {@link collectRefs} — deep-scan a value for every ref token with its
 *    dotted path (for issue reporting and dependency analysis).
 * 2. {@link refStep} — which step a ref points at.
 * 3. {@link stripRefs} — deep copy with refs replaced by a sentinel, so the
 *    result can be run through a tool's zod schema without the refs
 *    masquerading as invalid strings.
 *
 * Only whole-value refs are binding targets: the executor (per Spec §6.5)
 * replaces a value when `typeof v === "string" && v.startsWith("$")`. Refs
 * *embedded* inside longer strings ("run $s1.result.cmd now") would survive
 * that replacement unbound, so {@link collectRefs} reports them separately
 * as `embedded` findings and the validator flags them as warnings.
 */

import { isRefToken, parseRefToken } from "../shared/ids";

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/**
 * Sentinel substituted for ref tokens by {@link stripRefs}. Chosen to pass
 * common `z.string().min(n)` constraints (9 chars) while being unmistakable
 * in error messages. Never appears in real tool args.
 */
export const REF_SENTINEL = "__$ref__";

/** Matches an embedded `$step.path…` token inside a longer string. */
const EMBEDDED_REF_PATTERN = /\$[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z0-9_$]+)+/g;

/** Upper bound on scan depth — defends against pathological nesting. */
const MAX_SCAN_DEPTH = 64;

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** Classification of a scanned ref finding. */
export type RefKind = "exact" | "embedded";

/** One `$ref` found while scanning an args tree. */
export interface CollectedRef {
  /** The literal token, e.g. `$s3.result.invoiceId`. */
  ref: string;
  /**
   * Dotted path from the scan root to the token, zod-issue style:
   * `items[2].config.path`. Empty when the root itself was a ref.
   */
  path: string;
  /** The step id the ref points at (`s3` above), when parseable. */
  stepId: string | null;
  /** The field path inside the step result (`result.invoiceId` above). */
  fieldPath: string | null;
  /** `exact` = the whole value is the token; `embedded` = token inside text. */
  kind: RefKind;
}

// ---------------------------------------------------------------------------
// Scanning
// ---------------------------------------------------------------------------

/**
 * Deep-scan a JSON-ish value for `$ref` tokens.
 *
 * Deterministic: findings are depth-first in key order, then sorted by path
 * so two scans of the same value always produce the same array.
 *
 * @param value - the args tree (or any JSON value) to scan.
 * @returns every ref token found, with paths and parsed targets. Exact refs
 *   and embedded refs are both reported (see module doc).
 * @example
 * ```ts
 * collectRefs({ id: "$s1.result.orderId", note: "see $s2.result.url" });
 * // [
 * //   { ref: "$s1.result.orderId", path: "id", stepId: "s1", fieldPath: "result.orderId", kind: "exact" },
 * //   { ref: "$s2.result.url",     path: "note", stepId: "s2", fieldPath: "result.url", kind: "embedded" },
 * // ]
 * ```
 */
export function collectRefs(value: unknown): CollectedRef[] {
  const found: CollectedRef[] = [];
  scan(value, "", found, 0);
  // WHY: sort by path so output order does not depend on key insertion order
  // of the input object — determinism for prompts, events and tests.
  found.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return found;
}

/** Recursive walker for {@link collectRefs}. */
function scan(value: unknown, path: string, found: CollectedRef[], depth: number): void {
  if (depth > MAX_SCAN_DEPTH) return;
  if (typeof value === "string") {
    if (isRefToken(value)) {
      const parsed = parseRefToken(value);
      found.push({
        ref: value,
        path,
        stepId: parsed?.step ?? null,
        fieldPath: parsed?.path ?? null,
        kind: "exact",
      });
      return;
    }
    // Embedded refs: a token inside a longer string. The executor binds
    // whole values only, so these would remain unbound at dispatch —
    // surfaced as warnings by the validator instead of failing silently.
    EMBEDDED_REF_PATTERN.lastIndex = 0;
    let match: RegExpExecArray | null = EMBEDDED_REF_PATTERN.exec(value);
    while (match !== null) {
      const token = match[0];
      if (isRefToken(token)) {
        const parsed = parseRefToken(token);
        found.push({
          ref: token,
          path,
          stepId: parsed?.step ?? null,
          fieldPath: parsed?.path ?? null,
          kind: "embedded",
        });
      }
      match = EMBEDDED_REF_PATTERN.exec(value);
    }
    return;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      scan(value[i], `${path}[${i}]`, found, depth + 1);
    }
    return;
  }
  if (value !== null && typeof value === "object" && !(value instanceof Date)) {
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      scan(child, path === "" ? key : `${path}.${key}`, found, depth + 1);
    }
  }
}

// ---------------------------------------------------------------------------
// Parsing helpers
// ---------------------------------------------------------------------------

/**
 * Extract the target step id of a well-formed ref token.
 *
 * @param ref - candidate token, e.g. `$s3.result.invoiceId`.
 * @returns the step id (`s3`) or `null` when the token is not a well-formed
 *   `$step.path` reference.
 */
export function refStep(ref: string): string | null {
  return parseRefToken(ref)?.step ?? null;
}

/**
 * Extract the field path of a well-formed ref token.
 *
 * @param ref - candidate token, e.g. `$s3.result.invoiceId`.
 * @returns the field path (`result.invoiceId`) or `null` when malformed.
 */
export function refFieldPath(ref: string): string | null {
  return parseRefToken(ref)?.path ?? null;
}

/**
 * True when the value is exactly one well-formed ref token (a binding
 * target for the executor), as opposed to free text that merely contains one.
 */
export function isExactRef(value: unknown): value is string {
  return typeof value === "string" && isRefToken(value);
}

// ---------------------------------------------------------------------------
// Stripping
// ---------------------------------------------------------------------------

/**
 * Deep copy of `value` with every whole-value ref replaced by
 * {@link REF_SENTINEL}. Used to prepare args for a tool's zod schema:
 * the sentinel keeps container shapes intact while marking the slots that
 * will be bound at dispatch time (Spec §6.4 check 3 — "args pass the tool's
 * Zod schema with $refs allowed").
 *
 * Embedded refs inside longer strings are left untouched — the surrounding
 * string is a legitimate literal as far as the tool schema is concerned.
 *
 * @param value - tree to copy; never mutated.
 * @returns the ref-stripped copy. `undefined` leaves are preserved as
 *   `undefined` on objects (matching spread semantics) so callers can diff.
 * @example
 * ```ts
 * stripRefs({ path: "out.json", id: "$s1.result.id" });
 * // { path: "out.json", id: "__$ref__" }
 * ```
 */
export function stripRefs(value: unknown): unknown {
  return strip(value, 0);
}

/** Recursive copier for {@link stripRefs}. */
function strip(value: unknown, depth: number): unknown {
  if (depth > MAX_SCAN_DEPTH) return value;
  if (typeof value === "string") {
    return isRefToken(value) ? REF_SENTINEL : value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => strip(item, depth + 1));
  }
  if (value !== null && typeof value === "object" && !(value instanceof Date)) {
    const out: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      out[key] = strip(child, depth + 1);
    }
    return out;
  }
  return value;
}

/**
 * Deep copy of `value` with ref-valued OBJECT KEYS removed entirely.
 *
 * The secondary probe used by {@link ./validate.validateArgsWithRefs}: when
 * a stripped parse fails, re-parsing without the ref keys tells us whether
 * the failure is caused by the refs (e.g. a discriminated union keyed on a
 * ref-valued field) or by genuinely bad surrounding data. Refs inside arrays
 * are NOT removed (splicing would shift indices and falsify the comparison).
 *
 * @param value - tree to copy; never mutated.
 * @returns the copy with object keys whose value is an exact ref removed.
 */
export function removeRefKeys(value: unknown): unknown {
  return removeKeys(value, 0);
}

/** Recursive copier for {@link removeRefKeys}. */
function removeKeys(value: unknown, depth: number): unknown {
  if (depth > MAX_SCAN_DEPTH) return value;
  if (Array.isArray(value)) {
    return value.map((item) => removeKeys(item, depth + 1));
  }
  if (value !== null && typeof value === "object" && !(value instanceof Date)) {
    const out: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      if (typeof child === "string" && isRefToken(child)) continue; // drop key
      out[key] = removeKeys(child, depth + 1);
    }
    return out;
  }
  return value;
}

/**
 * Re-map ref tokens through an id map (used by plan normalization when the
 * model's provisional step ids are renumbered to canonical `sN` ids).
 *
 * Only whole-value refs are rewritten; embedded refs keep their text (they
 * are reported as warnings elsewhere). Strings that are not refs pass
 * through unchanged. Object shape and key order are preserved.
 *
 * @param value - tree to copy; never mutated.
 * @param idMap - old step id → canonical step id. Ids absent from the map
 *   (including already-canonical ones) are left untouched.
 * @returns the copied tree with `ref` step ids remapped.
 * @example
 * ```ts
 * remapRefs({ id: "$fetch.result.x" }, new Map([["fetch", "s1"]]));
 * // { id: "$s1.result.x" }
 * ```
 */
export function remapRefs(value: unknown, idMap: ReadonlyMap<string, string>): unknown {
  const remap = (v: unknown, depth: number): unknown => {
    if (depth > MAX_SCAN_DEPTH) return v;
    if (typeof v === "string") {
      if (!isRefToken(v)) return v;
      const parsed = parseRefToken(v);
      if (!parsed) return v;
      const mapped = idMap.get(parsed.step);
      // WHY: undefined means "already canonical / unknown" — either way the
      // validator's ref-target check is the authority, not this mapper.
      if (mapped === undefined || mapped === parsed.step) return v;
      return `$${mapped}.${parsed.path}`;
    }
    if (Array.isArray(v)) return v.map((item) => remap(item, depth + 1));
    if (v !== null && typeof v === "object" && !(v instanceof Date)) {
      const out: Record<string, unknown> = {};
      for (const [key, child] of Object.entries(v as Record<string, unknown>)) {
        out[key] = remap(child, depth + 1);
      }
      return out;
    }
    return v;
  };
  return remap(value, 0);
}
