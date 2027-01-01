/**
 * @cowork/engine — dataplane: immutable columnar frame engine.
 *
 * `DataFrame` is the currency of the subsystem. Columns are stored in
 * kind-specialized containers: number/datetime in a Float64Array plus a null
 * mask, boolean in a Uint8Array plus a mask, string in an array, and a null
 * column in length-only storage. Frames are built from rows or columns and
 * never mutated; transforms return new frames sharing untouched columns.
 *
 * Null semantics are explicit and shared: NaN/Infinity are rejected at the
 * door, so comparator code never branches on them. The comparison, truth and
 * equality helpers below are the single source of truth for sort, aggregates,
 * joins and the expression evaluator.
 */

import type { CellValue, ColumnKind, ColumnMeta, DataplaneLimits } from "./types";
import { DEFAULT_DATAPLANE_LIMITS, isCellValue, sanitizeNumber } from "./types";
import { dataError, DATA_ERROR_CODES } from "./errors";

const MASK_NULL = 1;

/** Public column view: kind, length, cell access and null accounting. */
export interface DataColumn {
  readonly name: string;
  readonly kind: ColumnKind;
  readonly length: number;
  /** Cell at `i`; bounds-checked. Null masks win over stored values. */
  at(i: number): CellValue;
  /** Number of null cells (a null-kind column reports its full length). */
  nullCount(): number;
  /** Copy of every cell as a JS array. */
  toArray(): readonly CellValue[];
  /** Approximate resident bytes of this column's storage. */
  bytes(): number;
}

interface NumericStorage {
  readonly values: Float64Array;
  readonly mask: Uint8Array;
}

/** Validate a column name once at the boundary. */
export function assertValidColumnName(name: string): void {
  if (typeof name !== "string" || name.length === 0) {
    throw dataError(DATA_ERROR_CODES.validation, "column names must be non-empty strings");
  }
  if (name.length > 256) {
    throw dataError(DATA_ERROR_CODES.validation, "column name exceeds 256 characters", {
      column: name.slice(0, 64),
    });
  }
}

/**
 * Pack `values` into typed storage for `kind`. Values are coerced per kind;
 * anything that cannot become a value becomes null, keeping a frame always
 * internally consistent with its declared schema.
 */
export function packColumn(
  name: string,
  kind: ColumnKind,
  values: readonly CellValue[],
): DataColumn {
  assertValidColumnName(name);
  const length = values.length;
  if (kind === "number" || kind === "datetime") {
    const packed = new Float64Array(length);
    const mask = new Uint8Array(length);
    for (let i = 0; i < length; i++) {
      const value = values[i];
      if (value === null || value === undefined) {
        mask[i] = MASK_NULL;
      } else if (typeof value === "number") {
        const clean = sanitizeNumber(value);
        if (clean === null) mask[i] = MASK_NULL;
        else packed[i] = clean;
      } else if (typeof value === "string") {
        const parsed = Number(value);
        if (Number.isFinite(parsed)) packed[i] = parsed;
        else mask[i] = MASK_NULL;
      } else if (typeof value === "boolean") {
        packed[i] = value ? 1 : 0;
      } else {
        mask[i] = MASK_NULL;
      }
    }
    return makeNumericColumn(name, kind, packed, mask);
  }
  if (kind === "boolean") {
    const packed = new Uint8Array(length);
    const mask = new Uint8Array(length);
    for (let i = 0; i < length; i++) {
      const value = values[i];
      if (value === true) packed[i] = 1;
      else if (value === false) packed[i] = 0;
      else if (typeof value === "number") packed[i] = value !== 0 ? 1 : 0;
      else mask[i] = MASK_NULL;
    }
    return makeBooleanColumn(name, packed, mask);
  }
  if (kind === "string") {
    const packed: (string | null)[] = new Array(length);
    for (let i = 0; i < length; i++) {
      const value = values[i];
      if (value === null || value === undefined) packed[i] = null;
      else if (typeof value === "string") packed[i] = value;
      else packed[i] = renderCellToString(value);
    }
    return makeStringColumn(name, packed);
  }
  return makeNullColumn(name, length);
}

