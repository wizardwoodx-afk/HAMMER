/**
 * Zod → JSON-shape extraction for the tool digest (Spec §3.2).
 *
 * `ToolDigestEntry.argShape` must be a compact, JSON-serializable, cache-
 * stable description of what the MODEL has to produce. Zod is the single
 * source of truth (the tool contract), so the shape is derived from the
 * zod schema by structural introspection — never hand-written, so it can
 * never drift from runtime validation.
 *
 * Zod 4 notes baked into the walker:
 * - `.optional()` / `.nullable()` / `.default()` are WRAPPER types around
 *   the inner schema (`unwrap()` / `removeDefault()`);
 * - string bounds live in `def.checks` as `min_length`/`max_length` with
 *   `minimum`/`maximum` on the check def; numeric bounds appear as
 *   `greater_than`/`less_than`;
 * - enums expose `.options`; literals expose `def.values`;
 * - unknown constructs degrade to `{ type: "any" }` rather than throwing —
 *   a weird schema must never break the digest (Spec §3.3: the digest is
 *   part of the cache-stable prompt prefix).
 */

import { z } from "zod";
import type { ZodType } from "zod";
// SAFETY: zod 4 keeps its runtime base class in the /v4/core subpath; the
// main entry only re-exports the typed layer. Type-only import.
import type { $ZodType } from "zod/v4/core";

// ---------------------------------------------------------------------------
// Shape types
// ---------------------------------------------------------------------------

/** The JSON-shape descriptor of one argument field. */
export interface ArgFieldShape {
  /** `string | number | boolean | array | object | record | any`. */
  type: string;
  /** Present on top-level properties: must the model provide it? */
  required?: boolean;
  /** Closed set of allowed values (enums and literal unions). */
  enum?: (string | number)[];
  /** The `.describe()` text — model-facing documentation. */
  describe?: string;
  /** Value applied when the field is omitted (zod `.default()`). */
  default?: unknown;
  /** Element shape for arrays. */
  items?: ArgFieldShape;
  /** Nested properties for object arguments (rare; depth-capped). */
  properties?: Record<string, ArgFieldShape>;
  /** Value shape for record arguments. */
  values?: ArgFieldShape;
  /** Numeric/string bounds when the schema declares them. */
  min?: number;
  max?: number;
  /** Marks `null` as an accepted value. */
  nullable?: boolean;
  /** Marks integer-only numbers. */
  integer?: boolean;
}

/** Full argument shape: an object with named properties. */
export interface ArgShape {
  type: "object";
  properties: Record<string, ArgFieldShape>;
  /** Property names the model must supply. */
  required: string[];
}

/** Maximum nesting depth the walker will descend (defensive vs. schema bombs). */
const MAX_DEPTH = 6;

/**
 * Zod 4's unwrap-style accessors (`.unwrap()`, `.removeDefault()`, `.in`,
 * `.element`, `def.valueType`) are typed as the base `$ZodType` interface
 * even though every concrete runtime value is a `ZodType` subclass.
 * SAFETY: documented introspection boundary — all values produced by zod
 * constructors and wrappers are ZodType instances at runtime.
 */
function asZodType(schema: $ZodType): ZodType {
  return schema as ZodType;
}

// ---------------------------------------------------------------------------
// Walker
// ---------------------------------------------------------------------------

/**
 * Convert a zod (object) schema into the digest's `argShape`.
 *
 * @param schema - The tool's zod schema; must be a `ZodObject` at the top
 *   level (tool args always are). Non-object schemas degrade to an empty
 *   property set with a synthetic `args` field — never throw.
 */
export function zodToArgShape(schema: ZodType): ArgShape {
  const unwrapped = unwrapPipe(schema);
  if (unwrapped instanceof z.ZodObject) {
    const properties: Record<string, ArgFieldShape> = {};
    const required: string[] = [];
    // WHY: iterate shape in declaration order — the digest reads naturally
    // for the model and order is deterministic per schema version.
    for (const [key, propSchema] of Object.entries(unwrapped.shape)) {
      const field = fieldShapeOf(asZodType(propSchema), 0);
      if (field.required !== false) required.push(key);
      properties[key] = field;
    }
    return { type: "object", properties, required };
  }
  return { type: "object", properties: {}, required: [] };
}

/** Strip ZodPipe wrappers (`.transform()` etc.) — the digest cares about the input side. */
function unwrapPipe(schema: ZodType): ZodType {
  let cur = schema;
  for (let i = 0; i < MAX_DEPTH && cur instanceof z.ZodPipe; i++) {
    cur = asZodType(cur.in);
  }
  return cur;
}

