/**
 * @cowork/engine — dataplane: equality (hash) join.
 *
 * `joinFrames` buckets right rows by kind-tagged key tuples, probes with left
 * rows, and supports inner/left/right/full joins. Null keys never match by
 * construction. Colliding right column names get a configurable suffix, and
 * same-named right join-key columns collapse onto the left copy.
 */

import type { CellValue, ColumnMeta, DataplaneLimits, JoinType } from "../types";
import { DEFAULT_DATAPLANE_LIMITS } from "../types";
import { encodeKeyTuple } from "../frame";
import type { DataColumn, DataFrame } from "../frame";
import { buildColumn, compileValueFn, composeFrame } from "./select";
import { dataError, DATA_ERROR_CODES } from "../errors";
import type { JoinSpec } from "../types";

/** Outcome of a join, including accounting stats. */
export interface JoinOutcome {
  readonly frame: DataFrame;
  readonly matchedPairs: number;
  readonly unmatchedLeft: number;
  readonly unmatchedRight: number;
  readonly renamedColumns: readonly string[];
}

interface CompiledKey {
  readonly fn: (row: number) => CellValue;
  readonly name: string;
}

function compileJoinKey(frame: DataFrame, expression: string, side: "left" | "right"): CompiledKey {
  const column = frame.column(expression);
  if (column !== undefined && /^[A-Za-z_][A-Za-z0-9_.]*$/.test(expression)) {
    return { fn: (row) => column.at(row), name: expression };
  }
  if (column === undefined && /^[A-Za-z_][A-Za-z0-9_.]*$/.test(expression)) {
    throw dataError(DATA_ERROR_CODES.notFound, `unknown ${side} join key column '${expression}'`);
  }
  return { fn: compileValueFn(frame, expression), name: expression };
}

function materializeSide(column: DataColumn, indices: readonly number[]): DataColumn {
  const values: CellValue[] = indices.map((index) => (index < 0 ? null : column.at(index)));
  return buildColumn(column.name, column.kind, values);
}

/** Join two frames on one or more equality key pairs. */
export function joinFrames(
  left: DataFrame,
  right: DataFrame,
  spec: JoinSpec,
  limits: DataplaneLimits = DEFAULT_DATAPLANE_LIMITS,
): JoinOutcome {
  const type: JoinType = spec.type;
  const suffix = spec.suffix ?? "_right";
  if (spec.on.length === 0) {
    throw dataError(DATA_ERROR_CODES.validation, "join needs at least one key pair in `on`");
  }
  if (left.rowCount === 0 && right.rowCount === 0 && type === "inner") {
    return {
      frame: composeFrame([], [], limits),
      matchedPairs: 0,
      unmatchedLeft: 0,
      unmatchedRight: 0,
      renamedColumns: [],
    };
  }

  const leftKeys = spec.on.map((pair) => compileJoinKey(left, pair.left, "left"));
  const rightKeys = spec.on.map((pair) => compileJoinKey(right, pair.right, "right"));

  const buckets = new Map<string, number[]>();
  for (let row = 0; row < right.rowCount; row++) {
    const cells = rightKeys.map((key) => key.fn(row));
    if (cells.some((cell) => cell === null)) continue;
    const key = encodeKeyTuple(cells);
    const bucket = buckets.get(key);
    if (bucket === undefined) buckets.set(key, [row]);
    else bucket.push(row);
  }

  const rightKeyNames = new Set(
    rightKeys.filter((key) => /^[A-Za-z_][A-Za-z0-9_.]*$/.test(key.name)).map((key) => key.name),
  );
  const leftNames = new Set(left.columnNames);
  const renamed: string[] = [];
  const rightMetas: ColumnMeta[] = [];
  const rightColumns: DataColumn[] = [];
  for (const meta of right.schema) {
    if (type !== "full" && rightKeyNames.has(meta.name) && leftNames.has(meta.name)) continue;
    let name = meta.name;
    if (leftNames.has(name)) {
      name = `${name}${suffix}`;
      let bump = 2;
      while (leftNames.has(name) || rightMetas.some((m) => m.name === name)) {
        name = `${meta.name}${suffix}${String(bump++)}`;
      }
      renamed.push(name);
    }
    rightMetas.push({ name, kind: meta.kind });
    rightColumns.push(right.column(meta.name) as DataColumn);
  }

  const leftRows: number[] = [];
  const rightRows: number[] = [];
  const rightMatched = new Uint8Array(right.rowCount);
  let matchedPairs = 0;
  for (let row = 0; row < left.rowCount; row++) {
    const cells = leftKeys.map((key) => key.fn(row));
    const bucket = cells.some((cell) => cell === null)
      ? undefined
      : buckets.get(encodeKeyTuple(cells));
    if (bucket === undefined) {
      if (type === "left" || type === "full") {
        leftRows.push(row);
        rightRows.push(-1);
      }
      continue;
    }
    for (const rightRow of bucket) {
      matchedPairs++;
      leftRows.push(row);
      rightRows.push(rightRow);
      rightMatched[rightRow] = 1;
    }
  }

  let unmatchedRight = 0;
  if (type === "right" || type === "full") {
    for (let row = 0; row < right.rowCount; row++) {
      if (rightMatched[row] === 0) {
        unmatchedRight++;
        leftRows.push(-1);
        rightRows.push(row);
      }
    }
  }

  const columns: DataColumn[] = left.schema.map((meta) =>
    materializeSide(left.column(meta.name) as DataColumn, leftRows),
  );
  for (let i = 0; i < rightMetas.length; i++) {
    const column = rightColumns[i];
    if (column !== undefined) columns.push(materializeSide(column, rightRows));
  }
  const metas: ColumnMeta[] = [
    ...left.schema.map((meta) => ({ ...meta })),
    ...rightMetas,
  ];
  const unmatchedLeft = type === "left" || type === "full" ? rightRows.filter((r) => r < 0).length : 0;

  return {
    frame: composeFrame(metas, columns, limits),
    matchedPairs,
    unmatchedLeft,
    unmatchedRight,
    renamedColumns: renamed,
  };
}

/** Infer the natural join keys from same-named columns. */
export function naturalJoinKeys(
  left: DataFrame,
  right: DataFrame,
): readonly { readonly left: string; readonly right: string }[] {
  const rightNames = new Set(right.columnNames);
  return left.columnNames
    .filter((name) => rightNames.has(name))
    .map((name) => ({ left: name, right: name }));
}
