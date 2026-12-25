/**
 * @cowork/engine — dataplane: checksummed text columnar format.
 *
 * A self-contained serialization: a magic header carrying CRC-32 + payload
 * length, followed by a canonical JSON payload of typed columns. Integrity is
 * verified BEFORE parsing, so a truncated or corrupted file fails with a
 * `data.storage` error rather than producing a corrupt frame. No filesystem
 * access lives here: bundles cross the boundary as strings.
 */

import type { CellValue, ColumnKind, ColumnMeta, DataplaneLimits } from "../types";
import { COLUMN_KINDS, DEFAULT_DATAPLANE_LIMITS } from "../types";
import { stableStringify } from "../../shared/json";
import { createFrame, packColumn, renderCellToString } from "../frame";
import type { DataFrame } from "../frame";
import { crc32Hex } from "./checksum";
import { dataError, DATA_ERROR_CODES } from "../errors";

/** Magic prefix and format version stamped on line 1. */
export const COLUMNAR_MAGIC = "COWORK-DATAPLANE-COLUMNAR/1";

const FORMAT_VERSION = 1;
const FORMAT_NAME = "cowork-columnar";

interface SerializedColumn {
  readonly kind: ColumnKind;
  readonly values: readonly (number | string | boolean | null)[];
}

interface SerializedPayload {
  readonly format: string;
  readonly version: number;
  readonly name: string;
  readonly rowCount: number;
  readonly schema: readonly ColumnMeta[];
  readonly columns: Readonly<Record<string, SerializedColumn>>;
  readonly createdAt: number;
  readonly meta: Readonly<Record<string, string | number | boolean>>;
}

/** Options for {@link writeColumnar}. */
export interface WriteColumnarOptions {
  readonly name: string;
  /** Injected creation timestamp; the module never reads a clock itself. */
  readonly createdAt: number;
  readonly meta?: Readonly<Record<string, string | number | boolean>>;
}

/** Result of {@link readColumnar}. */
export interface ReadColumnarOutcome {
  readonly frame: DataFrame;
  readonly name: string;
  readonly checksum: string;
  readonly createdAt: number;
  readonly meta: Readonly<Record<string, string | number | boolean>>;
}

function serializeCell(cell: CellValue, kind: ColumnKind): number | string | boolean | null {
  if (cell === null) return null;
  switch (kind) {
    case "boolean":
      return cell === true ? 1 : 0;
    case "datetime":
      return typeof cell === "number" ? cell : null;
    default:
      return cell;
  }
}

function deserializeCell(raw: number | string | boolean | null, kind: ColumnKind): CellValue {
  if (raw === null) return null;
  switch (kind) {
    case "boolean":
      return typeof raw === "number" ? raw !== 0 : typeof raw === "boolean" ? raw : null;
    case "number":
    case "datetime":
      return typeof raw === "number" && Number.isFinite(raw) ? raw : null;
    case "string":
      return typeof raw === "string" ? raw : renderCellToString(raw);
    case "null":
      return null;
  }
}

/** Serialize a frame into the checksummed columnar text format. */
export function writeColumnar(
  frame: DataFrame,
  options: WriteColumnarOptions,
  _limits: DataplaneLimits = DEFAULT_DATAPLANE_LIMITS,
): string {
  const columns: Record<string, SerializedColumn> = {};
  for (const meta of frame.schema) {
    const column = frame.column(meta.name);
    if (column === undefined) {
      throw dataError(DATA_ERROR_CODES.internal, `missing column '${meta.name}'`);
    }
    const values: (number | string | boolean | null)[] = new Array(frame.rowCount);
    for (let i = 0; i < frame.rowCount; i++) {
      values[i] = serializeCell(column.at(i), meta.kind);
    }
    columns[meta.name] = { kind: meta.kind, values };
  }
  const payload: SerializedPayload = {
    format: FORMAT_NAME,
    version: FORMAT_VERSION,
    name: options.name,
    rowCount: frame.rowCount,
    schema: frame.schema.map((meta) => ({ ...meta })),
    columns,
    createdAt: options.createdAt,
    meta: options.meta ?? {},
  };
  const payloadText = stableStringify(payload);
  const checksum = crc32Hex(payloadText);
  return `${COLUMNAR_MAGIC} ${checksum} ${String(payloadText.length)}\n${payloadText}`;
}

