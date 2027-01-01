/**
 * Analysis tools: deterministic transforms over granted files.
 *
 * fs.stat — filesystem metadata for one path.
 * fs.hash — content digest without reading into context.
 * fs.tree — bounded directory tree (depth/entry caps).
 * table.parse — CSV/TSV parse with rejected-row reporting + column profiles.
 * json.query — safe JSON pointer reads + schema validation.
 * text.extract — regex/line-window extraction with hard caps.
 *
 * All read-only, capability-scoped, provenance-carrying.
 */

import { z } from "zod/v3";
import * as nodePath from "node:path";
import {
  contentHashOfUtf8,
  evaluateConstraints,
  inferColumnType,
  isNumericLike,
  TABLE_ANALYSIS_LIMITS,
  validateJsonSchema,
  type AgentTool,
  type ToolDescription,
  type ToolExecutionContext,
  type ToolResult,
} from "@co-think/contracts";
import type { ScopedFs } from "../fs/fs-capability.js";

const VERSION = "cowork-analysis-1.0.0";

function prov(resource: string, operation: string, at: string, digests: readonly string[]) {
  return { resource, operation, observedAt: at, toolVersion: VERSION, contentDigests: [...digests], extra: {} };
}

type FailCode =
  | "tool/invalid-arguments"
  | "tool/execution-failed"
  | "tool/target-missing"
  | "tool/output-limit-exceeded";

function fail(errorCode: FailCode, userSafeMessage: string, detail: string): ToolResult<never> {
  return { status: "error", errorCode, userSafeMessage, detail };
}

/* ------------------------------------------------------------------ *
 * fs.stat
 * ------------------------------------------------------------------ */

const StatInputSchema = z
  .object({
    path: z.string().min(1).max(4096),
  })
  .strict();

const StatOutputSchema = z
  .object({
    path: z.string().max(4096),
    exists: z.boolean(),
    kind: z.enum(["file", "directory", "other", "missing"]),
    size: z.number().int().nonnegative(),
    modifiedAt: z.string().nullable(),
    extension: z.string().max(24),
  })
  .strict();

export class FsStatTool implements AgentTool<z.infer<typeof StatInputSchema>, z.infer<typeof StatOutputSchema>> {
  readonly id = "fs.stat";
  readonly risk = "read" as const;
  readonly operations = ["filesystem.read"] as const;
  readonly inputSchema = StatInputSchema;
  readonly outputSchema = StatOutputSchema;

  constructor(private readonly fs: ScopedFs) {}

  describe(): ToolDescription {
    return {
      id: this.id,
      title: "Inspect a path",
      purpose: "Return existence, kind, size, and modification time for one path without reading content.",
      inputShape: "{ path }",
      outputShape: "{ path, exists, kind, size, modifiedAt, extension }",
      risk: "read",
      sideEffects: [],
      errorModes: ["target-missing", "outside-granted-folder"],
      examples: ['{"path": "/w/notes/todo.md"}'],
      supportsDryRun: false,
      supportsPagination: false,
      version: VERSION,
    };
  }

  async execute(input: z.infer<typeof StatInputSchema>, ctx: ToolExecutionContext): Promise<ToolResult<z.infer<typeof StatOutputSchema>>> {
    const stat = this.fs.stat("read", input.path);
    return {
      status: "ok",
      output: {
        path: stat.realPath,
        exists: stat.exists,
        kind: stat.exists ? (stat.isFile ? "file" : stat.isDirectory ? "directory" : "other") : "missing",
        size: stat.exists && stat.isFile ? stat.size : 0,
        modifiedAt: stat.modifiedAt,
        extension: nodePath.extname(stat.realPath).replace(".", "").slice(0, 24),
      },
      provenance: prov(stat.realPath, "filesystem.read", ctx.now(), []),
      truncated: false,
      bytes: 128,
    };
  }
}

/* ------------------------------------------------------------------ *
 * fs.hash
 * ------------------------------------------------------------------ */

const HashInputSchema = z
  .object({
    paths: z.array(z.string().min(1).max(4096)).min(1).max(20),
  })
  .strict();

const HashOutputSchema = z
  .object({
    entries: z
      .array(
        z
          .object({
            path: z.string().max(4096),
            exists: z.boolean(),
            bytes: z.number().int().nonnegative(),
            contentHash: z.string().nullable(),
          })
          .strict(),
      )
      .max(20),
  })
  .strict();

