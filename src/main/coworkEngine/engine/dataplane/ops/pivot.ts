/**
 * @cowork/engine — dataplane: pivot and unpivot (melt).
 *
 * `pivotFrame` turns long data wide via a two-level grouping: rows are grouped
 * by the index tuple, and within each group values are aggregated per pivot
 * column value. The generated column universe is collected in first-seen (or
 * sorted) order and capped to prevent a hostile value set from exploding the
 * schema. `unpivotFrame` is the tidy-data inverse.
 */

import type {
  AggregateFnName,
  CellValue,
  ColumnKind,
  ColumnMeta,
  DataplaneLimits,
  PivotSpec,
  UnpivotSpec,
} from "../types";
import { DEFAULT_DATAPLANE_LIMITS } from "../types";
import { encodeKeyTuple, renderCellToString } from "../frame";
import type { DataColumn, DataFrame } from "../frame";
import { createAggregator, validateAggregatorSpec } from "./aggregators";
import type { Aggregator } from "./aggregators";
import {
  buildColumn,
  compileValueFn,
  composeFrame,
  frameEvalContext,
  parseFilterExpression,
} from "./select";
import { compileExpression, inferExprKind } from "../expr/eval";
import type { RowFn } from "../expr/eval";
import { dataError, DATA_ERROR_CODES } from "../errors";

/** Outcome of a pivot operation. */
export interface PivotOutcome {
  readonly frame: DataFrame;
  readonly pivotColumns: readonly string[];
  readonly truncated: boolean;
}

interface IndexGroup {
  readonly keyValues: readonly CellValue[];
  readonly cells: Map<string, Aggregator>;
}

function sanitizePivotName(raw: string, indexNames: readonly string[]): string {
  let name = raw.replace(/[\s.]+/g, "_").slice(0, 120);
  if (name.length === 0) name = "null";
  if (indexNames.includes(name)) name = `p_${name}`;
  return name;
}

function deriveKind(values: readonly CellValue[], fn: AggregateFnName): ColumnKind {
  let sawString = false;
  let sawNumber = false;
  let sawBoolean = false;
  for (const value of values) {
    if (typeof value === "string") sawString = true;
    else if (typeof value === "number") sawNumber = true;
    else if (typeof value === "boolean") sawBoolean = true;
  }
  if (sawString && !sawNumber && !sawBoolean) return "string";
  if (sawBoolean && !sawNumber && !sawString) return "boolean";
  if (!sawString && sawNumber) return "number";
  if (!sawString && !sawNumber && !sawBoolean) {
    return fn === "min" || fn === "max" || fn === "first" || fn === "last" ? "null" : "number";
  }
  return "string";
}