function assertPayloadShape(parsed: unknown): SerializedPayload {
  if (typeof parsed !== "object" || parsed === null) {
    throw dataError(DATA_ERROR_CODES.storage, "columnar payload is not an object");
  }
  const record = parsed as Record<string, unknown>;
  if (record["format"] !== FORMAT_NAME) {
    throw dataError(DATA_ERROR_CODES.storage, `unknown payload format '${String(record["format"])}'`);
  }
  if (record["version"] !== FORMAT_VERSION) {
    throw dataError(DATA_ERROR_CODES.storage, "unsupported columnar version");
  }
  if (typeof record["name"] !== "string") {
    throw dataError(DATA_ERROR_CODES.storage, "payload name missing");
  }
  if (typeof record["rowCount"] !== "number" || (record["rowCount"] as number) < 0) {
    throw dataError(DATA_ERROR_CODES.storage, "payload rowCount invalid");
  }
  if (!Array.isArray(record["schema"])) {
    throw dataError(DATA_ERROR_CODES.storage, "payload schema missing");
  }
  const schema: ColumnMeta[] = [];
  for (const entry of record["schema"] as readonly unknown[]) {
    if (typeof entry !== "object" || entry === null) {
      throw dataError(DATA_ERROR_CODES.storage, "schema entry malformed");
    }
    const value = entry as Record<string, unknown>;
    const name = value["name"];
    const kind = value["kind"];
    if (typeof name !== "string" || typeof kind !== "string" || !COLUMN_KINDS.includes(kind as ColumnKind)) {
      throw dataError(DATA_ERROR_CODES.storage, "schema entry has invalid name/kind");
    }
    schema.push({ name, kind: kind as ColumnKind });
  }
  const rawColumns = record["columns"];
  if (typeof rawColumns !== "object" || rawColumns === null) {
    throw dataError(DATA_ERROR_CODES.storage, "payload columns missing");
  }
  const columns: Record<string, SerializedColumn> = {};
  for (const [name, raw] of Object.entries(rawColumns as Record<string, unknown>)) {
    if (typeof raw !== "object" || raw === null) {
      throw dataError(DATA_ERROR_CODES.storage, `column '${name}' malformed`);
    }
    const value = raw as Record<string, unknown>;
    const kind = value["kind"];
    if (typeof kind !== "string" || !COLUMN_KINDS.includes(kind as ColumnKind) || !Array.isArray(value["values"])) {
      throw dataError(DATA_ERROR_CODES.storage, `column '${name}' has invalid kind/values`);
    }
    columns[name] = {
      kind: kind as ColumnKind,
      values: value["values"] as (number | string | boolean | null)[],
    };
  }
  const meta: Record<string, string | number | boolean> = {};
  const rawMeta = record["meta"];
  if (typeof rawMeta === "object" && rawMeta !== null) {
    for (const [key, value] of Object.entries(rawMeta as Record<string, unknown>)) {
      if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
        meta[key] = value;
      }
    }
  }
  return {
    format: FORMAT_NAME,
    version: FORMAT_VERSION,
    name: record["name"] as string,
    rowCount: record["rowCount"] as number,
    schema,
    columns,
    createdAt: typeof record["createdAt"] === "number" ? record["createdAt"] : 0,
    meta,
  };
}

/** Parse and verify a columnar file, checking integrity before parsing. */
export function readColumnar(
  text: string,
  expectedName?: string,
  limits: DataplaneLimits = DEFAULT_DATAPLANE_LIMITS,
): ReadColumnarOutcome {
  const newline = text.indexOf("\n");
  if (newline < 0) {
    throw dataError(DATA_ERROR_CODES.storage, "not a columnar file (missing header line)");
  }
  const header = text.slice(0, newline).trim();
  if (!header.startsWith(COLUMNAR_MAGIC)) {
    throw dataError(DATA_ERROR_CODES.storage, "not a columnar file (magic mismatch)");
  }
  const parts = header.slice(COLUMNAR_MAGIC.length).trim().split(/\s+/);
  if (parts.length !== 2) {
    throw dataError(DATA_ERROR_CODES.storage, "columnar header malformed");
  }
  const checksum = parts[0] ?? "";
  const declaredLength = Number(parts[1]);
  const payload = text.slice(newline + 1);
  if (!Number.isFinite(declaredLength) || payload.length < declaredLength) {
    throw dataError(DATA_ERROR_CODES.storage, "columnar payload is truncated");
  }
  const payloadText = payload.slice(0, declaredLength);
  const actual = crc32Hex(payloadText);
  if (actual !== checksum.toLowerCase()) {
    throw dataError(DATA_ERROR_CODES.storage, "columnar checksum mismatch", {
      declared: checksum,
      computed: actual,
    });
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(payloadText) as unknown;
  } catch {
    throw dataError(DATA_ERROR_CODES.storage, "columnar payload JSON is corrupt");
  }
  const data = assertPayloadShape(parsed);
  if (expectedName !== undefined && data.name !== expectedName) {
    throw dataError(DATA_ERROR_CODES.storage, "dataset name mismatch");
  }
  const columns = data.schema.map((meta) => {
    const raw = data.columns[meta.name];
    if (raw === undefined) {
      throw dataError(DATA_ERROR_CODES.storage, `column '${meta.name}' missing from payload`);
    }
    if (raw.kind !== meta.kind) {
      throw dataError(DATA_ERROR_CODES.storage, `column '${meta.name}' kind drift`);
    }
    if (raw.values.length !== data.rowCount) {
      throw dataError(DATA_ERROR_CODES.storage, `column '${meta.name}' has an inconsistent length`);
    }
    return packColumn(meta.name, meta.kind, raw.values.map((value) => deserializeCell(value, meta.kind)));
  });
  return {
    frame: createFrame(data.schema, columns, limits),
    name: data.name,
    checksum,
    createdAt: data.createdAt,
    meta: data.meta,
  };
}
