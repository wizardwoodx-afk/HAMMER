/**
 * Table contracts: CSV/TSV parsing DTOs, deterministic column analysis,
 * and table constraint bundles used by verification and the table tool.
 */

import { z } from "zod/v3";

export const TABLE_FORMATS = ["csv", "tsv"] as const;
export type TableFormat = (typeof TABLE_FORMATS)[number];

export const TableCellSchema = z.string().max(20_000);
export type TableCell = z.infer<typeof TableCellSchema>;

export const ParsedTableSchema = z
  .object({
    format: z.enum(TABLE_FORMATS),
    delimiter: z.string().min(1).max(1),
    headers: z.array(z.string().max(500)).max(2000),
    rows: z.array(z.array(TableCellSchema).max(2000)).max(200_000),
    rejectedRows: z
      .array(
        z
          .object({
            lineNo: z.number().int().positive(),
            reason: z.enum(["column-count-mismatch", "unterminated-quote", "empty-line", "invalid-encoding"]),
            raw: z.string().max(2000),
          })
          .strict(),
      )
      .max(1000),
    totalRawLines: z.number().int().nonnegative(),
  })
  .strict();
export type ParsedTable = z.infer<typeof ParsedTableSchema>;

export type ColumnType = "string" | "integer" | "float" | "date" | "boolean" | "empty";

export interface ColumnProfile {
  readonly name: string;
  readonly index: number;
  readonly inferredType: ColumnType;
  readonly filledCells: number;
  readonly emptyCells: number;
  readonly distinctValues: number;
  readonly minLength: number;
  readonly maxLength: number;
  readonly numericSum: number | null;
  readonly numericMin: number | null;
  readonly numericMax: number | null;
  readonly integerLike: boolean;
}

export interface TableSummary {
  readonly format: TableFormat;
  readonly columnCount: number;
  readonly dataRowCount: number;
  readonly rejectedRowCount: number;
  readonly columns: readonly ColumnProfile[];
  readonly duplicateFullRows: number;
  readonly warnings: readonly string[];
}

export interface TableConstraintBundle {
  readonly id: string;
  readonly requiredColumns?: readonly string[];
  readonly numericColumns?: readonly string[];
  readonly dateColumns?: readonly string[];
  readonly minRows?: number;
  readonly maxRows?: number;
  readonly exactColumnCount?: number;
  readonly uniqueColumns?: readonly string[];
  readonly noDuplicateRows?: boolean;
  readonly rejectEmptyCellsIn?: readonly string[];
}

/**
 * Deterministic constraint bundles (versioned). Verification resolves a
 * constraintsId here; unknown ids fail closed.
 */
export const TABLE_CONSTRAINT_BUNDLES: Readonly<Record<string, TableConstraintBundle>> = {
  "csv-basic": { id: "csv-basic", minRows: 1 },
  "csv-generic": { id: "csv-generic" },
  "csv-invoices": {
    id: "csv-invoices",
    requiredColumns: ["invoice_id", "amount"],
    numericColumns: ["amount"],
    minRows: 1,
    uniqueColumns: ["invoice_id"],
  },
  "csv-totals": { id: "csv-totals", requiredColumns: ["total"], numericColumns: ["total"], minRows: 1 },
  "csv-contacts": {
    id: "csv-contacts",
    requiredColumns: ["name"],
    rejectEmptyCellsIn: ["name"],
    minRows: 1,
  },
  "tsv-basic": { id: "tsv-basic", minRows: 1 },
};

export function resolveConstraints(constraintsId: string): TableConstraintBundle | null {
  return TABLE_CONSTRAINT_BUNDLES[constraintsId] ?? null;
}

export const TABLE_ANALYSIS_LIMITS = {
  maxRows: 200_000,
  maxColumns: 2000,
  maxCellChars: 20_000,
  maxFileBytes: 52_428_800,
  maxDistinctSample: 10_000,
} as const;

export function isNumericLike(value: string): boolean {
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return false;
  }
  return /^[-+]?\d+(\.\d+)?([eE][-+]?\d+)?$/u.test(trimmed);
}

export function isIntegerLike(value: string): boolean {
  return /^[-+]?\d+$/u.test(value.trim());
}

export function isDateLike(value: string): boolean {
  const trimmed = value.trim();
  return (
    /^\d{4}-\d{2}-\d{2}$/u.test(trimmed) ||
    /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2})?/u.test(trimmed)
  );
}

