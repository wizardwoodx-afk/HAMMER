// Recursive structural shape matching — the zod-free half of `schema_valid`.
/**
 * `schema_valid` checks (Spec §3.1) assert the SHAPE of a tool result without
 * dragging zod schemas through plan JSON. Plans carry a JSON-Schema-lite
 * shape spec; this module matches values against it recursively and reports
 * every mismatch with a precise path — "clear mismatch paths" are the whole
 * point, because the replanner feeds them back to the model (self-critique).
 *
 * Supported shape grammar (a shape is either a type-name string or an object):
 *
 * | Form | Meaning |
 * |------|---------|
 * | `"string" \| "number" \| "integer" \| "boolean" \| "object" \| "array" \| "null" \| "any"` | primitive type assertion |
 * | `{ type: "string" \| [...] }` | single type or union of type names |
 * | `{ properties: { k: shape }, required: [k...] }` | object: required keys present, each matching; extra keys ALLOWED (shape checks are open by design — tools add fields) |
 * | `{ items: shape, minItems?, maxItems? }` | array element shape + bounds |
 * | `{ anyOf: [shape...] }` | union of shapes |
 * | `{ enum: [literal...] }` | literal membership (string/number/boolean/null) |
 * | `{ minLength?, maxLength? }` | string length bounds |
 * | `{ minimum?, maximum? }` | numeric bounds |
 *
 * A malformed shape spec is reported as a mismatch at the offending path —
 * fail-closed with a diagnosable message, never a thrown error.
 */

// ---------------------------------------------------------------------------
// Result types
// ---------------------------------------------------------------------------

/** Outcome of one shape match: verdict plus every mismatch with full paths. */
export interface ShapeMatchResult {
  matched: boolean;
  /** One entry per violation, e.g. `$.result.items[2].id: expected number, got string`. */
  mismatches: string[];
}

/** Canonical primitive type names the matcher understands. */
export type PrimitiveTypeName =
  | "string"
  | "number"
  | "integer"
  | "boolean"
  | "object"
  | "array"
  | "null"
  | "any";

const PRIMITIVE_TYPE_NAMES: ReadonlySet<string> = new Set<string>([
  "string",
  "number",
  "integer",
  "boolean",
  "object",
  "array",
  "null",
  "any",
]);

/** Structural view of an object-form shape spec (all keys optional). */
export interface ShapeSpecObject {
  type?: string | string[];
  properties?: Record<string, unknown>;
  required?: string[];
  items?: unknown;
  minItems?: number;
  maxItems?: number;
  anyOf?: unknown[];
  enum?: unknown[];
  minLength?: number;
  maxLength?: number;
  minimum?: number;
  maximum?: number;
}

/** A shape spec: primitive name string or a {@link ShapeSpecObject}. */
export type ShapeSpec = string | ShapeSpecObject;

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

/**
 * Match a JSON value against a shape spec recursively.
 *
 * @param value - the value under test (typically a tool result).
 * @param shape - the shape spec (string type name or object form).
 * @param rootPath - path label for mismatch messages; defaults to `"$"`.
 * @returns `{ matched, mismatches }` — never throws; malformed shapes and
 *   invalid values both surface as mismatch entries.
 *
 * @example
 * ```ts
 * const r = matchesShape(
 *   { invoiceId: "inv-9", lines: [{ sku: "x", qty: 2 }] },
 *   {
 *     properties: {
 *       invoiceId: "string",
 *       lines: { items: { properties: { sku: "string", qty: "integer" } } },
 *     },
 *     required: ["invoiceId", "lines"],
 *   },
 * );
 * // r.matched === true
 * ```
 */
export function matchesShape(value: unknown, shape: unknown, rootPath = "$"): ShapeMatchResult {
  const mismatches: string[] = [];
  matchAt(value, shape, rootPath, mismatches);
  return { matched: mismatches.length === 0, mismatches };
}

// ---------------------------------------------------------------------------
// Recursive matcher
// ---------------------------------------------------------------------------

