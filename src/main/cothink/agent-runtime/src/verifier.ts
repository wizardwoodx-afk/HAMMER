/**
 * Verification (blueprint §14.6, CW-013): three layers — mechanical checks,
 * optional bounded semantic review, and user review. Fake-success tool
 * responses fail real postcondition checks. Verification can never widen
 * its own read scope; checks use the capabilities already issued to the run.
 */

import {
  CoWorkError,
  isContentHash,
  type CompletionCheck,
} from "@co-think/contracts";
import { ScopedFs } from "@co-think/tools";
import type { Capability } from "@co-think/contracts";

export interface VerificationCheckResult {
  readonly kind: string;
  readonly passed: boolean;
  readonly detail: string;
  readonly digest?: string;
  readonly deferred?: boolean;
}

export interface CheckContext {
  readonly capabilities: readonly Capability[];
  readonly artifacts: readonly { readonly artifactId: string; readonly pathOrUri: string; readonly contentHash: string; readonly bytes: number }[];
  readonly now: string;
  readonly signal: AbortSignal;
}

export type CheckImplementation = (check: CompletionCheck, ctx: CheckContext) => Promise<VerificationCheckResult>;

export class VerifierRegistry {
  private readonly checks = new Map<string, CheckImplementation>();

  register(kind: string, implementation: CheckImplementation): void {
    if (this.checks.has(kind)) {
      throw new CoWorkError({ code: "verify/unknown-check", message: `check kind already registered: ${kind}`, userSafeMessage: "Internal verifier conflict." });
    }
    this.checks.set(kind, implementation);
  }

  has(kind: string): boolean {
    return this.checks.has(kind);
  }

  kinds(): readonly string[] {
    return [...this.checks.keys()].sort();
  }

  async run(check: CompletionCheck, ctx: CheckContext): Promise<VerificationCheckResult> {
    const implementation = this.checks.get(check.kind);
    if (implementation === undefined) {
      return {
        kind: check.kind,
        passed: false,
        detail: `no registered implementation for check kind "${check.kind}"`,
      };
    }
    try {
      return await implementation(check, ctx);
    } catch (error) {
      return {
        kind: check.kind,
        passed: false,
        detail: `check threw: ${sanitizeDetail((error as Error).message)}`,
      };
    }
  }

  /** Run a bundle of checks; all must pass unless marked deferred. */
  async runAll(checks: readonly CompletionCheck[], ctx: CheckContext): Promise<{ allPassed: boolean; results: readonly VerificationCheckResult[]; anyDeferred: boolean }> {
    const results: VerificationCheckResult[] = [];
    for (const check of checks) {
      results.push(await this.run(check, ctx));
    }
    const anyDeferred = results.some((result) => result.deferred === true);
    const allPassed = results.every((result) => result.passed || result.deferred === true);
    return { allPassed, results, anyDeferred };
  }
}

function sanitizeDetail(detail: string): string {
  return detail.replace(/(?:\/|\\)[A-Za-z0-9._~@:/\\-]{8,}/gu, "<path>").slice(0, 500);
}

/* ------------------------------------------------------------------ *
 * Built-in check implementations
 * ------------------------------------------------------------------ */

function fsOf(ctx: CheckContext): ScopedFs {
  return new ScopedFs(ctx.capabilities);
}

