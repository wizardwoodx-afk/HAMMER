/**
 * @cowork/engine — dataplane: schema inference and casting.
 *
 * Raw cells are strings or loose scalars; this module decides what each
 * column is and builds a typed frame. Datetime probing accepts exactly a
 * small set of tagged machine formats (no locale-dependent Date.parse), and
 * per-column majority voting uses a fixed priority so ID-like numeric
 * columns do not flip to dates. Cast failures become null with honest
 * warnings — they never crash the ingest.
 */

import type {
  CellValue,
  ColumnKind,
  ColumnMeta,
  DataplaneLimits,
  IngestResult,
  SchemaWarning,
} from "./types";
import { DEFAULT_DATAPLANE_LIMITS } from "./types";
import { createFrame, packColumn, renderCellToString } from "./frame";
import type { DataColumn, DataFrame } from "./frame";
import { dataError, DATA_ERROR_CODES } from "./errors";

const NULL_TOKENS: ReadonlySet<string> = new Set(["", "null", "n/a", "na", "none", "nan"]);
const TRUE_TOKENS: ReadonlySet<string> = new Set(["true", "yes", "t", "y"]);
const FALSE_TOKENS: ReadonlySet<string> = new Set(["false", "no", "f", "n"]);

function isNullToken(text: string): boolean {
  return NULL_TOKENS.has(text.trim().toLowerCase());
}

/** Parse a boolean-ish token; non-matching text yields null. */
export function parseBooleanToken(text: string): boolean | null {
  const token = text.trim().toLowerCase();
  if (TRUE_TOKENS.has(token)) return true;
  if (FALSE_TOKENS.has(token)) return false;
  return null;
}

function parseNumberToken(text: string): number | null {
  const trimmed = text.trim();
  if (trimmed.length === 0) return null;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : null;
}

/** A successful datetime probe carries its matched format tag. */
export interface DatetimeProbe {
  readonly millis: number | null;
  readonly format: string | null;
}

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const ISO_DATETIME =
  /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(Z|[+-]\d{2}:?\d{2})?$/;
const COMPACT_DATE = /^(\d{4})(\d{2})(\d{2})$/;

function daysInMonth(year: number, month: number): number {
  if ([1, 3, 5, 7, 8, 10, 12].includes(month)) return 31;
  if ([4, 6, 9, 11].includes(month)) return 30;
  if (month === 2) {
    return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0 ? 29 : 28;
  }
  return 0;
}

function utcFrom(
  year: number,
  month: number,
  day: number,
  hour = 0,
  minute = 0,
  second = 0,
  ms = 0,
  offset?: string,
): number {
  if (month < 1 || month > 12) return Number.NaN;
  if (day < 1 || day > daysInMonth(year, month)) return Number.NaN;
  if (hour > 23 || minute > 59 || second > 59) return Number.NaN;
  const base = Date.UTC(year, month - 1, day, hour, minute, second, ms);
  if (Number.isNaN(base)) return Number.NaN;
  if (offset === undefined || offset === "Z") return base;
  const match = /^([+-])(\d{2}):?(\d{2})$/.exec(offset);
  if (match === null) return base;
  const sign = match[1] === "-" ? -1 : 1;
  const hours = Number(match[2]);
  const minutes = Number(match[3]);
  return base - sign * (hours * 3_600_000 + minutes * 60_000);
}

/** Probe a text cell for a supported datetime format. */
export function probeDatetime(text: string): DatetimeProbe {
  const trimmed = text.trim();
  if (trimmed.length < 6) return { millis: null, format: null };
  const isoDate = ISO_DATE.exec(trimmed);
  if (isoDate !== null) {
    const millis = utcFrom(Number(isoDate[1]), Number(isoDate[2]), Number(isoDate[3]));
    if (!Number.isNaN(millis)) return { millis, format: "iso_date" };
  }
  const isoDt = ISO_DATETIME.exec(trimmed);
  if (isoDt !== null) {
    const fraction = isoDt[7];
    const millis = fraction !== undefined ? Number(fraction.padEnd(3, "0")) : 0;
    const parsed = utcFrom(
      Number(isoDt[1]),
      Number(isoDt[2]),
      Number(isoDt[3]),
      Number(isoDt[4]),
      Number(isoDt[5]),
      Number(isoDt[6] ?? 0),
      millis,
      isoDt[8],
    );
    if (!Number.isNaN(parsed)) return { millis: parsed, format: "iso_datetime" };
  }
  const compact = COMPACT_DATE.exec(trimmed);
  if (compact !== null) {
    const millis = utcFrom(Number(compact[1]), Number(compact[2]), Number(compact[3]));
    if (!Number.isNaN(millis)) return { millis, format: "compact_date" };
  }
  return { millis: null, format: null };
}