/** Match one node, appending every violation found beneath it. */
function matchAt(value: unknown, shape: unknown, path: string, out: string[]): void {
  if (typeof shape === "string") {
    matchPrimitive(value, shape, path, out);
    return;
  }
  if (shape === null || shape === undefined) {
    out.push(`${path}: shape spec is ${String(shape)} — expected a type name or spec object`);
    return;
  }
  if (Array.isArray(shape)) {
    out.push(`${path}: shape spec is an array — wrap it as { anyOf: [...] } or { items: ... }`);
    return;
  }
  if (typeof shape !== "object") {
    out.push(`${path}: malformed shape spec (${typeof shape})`);
    return;
  }

  // SAFETY: non-null non-array object narrowed above; the ShapeSpecObject
  // view is a structural interpretation — every field access re-checks its
  // own shape before use (malformed specs become mismatch rows, not throws).
  const spec = shape as ShapeSpecObject;

  // Union of shapes.
  if (spec.anyOf !== undefined) {
    matchAnyOf(value, spec.anyOf, path, out);
    return;
  }

  // Literal membership.
  if (spec.enum !== undefined) {
    matchEnum(value, spec.enum, path, out);
    return;
  }

  // Type assertion (single name or union of names).
  if (spec.type !== undefined) {
    const typeNames = Array.isArray(spec.type) ? spec.type : [spec.type];
    const valid = typeNames.some((name) => typeof name === "string" && primitiveMatches(value, name));
    const invalidSpecNames = typeNames.filter((name) => typeof name !== "string" || !PRIMITIVE_TYPE_NAMES.has(name));
    if (invalidSpecNames.length > 0) {
      out.push(`${path}: unknown type name(s) ${invalidSpecNames.map(String).join(", ")} in shape spec`);
      return;
    }
    if (!valid) {
      out.push(`${path}: expected ${typeNames.join(" | ")}, got ${typeNameOf(value)}`);
      return;
    }
  }

  // Per-kind structural rules.
  if (value !== null && Array.isArray(value)) {
    matchArray(value, spec, path, out);
    return;
  }
  if (value !== null && typeof value === "object") {
    matchObject(value as Record<string, unknown>, spec, path, out);
    return;
  }
  // Scalars: bounds only apply to strings and numbers.
  matchScalarBounds(value, spec, path, out);
}

/** Match against a single primitive type name. */
function matchPrimitive(value: unknown, name: string, path: string, out: string[]): void {
  if (!PRIMITIVE_TYPE_NAMES.has(name)) {
    out.push(`${path}: unknown type name "${name}" in shape spec`);
    return;
  }
  if (!primitiveMatches(value, name)) {
    out.push(`${path}: expected ${name}, got ${typeNameOf(value)}`);
  }
}

/** True when `value` satisfies the named primitive type. */
function primitiveMatches(value: unknown, name: string): boolean {
  switch (name) {
    case "any":
      return true;
    case "string":
      return typeof value === "string";
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    case "integer":
      return typeof value === "number" && Number.isInteger(value);
    case "boolean":
      return typeof value === "boolean";
    case "null":
      return value === null;
    case "array":
      return Array.isArray(value);
    case "object":
      return value !== null && typeof value === "object" && !Array.isArray(value);
    default:
      return false;
  }
}

/** Match array element shape and item bounds. */
function matchArray(value: unknown[], spec: ShapeSpecObject, path: string, out: string[]): void {
  if (spec.items !== undefined) {
    for (let i = 0; i < value.length; i++) {
      const item = value[i];
      if (item === undefined && i in value) {
        // Sparse arrays from JSON.parse cannot happen; defensive no-op.
        continue;
      }
      matchAt(item, spec.items, `${path}[${i}]`, out);
    }
  }
  if (spec.minItems !== undefined && value.length < spec.minItems) {
    out.push(`${path}: expected at least ${spec.minItems} items, got ${value.length}`);
  }
  if (spec.maxItems !== undefined && value.length > spec.maxItems) {
    out.push(`${path}: expected at most ${spec.maxItems} items, got ${value.length}`);
  }
}