function assertIndex(index: number, length: number, name: string): void {
  if (!Number.isInteger(index) || index < 0 || index >= length) {
    throw dataError(DATA_ERROR_CODES.validation, `row index ${String(index)} out of bounds`, {
      column: name,
      length,
    });
  }
}

function makeNumericColumn(
  name: string,
  kind: "number" | "datetime",
  values: Float64Array,
  mask: Uint8Array,
): DataColumn {
  const storage: NumericStorage = { values, mask };
  let nulls = -1;
  return {
    name,
    kind,
    length: values.length,
    at: (i) => {
      assertIndex(i, values.length, name);
      return mask[i] === MASK_NULL ? null : (storage.values[i] ?? null);
    },
    nullCount: () => {
      if (nulls < 0) {
        nulls = 0;
        for (let i = 0; i < mask.length; i++) if (mask[i] === MASK_NULL) nulls++;
      }
      return nulls;
    },
    toArray: () => {
      const out: CellValue[] = new Array(values.length);
      for (let i = 0; i < values.length; i++) {
        out[i] = mask[i] === MASK_NULL ? null : (storage.values[i] ?? null);
      }
      return out;
    },
    bytes: () => values.byteLength + mask.byteLength,
  };
}

function makeBooleanColumn(name: string, values: Uint8Array, mask: Uint8Array): DataColumn {
  let nulls = -1;
  const at = (i: number): CellValue => {
    assertIndex(i, values.length, name);
    if (mask[i] === MASK_NULL) return null;
    return values[i] === 1;
  };
  return {
    name,
    kind: "boolean",
    length: values.length,
    at,
    nullCount: () => {
      if (nulls < 0) {
        nulls = 0;
        for (let i = 0; i < mask.length; i++) if (mask[i] === MASK_NULL) nulls++;
      }
      return nulls;
    },
    toArray: () => {
      const out: CellValue[] = new Array(values.length);
      for (let i = 0; i < values.length; i++) out[i] = at(i);
      return out;
    },
    bytes: () => values.byteLength + mask.byteLength,
  };
}

function makeStringColumn(name: string, values: readonly (string | null)[]): DataColumn {
  let nulls = -1;
  return {
    name,
    kind: "string",
    length: values.length,
    at: (i) => {
      assertIndex(i, values.length, name);
      return values[i] ?? null;
    },
    nullCount: () => {
      if (nulls < 0) {
        nulls = 0;
        for (const value of values) if (value === null) nulls++;
      }
      return nulls;
    },
    toArray: () => values.slice(),
    bytes: () => {
      let total = 0;
      for (const value of values) total += value === null ? 8 : 8 + value.length * 2;
      return total;
    },
  };
}

function makeNullColumn(name: string, length: number): DataColumn {
  return {
    name,
    kind: "null",
    length,
    at: () => null,
    nullCount: () => length,
    toArray: () => new Array<CellValue>(length).fill(null),
    bytes: () => 0,
  };
}

/** The immutable columnar frame. */
export interface DataFrame {
  readonly schema: readonly ColumnMeta[];
  readonly rowCount: number;
  readonly columnNames: readonly string[];
  readonly isEmpty: boolean;
  column(name: string): DataColumn | undefined;
  hasColumn(name: string): boolean;
  kindOf(name: string): ColumnKind | undefined;
  at(rowIndex: number, columnName: string): CellValue;
  rowAt(i: number): readonly CellValue[];
  rows(): IterableIterator<Record<string, CellValue>>;
  slice(start: number, end?: number): DataFrame;
  select(names: readonly string[]): DataFrame;
  drop(names: readonly string[]): DataFrame;
  withColumns(columns: readonly DataColumn[]): DataFrame;
  estimateBytes(): number;
}

/**
 * Create a frame from a schema and packed columns. Lengths, names and kinds
 * must agree; row and column counts are checked against the supplied limits.
 */