export class FsHashTool implements AgentTool<z.infer<typeof HashInputSchema>, z.infer<typeof HashOutputSchema>> {
  readonly id = "fs.hash";
  readonly risk = "read" as const;
  readonly operations = ["filesystem.read"] as const;
  readonly inputSchema = HashInputSchema;
  readonly outputSchema = HashOutputSchema;

  constructor(private readonly fs: ScopedFs) {}

  describe(): ToolDescription {
    return {
      id: this.id,
      title: "Content-hash files",
      purpose: "Compute sha256 content digests for up to 20 files; used for change detection and provenance.",
      inputShape: "{ paths: string[] }",
      outputShape: "{ entries: [{ path, exists, bytes, contentHash }] }",
      risk: "read",
      sideEffects: [],
      errorModes: ["target-missing", "outside-granted-folder"],
      examples: ['{"paths": ["/w/notes/a.md"]}'],
      supportsDryRun: false,
      supportsPagination: false,
      version: VERSION,
    };
  }

  async execute(input: z.infer<typeof HashInputSchema>, ctx: ToolExecutionContext): Promise<ToolResult<z.infer<typeof HashOutputSchema>>> {
    const entries: z.infer<typeof HashOutputSchema>["entries"] = [];
    for (const path of input.paths) {
      const stat = this.fs.stat("read", path);
      if (!stat.exists || !stat.isFile) {
        entries.push({ path: stat.realPath, exists: false, bytes: 0, contentHash: null });
        continue;
      }
      const read = this.fs.readText("read", stat.realPath, 10_485_760);
      entries.push({
        path: stat.realPath,
        exists: true,
        bytes: read.bytes,
        contentHash: read.contentHash,
      });
    }
    return {
      status: "ok",
      output: { entries },
      provenance: prov(input.paths[0] ?? "", "filesystem.read", ctx.now(), entries.map((entry) => entry.contentHash ?? "")),
      truncated: false,
      bytes: entries.length * 120,
    };
  }
}

/* ------------------------------------------------------------------ *
 * fs.tree
 * ------------------------------------------------------------------ */

const TreeInputSchema = z
  .object({
    root: z.string().min(1).max(4096),
    maxDepth: z.number().int().min(1).max(6).default(3),
    maxEntries: z.number().int().min(1).max(500).default(200),
    includeFiles: z.boolean().default(true),
  })
  .strict();

const TreeOutputSchema = z
  .object({
    rootPath: z.string().max(4096),
    entries: z
      .array(
        z
          .object({
            path: z.string().max(4096),
            depth: z.number().int().nonnegative(),
            kind: z.enum(["file", "directory"]),
            size: z.number().int().nonnegative(),
          })
          .strict(),
      )
      .max(500),
    truncated: z.boolean(),
    totalSeen: z.number().int().nonnegative(),
  })
  .strict();

export class FsTreeTool implements AgentTool<z.infer<typeof TreeInputSchema>, z.infer<typeof TreeOutputSchema>> {
  readonly id = "fs.tree";
  readonly risk = "read" as const;
  readonly operations = ["filesystem.list"] as const;
  readonly inputSchema = TreeInputSchema;
  readonly outputSchema = TreeOutputSchema;

  constructor(private readonly fs: ScopedFs) {}

  describe(): ToolDescription {
    return {
      id: this.id,
      title: "Directory tree",
      purpose: "Bounded hierarchical listing of a granted folder: depth and entry caps enforced.",
      inputShape: "{ root; maxDepth 1-6; maxEntries <=500; includeFiles }",
      outputShape: "{ rootPath, entries[{path,depth,kind,size}], truncated, totalSeen }",
      risk: "read",
      sideEffects: [],
      errorModes: ["target-missing", "output-limit-exceeded"],
      examples: ['{"root": "/w/notes", "maxDepth": 2}'],
      supportsDryRun: false,
      supportsPagination: true,
      version: VERSION,
    };
  }