export function registerBuiltinChecks(registry: VerifierRegistry): void {
  registry.register("file-exists", async (check, ctx) => {
    if (check.kind !== "file-exists") {
      return { kind: "file-exists", passed: false, detail: "mismatched check payload" };
    }
    const artifact = ctx.artifacts.find((candidate) => candidate.artifactId === check.artifactId);
    if (artifact === undefined) {
      return { kind: "file-exists", passed: false, detail: `artifact ${check.artifactId.slice(0, 12)} not registered` };
    }
    const fs = fsOf(ctx);
    try {
      const stat = fs.stat("read", artifact.pathOrUri);
      if (!stat.exists) {
        return { kind: "file-exists", passed: false, detail: "file does not exist on disk" };
      }
      return {
        kind: "file-exists",
        passed: stat.isFile,
        detail: stat.isFile ? `file exists, ${stat.size} bytes` : "path exists but is not a regular file",
        digest: artifact.contentHash,
      };
    } catch (error) {
      return { kind: "file-exists", passed: false, detail: sanitizeDetail((error as Error).message) };
    }
  });

  registry.register("content-hash", async (check, ctx) => {
    if (check.kind !== "content-hash") {
      return { kind: "content-hash", passed: false, detail: "mismatched check payload" };
    }
    const artifact = ctx.artifacts.find((candidate) => candidate.artifactId === check.artifactId);
    if (artifact === undefined) {
      return { kind: "content-hash", passed: false, detail: "artifact not registered" };
    }
    const fs = fsOf(ctx);
    try {
      const read = fs.readText("read", artifact.pathOrUri, 10_485_760);
      const actual = read.contentHash;
      const expected = normalizeHash(check.sha256);
      return {
        kind: "content-hash",
        passed: actual === expected,
        detail: actual === expected ? "content hash matches expected snapshot" : `hash mismatch: expected ${expected.slice(0, 16)}…, observed ${actual.slice(0, 16)}…`,
        digest: actual,
      };
    } catch (error) {
      return { kind: "content-hash", passed: false, detail: sanitizeDetail((error as Error).message) };
    }
  });

  registry.register("parse-ok", async (check, ctx) => {
    if (check.kind !== "parse-ok") {
      return { kind: "parse-ok", passed: false, detail: "mismatched check payload" };
    }
    const artifact = ctx.artifacts.find((candidate) => candidate.artifactId === check.artifactId);
    if (artifact === undefined) {
      return { kind: "parse-ok", passed: false, detail: "artifact not registered" };
    }
    const fs = fsOf(ctx);
    try {
      const read = fs.readText("read", artifact.pathOrUri, 10_485_760);
      const parsed = parseByFormat(check.format, read.text);
      return {
        kind: "parse-ok",
        passed: parsed.ok,
        detail: parsed.ok ? `parsed as ${check.format}: ${parsed.detail}` : `parse failed: ${parsed.detail}`,
        digest: read.contentHash,
      };
    } catch (error) {
      return { kind: "parse-ok", passed: false, detail: sanitizeDetail((error as Error).message) };
    }
  });

  registry.register("row-count", async (check, ctx) => {
    if (check.kind !== "row-count") {
      return { kind: "row-count", passed: false, detail: "mismatched check payload" };
    }
    const artifact = ctx.artifacts.find((candidate) => candidate.artifactId === check.artifactId);
    if (artifact === undefined) {
      return { kind: "row-count", passed: false, detail: "artifact not registered" };
    }
    const fs = fsOf(ctx);
    try {
      const read = fs.readText("read", artifact.pathOrUri, 10_485_760);
      const rows = countDataRows(read.text);
      const constraints: string[] = [];
      let passed = true;
      if (check.exactRows !== undefined) {
        constraints.push(`exact ${check.exactRows}`);
        passed = passed && rows === check.exactRows;
      }
      if (check.minRows !== undefined) {
        constraints.push(`min ${check.minRows}`);
        passed = passed && rows >= check.minRows;
      }
      if (check.maxRows !== undefined) {
        constraints.push(`max ${check.maxRows}`);
        passed = passed && rows <= check.maxRows;
      }
      return {
        kind: "row-count",
        passed,
        detail: `data rows: ${rows} (constraints: ${constraints.join(", ") || "none"})`,
        digest: read.contentHash,
      };
    } catch (error) {
      return { kind: "row-count", passed: false, detail: sanitizeDetail((error as Error).message) };
    }
  });

  registry.register("table-constraints", async (check, ctx) => {
    if (check.kind !== "table-constraints") {
      return { kind: "table-constraints", passed: false, detail: "mismatched check payload" };
    }
    const artifact = ctx.artifacts.find((candidate) => candidate.artifactId === check.artifactId);
    if (artifact === undefined) {
      return { kind: "table-constraints", passed: false, detail: "artifact not registered" };
    }
    const fs = fsOf(ctx);
    try {
      const read = fs.readText("read", artifact.pathOrUri, 10_485_760);
      const parsed = parseCsv(read.text);
      const constraints = TABLE_CONSTRAINTS[check.constraintsId];
      if (constraints === undefined) {
        return { kind: "table-constraints", passed: false, detail: `unknown constraints id "${check.constraintsId.slice(0, 40)}"` };
      }
      const failures: string[] = [];
      if (constraints.requiredColumns !== undefined) {
        for (const column of constraints.requiredColumns) {
          if (!parsed.headers.includes(column)) {
            failures.push(`missing column "${column}"`);
          }
        }
      }
      if (constraints.minRows !== undefined && parsed.rows.length < constraints.minRows) {
        failures.push(`row count ${parsed.rows.length} < min ${constraints.minRows}`);
      }
      if (constraints.maxRows !== undefined && parsed.rows.length > constraints.maxRows) {
        failures.push(`row count ${parsed.rows.length} > max ${constraints.maxRows}`);
      }
      if (constraints.numericColumns !== undefined) {
        for (const column of constraints.numericColumns) {
          const index = parsed.headers.indexOf(column);
          if (index < 0) {
            failures.push(`numeric column "${column}" absent`);
            continue;
          }
          for (const [rowIndex, row] of parsed.rows.entries()) {
            const cell = row[index];
            if (cell !== undefined && cell.trim().length > 0 && !isNumeric(cell.trim())) {
              failures.push(`row ${rowIndex + 1}: "${column}" not numeric`);
              break;
            }
          }
        }
      }
      if (constraints.columnCount !== undefined && parsed.headers.length !== constraints.columnCount) {
        failures.push(`column count ${parsed.headers.length} != ${constraints.columnCount}`);
      }
      return {
        kind: "table-constraints",
        passed: failures.length === 0,
        detail: failures.length === 0 ? `table satisfies ${check.constraintsId.slice(0, 40)} (${parsed.rows.length} rows)` : failures.slice(0, 5).join("; "),
        digest: read.contentHash,
      };
    } catch (error) {
      return { kind: "table-constraints", passed: false, detail: sanitizeDetail((error as Error).message) };
    }
  });

  registry.register("json-schema", async (check, ctx) => {
    if (check.kind !== "json-schema") {
      return { kind: "json-schema", passed: false, detail: "mismatched check payload" };
    }
    const artifact = ctx.artifacts.find((candidate) => candidate.artifactId === check.artifactId);
    if (artifact === undefined) {
      return { kind: "json-schema", passed: false, detail: "artifact not registered" };
    }
    const schema = REGISTERED_SCHEMAS[check.schemaId];
    if (schema === undefined) {
      return { kind: "json-schema", passed: false, detail: `unknown schema id "${check.schemaId.slice(0, 40)}"` };
    }
    const fs = fsOf(ctx);
    try {
      const read = fs.readText("read", artifact.pathOrUri, 10_485_760);
      let parsed: unknown;
      try {
        parsed = JSON.parse(read.text);
      } catch (error) {
        return { kind: "json-schema", passed: false, detail: `invalid JSON: ${(error as Error).message.slice(0, 120)}` };
      }
      const result = validateAgainstSchema(parsed, schema, "$");
      return {
        kind: "json-schema",
        passed: result.valid,
        detail: result.valid ? `document satisfies schema ${check.schemaId.slice(0, 40)}` : result.errors.slice(0, 5).join("; "),
        digest: read.contentHash,
      };
    } catch (error) {
      return { kind: "json-schema", passed: false, detail: sanitizeDetail((error as Error).message) };
    }
  });

  registry.register("remote-state", async (_check, _ctx) => {
    return {
      kind: "remote-state",
      passed: false,
      deferred: true,
      detail: "reported by service; not independently verified — reconciliation required",
    };
  });

  registry.register("human-review", async (check, _ctx) => {
    if (check.kind !== "human-review") {
      return { kind: "human-review", passed: false, detail: "mismatched check payload" };
    }
    return {
      kind: "human-review",
      passed: false,
      deferred: true,
      detail: `awaiting user review: ${check.prompt.slice(0, 300)}`,
    };
  });
}