export function createFrame(
  schema: readonly ColumnMeta[],
  columns: readonly DataColumn[],
  limits: DataplaneLimits = DEFAULT_DATAPLANE_LIMITS,
): DataFrame {
  if (schema.length !== columns.length) {
    throw dataError(DATA_ERROR_CODES.internal, "schema/columns length mismatch");
  }
  if (schema.length > limits.maxColumns) {
    throw dataError(DATA_ERROR_CODES.limitExceeded, "column count exceeds the configured cap", {
      count: schema.length,
      max: limits.maxColumns,
    });
  }
  const names = new Set<string>();
  const rowCount = columns.length === 0 ? 0 : (columns[0]?.length ?? 0);
  if (rowCount > limits.maxRows) {
    throw dataError(DATA_ERROR_CODES.limitExceeded, "row count exceeds the configured cap", {
      count: rowCount,
      max: limits.maxRows,
    });
  }
  for (let i = 0; i < schema.length; i++) {
    const meta = schema[i];
    const column = columns[i];
    if (meta === undefined || column === undefined) continue;
    assertValidColumnName(meta.name);
    if (names.has(meta.name)) {
      throw dataError(DATA_ERROR_CODES.conflict, `duplicate column name: ${meta.name}`);
    }
    names.add(meta.name);
    if (meta.kind !== column.kind) {
      throw dataError(DATA_ERROR_CODES.internal, `schema kind mismatch for column ${meta.name}`);
    }
    if (column.length !== rowCount) {
      throw dataError(DATA_ERROR_CODES.internal, `column ${meta.name} has inconsistent length`);
    }
  }
  return new FrameImpl(schema, columns, rowCount);
}

/** Build a frame directly from rows. Cells are coerced to the declared kinds. */
export function frameFromRows(
  schema: readonly ColumnMeta[],
  rows: readonly (readonly CellValue[])[],
  limits: DataplaneLimits = DEFAULT_DATAPLANE_LIMITS,
): DataFrame {
  if (rows.length > limits.maxRows) {
    throw dataError(DATA_ERROR_CODES.limitExceeded, "row count exceeds the configured cap", {
      count: rows.length,
      max: limits.maxRows,
    });
  }
  const columns = schema.map((meta, colIndex) => {
    const values: CellValue[] = new Array(rows.length);
    for (let r = 0; r < rows.length; r++) {
      const cell = rows[r]?.[colIndex];
      values[r] = isCellValue(cell) ? cell : coerceCell(meta.kind, cell);
    }
    return packColumn(meta.name, meta.kind, values);
  });
  return createFrame(schema, columns, limits);
}

/** Coerce an arbitrary value into the declared column kind. */
export function coerceCell(kind: ColumnKind, value: unknown): CellValue {
  if (value === null || value === undefined) return null;
  switch (kind) {
    case "number":
    case "datetime": {
      if (typeof value === "number") return sanitizeNumber(value);
      if (typeof value === "boolean") return value ? 1 : 0;
      if (typeof value === "string") {
        const parsed = Number(value.trim());
        return Number.isFinite(parsed) ? parsed : null;
      }
      return null;
    }
    case "boolean": {
      if (typeof value === "boolean") return value;
      if (typeof value === "number") return value !== 0;
      if (typeof value === "string") {
        const token = value.trim().toLowerCase();
        if (token === "true" || token === "1" || token === "yes") return true;
        if (token === "false" || token === "0" || token === "no") return false;
        return null;
      }
      return null;
    }
    case "string":
      return typeof value === "string" ? value : renderCellToString(value as CellValue);
    case "null":
      return null;
  }
}

/** Deterministic stringification used for string columns and keys. */
export function renderCellToString(value: CellValue): string {
  if (value === null) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number") return String(value);
  return value ? "true" : "false";
}

class FrameImpl implements DataFrame {
  private readonly byName: ReadonlyMap<string, DataColumn>;

  constructor(
    private readonly frameSchema: readonly ColumnMeta[],
    private readonly cols: readonly DataColumn[],
    readonly rowCount: number,
  ) {
    const map = new Map<string, DataColumn>();
    for (const column of cols) map.set(column.name, column);
    this.byName = map;
    Object.freeze(this);
  }

  get schema(): readonly ColumnMeta[] {
    return this.frameSchema;
  }

  get columnNames(): readonly string[] {
    return this.frameSchema.map((meta) => meta.name);
  }

