/**
 * @cowork/engine — dataplane: group-by aggregation.
 *
 * `aggregateFrame` implements SQL GROUP BY: distinct key tuples (kind-tagged
 * so `1` and `"1"` never merge) form groups, and one streaming aggregator per
 * spec is fed each row. Zero keys aggregates the whole frame into one row.
 * An optional `having` predicate filters the aggregated output frame.
 */

import type { AggregateSpec, CellValue, ColumnKind, ColumnMeta, DataplaneLimits } from "../types";
import { DEFAULT_DATAPLANE_LIMITS } from "../types";
import { encodeKeyTuple } from "../frame";
import type { DataFrame } from "../frame";
import {
  createAggregator,
  defaultAggregateName,
  validateAggregatorSpec,
} from "./aggregators";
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

/** Group-by query. */
export interface AggregateQuery {
  /** Group key columns or expressions; empty means one global group. */
  readonly keys?: readonly string[];
  readonly aggregates?: readonly AggregateSpec[];
  /** Predicate over the aggregated output columns. */
  readonly having?: string;
}

/** Result of a group-by operation. */
export interface AggregateOutcome {
  readonly frame: DataFrame;
  readonly groupCount: number;
  readonly aggregateColumns: readonly string[];
  readonly keyColumns: readonly string[];
}

interface ResolvedAggregate {
  readonly name: string;
  readonly spec: AggregateSpec;
  readonly argFn: RowFn | null;
}

interface GroupState {
  readonly keyValues: readonly CellValue[];
  readonly aggregators: readonly Aggregator[];
}

function isBareColumn(expression: string): boolean {
  return /^[A-Za-z_][A-Za-z0-9_.]*$/.test(expression);
}

function compileKey(frame: DataFrame, key: string): { readonly fn: RowFn; readonly kind: ColumnKind } {
  if (isBareColumn(key)) {
    const column = frame.column(key);
    if (column !== undefined) return { fn: (row) => column.at(row), kind: column.kind };
  }
  const ast = parseFilterExpression(key);
  const ctx = frameEvalContext(frame);
  return { fn: compileExpression(ast, ctx), kind: inferExprKind(ast, ctx) };
}

function aggregateResultKind(spec: AggregateSpec, frame: DataFrame): ColumnKind {
  switch (spec.fn) {
    case "count":
    case "countDistinct":
    case "sum":
    case "avg":
    case "percentile":
    case "stddev":
    case "variance":
      return "number";
    case "min":
    case "max":
    case "first":
    case "last": {
      if (spec.arg === undefined) return "string";
      if (isBareColumn(spec.arg)) {
        const column = frame.column(spec.arg);
        if (column !== undefined) return column.kind;
      }
      const ast = parseFilterExpression(spec.arg);
      return inferExprKind(ast, frameEvalContext(frame));
    }
  }
}

function outputKeyName(key: string, index: number): string {
  return isBareColumn(key) ? key : `key_${String(index + 1)}`;
}

/** Group a frame and compute aggregates, streaming every row exactly once. */
export function aggregateFrame(
  frame: DataFrame,
  query: AggregateQuery,
  limits: DataplaneLimits = DEFAULT_DATAPLANE_LIMITS,
): AggregateOutcome {
  const keys = query.keys ?? [];
  const specs = query.aggregates ?? [];
  if (specs.length === 0 && keys.length === 0) {
    throw dataError(DATA_ERROR_CODES.validation, "aggregate needs at least one key or aggregate");
  }

  const resolved: ResolvedAggregate[] = specs.map((spec) => {
    validateAggregatorSpec(spec);
    const name = spec.name ?? defaultAggregateName(spec.fn, spec.arg, spec.p);
    const isBareCount = spec.fn === "count" && spec.arg === undefined;
    return {
      name,
      spec,
      argFn: isBareCount ? null : compileValueFn(frame, spec.arg ?? ""),
    };
  });

  const seenNames = new Set<string>();
  for (const entry of resolved) {
    if (seenNames.has(entry.name)) {
      throw dataError(DATA_ERROR_CODES.conflict, `duplicate aggregate output name '${entry.name}'`);
    }
    seenNames.add(entry.name);
  }

  const keyFns = keys.map((key) => compileKey(frame, key));
  const keyNames = keys.map((key, index) => outputKeyName(key, index));
  const groups = new Map<string, GroupState>();
  const order: string[] = [];

  for (let row = 0; row < frame.rowCount; row++) {
    const keyValues = keyFns.map((key) => key.fn(row));
    const key = encodeKeyTuple(keyValues);
    let state = groups.get(key);
    if (state === undefined) {
      state = {
        keyValues,
        aggregators: resolved.map((entry) => createAggregator(entry.spec.fn, { p: entry.spec.p })),
      };
      groups.set(key, state);
      order.push(key);
    }
    for (let a = 0; a < resolved.length; a++) {
      const entry = resolved[a];
      const aggregator = state.aggregators[a];
      if (entry === undefined || aggregator === undefined) continue;
      aggregator.push(entry.argFn === null ? 0 : entry.argFn(row));
    }
  }

  const metaColumns: ColumnMeta[] = keyFns.map((key, i) => ({
    name: keyNames[i] ?? `key_${String(i + 1)}`,
    kind: key.kind,
  }));
  const indexColumns = keyFns.map((key, i) =>
    buildColumn(
      keyNames[i] ?? `key_${String(i + 1)}`,
      key.kind,
      order.map((groupKey) => groups.get(groupKey)?.keyValues[i] ?? null),
    ),
  );
  const aggregateColumns = resolved.map((entry, a) => {
    const kind = aggregateResultKind(entry.spec, frame);
    const values: CellValue[] = order.map(
      (groupKey) => groups.get(groupKey)?.aggregators[a]?.result() ?? null,
    );
    return buildColumn(entry.name, kind, values);
  });

  let metas: ColumnMeta[] = [
    ...metaColumns,
    ...aggregateColumns.map((column) => ({ name: column.name, kind: column.kind })),
  ];
  let columns = [...indexColumns, ...aggregateColumns];
  let outFrame = composeFrame(metas, columns, limits);

  if (query.having !== undefined && query.having.trim().length > 0) {
    const predicate = compileExpression(
      parseFilterExpression(query.having, limits),
      frameEvalContext(outFrame),
    );
    const survivors: number[] = [];
    for (let row = 0; row < outFrame.rowCount; row++) {
      if (predicate(row) === true) survivors.push(row);
    }
    metas = [];
    columns = outFrame.schema.map((meta) => {
      metas.push(meta);
      const column = outFrame.column(meta.name) as import("../frame").DataColumn;
      return buildColumn(
        meta.name,
        meta.kind,
        survivors.map((row) => column.at(row)),
      );
    });
    outFrame = composeFrame(metas, columns, limits);
  }

  return {
    frame: outFrame,
    groupCount: outFrame.rowCount,
    aggregateColumns: resolved.map((entry) => entry.name),
    keyColumns: keyNames,
  };
}
