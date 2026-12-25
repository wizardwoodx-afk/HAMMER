/**
 * Mini JSON Schema: the full keyword subset the engine's verifier supports,
 * shared between the verifier, the json tool, and capsule validation.
 */

export type JsonTypeName = "string" | "number" | "integer" | "boolean" | "object" | "array" | "null";

export interface JsonSchema {
  readonly type?: JsonTypeName | readonly JsonTypeName[];
  readonly properties?: Readonly<Record<string, JsonSchema>>;
  readonly required?: readonly string[];
  readonly items?: JsonSchema | readonly JsonSchema[];
  readonly additionalProperties?: boolean | JsonSchema;
  readonly enum?: readonly (string | number | boolean | null)[];
  readonly const?: string | number | boolean | null;
  readonly minimum?: number;
  readonly maximum?: number;
  readonly exclusiveMinimum?: number;
  readonly exclusiveMaximum?: number;
  readonly multipleOf?: number;
  readonly minLength?: number;
  readonly maxLength?: number;
  readonly pattern?: string;
  readonly minItems?: number;
  readonly maxItems?: number;
  readonly uniqueItems?: boolean;
  readonly minProperties?: number;
  readonly maxProperties?: number;
  readonly allOf?: readonly JsonSchema[];
  readonly anyOf?: readonly JsonSchema[];
  readonly oneOf?: readonly JsonSchema[];
  readonly not?: JsonSchema;
  readonly $ref?: string;
  readonly title?: string;
  readonly description?: string;
  readonly format?: "date" | "date-time" | "email" | "uri" | "uuid";
  readonly default?: unknown;
  readonly examples?: readonly unknown[];
}

export interface SchemaIssue {
  readonly path: string;
  readonly keyword: string;
  readonly message: string;
}

export interface SchemaValidationOutcome {
  readonly valid: boolean;
  readonly issues: readonly SchemaIssue[];
}

export interface JsonSchemaRegistry {
  get(schemaId: string): JsonSchema | null;
  register(schemaId: string, schema: JsonSchema): void;
  ids(): readonly string[];
}

export class InMemorySchemaRegistry implements JsonSchemaRegistry {
  private readonly schemas = new Map<string, JsonSchema>();

  get(schemaId: string): JsonSchema | null {
    return this.schemas.get(schemaId) ?? null;
  }

  register(schemaId: string, schema: JsonSchema): void {
    this.schemas.set(schemaId, schema);
  }