/** Per-column inference result. */
export interface ColumnInference {
  readonly name: string;
  readonly kind: ColumnKind;
  readonly confidence: number;
  readonly totalValues: number;
  readonly nullCount: number;
  readonly votes: Readonly<Record<string, number>>;
}

function classifyValue(raw: string | number | boolean | null): readonly ColumnKind[] {
  if (raw === null) return [];
  if (typeof raw === "boolean") return ["boolean"];
  if (typeof raw === "number") return ["number"];
  const text = String(raw);
  if (isNullToken(text)) return [];
  const candidates: ColumnKind[] = [];
  if (parseBooleanToken(text) !== null) candidates.push("boolean");
  if (parseNumberToken(text) !== null) candidates.push("number");
  if (probeDatetime(text).millis !== null) candidates.push("datetime");
  if (candidates.length === 0) candidates.push("string");
  return candidates;
}

const KIND_PRIORITY: readonly ColumnKind[] = ["number", "datetime", "boolean", "string", "null"];

/** Infer one column's kind via majority voting with a fixed tie-break order. */
export function inferColumnKind(
  name: string,
  values: readonly (string | number | boolean | null)[],
): ColumnInference {
  const votes = new Map<ColumnKind, number>();
  let nullCount = 0;
  const total = values.length;
  for (const raw of values) {
    if (raw === null || (typeof raw === "string" && isNullToken(raw))) {
      nullCount++;
      continue;
    }
    for (const kind of classifyValue(raw)) votes.set(kind, (votes.get(kind) ?? 0) + 1);
  }
  const nonNull = total - nullCount;
  let best: ColumnKind = nonNull === 0 ? "null" : "string";
  let bestVotes = -1;
  for (const kind of KIND_PRIORITY) {
    const count = votes.get(kind) ?? 0;
    if (count > bestVotes) {
      best = kind;
      bestVotes = count;
    }
  }
  return {
    name,
    kind: best,
    confidence: nonNull === 0 ? 1 : bestVotes / nonNull,
    totalValues: total,
    nullCount,
    votes: Object.fromEntries([...votes.entries()]),
  };
}

/** Whole-frame inference result. */
export interface InferredSchema {
  readonly schema: readonly ColumnMeta[];
  readonly inferences: readonly ColumnInference[];
  readonly warnings: readonly SchemaWarning[];
}

/** Infer the schema of a raw row set, emitting honest quality warnings. */
export function inferSchema(
  names: readonly string[],
  rows: readonly (readonly (string | number | boolean | null)[])[],
): InferredSchema {
  const schema: ColumnMeta[] = [];
  const inferences: ColumnInference[] = [];
  const warnings: SchemaWarning[] = [];
  for (let c = 0; c < names.length; c++) {
    const name = names[c] ?? `col_${String(c + 1)}`;
    const values = rows.map((row) => row[c] ?? null);
    const inference = inferColumnKind(name, values);
    inferences.push(inference);
    schema.push({ name, kind: inference.kind });
    if (inference.totalValues > 0 && inference.nullCount === inference.totalValues) {
      warnings.push({ column: name, code: "empty_column", detail: "every cell is null" });
      continue;
    }
    if (inference.kind !== "null" && inference.confidence < 0.8) {
      warnings.push({
        column: name,
        code: "low_confidence",
        detail: `kind '${inference.kind}' won with confidence ${inference.confidence.toFixed(2)}`,
      });
    }
    const totalVotes = Object.values(inference.votes).reduce((a, b) => a + b, 0);
    for (const [kind, count] of Object.entries(inference.votes)) {
      if (kind !== inference.kind && totalVotes > 0 && count >= 0.2 * totalVotes) {
        warnings.push({
          column: name,
          code: "mixed_types",
          detail: `${Math.round((count / totalVotes) * 100)}% of values also look like '${kind}'`,
        });
        break;
      }
    }
  }
  return { schema, inferences, warnings };
}