/** Match object properties, required keys, and per-key shapes. */
function matchObject(value: Record<string, unknown>, spec: ShapeSpecObject, path: string, out: string[]): void {
  const properties = spec.properties;
  if (properties !== undefined) {
    if (properties === null || typeof properties !== "object" || Array.isArray(properties)) {
      out.push(`${path}: malformed "properties" in shape spec (expected an object)`);
      return;
    }
    // Required keys first — absence beats type mismatch in the report order.
    for (const key of spec.required ?? []) {
      if (typeof key !== "string") {
        out.push(`${path}: malformed "required" entry ${String(key)} (expected string key)`);
        continue;
      }
      if (!(key in value)) {
        out.push(`${path}.${key}: required key missing`);
      }
    }
    for (const [key, childShape] of Object.entries(properties)) {
      if (!(key in value)) continue; // absence already reported via required
      matchAt(value[key], childShape, `${path}.${key}`, out);
    }
  } else if (spec.required !== undefined && spec.required.length > 0) {
    // required without properties: presence-only assertions.
    for (const key of spec.required) {
      if (typeof key === "string" && !(key in value)) {
        out.push(`${path}.${key}: required key missing`);
      }
    }
  }
}

/** Apply string-length and numeric bounds to scalar values. */
function matchScalarBounds(value: unknown, spec: ShapeSpecObject, path: string, out: string[]): void {
  if (typeof value === "string") {
    if (spec.minLength !== undefined && value.length < spec.minLength) {
      out.push(`${path}: string shorter than minLength ${spec.minLength} (got ${value.length})`);
    }
    if (spec.maxLength !== undefined && value.length > spec.maxLength) {
      out.push(`${path}: string longer than maxLength ${spec.maxLength} (got ${value.length})`);
    }
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    if (spec.minimum !== undefined && value < spec.minimum) {
      out.push(`${path}: value ${value} below minimum ${spec.minimum}`);
    }
    if (spec.maximum !== undefined && value > spec.maximum) {
      out.push(`${path}: value ${value} above maximum ${spec.maximum}`);
    }
  }
}

/** Union match: every alternative must itself be well-formed; pass on first hit. */
function matchAnyOf(value: unknown, alternatives: unknown[], path: string, out: string[]): void {
  if (!Array.isArray(alternatives) || alternatives.length === 0) {
    out.push(`${path}: malformed "anyOf" in shape spec (expected a non-empty array)`);
    return;
  }
  for (const alt of alternatives) {
    const probe: string[] = [];
    matchAt(value, alt, path, probe);
    if (probe.length === 0) return; // first alternative that matches wins
  }
  out.push(`${path}: matched none of ${alternatives.length} anyOf alternatives (${typeNameOf(value)})`);
}

/** Literal membership match. */
function matchEnum(value: unknown, literals: unknown[], path: string, out: string[]): void {
  if (!Array.isArray(literals)) {
    out.push(`${path}: malformed "enum" in shape spec (expected an array)`);
    return;
  }
  const allPrimitive = literals.every(
    (literal) =>
      literal === null ||
      typeof literal === "string" ||
      typeof literal === "number" ||
      typeof literal === "boolean",
  );
  if (!allPrimitive) {
    out.push(`${path}: malformed "enum" in shape spec (non-literal entries)`);
    return;
  }
  if (!literals.some((literal) => literal === value)) {
    out.push(`${path}: value ${safePreview(value)} not in enum [${literals.map(safePreview).join(", ")}]`);
  }
}

// ---------------------------------------------------------------------------
// Rendering helpers
// ---------------------------------------------------------------------------

/** JSON-ish type name of a value for mismatch messages. */
function typeNameOf(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  return typeof value;
}

/** Short, single-line preview of a literal for mismatch messages. */
function safePreview(value: unknown): string {
  if (typeof value === "string") return JSON.stringify(value.slice(0, 40));
  if (value === null || typeof value === "number" || typeof value === "boolean") return String(value);
  return typeNameOf(value);
}