  async execute(input: z.infer<typeof TreeInputSchema>, ctx: ToolExecutionContext): Promise<ToolResult<z.infer<typeof TreeOutputSchema>>> {
    const checked = this.fs.check("list", input.root);
    const entries: z.infer<typeof TreeOutputSchema>["entries"] = [];
    let totalSeen = 0;
    let truncated = false;

    const walk = (dir: string, depth: number): void => {
      if (ctx.signal.aborted || depth > input.maxDepth || truncated) {
        return;
      }
      const listing = this.fs.list("list", dir);
      for (const item of listing) {
        totalSeen += 1;
        if (entries.length >= input.maxEntries) {
          truncated = true;
          return;
        }
        const full = `${dir}/${item.name}`;
        if (item.isDirectory) {
          entries.push({ path: full, depth, kind: "directory", size: 0 });
          walk(full, depth + 1);
          continue;
        }
        if (input.includeFiles && item.isFile) {
          entries.push({ path: full, depth, kind: "file", size: item.size });
        }
      }
    };
    walk(checked.path, 0);

    if (truncated) {
      return {
        status: "partial",
        output: { rootPath: checked.path, entries, truncated, totalSeen },
        provenance: prov(checked.root, "filesystem.list", ctx.now(), []),
        truncated,
        bytes: entries.length * 90,
        warning: `entry cap ${input.maxEntries} reached`,
      };
    }
    return {
      status: "ok",
      output: { rootPath: checked.path, entries, truncated, totalSeen },
      provenance: prov(checked.root, "filesystem.list", ctx.now(), []),
      truncated,
      bytes: entries.length * 90,
    };
  }
}

/* ------------------------------------------------------------------ *
 * table.parse
 * ------------------------------------------------------------------ */

const TableInputSchema = z
  .object({
    path: z.string().min(1).max(4096),
    format: z.enum(["csv", "tsv"]).default("csv"),
    constraintsId: z.string().min(1).max(60).optional(),
    maxRows: z.number().int().min(1).max(TABLE_ANALYSIS_LIMITS.maxRows).default(5000),
  })
  .strict();

const TableOutputSchema = z
  .object({
    path: z.string().max(4096),
    format: z.enum(["csv", "tsv"]),
    headerRow: z.array(z.string().max(500)).max(2000),
    dataRowCount: z.number().int().nonnegative(),
    rejectedRowCount: z.number().int().nonnegative(),
    columnProfiles: z
      .array(
        z
          .object({
            name: z.string().max(500),
            inferredType: z.enum(["string", "integer", "float", "date", "boolean", "empty"]),
            filledCells: z.number().int().nonnegative(),
            emptyCells: z.number().int().nonnegative(),
            distinctValues: z.number().int().nonnegative(),
            numericSum: z.number().nullable(),
            numericMin: z.number().nullable(),
            numericMax: z.number().nullable(),
          })
          .strict(),
      )
      .max(2000),
    constraintsPassed: z.boolean().nullable(),
    constraintViolations: z.array(z.object({ rule: z.string(), detail: z.string() }).strict()).max(20),
    sampleRows: z.array(z.array(z.string().max(500)).max(50)).max(5),
  })
  .strict();

export class TableParseTool implements AgentTool<z.infer<typeof TableInputSchema>, z.infer<typeof TableOutputSchema>> {
  readonly id = "table.parse";
  readonly risk = "read" as const;
  readonly operations = ["filesystem.read"] as const;
  readonly inputSchema = TableInputSchema;
  readonly outputSchema = TableOutputSchema;

  constructor(private readonly fs: ScopedFs) {}

  describe(): ToolDescription {
    return {
      id: this.id,
      title: "Parse a CSV/TSV table",
      purpose: "Deterministic parse with quoting support, rejected-row reporting, per-column type profiles, and optional constraint evaluation.",
      inputShape: "{ path; format csv|tsv; constraintsId?; maxRows }",
      outputShape: "{ headerRow, dataRowCount, rejectedRowCount, columnProfiles[], constraintsPassed?, sampleRows[] }",
      risk: "read",
      sideEffects: [],
      errorModes: ["target-missing", "not-a-table", "output-limit-exceeded"],
      examples: ['{"path": "/w/data/invoices.csv", "constraintsId": "csv-invoices"}'],
      supportsDryRun: false,
      supportsPagination: true,
      version: VERSION,
    };
  }