  get isEmpty(): boolean {
    return this.rowCount === 0;
  }

  column(name: string): DataColumn | undefined {
    return this.byName.get(name);
  }

  hasColumn(name: string): boolean {
    return this.byName.has(name);
  }

  kindOf(name: string): ColumnKind | undefined {
    return this.byName.get(name)?.kind;
  }

  at(rowIndex: number, columnName: string): CellValue {
    const column = this.byName.get(columnName);
    if (column === undefined) {
      throw dataError(DATA_ERROR_CODES.notFound, `unknown column: ${columnName}`, {
        column: columnName,
      });
    }
    return column.at(rowIndex);
  }

  rowAt(i: number): readonly CellValue[] {
    const out: CellValue[] = new Array(this.cols.length);
    for (let c = 0; c < this.cols.length; c++) out[c] = this.cols[c]?.at(i) ?? null;
    return out;
  }

  *rows(): IterableIterator<Record<string, CellValue>> {
    for (let i = 0; i < this.rowCount; i++) {
      const record: Record<string, CellValue> = {};
      for (const column of this.cols) record[column.name] = column.at(i);
      yield record;
    }
  }

  slice(start: number, end?: number): DataFrame {
    const from = Math.max(0, Math.min(Math.floor(start), this.rowCount));
    const to = end === undefined ? this.rowCount : Math.max(from, Math.min(Math.floor(end), this.rowCount));
    if (from === 0 && to === this.rowCount) return this;
    const sliced = this.cols.map((column) =>
      packColumn(column.name, column.kind, column.toArray().slice(from, to)),
    );
    return createFrame(this.frameSchema, sliced);
  }

  select(names: readonly string[]): DataFrame {
    const metas: ColumnMeta[] = [];
    const cols: DataColumn[] = [];
    for (const name of names) {
      const column = this.byName.get(name);
      if (column === undefined) {
        throw dataError(DATA_ERROR_CODES.notFound, `unknown column in select: ${name}`);
      }
      const meta = this.frameSchema.find((m) => m.name === name);
      if (meta !== undefined) {
        metas.push(meta);
        cols.push(column);
      }
    }
    return createFrame(metas, cols);
  }

  drop(names: readonly string[]): DataFrame {
    const dropSet = new Set(names);
    const metas = this.frameSchema.filter((meta) => !dropSet.has(meta.name));
    const cols = metas.map((meta) => this.byName.get(meta.name) as DataColumn);
    return createFrame(metas, cols);
  }

  withColumns(columns: readonly DataColumn[]): DataFrame {
    const replacements = new Map<string, DataColumn>();
    for (const column of columns) replacements.set(column.name, column);
    const metas: ColumnMeta[] = [];
    const cols: DataColumn[] = [];
    for (const meta of this.frameSchema) {
      const next = replacements.get(meta.name);
      if (next !== undefined) {
        if (next.length !== this.rowCount) {
          throw dataError(DATA_ERROR_CODES.internal, `replacement column ${meta.name} has wrong length`);
        }
        replacements.delete(meta.name);
        metas.push({ name: next.name, kind: next.kind });
        cols.push(next);
      } else {
        metas.push(meta);
        cols.push(this.byName.get(meta.name) as DataColumn);
      }
    }
    for (const column of replacements.values()) {
      if (column.length !== this.rowCount && this.rowCount !== 0) {
        throw dataError(DATA_ERROR_CODES.internal, `added column ${column.name} has wrong length`);
      }
      metas.push({ name: column.name, kind: column.kind });
      cols.push(column);
    }
    return createFrame(metas, cols);
  }

  estimateBytes(): number {
    let total = 0;
    for (const column of this.cols) total += column.bytes();
    return total;
  }
}

/** Growable per-column accumulator for operation outputs. */
export class ColumnBuilder {
  private readonly values: CellValue[] = [];

  constructor(
    readonly name: string,
    readonly kind: ColumnKind,
  ) {
    assertValidColumnName(name);
  }

  /** Append one cell; non-cells become null. */
  push(value: CellValue): void {
    this.values.push(isCellValue(value) ? value : null);
  }