/**
 * Render a shape spec back to a compact human-readable string for check
 * detail messages ("expected shape {a: string, b: {items: integer}}").
 *
 * @param shape - the spec to render.
 * @param depth - recursion guard (max 4).
 * @returns compact description.
 */
export function describeShape(shape: unknown, depth = 0): string {
  if (typeof shape === "string") return shape;
  if (shape === null || typeof shape !== "object" || Array.isArray(shape)) return String(shape);
  if (depth > 4) return "…";
  const spec = shape as ShapeSpecObject;
  const parts: string[] = [];
  if (spec.type !== undefined) parts.push(`type: ${Array.isArray(spec.type) ? spec.type.join("|") : spec.type}`);
  if (spec.required !== undefined) parts.push(`required: [${spec.required.join(", ")}]`);
  if (spec.items !== undefined) parts.push(`items: ${describeShape(spec.items, depth + 1)}`);
  if (spec.properties !== undefined) {
    const rendered = Object.entries(spec.properties)
      .map(([k, v]) => `${k}: ${describeShape(v, depth + 1)}`)
      .join(", ");
    parts.push(`{ ${rendered} }`);
  }
  if (spec.anyOf !== undefined) parts.push(`anyOf(${spec.anyOf.map((a) => describeShape(a, depth + 1)).join(" | ")})`);
  if (spec.enum !== undefined) parts.push(`enum[${spec.enum.map(safePreview).join(", ")}]`);
  return parts.join(" ") || "(empty spec)";
}

/** One flattened assertion row: a JSON path and the type(s) expected there. */
export interface ShapePathAssertion {
  /** Path like `$.result.lines[*].sku`. */
  path: string;
  /** Expected type name(s), or `"literal"` for enum entries. */
  expects: string;
}

/**
 * Flatten a shape spec into its asserted paths — the check detail renderer
 * lists them so a failed `schema_valid` shows exactly what the shape wanted:
 * `$.result.id: string; $.result.lines[*].qty: integer`.
 *
 * Pure; malformed spec fragments contribute an `(invalid spec)` row instead
 * of throwing. Recursion is capped (depth 8) — deeper specs are summarized.
 *
 * @param shape - the spec to flatten.
 * @param rootPath - path prefix (defaults to `$`).
 * @returns assertion rows in deterministic walk order.
 */
export function flattenShapePaths(shape: unknown, rootPath = "$"): ShapePathAssertion[] {
  const out: ShapePathAssertion[] = [];
  flattenAt(shape, rootPath, out, 0);
  return out;
}

/** Recursive worker for {@link flattenShapePaths}. */
function flattenAt(shape: unknown, path: string, out: ShapePathAssertion[], depth: number): void {
  if (depth > 8) {
    out.push({ path, expects: "(spec too deep)" });
    return;
  }
  if (typeof shape === "string") {
    out.push({ path, expects: shape });
    return;
  }
  if (shape === null || typeof shape !== "object" || Array.isArray(shape)) {
    out.push({ path, expects: "(invalid spec)" });
    return;
  }
  const spec = shape as ShapeSpecObject;
  if (spec.anyOf !== undefined && Array.isArray(spec.anyOf)) {
    out.push({ path, expects: `anyOf(${spec.anyOf.length})` });
    return;
  }
  if (spec.enum !== undefined) {
    out.push({ path, expects: "literal(enum)" });
    return;
  }
  if (spec.type !== undefined) {
    out.push({ path, expects: Array.isArray(spec.type) ? spec.type.join("|") : spec.type });
  }
  if (spec.items !== undefined) {
    flattenAt(spec.items, `${path}[*]`, out, depth + 1);
  }
  if (spec.properties !== undefined && spec.properties !== null && typeof spec.properties === "object" && !Array.isArray(spec.properties)) {
    for (const [key, child] of Object.entries(spec.properties)) {
      flattenAt(child, `${path}.${key}`, out, depth + 1);
    }
  }
  if (spec.required !== undefined && Array.isArray(spec.required) && spec.properties === undefined) {
    for (const key of spec.required) {
      if (typeof key === "string") out.push({ path: `${path}.${key}`, expects: "present" });
    }
  }
}