  async execute(input: z.infer<typeof TableInputSchema>, ctx: ToolExecutionContext): Promise<ToolResult<z.infer<typeof TableOutputSchema>>> {
    const read = this.fs.readText("read", input.path, TABLE_ANALYSIS_LIMITS.maxFileBytes);
    const delimiter = input.format === "tsv" ? "\t" : ",";
    const parsed = parseDelimited(read.text, delimiter);

    const capped = parsed.rows.slice(0, input.maxRows);
    const rejected = parsed.rejected.slice(0, 200);

    const columnProfiles = buildProfiles(parsed.headers, capped);
    let constraintsPassed: boolean | null = null;
    let constraintViolations: { rule: string; detail: string }[] = [];
    if (input.constraintsId !== undefined) {
      const { resolveConstraints } = await import("@co-think/contracts");
      const bundle = resolveConstraints(input.constraintsId);
      if (bundle === null) {
        return fail("tool/invalid-arguments", "That constraint set does not exist.", `unknown constraintsId ${input.constraintsId}`);
      }
      const evaluation = evaluateConstraints(
        {
          format: input.format,
          delimiter,
          headers: parsed.headers,
          rows: capped,
          rejectedRows: rejected,
          totalRawLines: parsed.totalRawLines,
        },
        bundle,
      );
      constraintsPassed = evaluation.passed;
      constraintViolations = [...evaluation.violations.slice(0, 20)];
    }

    return {
      status: "ok",
      output: {
        path: read.realPath,
        format: input.format,
        headerRow: parsed.headers,
        dataRowCount: capped.length,
        rejectedRowCount: rejected.length,
        columnProfiles,
        constraintsPassed,
        constraintViolations,
        sampleRows: capped.slice(0, 5).map((row) => row.slice(0, 50).map((cell) => cell.slice(0, 500))),
      },
      provenance: prov(read.realPath, "filesystem.read", ctx.now(), [read.contentHash]),
      truncated: parsed.rows.length > input.maxRows,
      bytes: read.bytes,
    };
  }
}

/* ------------------------------------------------------------------ *
 * json.query
 * ------------------------------------------------------------------ */

const JsonInputSchema = z
  .object({
    path: z.string().min(1).max(4096),
    pointer: z.string().max(1000).default(""),
    schemaId: z.string().min(1).max(80).optional(),
  })
  .strict();

const JsonOutputSchema = z
  .object({
    path: z.string().max(4096),
    pointer: z.string().max(1000),
    found: z.boolean(),
    valueJson: z.string().max(262_144).nullable(),
    schemaValid: z.boolean().nullable(),
    schemaIssues: z.array(z.string().max(500)).max(10),
  })
  .strict();

export class JsonQueryTool implements AgentTool<z.infer<typeof JsonInputSchema>, z.infer<typeof JsonOutputSchema>> {
  readonly id = "json.query";
  readonly risk = "read" as const;
  readonly operations = ["filesystem.read"] as const;
  readonly inputSchema = JsonInputSchema;
  readonly outputSchema = JsonOutputSchema;

  constructor(private readonly fs: ScopedFs) {}

  describe(): ToolDescription {
    return {
      id: this.id,
      title: "Read JSON with a pointer",
      purpose: "Parse a JSON file, follow an RFC-6901-style pointer, optionally validate against a registered schema.",
      inputShape: "{ path; pointer?; schemaId? }",
      outputShape: "{ path, pointer, found, valueJson, schemaValid?, schemaIssues[] }",
      risk: "read",
      sideEffects: [],
      errorModes: ["target-missing", "invalid-json", "pointer-not-found"],
      examples: ['{"path": "/w/data/config.json", "pointer": "/server/port"}'],
      supportsDryRun: false,
      supportsPagination: false,
      version: VERSION,
    };
  }

  async execute(input: z.infer<typeof JsonInputSchema>, ctx: ToolExecutionContext): Promise<ToolResult<z.infer<typeof JsonOutputSchema>>> {
    const read = this.fs.readText("read", input.path, 10_485_760);
    let parsed: unknown;
    try {
      parsed = JSON.parse(read.text);
    } catch (error) {
      return fail("tool/invalid-arguments", "That file is not valid JSON.", `json parse failed: ${(error as Error).message.slice(0, 160)}`);
    }
    const resolved = followPointer(parsed, input.pointer);
    if (resolved === undefined && input.pointer !== "") {
      return {
        status: "ok",
        output: { path: read.realPath, pointer: input.pointer, found: false, valueJson: null, schemaValid: null, schemaIssues: [] },
        provenance: prov(read.realPath, "filesystem.read", ctx.now(), [read.contentHash]),
        truncated: false,
        bytes: 64,
      };
    }
    let schemaValid: boolean | null = null;
    const schemaIssues: string[] = [];
    if (input.schemaId !== undefined) {
      const { BUILTIN_JSON_SCHEMAS } = await import("@co-think/contracts");
      const schema = BUILTIN_JSON_SCHEMAS[input.schemaId];
      if (schema === undefined) {
        return fail("tool/invalid-arguments", "That schema is not registered.", `unknown schemaId ${input.schemaId}`);
      }
      const outcome = validateJsonSchema(resolved ?? parsed, schema);
      schemaValid = outcome.valid;
      for (const issue of outcome.issues.slice(0, 10)) {
        schemaIssues.push(`${issue.path} ${issue.keyword}: ${issue.message}`.slice(0, 500));
      }
    }
    const valueJson = JSON.stringify(resolved ?? parsed) ?? "null";
    if (valueJson.length > 262_144) {
      return fail("tool/output-limit-exceeded", "The JSON value is too large to return.", `${valueJson.length} bytes`);
    }
    return {
      status: "ok",
      output: { path: read.realPath, pointer: input.pointer, found: true, valueJson, schemaValid, schemaIssues },
      provenance: prov(read.realPath, "filesystem.read", ctx.now(), [read.contentHash]),
      truncated: false,
      bytes: valueJson.length,
    };
  }
}