/* ------------------------------------------------------------------ *
 * Mini JSON-schema validator (subset: type/properties/required/items/
 * enum/minimum/maximum/minLength/max_length/pattern-free)
 * ------------------------------------------------------------------ */

export interface MiniSchema {
  readonly type?: string;
  readonly properties?: Readonly<Record<string, MiniSchema>>;
  readonly required?: readonly string[];
  readonly items?: MiniSchema;
  readonly enum?: readonly (string | number | boolean)[];
  readonly minimum?: number;
  readonly maximum?: number;
  readonly minLength?: number;
  readonly maxLength?: number;
}

export interface SchemaValidationResult {
  readonly valid: boolean;
  readonly errors: readonly string[];
}

export function validateAgainstSchema(value: unknown, schema: MiniSchema, path: string): SchemaValidationResult {
  const errors: string[] = [];
  if (schema.type !== undefined) {
    const actual = typeof value;
    const typeOk =
      (schema.type === "object" && value !== null && actual === "object" && !Array.isArray(value)) ||
      (schema.type === "array" && Array.isArray(value)) ||
      (schema.type === "string" && actual === "string") ||
      (schema.type === "number" && actual === "number") ||
      (schema.type === "boolean" && actual === "boolean") ||
      (schema.type === "null" && value === null);
    if (!typeOk) {
      errors.push(`${path}: expected type ${schema.type}, got ${actual}`);
      return { valid: false, errors };
    }
  }
  if (schema.enum !== undefined) {
    const allowed = schema.enum.some((option) => option === value);
    if (!allowed) {
      errors.push(`${path}: value not in enum`);
    }
  }
  if (typeof value === "number") {
    if (schema.minimum !== undefined && value < schema.minimum) {
      errors.push(`${path}: ${value} < minimum ${schema.minimum}`);
    }
    if (schema.maximum !== undefined && value > schema.maximum) {
      errors.push(`${path}: ${value} > maximum ${schema.maximum}`);
    }
  }
  if (typeof value === "string") {
    if (schema.minLength !== undefined && value.length < schema.minLength) {
      errors.push(`${path}: string shorter than ${schema.minLength}`);
    }
    if (schema.maxLength !== undefined && value.length > schema.maxLength) {
      errors.push(`${path}: string longer than ${schema.maxLength}`);
    }
  }
  if (schema.type === "object" && value !== null && typeof value === "object" && !Array.isArray(value)) {
    const record = value as Record<string, unknown>;
    for (const key of schema.required ?? []) {
      if (!(key in record)) {
        errors.push(`${path}: missing required property "${key}"`);
      }
    }
    for (const [key, propertySchema] of Object.entries(schema.properties ?? {})) {
      if (key in record) {
        const sub = validateAgainstSchema(record[key], propertySchema, `${path}.${key}`);
        errors.push(...sub.errors);
      }
    }
  }
  if (schema.type === "array" && Array.isArray(value) && schema.items !== undefined) {
    for (const [index, item] of value.entries()) {
      const sub = validateAgainstSchema(item, schema.items, `${path}[${index}]`);
      errors.push(...sub.errors);
    }
  }
  return { valid: errors.length === 0, errors };
}