/**
 * Compute the shape of a single property, unwrapping optional/default
 * wrappers to decide `required` and extracting bounds, enums and docs.
 */
function fieldShapeOf(schema: ZodType, depth: number): ArgFieldShape {
  let cur = unwrapPipe(schema);
  let required = true;
  let nullable = false;
  let defaultValue: unknown;
  let hasDefault = false;
  let describe: string | undefined = cur.description;

  // Peel optionality wrappers — order can be `.default().optional()` etc.
  for (let i = 0; i < 4; i++) {
    if (cur instanceof z.ZodOptional) {
      required = false;
      describe = describe ?? cur.description;
      cur = unwrapPipe(asZodType(cur.unwrap()));
      continue;
    }
    if (cur instanceof z.ZodNullable) {
      nullable = true;
      describe = describe ?? cur.description;
      cur = unwrapPipe(asZodType(cur.unwrap()));
      continue;
    }
    if (cur instanceof z.ZodDefault) {
      required = false;
      hasDefault = true;
      defaultValue = typeof cur.def.defaultValue === "function"
        ? undefined // lazy defaults are not serializable — omit
        : cur.def.defaultValue;
      describe = describe ?? cur.description;
      cur = unwrapPipe(asZodType(cur.removeDefault()));
      continue;
    }
    if (cur instanceof z.ZodCatch) {
      required = false;
      cur = unwrapPipe(asZodType(cur.removeCatch()));
      continue;
    }
    break;
  }

  const shape = typeShapeOf(cur, depth);
  if (required === false) shape.required = false;
  if (nullable) shape.nullable = true;
  if (describe) shape.describe = describe;
  if (hasDefault) {
    shape.default = defaultValue;
    shape.required = false;
  }
  return shape;
}

/** Map the (unwrapped) schema to its type descriptor. */
function typeShapeOf(schema: ZodType, depth: number): ArgFieldShape {
  // Enum / literal first so unions-of-literals collapse into one enum.
  if (schema instanceof z.ZodEnum) {
    const options = [...schema.options] as unknown[];
    const values = options.filter((v): v is string | number => typeof v === "string" || typeof v === "number");
    const type = typeof values[0] === "number" ? "number" : "string";
    return { type, enum: values };
  }
  if (schema instanceof z.ZodLiteral) {
    const values = (schema.def.values ?? []).slice(0, 12);
    const type = typeof values[0];
    return {
      type: type === "number" ? "number" : type === "boolean" ? "boolean" : "string",
      enum: values as (string | number)[],
    };
  }
  if (schema instanceof z.ZodString) {
    const shape: ArgFieldShape = { type: "string" };
    applyChecks(schema, shape);
    return shape;
  }
  if (schema instanceof z.ZodNumber) {
    const shape: ArgFieldShape = { type: "number" };
    for (const check of schema.def.checks ?? []) {
      const def = (check as { _zod?: { def?: { check?: string } } })._zod?.def;
      if (def?.check === "number_format") shape.integer = true;
      if (def?.check === "greater_than") {
        const d = def as unknown as { value?: number; inclusive?: boolean };
        shape.min = d.inclusive === false ? (d.value ?? 0) + 1 : d.value;
      }
      if (def?.check === "less_than") {
        const d = def as unknown as { value?: number; inclusive?: boolean };
        shape.max = d.inclusive === false ? (d.value ?? 0) - 1 : d.value;
      }
    }
    return shape;
  }
  if (schema instanceof z.ZodBoolean) {
    return { type: "boolean" };
  }
  if (schema instanceof z.ZodArray) {
    return {
      type: "array",
      items: depth >= MAX_DEPTH ? { type: "any" } : fieldShapeOf(asZodType(schema.element), depth + 1),
    };
  }
  if (schema instanceof z.ZodObject) {
    if (depth >= MAX_DEPTH) return { type: "object" };
    const properties: Record<string, ArgFieldShape> = {};
    for (const [key, prop] of Object.entries(schema.shape)) {
      properties[key] = fieldShapeOf(asZodType(prop), depth + 1);
    }
    // NOTE: per-field `required` flags carry the optionality; nested shapes
    // do not need a top-level required list (ArgFieldShape.required is bool).
    return { type: "object", properties };
  }
  if (schema instanceof z.ZodRecord) {
    const valueType = schema.def.valueType;
    return {
      type: "record",
      values: depth >= MAX_DEPTH || !valueType ? { type: "any" } : fieldShapeOf(asZodType(valueType), depth + 1),
    };
  }
  if (schema instanceof z.ZodUnion || schema instanceof z.ZodDiscriminatedUnion) {
    const options = (schema.def.options ?? []) as ZodType[];
    const literals: (string | number)[] = [];
    let allLiteral = options.length > 0;
    for (const opt of options) {
      const un = unwrapPipe(opt);
      if (un instanceof z.ZodLiteral) {
        for (const v of un.def.values ?? []) {
          if (typeof v === "string" || typeof v === "number") literals.push(v);
        }
      } else if (un instanceof z.ZodEnum) {
        literals.push(...un.options);
      } else {
        allLiteral = false;
      }
    }
    if (allLiteral && literals.length > 0) {
      return { type: typeof literals[0] === "number" ? "number" : "string", enum: literals.slice(0, 16) };
    }
    // Non-literal unions degrade — the model sees `any` plus the docs.
    return { type: "any" };
  }
  if (schema instanceof z.ZodDate) return { type: "string" };
  if (schema instanceof z.ZodAny || schema instanceof z.ZodUnknown) return { type: "any" };
  if (schema instanceof z.ZodLazy) {
    if (depth >= MAX_DEPTH) return { type: "any" };
    // WHY: zod 4 hides the inner schema behind a zero-arg getter on the def.
    // SAFETY: def shape is stable for ZodLazy in zod 4; degrade on absence.
    const getter = (schema.def as unknown as { getter?: () => $ZodType }).getter;
    return getter ? typeShapeOf(asZodType(getter()), depth + 1) : { type: "any" };
  }

  // Anything else (intersections, tuples, effects) degrades gracefully.
  return { type: "any" };
}

