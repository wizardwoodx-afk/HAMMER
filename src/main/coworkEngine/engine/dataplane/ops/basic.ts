/**
 * @cowork/engine — dataplane: ordering, limiting, distinct and union.
 *
 * Small, composable row-shaping operations. Sort is deterministic via
 * decorate-sort-undecorate with a row-index tiebreak; null placement follows
 * the OrderKey configuration. Distinct uses kind-tagged key tuples, and union
 * appends frames with a common schema.
 */

import type { CellValue, ColumnMeta, DataplaneLimits, OrderKey } from "../types";
import { DEFAULT_DATAPLANE_LIMITS } from "../types";
import { compareCells, encodeKeyTuple } from "../frame";
import type { DataColumn, DataFrame } from "../frame";
import { buildColumn, composeFrame, filterToIndices, compileValueFn } from "./select";
import { dataError, DATA_ERROR_CODES } from "../errors";

function compareWithNulls(a: CellValue, b: CellValue, key: OrderKey): number {
  const nullsFirst = key.nulls === "first" || (key.nulls === "auto" && key.dir === "desc");
  if (a === null && b === null) return 0;
  if (a === null) return nullsFirst ? -1 : 1;
  if (b === null) return nullsFirst ? 1 : -1;
  const cmp = compareCells(a, b);
  return key.dir === "desc" ? -cmp : cmp;
}

/** Sort a frame by one or more order keys, returning a new frame. */
export function sortFrame(
  frame: DataFrame,
  orderBy: readonly OrderKey[],
  _limits: DataplaneLimits = DEFAULT_DATAPLANE_LIMITS,
): DataFrame {
  if (orderBy.length === 0) return frame;
  const compiled = orderBy.map((key) => ({ key, fn: compileValueFn(frame, key.key) }));
  const indices = Array.from({ length: frame.rowCount }, (_, i) => i);
  const decorated = indices.map((row) => ({
    row,
    values: compiled.map((entry) => entry.fn(row)),
  }));
  decorated.sort((a, b) => {
    for (let i = 0; i < compiled.length; i++) {
      const entry = compiled[i];
      if (entry === undefined) continue;
      const cmp = compareWithNulls(a.values[i] ?? null, b.values[i] ?? null, entry.key);
      if (cmp !== 0) return cmp;
    }
    return a.row - b.row;
  });
  return filterToIndices(frame, decorated.map((entry) => entry.row));
}

/** Slice a frame by offset and limit. */
export function limitFrame(
  frame: DataFrame,
  offset: number,
  limit: number,
  _limits: DataplaneLimits = DEFAULT_DATAPLANE_LIMITS,
): DataFrame {
  const from = Math.max(0, Math.floor(offset));
  const count = Math.max(0, Math.floor(limit));
  return frame.slice(from, from + count);
}

/** Keep the first row of each distinct key tuple. */
export function distinctFrame(
  frame: DataFrame,
  columns: readonly string[] = [...frame.columnNames],
  _limits: DataplaneLimits = DEFAULT_DATAPLANE_LIMITS,
): DataFrame {
  const keyFns = columns.map((name) => {
    const column = frame.column(name);
    if (column === undefined) throw dataError(DATA_ERROR_CODES.notFound, `unknown column '${name}'`);
    return (row: number) => column.at(row);
  });
  const seen = new Set<string>();
  const survivors: number[] = [];
  for (let row = 0; row < frame.rowCount; row++) {
    const key = encodeKeyTuple(keyFns.map((fn) => fn(row)));
    if (seen.has(key)) continue;
    seen.add(key);
    survivors.push(row);
  }
  return filterToIndices(frame, survivors);
}

/** Append frames with an identical schema (column sets must match). */
export function unionFrames(
  frames: readonly DataFrame[],
  limits: DataplaneLimits = DEFAULT_DATAPLANE_LIMITS,
): DataFrame {
  if (frames.length === 0) return composeFrame([], [], limits);
  const first = frames[0];
  if (first === undefined) return composeFrame([], [], limits);
  const metas: readonly ColumnMeta[] = first.schema.map((meta) => ({ ...meta }));
  const expected = [...first.columnNames].sort().join("|");
  const builderColumns = metas.map((meta) => ({
    name: meta.name,
    kind: meta.kind,
    values: [] as CellValue[],
  }));
  for (const frame of frames) {
    if ([...frame.columnNames].sort().join("|") !== expected) {
      throw dataError(DATA_ERROR_CODES.validation, "union frames must share a column set");
    }
    for (let row = 0; row < frame.rowCount; row++) {
      for (let c = 0; c < builderColumns.length; c++) {
        const meta = metas[c];
        const target = builderColumns[c];
        if (meta === undefined || target === undefined) continue;
        target.values.push(frame.at(row, meta.name));
      }
    }
  }
  const columns: DataColumn[] = builderColumns.map((entry) =>
    buildColumn(entry.name, entry.kind, entry.values),
  );
  return composeFrame(metas, columns, limits);
}
