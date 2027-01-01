/**
 * @cowork/engine — dataplane: filter, projection and shared op helpers.
 *
 * `applySelect` is the SELECT/WHERE workhorse. A filter is an expression
 * predicate; only rows evaluating to literal `true` survive (SQL three-valued
 * WHERE semantics). Projections are either pass-through columns (shared
 * storage, zero copy) or computed expressions evaluated once per row with an
 * inferred result kind. Row/col helpers here are reused by sort, aggregate,
 * join, pivot and window ops.
 */

import { packColumn, createFrame, renderCellToString } from "../frame";
import type { DataColumn, DataFrame } from "../frame";
import type { CellValue, ColumnKind, ColumnMeta, DataplaneLimits } from "../types";
import { DEFAULT_DATAPLANE_LIMITS } from "../types";
import { parseExpression } from "../expr/parser";
import { compileExpression, inferExprKind, makeEvalContext } from "../expr/eval";
import type { EvalContext, RowFn } from "../expr/eval";
import { dataError, DATA_ERROR_CODES } from "../errors";

/** One projection item: a bare column name or an expression with an alias. */
export interface ProjectionItem {
  readonly column?: string;
  readonly expr?: string;
  readonly as?: string;
}

/** Filter + projection specification. */
export interface SelectSpec {
  readonly filter?: string;
  readonly columns?: readonly (string | ProjectionItem)[];
}

/** Result of a select operation. */
export interface SelectOutcome {
  readonly frame: DataFrame;
  readonly computed: readonly string[];
  readonly rowsIn: number;
  readonly rowsOut: number;
}

/** Structural evaluator context for a frame. */
export function frameEvalContext(frame: DataFrame): EvalContext {
  return makeEvalContext(frame);
}

/** Parse an expression or propagate its error. */
export function parseFilterExpression(
  text: string,
  limits: DataplaneLimits = DEFAULT_DATAPLANE_LIMITS,
): ReturnType<typeof parseExpression> {
  return parseExpression(text, limits);
}

/** Materialize a column over an arbitrary survivor order. */
export function projectColumnRows(
  column: DataColumn,
  rowIndices: readonly number[],
): DataColumn {
  const values: CellValue[] = new Array(rowIndices.length);
  for (let i = 0; i < rowIndices.length; i++) values[i] = column.at(rowIndices[i] ?? -1);
  return packColumn(column.name, column.kind, values);
}

/** Rebuild a frame over an explicit row order. */
export function filterToIndices(frame: DataFrame, rowIndices: readonly number[]): DataFrame {
  const metas: ColumnMeta[] = [];
  const columns = frame.schema.map((meta) => {
    metas.push(meta);
    const column = frame.column(meta.name) as DataColumn;
    return projectColumnRows(column, rowIndices);
  });
  return composeFrame(metas, columns);
}

/** Build a typed column. */
export function buildColumn(
  name: string,
  kind: ColumnKind,
  values: readonly CellValue[],
): DataColumn {
  return packColumn(name, kind, values);
}

/** Compose a frame from metas and columns. */
export function composeFrame(
  metas: readonly ColumnMeta[],
  columns: readonly DataColumn[],
  limits?: DataplaneLimits,
): DataFrame {
  return createFrame(metas, columns, limits);
}

/** Render a cell for tool previews (datetime becomes ISO). */
export function previewCell(value: CellValue, kind: ColumnKind): string {
  if (value === null) return "null";
  if (kind === "datetime" && typeof value === "number") return new Date(value).toISOString();
  return renderCellToString(value);
}

/** Resolve a bare column or expression into a compiled per-row function. */
export function compileValueFn(frame: DataFrame, expression: string): RowFn {
  const column = frame.column(expression);
  if (column !== undefined && /^[A-Za-z_][A-Za-z0-9_.]*$/.test(expression)) {
    return (row) => column.at(row);
  }
  return compileExpression(parseFilterExpression(expression), frameEvalContext(frame));
}

function normalizeProjection(item: string | ProjectionItem): ProjectionItem {
  return typeof item === "string" ? { column: item } : item;
}

/** Filter and project a frame without mutating it. */
export function applySelect(
  frame: DataFrame,
  spec: SelectSpec,
  limits: DataplaneLimits = DEFAULT_DATAPLANE_LIMITS,
): SelectOutcome {
  const rowsIn = frame.rowCount;
  let survivorIndices: number[] | null = null;
  if (spec.filter !== undefined && spec.filter.trim().length > 0) {
    const predicate = compileExpression(
      parseFilterExpression(spec.filter, limits),
      frameEvalContext(frame),
    );
    survivorIndices = [];
    for (let row = 0; row < frame.rowCount; row++) {
      if (predicate(row) === true) survivorIndices.push(row);
    }
  }

  const activeRows = survivorIndices;
  const rowCount = activeRows === null ? frame.rowCount : activeRows.length;
  if (spec.columns === undefined || spec.columns.length === 0) {
    const filtered = activeRows === null ? frame : filterToIndices(frame, activeRows);
    return { frame: filtered, computed: [], rowsIn, rowsOut: filtered.rowCount };
  }

  const items = spec.columns.map(normalizeProjection);
  const seen = new Set<string>();
  for (const item of items) {
    const name = item.as ?? item.column ?? item.expr;
    if (name === undefined || name.length === 0) {
      throw dataError(DATA_ERROR_CODES.validation, "projection item needs a name");
    }
    if (seen.has(name)) {
      throw dataError(DATA_ERROR_CODES.conflict, `duplicate output column '${name}'`);
    }
    seen.add(name);
  }

  const metas: ColumnMeta[] = [];
  const columns = items.map((item) => {
    const name = item.as ?? item.column ?? (item.expr as string);
    if (item.column !== undefined && item.expr === undefined) {
      const column = frame.column(item.column);
      if (column === undefined) {
        throw dataError(DATA_ERROR_CODES.notFound, `unknown column '${item.column}'`);
      }
      metas.push({ name, kind: column.kind });
      return activeRows === null ? column : projectColumnRows(column, activeRows);
    }
    const ast = parseFilterExpression(item.expr as string, limits);
    const kind = inferExprKind(ast, frameEvalContext(frame));
    const fn = compileExpression(ast, frameEvalContext(frame));
    const values: CellValue[] = new Array(rowCount);
    for (let i = 0; i < rowCount; i++) {
      values[i] = fn(activeRows === null ? i : (activeRows[i] ?? 0));
    }
    metas.push({ name, kind });
    return buildColumn(name, kind, values);
  });

  return {
    frame: composeFrame(metas, columns, limits),
    computed: items.filter((item) => item.expr !== undefined).map((item) => item.as ?? (item.expr as string)),
    rowsIn,
    rowsOut: rowCount,
  };
}