/** Pull min/max bounds off a string schema's check list. */
function applyChecks(schema: z.ZodString, shape: ArgFieldShape): void {
  for (const check of schema.def.checks ?? []) {
    // SAFETY: zod 4 check internals are undocumented-ish but structurally
    // stable; reading through an unknown-shaped lens with fallbacks.
    const def = (check as unknown as { _zod?: { def?: Record<string, unknown> } })._zod?.def;
    if (!def) continue;
    if (def["check"] === "min_length") shape.min = def["minimum"] as number;
    if (def["check"] === "max_length") shape.max = def["maximum"] as number;
  }
}

// ---------------------------------------------------------------------------
// Example invocations (ACI: "one example invocation" per tool, Spec §3.2)
// ---------------------------------------------------------------------------

/** Sensible placeholder values for well-known string field names. */
const STRING_EXAMPLES: Array<[RegExp, string]> = [
  [/^path$|^file$|^from$|^to$/i, "src/example.ts"],
  [/^cwd$|^dir(?:ectory)?$/i, "."],
  [/^url$/i, "https://example.com/docs"],
  [/^query$|^question$/i, "How does X work?"],
  [/^content$|^text$|^message$|^diff$/i, "…"],
  [/^command$/i, "run-tests"],
];

/**
 * Build a plausible example-arguments object from a shape — used in the
 * tool descriptions and the prompt block so the model sees ONE correct
 * invocation shape per tool (the ACI "one example" rule).
 *
 * Placeholders: strings → `"…"` (or a smart default for well-known field
 * names), enums → the first literal, numbers → the declared default or
 * `min ?? 1`, booleans → the default or `true`, arrays → `[]`.
 * Optional fields are omitted when they have no default — the example
 * stays minimal, matching how the model should call the tool.
 */
export function exampleInvocation(name: string, shape: ArgShape): { tool: string; args: Record<string, unknown> } {
  const args: Record<string, unknown> = {};
  for (const [key, field] of Object.entries(shape.properties)) {
    if (field.required !== false) {
      args[key] = exampleValue(key, field);
      continue;
    }
    if (field.default !== undefined) {
      args[key] = field.default;
    }
  }
  return { tool: name, args };
}

/** One example value for a single field. */
function exampleValue(key: string, field: ArgFieldShape): unknown {
  if (field.enum !== undefined && field.enum.length > 0) return field.enum[0];
  switch (field.type) {
    case "string": {
      for (const [re, example] of STRING_EXAMPLES) {
        if (re.test(key)) return example;
      }
      return "…";
    }
    case "number":
      if (field.default !== undefined) return field.default;
      if (field.min !== undefined) return field.min;
      return 1;
    case "boolean":
      return field.default !== undefined ? field.default : true;
    case "array":
      return [];
    case "object": {
      const nested: Record<string, unknown> = {};
      for (const [k, f] of Object.entries(field.properties ?? {})) {
        if (f.required !== false) nested[k] = exampleValue(k, f);
      }
      return nested;
    }
    case "record":
      return {};
    default:
      return "…";
  }
}