  ids(): readonly string[] {
    return [...this.schemas.keys()].sort();
  }
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/u;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/u;
const DATETIME_PATTERN = /^\d{4}-\d{2}-\d{2}[Tt]\d{2}:\d{2}:\d{2}(\.\d+)?([Zz]|[+-]\d{2}:\d{2})$/u;
const URI_PATTERN = /^https?:\/\/[^\s"]+$/u;

export function validateJsonSchema(value: unknown, schema: JsonSchema, root: unknown = value, path = "$"): SchemaValidationOutcome {
  const issues: SchemaIssue[] = [];
  collectIssues(value, schema, root, path, issues);
  return { valid: issues.length === 0, issues };
}

function fail(issues: SchemaIssue[], path: string, keyword: string, message: string): void {
  issues.push({ path, keyword, message });
}

function collectIssues(value: unknown, schema: JsonSchema, root: unknown, path: string, issues: SchemaIssue[]): void {
  if (schema.$ref !== undefined) {
    // Refs within the same document root only (draft-lite).
    if (schema.$ref === "#") {
      collectIssues(value, root as JsonSchema, root, path, issues);
    } else {
      fail(issues, path, "$ref", "external $ref is not supported; inline the schema");
    }
    return;
  }

  if (schema.const !== undefined && value !== schema.const) {
    fail(issues, path, "const", `value must equal ${JSON.stringify(schema.const)}`);
  }
  if (schema.enum !== undefined && !schema.enum.some((option) => option === value)) {
    fail(issues, path, "enum", `value is not one of ${schema.enum.length} allowed options`);
  }

  if (schema.type !== undefined) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    const matched = types.some((type) => typeMatches(value, type));
    if (!matched) {
      fail(issues, path, "type", `expected ${types.join("|")}, got ${jsonTypeOf(value)}`);
      return;
    }
  }

  if (typeof value === "number") {
    checkNumber(value, schema, path, issues);
  }
  if (typeof value === "string") {
    checkString(value, schema, path, issues);
  }
  if (Array.isArray(value)) {
    checkArray(value, schema, root, path, issues);
  }
  if (isPlainObject(value)) {
    checkObject(value as Record<string, unknown>, schema, root, path, issues);
  }

  if (schema.allOf !== undefined) {
    for (const [index, sub] of schema.allOf.entries()) {
      const outcome = validateJsonSchema(value, sub, root, path);
      if (!outcome.valid) {
        fail(issues, path, "allOf", `subschema ${index}: ${outcome.issues[0]?.message ?? "invalid"}`);
      }
    }
  }
  if (schema.anyOf !== undefined) {
    const anyOk = schema.anyOf.some((sub) => validateJsonSchema(value, sub, root, path).valid);
    if (!anyOk) {
      fail(issues, path, "anyOf", "value matches none of the subschemas");
    }
  }
  if (schema.oneOf !== undefined) {
    const okCount = schema.oneOf.filter((sub) => validateJsonSchema(value, sub, root, path).valid).length;
    if (okCount !== 1) {
      fail(issues, path, "oneOf", `value matches ${okCount} subschemas, expected exactly 1`);
    }
  }
  if (schema.not !== undefined && validateJsonSchema(value, schema.not, root, path).valid) {
    fail(issues, path, "not", "value matches the forbidden subschema");
  }
}

function checkNumber(value: number, schema: JsonSchema, path: string, issues: SchemaIssue[]): void {
  if (schema.minimum !== undefined && value < schema.minimum) {
    fail(issues, path, "minimum", `${value} < ${schema.minimum}`);
  }
  if (schema.maximum !== undefined && value > schema.maximum) {
    fail(issues, path, "maximum", `${value} > ${schema.maximum}`);
  }
  if (schema.exclusiveMinimum !== undefined && value <= schema.exclusiveMinimum) {
    fail(issues, path, "exclusiveMinimum", `${value} <= ${schema.exclusiveMinimum}`);
  }
  if (schema.exclusiveMaximum !== undefined && value >= schema.exclusiveMaximum) {
    fail(issues, path, "exclusiveMaximum", `${value} >= ${schema.exclusiveMaximum}`);
  }
  if (schema.multipleOf !== undefined && schema.multipleOf > 0) {
    const quotient = value / schema.multipleOf;
    if (Math.abs(quotient - Math.round(quotient)) > 1e-9) {
      fail(issues, path, "multipleOf", `${value} is not a multiple of ${schema.multipleOf}`);
    }
  }
}

function checkString(value: string, schema: JsonSchema, path: string, issues: SchemaIssue[]): void {
  if (schema.minLength !== undefined && value.length < schema.minLength) {
    fail(issues, path, "minLength", `length ${value.length} < ${schema.minLength}`);
  }
  if (schema.maxLength !== undefined && value.length > schema.maxLength) {
    fail(issues, path, "maxLength", `length ${value.length} > ${schema.maxLength}`);
  }
  if (schema.pattern !== undefined) {
    let regex: RegExp;
    try {
      regex = new RegExp(schema.pattern, "u");
    } catch {
      fail(issues, path, "pattern", "schema pattern itself is not a valid regex");
      return;
    }
    if (!regex.test(value)) {
      fail(issues, path, "pattern", "string does not match the schema pattern");
    }
  }
  if (schema.format !== undefined) {
    const formatOk =
      (schema.format === "email" && EMAIL_PATTERN.test(value)) ||
      (schema.format === "uuid" && UUID_PATTERN.test(value)) ||
      (schema.format === "date" && DATE_PATTERN.test(value)) ||
      (schema.format === "date-time" && DATETIME_PATTERN.test(value)) ||
      (schema.format === "uri" && URI_PATTERN.test(value));
    if (!formatOk) {
      fail(issues, path, "format", `string does not match format "${schema.format}"`);
    }
  }
}

function checkArray(value: readonly unknown[], schema: JsonSchema, root: unknown, path: string, issues: SchemaIssue[]): void {
  if (schema.minItems !== undefined && value.length < schema.minItems) {
    fail(issues, path, "minItems", `${value.length} items < ${schema.minItems}`);
  }
  if (schema.maxItems !== undefined && value.length > schema.maxItems) {
    fail(issues, path, "maxItems", `${value.length} items > ${schema.maxItems}`);
  }
  if (schema.uniqueItems === true) {
    const seen = new Set<string>();
    for (const [index, item] of value.entries()) {
      const key = JSON.stringify(item);
      if (seen.has(key)) {
        fail(issues, path, "uniqueItems", `item ${index} duplicates an earlier item`);
        break;
      }
      seen.add(key);
    }
  }
  const itemsSchema = schema.items;
  if (itemsSchema !== undefined) {
    if (Array.isArray(itemsSchema)) {
      for (const [index, item] of value.entries()) {
        const itemSchema = itemsSchema[index];
        if (itemSchema !== undefined) {
          collectIssues(item, itemSchema, root, `${path}[${index}]`, issues);
        }
      }
    } else {
      const single = itemsSchema as JsonSchema;
      for (const [index, item] of value.entries()) {
        collectIssues(item, single, root, `${path}[${index}]`, issues);
      }
    }
  }
}

function checkObject(value: Record<string, unknown>, schema: JsonSchema, root: unknown, path: string, issues: SchemaIssue[]): void {
  const keys = Object.keys(value);
  if (schema.minProperties !== undefined && keys.length < schema.minProperties) {
    fail(issues, path, "minProperties", `${keys.length} properties < ${schema.minProperties}`);
  }
  if (schema.maxProperties !== undefined && keys.length > schema.maxProperties) {
    fail(issues, path, "maxProperties", `${keys.length} properties > ${schema.maxProperties}`);
  }
  for (const key of schema.required ?? []) {
    if (!(key in value)) {
      fail(issues, path, "required", `missing required property "${key}"`);
    }
  }
  const properties = schema.properties ?? {};
  for (const [key, propertySchema] of Object.entries(properties)) {
    if (key in value) {
      collectIssues(value[key], propertySchema, root, `${path}.${key}`, issues);
    }
  }
  if (schema.additionalProperties === false) {
    const extras = keys.filter((key) => !(key in properties));
    if (extras.length > 0) {
      fail(issues, path, "additionalProperties", `unexpected properties: ${extras.slice(0, 5).join(", ")}`);
    }
  } else if (typeof schema.additionalProperties === "object") {
    for (const key of keys) {
      if (!(key in properties)) {
        collectIssues(value[key], schema.additionalProperties, root, `${path}.${key}`, issues);
      }
    }
  }
}

function typeMatches(value: unknown, type: JsonTypeName): boolean {
  switch (type) {
    case "string":
      return typeof value === "string";
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    case "integer":
      return typeof value === "number" && Number.isInteger(value);
    case "boolean":
      return typeof value === "boolean";
    case "object":
      return isPlainObject(value);
    case "array":
      return Array.isArray(value);
    case "null":
      return value === null;
  }
}

function jsonTypeOf(value: unknown): string {
  if (value === null) {
    return "null";
  }
  if (Array.isArray(value)) {
    return "array";
  }
  return typeof value;
}

function isPlainObject(value: unknown): boolean {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/** Built-in schema bundles available to plan completion criteria. */
export const BUILTIN_JSON_SCHEMAS: Readonly<Record<string, JsonSchema>> = {
  "draft-note": {
    type: "object",
    properties: {
      title: { type: "string", minLength: 1 },
      body: { type: "string" },
    },
    required: ["title", "body"],
  },
  "summary-report": {
    type: "object",
    properties: {
      summary: { type: "string", minLength: 1 },
      sources: { type: "array", items: { type: "string" } },
      warnings: { type: "array", items: { type: "string" } },
    },
    required: ["summary"],
  },
  "contact-record": {
    type: "object",
    properties: {
      name: { type: "string", minLength: 1 },
      email: { type: "string", format: "email" },
    },
    required: ["name"],
  },
};
