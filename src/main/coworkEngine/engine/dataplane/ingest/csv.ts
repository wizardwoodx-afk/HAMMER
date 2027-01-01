/**
 * @cowork/engine — dataplane: RFC4180-style delimited-text parser.
 *
 * A hand-rolled state machine — no dependencies, no I/O — handling quoted
 * fields with doubled-quote escapes, embedded delimiters and newlines, CR/LF
 * endings, BOM stripping and ragged rows. Resource caps are enforced while
 * scanning so a pathological payload cannot exhaust memory. Type inference is
 * deliberately NOT done here: the parser returns raw string cells.
 */

import type { DataplaneLimits, SchemaWarning } from "../types";
import { DEFAULT_DATAPLANE_LIMITS } from "../types";
import { dataError, DATA_ERROR_CODES } from "../errors";
import { detectHeader, normalizeColumnNames, sniffDelimiter } from "./detect";

/** Options for {@link parseDelimited}. */
export interface CsvParseOptions {
  /** Force a single-character delimiter; omitted = sniff among , tab ; |. */
  readonly delimiter?: string;
  /** Force a quote character (default `"`; empty disables quoting). */
  readonly quote?: string;
  /** Treat the first row as a header (default: detect). */
  readonly hasHeader?: boolean;
  /** Reject ragged rows instead of padding with null. */
  readonly strictRagged?: boolean;
  /** Optional resource limits override. */
  readonly limits?: Partial<DataplaneLimits>;
}

/** Raw result of parsing delimited text. */
export interface CsvParseResult {
  readonly columns: readonly string[];
  readonly rows: readonly (readonly (string | null)[])[];
  readonly delimiter: string;
  readonly hasHeader: boolean;
  readonly headerConfidence: number;
  readonly warnings: readonly SchemaWarning[];
}

/** Strip a UTF-8 BOM if present. */
export function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

/**
 * Parse delimited text into raw string rows using a four-state scanner.
 * Embedded delimiters, quotes and newlines survive by construction.
 */
export function parseDelimited(text: string, options: CsvParseOptions = {}): CsvParseResult {
  const limits = { ...DEFAULT_DATAPLANE_LIMITS, ...(options.limits ?? {}) };
  if (text.length > limits.maxInputChars) {
    throw dataError(DATA_ERROR_CODES.limitExceeded, "input exceeds the character budget", {
      length: text.length,
      max: limits.maxInputChars,
    });
  }
  const body = stripBom(text);
  const delimiter =
    options.delimiter !== undefined && options.delimiter.length === 1
      ? options.delimiter
      : sniffDelimiter(body.slice(0, 64_000)).delimiter;
  const quote = options.quote ?? '"';

  const rows: (string | null)[][] = [];
  let current: (string | null)[] = [];
  let fieldBuf = "";
  let inQuotes = false;
  let sawAny = false;

  const pushField = (): void => {
    if (current.length >= limits.maxColumns) {
      throw dataError(DATA_ERROR_CODES.limitExceeded, "column count exceeds the configured cap", {
        max: limits.maxColumns,
      });
    }
    current.push(fieldBuf);
    fieldBuf = "";
    sawAny = true;
  };
  const pushRow = (): void => {
    pushField();
    if (current.length === 1 && current[0] === "" && rows.length > 0) {
      current = [];
      return;
    }
    if (current.length === 1 && current[0] === "") current = [];
    rows.push(current);
    if (rows.length > limits.maxRows) {
      throw dataError(DATA_ERROR_CODES.limitExceeded, "row count exceeds the configured cap", {
        max: limits.maxRows,
      });
    }
    current = [];
    sawAny = false;
  };

  let i = 0;
  const n = body.length;
  while (i < n) {
    const ch = body[i];
    if (ch === undefined) break;
    if (inQuotes) {
      if (quote.length > 0 && ch === quote) {
        if (body[i + 1] === quote) {
          fieldBuf += quote;
          i += 2;
        } else {
          inQuotes = false;
          i++;
        }
      } else {
        fieldBuf += ch;
        i++;
      }
      continue;
    }
    if (quote.length > 0 && ch === quote && fieldBuf.length === 0) {
      inQuotes = true;
      i++;
      continue;
    }
    if (ch === delimiter) {
      pushField();
      i++;
      continue;
    }
    if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && body[i + 1] === "\n") i++;
      pushRow();
      i++;
      continue;
    }
    fieldBuf += ch;
    i++;
  }
  if (fieldBuf.length > 0 || current.length > 0 || sawAny) pushRow();

  let width = 0;
  for (const row of rows) width = Math.max(width, row.length);
  const expectedWidth = rows[0]?.length ?? 0;
  const warnings: SchemaWarning[] = [];
  const strict = options.strictRagged ?? false;
  const normalized: (string | null)[][] = [];
  for (const row of rows) {
    if (strict && row.length !== expectedWidth) {
      throw dataError(
        DATA_ERROR_CODES.parse,
        `row ${String(normalized.length + 1)} has ${String(row.length)} cells, expected ${String(expectedWidth)}`,
        { row: normalized.length + 1, width: expectedWidth },
      );
    }
    if (row.length !== width && !strict) {
      warnings.push({
        column: `row_${String(normalized.length + 1)}`,
        code: "mixed_types",
        detail: "ragged row was padded with nulls",
      });
    }
    const padded: (string | null)[] = new Array(width);
    for (let c = 0; c < width; c++) {
      const cell = row[c];
      padded[c] = cell === undefined || cell === "" ? null : cell;
    }
    normalized.push(padded);
  }

  let hasHeader = options.hasHeader ?? false;
  let headerConfidence = 0;
  let names: readonly string[];
  if (hasHeader === false && options.hasHeader === undefined) {
    const probe = detectHeader(normalized[0] ?? [], normalized[1]);
    hasHeader = probe.isHeader;
    headerConfidence = probe.confidence;
  }
  if (hasHeader) {
    names = normalizeColumnNames(normalized[0] ?? [], width);
    if (normalized.length > 0) normalized.shift();
  } else {
    names = normalizeColumnNames(new Array<null>(width).fill(null), width);
  }

  return {
    columns: names,
    rows: normalized,
    delimiter,
    hasHeader,
    headerConfidence,
    warnings,
  };
}

/** Parse comma-delimited text. */
export function parseCsv(text: string, options: CsvParseOptions = {}): CsvParseResult {
  return parseDelimited(text, options);
}

/** Parse tab-separated text with the delimiter and quote pinned. */
export function parseTsv(
  text: string,
  options: Omit<CsvParseOptions, "delimiter" | "quote"> = {},
): CsvParseResult {
  return parseDelimited(text, { ...options, delimiter: "\t", quote: '"' });
}

/**
 * Serialize row-shaped data back to delimited text: quote only when needed,
 * double embedded quotes, CRLF row endings — the inverse of the happy path.
 */
export function toCsvText(
  columns: readonly string[],
  rows: readonly (readonly (string | number | boolean | null)[])[],
  delimiter = ",",
): string {
  const escape = (value: string): string =>
    value.includes(delimiter) || value.includes('"') || /[\n\r]/.test(value)
      ? `"${value.replace(/"/g, '""')}"`
      : value;
  const render = (value: string | number | boolean | null): string => {
    if (value === null) return "";
    if (typeof value === "number") return String(value);
    if (typeof value === "boolean") return value ? "true" : "false";
    return escape(value);
  };
  const lines: string[] = [columns.map(render).join(delimiter)];
  for (const row of rows) lines.push(row.map(render).join(delimiter));
  return `${lines.join("\r\n")}\r\n`;
}