export function isBooleanLike(value: string): boolean {
  const lowered = value.trim().toLowerCase();
  return lowered === "true" || lowered === "false" || lowered === "yes" || lowered === "no";
}

/** Infer the dominant column type deterministically from sampled cells. */
export function inferColumnType(values: readonly string[]): ColumnType {
  const filled = values.filter((value) => value.trim().length > 0);
  if (filled.length === 0) {
    return "empty";
  }
  const samples = filled.slice(0, 1000);
  if (samples.every(isIntegerLike)) {
    return "integer";
  }
  if (samples.every(isNumericLike)) {
    return "float";
  }
  if (samples.every(isDateLike)) {
    return "date";
  }
  if (samples.every(isBooleanLike)) {
    return "boolean";
  }
  return "string";
}

export interface TableCheckOutcome {
  readonly passed: boolean;
  readonly violations: readonly { readonly rule: string; readonly detail: string }[];
}

export function evaluateConstraints(table: ParsedTable, bundle: TableConstraintBundle): TableCheckOutcome {
  const violations: { rule: string; detail: string }[] = [];
  const headers = table.headers;

  if (bundle.exactColumnCount !== undefined && headers.length !== bundle.exactColumnCount) {
    violations.push({ rule: "exact-column-count", detail: `${headers.length} columns != ${bundle.exactColumnCount}` });
  }
  for (const column of bundle.requiredColumns ?? []) {
    if (!headers.includes(column)) {
      violations.push({ rule: "required-column", detail: `missing "${column}"` });
    }
  }
  if (bundle.minRows !== undefined && table.rows.length < bundle.minRows) {
    violations.push({ rule: "min-rows", detail: `${table.rows.length} rows < ${bundle.minRows}` });
  }
  if (bundle.maxRows !== undefined && table.rows.length > bundle.maxRows) {
    violations.push({ rule: "max-rows", detail: `${table.rows.length} rows > ${bundle.maxRows}` });
  }
  for (const column of bundle.numericColumns ?? []) {
    const index = headers.indexOf(column);
    if (index < 0) {
      violations.push({ rule: "numeric-column", detail: `"${column}" absent` });
      continue;
    }
    for (const [rowIndex, row] of table.rows.entries()) {
      const cell = row[index];
      if (cell !== undefined && cell.trim().length > 0 && !isNumericLike(cell)) {
        violations.push({ rule: "numeric-column", detail: `row ${rowIndex + 1}: "${column}" not numeric` });
        break;
      }
    }
  }
  for (const column of bundle.dateColumns ?? []) {
    const index = headers.indexOf(column);
    if (index < 0) {
      violations.push({ rule: "date-column", detail: `"${column}" absent` });
      continue;
    }
    for (const [rowIndex, row] of table.rows.entries()) {
      const cell = row[index];
      if (cell !== undefined && cell.trim().length > 0 && !isDateLike(cell)) {
        violations.push({ rule: "date-column", detail: `row ${rowIndex + 1}: "${column}" not a date` });
        break;
      }
    }
  }
  for (const column of bundle.rejectEmptyCellsIn ?? []) {
    const index = headers.indexOf(column);
    if (index < 0) {
      violations.push({ rule: "no-empty-cells", detail: `"${column}" absent` });
      continue;
    }
    const empties = table.rows.filter((row) => (row[index] ?? "").trim().length === 0).length;
    if (empties > 0) {
      violations.push({ rule: "no-empty-cells", detail: `"${column}" has ${empties} empty cells` });
    }
  }
  for (const column of bundle.uniqueColumns ?? []) {
    const index = headers.indexOf(column);
    if (index < 0) {
      violations.push({ rule: "unique-column", detail: `"${column}" absent` });
      continue;
    }
    const seen = new Set<string>();
    for (const [rowIndex, row] of table.rows.entries()) {
      const cell = row[index] ?? "";
      if (seen.has(cell)) {
        violations.push({ rule: "unique-column", detail: `row ${rowIndex + 1}: duplicate "${cell.slice(0, 40)}" in "${column}"` });
        break;
      }
      seen.add(cell);
    }
  }
  if (bundle.noDuplicateRows === true) {
    const seen = new Set<string>();
    for (const [rowIndex, row] of table.rows.entries()) {
      const key = row.join("\u001f");
      if (seen.has(key)) {
        violations.push({ rule: "no-duplicate-rows", detail: `row ${rowIndex + 1} duplicates an earlier row` });
        break;
      }
      seen.add(key);
    }
  }
  return { passed: violations.length === 0, violations };
}