/* ------------------------------------------------------------------ *
 * text.extract
 * ------------------------------------------------------------------ */

const TextInputSchema = z
  .object({
    path: z.string().min(1).max(4096),
    pattern: z.string().min(1).max(200),
    mode: z.enum(["regex", "contains"]).default("contains"),
    caseInsensitive: z.boolean().default(true),
    contextChars: z.number().int().min(0).max(400).default(60),
    maxMatches: z.number().int().min(1).max(100).default(20),
  })
  .strict();

const TextOutputSchema = z
  .object({
    path: z.string().max(4096),
    matches: z
      .array(
        z
          .object({
            lineNo: z.number().int().nonnegative(),
            excerpt: z.string().max(1000),
          })
          .strict(),
      )
      .max(100),
    truncated: z.boolean(),
    totalMatches: z.number().int().nonnegative(),
  })
  .strict();

export class TextExtractTool implements AgentTool<z.infer<typeof TextInputSchema>, z.infer<typeof TextOutputSchema>> {
  readonly id = "text.extract";
  readonly risk = "read" as const;
  readonly operations = ["filesystem.search"] as const;
  readonly inputSchema = TextInputSchema;
  readonly outputSchema = TextOutputSchema;

  constructor(private readonly fs: ScopedFs) {}

  describe(): ToolDescription {
    return {
      id: this.id,
      title: "Extract matching lines",
      purpose: "Find lines matching a pattern (regex or contains) in one file, with bounded excerpts.",
      inputShape: "{ path; pattern; mode regex|contains; caseInsensitive; contextChars; maxMatches }",
      outputShape: "{ path, matches[{lineNo,excerpt}], truncated, totalMatches }",
      risk: "read",
      sideEffects: [],
      errorModes: ["target-missing", "regex-invalid"],
      examples: ['{"path": "/w/log.txt", "pattern": "ERROR", "mode": "contains"}'],
      supportsDryRun: false,
      supportsPagination: true,
      version: VERSION,
    };
  }

  async execute(input: z.infer<typeof TextInputSchema>, ctx: ToolExecutionContext): Promise<ToolResult<z.infer<typeof TextOutputSchema>>> {
    const read = this.fs.readText("search", input.path, 5_242_880);
    let matcher: (line: string) => boolean;
    if (input.mode === "regex") {
      try {
        const regex = new RegExp(input.pattern, input.caseInsensitive ? "iu" : "u");
        matcher = (line) => regex.test(line);
      } catch {
        return fail("tool/invalid-arguments", "That search pattern is not a valid regular expression.", "regex compile failed");
      }
    } else {
      const needle = input.caseInsensitive ? input.pattern.toLowerCase() : input.pattern;
      matcher = (line) => (input.caseInsensitive ? line.toLowerCase().includes(needle) : line.includes(needle));
    }
    const lines = read.text.length === 0 ? [] : read.text.replace(/\r\n/gu, "\n").split("\n");
    const matches: z.infer<typeof TextOutputSchema>["matches"] = [];
    let totalMatches = 0;
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i]!;
      if (!matcher(line)) {
        continue;
      }
      totalMatches += 1;
      if (matches.length < input.maxMatches) {
        const start = Math.max(0, Math.floor((line.length - input.contextChars) / 2));
        matches.push({
          lineNo: i + 1,
          excerpt: line.slice(start, start + input.contextChars * 2).slice(0, 1000),
        });
      }
    }
    return {
      status: "ok",
      output: { path: read.realPath, matches, truncated: totalMatches > matches.length, totalMatches },
      provenance: prov(read.realPath, "filesystem.search", ctx.now(), [read.contentHash]),
      truncated: totalMatches > matches.length,
      bytes: matches.reduce((sum, match) => sum + match.excerpt.length, 0),
    };
  }
}