/* ------------------------------------------------------------------ *
 * Shared helpers
 * ------------------------------------------------------------------ */

export function parseCsv(text: string): { headers: string[]; rows: string[][] } {
  const rows: string[][] = [];
  let currentField = "";
  let currentRow: string[] = [];
  let inQuotes = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          currentField += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        currentField += ch;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
      continue;
    }
    if (ch === ",") {
      currentRow.push(currentField);
      currentField = "";
      continue;
    }
    if (ch === "\n") {
      currentRow.push(currentField);
      rows.push(currentRow);
      currentRow = [];
      currentField = "";
      continue;
    }
    if (ch === "\r") {
      continue;
    }
    currentField += ch;
  }
  if (currentField.length > 0 || currentRow.length > 0) {
    currentRow.push(currentField);
    rows.push(currentRow);
  }
  const headers = rows.length > 0 ? rows[0]!.map((cell) => cell.trim()) : [];
  return { headers, rows: rows.slice(1).filter((row) => row.some((cell) => cell.trim().length > 0)) };
}

function countDataRows(text: string): number {
  const parsed = parseCsv(text);
  return parsed.rows.length;
}

function isNumeric(value: string): boolean {
  return /^-?\d+(\.\d+)?$/u.test(value) || /^-?\d{4}-\d{2}-\d{2}$/u.test(value);
}

function parseByFormat(format: string, text: string): { ok: boolean; detail: string } {
  switch (format.toLowerCase()) {
    case "json":
    case "json-object": {
      try {
        JSON.parse(text);
        return { ok: true, detail: "json parsed" };
      } catch (error) {
        return { ok: false, detail: (error as Error).message.slice(0, 120) };
      }
    }
    case "csv":
    case "tsv": {
      const parsed = parseCsv(text);
      if (parsed.headers.length === 0) {
        return { ok: false, detail: "no header row" };
      }
      return { ok: true, detail: `${parsed.headers.length} columns, ${parsed.rows.length} rows` };
    }
    case "markdown":
    case "md": {
      const ok = text.trim().length > 0 && !text.includes("\u0000");
      return { ok, detail: ok ? "markdown text ok" : "empty or binary content" };
    }
    case "text":
    case "txt": {
      const ok = text.length > 0 && !text.includes("\u0000");
      return { ok, detail: ok ? `${text.length} chars` : "empty or binary content" };
    }
    default:
      return { ok: text.length > 0, detail: `format "${format}" treated as text` };
  }
}

function normalizeHash(value: string): string {
  if (isContentHash(value)) {
    return value;
  }
  return `sha256:${value}`;
}

/** Registered table constraint bundles (deterministic, versioned). */
export const TABLE_CONSTRAINTS: Readonly<Record<string, {
  readonly requiredColumns?: readonly string[];
  readonly numericColumns?: readonly string[];
  readonly minRows?: number;
  readonly maxRows?: number;
  readonly columnCount?: number;
}>> = {
  "csv-basic": { minRows: 1 },
  "csv-invoices": { requiredColumns: ["invoice_id", "amount"], numericColumns: ["amount"], minRows: 1 },
  "csv-totals": { requiredColumns: ["total"], numericColumns: ["total"], minRows: 1 },
  "csv-generic": {},
};

/** Registered JSON schema bundles for artifact checks. */
export const REGISTERED_SCHEMAS: Readonly<Record<string, MiniSchema>> = {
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
    },
    required: ["summary"],
  },
};