/** Pivot a frame from long to wide form. */
export function pivotFrame(
  frame: DataFrame,
  spec: PivotSpec,
  limits: DataplaneLimits = DEFAULT_DATAPLANE_LIMITS,
): PivotOutcome {
  if (spec.index.length === 0) {
    throw dataError(DATA_ERROR_CODES.validation, "pivot needs at least one index column");
  }
  validateAggregatorSpec(spec);
  const maxColumns = Math.min(spec.maxColumns ?? limits.maxPivotColumns, limits.maxPivotColumns);

  const indexFns = spec.index.map((key) => {
    const column = frame.column(key);
    if (column !== undefined && /^[A-Za-z_][A-Za-z0-9_.]*$/.test(key)) {
      return { fn: (row: number) => column.at(row), kind: column.kind };
    }
    const ast = parseFilterExpression(key);
    const ctx = frameEvalContext(frame);
    return { fn: compileExpression(ast, ctx), kind: inferExprKind(ast, ctx) };
  });
  const columnsFn: RowFn = compileValueFn(frame, spec.columns);
  const valueFn: RowFn = compileValueFn(frame, spec.value);

  const columnOrder: string[] = [];
  const columnSet = new Set<string>();
  const usedNames = new Set<string>(spec.index);
  const rawToColumn = new Map<string, string>();
  const groups = new Map<string, IndexGroup>();
  const groupOrder: string[] = [];
  let truncated = false;

  for (let row = 0; row < frame.rowCount; row++) {
    const keyValues = indexFns.map((key) => key.fn(row));
    const indexKey = encodeKeyTuple(keyValues);
    let group = groups.get(indexKey);
    if (group === undefined) {
      group = { keyValues, cells: new Map() };
      groups.set(indexKey, group);
      groupOrder.push(indexKey);
    }
    const rawValue = columnsFn(row);
    if (rawValue === null) continue;
    const rawName = renderCellToString(rawValue);
    let columnName = rawToColumn.get(rawName);
    if (columnName === undefined) {
      columnName = sanitizePivotName(rawName, spec.index);
      if (usedNames.has(columnName)) {
        const base = columnName;
        let bump = 2;
        while (usedNames.has(`${base}_${String(bump)}`)) bump++;
        columnName = `${base}_${String(bump)}`;
      }
      if (!columnSet.has(columnName)) {
        if (columnSet.size >= maxColumns) {
          truncated = true;
          continue;
        }
        columnSet.add(columnName);
        columnOrder.push(columnName);
      }
      usedNames.add(columnName);
      rawToColumn.set(rawName, columnName);
    }
    let aggregator = group.cells.get(columnName);
    if (aggregator === undefined) {
      aggregator = createAggregator(spec.fn, { p: spec.p });
      group.cells.set(columnName, aggregator);
    }
    aggregator.push(valueFn(row));
  }

  const pivotNames = spec.sortColumns === true ? [...columnOrder].sort() : columnOrder;
  const indexColumns: DataColumn[] = indexFns.map((key, i) =>
    buildColumn(
      spec.index[i] ?? `key_${String(i + 1)}`,
      key.kind,
      groupOrder.map((groupKey) => groups.get(groupKey)?.keyValues[i] ?? null),
    ),
  );
  const fill = spec.fillValue ?? null;
  const valueColumns = pivotNames.map((name) => {
    const values: CellValue[] = groupOrder.map((groupKey) => {
      const aggregator = groups.get(groupKey)?.cells.get(name);
      return aggregator === undefined ? fill : aggregator.result();
    });
    return buildColumn(name, deriveKind(values, spec.fn), values);
  });
  const metas: ColumnMeta[] = [
    ...indexColumns.map((column) => ({ name: column.name, kind: column.kind })),
    ...valueColumns.map((column) => ({ name: column.name, kind: column.kind })),
  ];
  return {
    frame: composeFrame(metas, [...indexColumns, ...valueColumns], limits),
    pivotColumns: pivotNames,
    truncated,
  };
}

/** Outcome of an unpivot operation. */
export interface UnpivotOutcome {
  readonly frame: DataFrame;
  readonly variableName: string;
  readonly valueName: string;
}

/** Melt value columns into (variable, value) pairs keyed by id columns. */
export function unpivotFrame(
  frame: DataFrame,
  spec: UnpivotSpec,
  limits: DataplaneLimits = DEFAULT_DATAPLANE_LIMITS,
): UnpivotOutcome {
  const variableName = spec.variableName ?? "variable";
  const valueName = spec.valueName ?? "value";
  const idColumns = spec.idColumns.map((name) => {
    const column = frame.column(name);
    if (column === undefined) throw dataError(DATA_ERROR_CODES.notFound, `unknown id column '${name}'`);
    return { name, column };
  });
  const valueCols = spec.valueColumns.map((name) => {
    const column = frame.column(name);
    if (column === undefined) throw dataError(DATA_ERROR_CODES.notFound, `unknown value column '${name}'`);
    return { name, column };
  });

  const kinds = [...new Set(valueCols.map((entry) => entry.column.kind))];
  const valueKind: ColumnKind = kinds.length === 1 ? (kinds[0] ?? "string") : "string";
  const idRows: number[] = [];
  const variables: string[] = [];
  const values: CellValue[] = [];
  const dropNulls = spec.dropNulls ?? false;
  for (let row = 0; row < frame.rowCount; row++) {
    for (const entry of valueCols) {
      const value = entry.column.at(row);
      if (value === null && dropNulls) continue;
      idRows.push(row);
      variables.push(entry.name);
      values.push(value);
    }
  }

  const idMetas: ColumnMeta[] = idColumns.map((entry) => ({ name: entry.name, kind: entry.column.kind }));
  const columns: DataColumn[] = idColumns.map((entry) =>
    buildColumn(entry.name, entry.column.kind, idRows.map((row) => entry.column.at(row))),
  );
  columns.push(buildColumn(variableName, "string", variables));
  columns.push(buildColumn(valueName, valueKind, values));
  const metas: ColumnMeta[] = [
    ...idMetas,
    { name: variableName, kind: "string" },
    { name: valueName, kind: valueKind },
  ];
  return {
    frame: composeFrame(metas, columns, limits),
    variableName,
    valueName,
  };
}