/** Render an example invocation as a compact single line for prompts. */
export function formatExampleInvocation(name: string, shape: ArgShape): string {
  const { args } = exampleInvocation(name, shape);
  const parts = Object.entries(args).map(([k, v]) => `${k}: ${JSON.stringify(v)}`);
  return `${name}({ ${parts.join(", ")} })`;
}

/**
 * Compact one-line argument summary for the prompt block:
 * `path:string*, maxBytes:number, mode:"reader"|"html"`.
 */
export function summarizeArgShape(shape: ArgShape): string {
  return Object.entries(shape.properties)
    .map(([key, field]) => `${key}:${compactFieldType(field)}${field.required === false ? "" : "*"}`)
    .join(", ");
}

function compactFieldType(field: ArgFieldShape): string {
  if (field.enum !== undefined && field.enum.length > 0) {
    return field.enum.slice(0, 4).map((v) => JSON.stringify(v)).join("|");
  }
  return field.type;
}

// ---------------------------------------------------------------------------
// JSON Schema projection (provider function-calling bridge)
// ---------------------------------------------------------------------------

/**
 * Project an {@link ArgShape} into a provider-consumable JSON Schema
 * (function-calling format): `{"type":"object","properties":{…},"required":[…]}`.
 *
 * This is the concrete implementation behind `ToolDefinition.jsonSchemaHint`
 * ("derived from zod when absent") — one derivation path, no drift between
 * the digest the model sees and the schema the provider enforces. Unknown
 * types project to `{}` (accept-anything), matching zod's permissive
 * degradation in `jsonSchemaToZod` on the MCP side.
 *
 * @param shape - The shape produced by {@link zodToArgShape}.
 * @param options - `title`/`description` decorate the root object schema.
 */
export function argShapeToJsonSchema(
  shape: ArgShape,
  options?: { title?: string; description?: string },
): Record<string, unknown> {
  const properties: Record<string, unknown> = {};
  const required: string[] = [];
  for (const [key, field] of Object.entries(shape.properties)) {
    properties[key] = fieldToJsonSchema(field);
    if (field.required !== false) required.push(key);
  }
  const schema: Record<string, unknown> = {
    type: "object",
    properties,
    ...(required.length > 0 ? { required } : {}),
    additionalProperties: false,
  };
  if (options?.title !== undefined) schema["title"] = options.title;
  if (options?.description !== undefined) schema["description"] = options.description;
  return schema;
}

/** One field → JSON Schema fragment. */
function fieldToJsonSchema(field: ArgFieldShape): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  switch (field.type) {
    case "string":
      out["type"] = "string";
      break;
    case "number":
      out["type"] = field.integer === true ? "integer" : "number";
      break;
    case "boolean":
      out["type"] = "boolean";
      break;
    case "array":
      out["type"] = "array";
      if (field.items) out["items"] = fieldToJsonSchema(field.items);
      break;
    case "object": {
      out["type"] = "object";
      const props: Record<string, unknown> = {};
      const req: string[] = [];
      for (const [k, f] of Object.entries(field.properties ?? {})) {
        props[k] = fieldToJsonSchema(f);
        if (f.required !== false) req.push(k);
      }
      out["properties"] = props;
      if (req.length > 0) out["required"] = req;
      break;
    }
    case "record":
      out["type"] = "object";
      if (field.values) out["additionalProperties"] = fieldToJsonSchema(field.values);
      break;
    case "any":
    default:
      // Accept-anything: providers treat `{}` as unconstrained.
      break;
  }
  if (field.enum !== undefined && field.enum.length > 0) out["enum"] = field.enum;
  if (field.min !== undefined && field.type === "number") out["minimum"] = field.min;
  if (field.max !== undefined && field.type === "number") out["maximum"] = field.max;
  if (field.min !== undefined && field.type === "string") out["minLength"] = field.min;
  if (field.max !== undefined && field.type === "string") out["maxLength"] = field.max;
  if (field.nullable === true) {
    const base = out["type"] ?? "null";
    out["type"] = Array.isArray(base) ? base : [base, "null"];
  }
  if (field.describe !== undefined) out["description"] = field.describe;
  return out;
}