function castRawValue(kind: ColumnKind, raw: string | number | boolean | null): CellValue {
  if (raw === null) return null;
  switch (kind) {
    case "number":
      if (typeof raw === "number") return raw;
      if (typeof raw === "boolean") return raw ? 1 : 0;
      return parseNumberToken(String(raw));
    case "datetime":
      if (typeof raw === "number") return raw;
      return typeof raw === "string" ? probeDatetime(raw).millis : null;
    case "boolean":
      if (typeof raw === "boolean") return raw;
      if (typeof raw === "number") return raw !== 0;
      return parseBooleanToken(String(raw));
    case "string":
      return typeof raw === "string" ? (raw.length === 0 ? null : raw) : renderCellToString(raw);
    case "null":
      return null;
  }
}

/**
 * Build a typed frame from raw rows. The number of columns is bounded, and
 * every cast failure is counted so ingestion can report it rather than hide it.
 */
export function buildFrameFromRaw(
  names: readonly string[],
  rows: readonly (readonly (string | number | boolean | null)[])[],
  limits: DataplaneLimits = DEFAULT_DATAPLANE_LIMITS,
): IngestResult {
  if (names.length > limits.maxColumns) {
    throw dataError(DATA_ERROR_CODES.limitExceeded, "column count exceeds the configured cap", {
      count: names.length,
      max: limits.maxColumns,
    });
  }
  if (rows.length > limits.maxRows) {
    throw dataError(DATA_ERROR_CODES.limitExceeded, "row count exceeds the configured cap", {
      count: rows.length,
      max: limits.maxRows,
    });
  }
  const inferred = inferSchema(names, rows);
  const columns: DataColumn[] = [];
  const warnings = [...inferred.warnings];
  for (let c = 0; c < inferred.schema.length; c++) {
    const meta = inferred.schema[c];
    if (meta === undefined) continue;
    const values: CellValue[] = new Array(rows.length);
    let failures = 0;
    for (let r = 0; r < rows.length; r++) {
      const raw = rows[r]?.[c] ?? null;
      const cast = castRawValue(meta.kind, raw);
      if (cast === null && raw !== null) failures++;
      values[r] = cast;
    }
    columns.push(packColumn(meta.name, meta.kind, values));
    if (failures > 0) {
      warnings.push({
        column: meta.name,
        code: "cast_failures",
        detail: `${String(failures)} of ${String(rows.length)} cells became null`,
      });
    }
  }
  return {
    frame: createFrame(inferred.schema, columns, limits),
    schema: inferred.schema,
    warnings,
    rows: rows.length,
    columns: inferred.schema.length,
  };
}

/** Outcome of a post-hoc column cast. */
export interface CastOutcome {
  readonly frame: DataFrame;
  readonly warnings: readonly SchemaWarning[];
  readonly converted: number;
  readonly lost: number;
}

/** Convert one column to another kind, counting values lost to null. */
export function castColumn(frame: DataFrame, name: string, target: ColumnKind): CastOutcome {
  const column = frame.column(name);
  if (column === undefined) {
    throw dataError(DATA_ERROR_CODES.notFound, `unknown column: ${name}`);
  }
  if (target === column.kind) return { frame, warnings: [], converted: 0, lost: 0 };
  const values: CellValue[] = new Array(column.length);
  let converted = 0;
  let lost = 0;
  for (let i = 0; i < column.length; i++) {
    const source = column.at(i);
    if (source === null) {
      values[i] = null;
      continue;
    }
    let out: CellValue = null;
    if (target === "string") {
      out =
        column.kind === "datetime" && typeof source === "number"
          ? new Date(source).toISOString()
          : renderCellToString(source);
    } else if (target === "number") {
      out =
        typeof source === "number"
          ? source
          : typeof source === "boolean"
            ? source
              ? 1
              : 0
            : typeof source === "string"
              ? parseNumberToken(source)
              : null;
    } else if (target === "datetime") {
      out = typeof source === "number" ? source : typeof source === "string" ? probeDatetime(source).millis : null;
    } else if (target === "boolean") {
      out =
        typeof source === "boolean"
          ? source
          : typeof source === "number"
            ? source !== 0
            : typeof source === "string"
              ? parseBooleanToken(source)
              : null;
    }
    if (out === null) lost++;
    else converted++;
    values[i] = out;
  }
  const warnings: SchemaWarning[] = [];
  if (lost > 0) {
    warnings.push({
      column: name,
      code: "lossy_cast",
      detail: `${String(lost)} of ${String(column.length)} values became null`,
    });
  }
  return {
    frame: frame.withColumns([packColumn(name, target, values)]),
    warnings,
    converted,
    lost,
  };
}