/* ------------------------------------------------------------------ *
 * Shared parsing helpers
 * ------------------------------------------------------------------ */

interface ParsedDelimited {
  readonly headers: string[];
  readonly rows: string[][];
  readonly rejected: { lineNo: number; reason: "column-count-mismatch" | "unterminated-quote" | "empty-line"; raw: string }[];
  readonly totalRawLines: number;
}

function parseDelimited(text: string, delimiter: string): ParsedDelimited {
  const rows: string[][] = [];
  const rejected: ParsedDelimited["rejected"] = [];
  let currentField = "";
  let currentRow: string[] = [];
  let inQuotes = false;
  let lineNo = 1;
  let totalRawLines = 0;

  const endLine = (): void => {
    totalRawLines += 1;
    currentRow.push(currentField);
    currentField = "";
    const isBlank = currentRow.every((cell) => cell.trim().length === 0);
    if (isBlank) {
      if (currentRow.length > 1) {
        rejected.push({ lineNo, reason: "empty-line", raw: "" });
      }
    } else {
      rows.push(currentRow);
    }
    currentRow = [];
    lineNo += 1;
  };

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
    if (ch === '"' && currentField.length === 0) {
      inQuotes = true;
      continue;
    }
    if (ch === delimiter) {
      currentRow.push(currentField);
      currentField = "";
      continue;
    }
    if (ch === "\n") {
      endLine();
      continue;
    }
    if (ch === "\r") {
      continue;
    }
    currentField += ch;
  }
  if (currentField.length > 0 || currentRow.length > 0) {
    endLine();
  }
  if (inQuotes) {
    rejected.push({ lineNo, reason: "unterminated-quote", raw: currentField.slice(0, 200) });
  }

  const headerRow = rows.shift() ?? [];
  const headers = headerRow.map((cell) => cell.trim());
  const width = headers.length;
  const consistent: string[][] = [];
  for (const row of rows) {
    if (width > 0 && row.length !== width) {
      rejected.push({ lineNo: 0, reason: "column-count-mismatch", raw: row.join(delimiter).slice(0, 200) });
      continue;
    }
    consistent.push(row);
  }
  return { headers, rows: consistent, rejected, totalRawLines };
}

function buildProfiles(headers: readonly string[], rows: readonly string[][]): z.infer<typeof TableOutputSchema>["columnProfiles"] {
  return headers.map((name, index) => {
    const values = rows.map((row) => row[index] ?? "").filter((value) => value.trim().length > 0);
    const distinct = new Set<string>();
    for (const value of values.slice(0, TABLE_ANALYSIS_LIMITS.maxDistinctSample)) {
      distinct.add(value);
    }
    const numericValues = values.filter(isNumericLike).map(Number);
    return {
      name,
      inferredType: inferColumnType(values),
      filledCells: values.length,
      emptyCells: rows.length - values.length,
      distinctValues: distinct.size,
      numericSum: numericValues.length > 0 ? Number(numericValues.reduce((sum, value) => sum + value, 0).toFixed(4)) : null,
      numericMin: numericValues.length > 0 ? Math.min(...numericValues) : null,
      numericMax: numericValues.length > 0 ? Math.max(...numericValues) : null,
    };
  });
}

function followPointer(value: unknown, pointer: string): unknown | undefined {
  if (pointer === "" || pointer === "/") {
    return value;
  }
  let cursor: unknown = value;
  for (const rawToken of pointer.split("/").slice(1)) {
    const token = rawToken.replace(/~1/gu, "/").replace(/~0/gu, "~");
    if (cursor !== null && typeof cursor === "object" && !Array.isArray(cursor)) {
      const record = cursor as Record<string, unknown>;
      if (!(token in record)) {
        return undefined;
      }
      cursor = record[token];
      continue;
    }
    if (Array.isArray(cursor)) {
      const index = Number(token);
      if (!Number.isInteger(index) || index < 0 || index >= cursor.length) {
        return undefined;
      }
      cursor = cursor[index];
      continue;
    }
    return undefined;
  }
  return cursor;
}