  /** Append many cells. */
  pushMany(values: readonly CellValue[]): void {
    for (const value of values) this.push(value);
  }

  /** Current number of accumulated cells. */
  get length(): number {
    return this.values.length;
  }

  /** Freeze the accumulated cells into a typed column. */
  build(): DataColumn {
    return packColumn(this.name, this.kind, this.values);
  }
}

/** Accumulate parallel columns and freeze them into a frame. */
export class FrameBuilder {
  private readonly builders: ColumnBuilder[];
  private readonly frameSchema: ColumnMeta[];
  private readonly limits: DataplaneLimits;

  constructor(schema: readonly ColumnMeta[], limits: DataplaneLimits = DEFAULT_DATAPLANE_LIMITS) {
    this.builders = schema.map((meta) => new ColumnBuilder(meta.name, meta.kind));
    this.frameSchema = schema.map((meta) => ({ ...meta }));
    this.limits = limits;
  }

  /** Append one row (cells parallel to the schema). */
  pushRow(cells: readonly unknown[]): void {
    for (let c = 0; c < this.builders.length; c++) {
      const meta = this.frameSchema[c];
      const builder = this.builders[c];
      if (meta === undefined || builder === undefined) continue;
      builder.push(coerceCell(meta.kind, cells[c]));
    }
    if (this.length > this.limits.maxRows) {
      throw dataError(DATA_ERROR_CODES.limitExceeded, "builder row cap exceeded", {
        max: this.limits.maxRows,
      });
    }
  }

  /** Current row count. */
  get length(): number {
    return this.builders.length === 0 ? 0 : (this.builders[0]?.length ?? 0);
  }

  /** Build the final frame. */
  build(): DataFrame {
    return createFrame(
      this.frameSchema,
      this.builders.map((builder) => builder.build()),
      this.limits,
    );
  }
}

/**
 * Total order over cells of one kind: null (placement decided by the caller),
 * numeric order, boolean order, then code-unit lexicographic order. Mixed
 * kinds degrade to the string render, so the result is always total.
 */
export function compareCells(a: CellValue, b: CellValue): number {
  if (a === null && b === null) return 0;
  if (a === null) return -1;
  if (b === null) return 1;
  if (typeof a === "number" && typeof b === "number") return a < b ? -1 : a > b ? 1 : 0;
  if (typeof a === "boolean" && typeof b === "boolean") {
    return (a ? 1 : 0) - (b ? 1 : 0);
  }
  const textA = renderCellToString(a);
  const textB = renderCellToString(b);
  return textA < textB ? -1 : textA > textB ? 1 : 0;
}

/** Strict truthiness for predicates: only literal `true` passes. */
export function truthy(value: CellValue): boolean {
  return value === true;
}

/** Three-valued equality: null never equals anything. */
export function cellEquals(a: CellValue, b: CellValue): boolean {
  if (a === null || b === null) return false;
  if (typeof a === "number" && typeof b === "number") return a === b;
  if (typeof a === "boolean" && typeof b === "boolean") return a === b;
  return renderCellToString(a) === renderCellToString(b);
}

/** Encode one cell with a kind tag so `1` (number) and `"1"` never collide. */
export function encodeKeyCell(value: CellValue): string {
  if (value === null) return "\u0000n";
  if (typeof value === "number") return `\u0000d${value.toString()}`;
  if (typeof value === "boolean") return value ? "\u0000b1" : "\u0000b0";
  return `\u0000s${value}`;
}

/** Encode a full key tuple for hashing in joins, groups and distinct. */
export function encodeKeyTuple(values: readonly CellValue[]): string {
  let out = "";
  for (const value of values) out += `${encodeKeyCell(value)}\u0001`;
  return out;
}

/** ISO-8601 render for datetime cells at output edges. */
export function renderDatetime(millis: number): string {
  return new Date(millis).toISOString();
}

/** Render a cell for JSON edges: datetimes become ISO strings. */
export function renderCellForOutput(value: CellValue, kind: ColumnKind): CellValue {
  if (kind === "datetime" && typeof value === "number") return renderDatetime(value);
  return value;
}
