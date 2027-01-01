/**
 * @cowork/engine — dataplane: window functions.
 *
 * Each window spec appends ONE column to a copy of the frame. Rows are first
 * grouped into partitions, sorted by the ORDER BY keys, and the function is
 * computed per partition; results are written back through the original row
 * indices so the frame's physical order never changes (SQL window semantics).
 */

import type { CellValue, ColumnMeta, DataplaneLimits, OrderKey, WindowSpec } from "../types";
import { DEFAULT_DATAPLANE_LIMITS } from "../types";
import { compareCells, encodeKeyTuple } from "../frame";
import type { DataColumn, DataFrame } from "../frame";
import { createAggregator } from "./aggregators";
import { buildColumn, compileValueFn, composeFrame } from "./select";
import { dataError, DATA_ERROR_CODES } from "../errors";

/** Outcome of a window operation. */
export interface WindowOutcome {
  readonly frame: DataFrame;
  readonly addedColumns: readonly string[];
}

interface OrderConfig {
  readonly fn: (row: number) => CellValue;
  readonly dir: "asc" | "desc";
  readonly nulls: "first" | "last" | "auto";
}

interface CompiledWindow {
  readonly spec: WindowSpec;
  readonly argFn: ((row: number) => CellValue) | null;
  readonly partitionFns: readonly ((row: number) => CellValue)[];
  readonly orderFns: readonly OrderConfig[];
}

function compileWindow(frame: DataFrame, spec: WindowSpec): CompiledWindow {
  const argFn = spec.arg === undefined ? null : compileValueFn(frame, spec.arg);
  const partitionFns = (spec.partitionBy ?? []).map((key) => compileValueFn(frame, key));
  const orderFns = (spec.orderBy ?? []).map((key: OrderKey) => ({
    fn: compileValueFn(frame, key.key),
    dir: key.dir ?? "asc",
    nulls: key.nulls ?? "auto",
  }));
  return { spec, argFn, partitionFns, orderFns };
}

function compareWithNulls(a: CellValue, b: CellValue, cfg: OrderConfig): number {
  const nullsFirst = cfg.nulls === "first" || (cfg.nulls === "auto" && cfg.dir === "desc");
  if (a === null && b === null) return 0;
  if (a === null) return nullsFirst ? -1 : 1;
  if (b === null) return nullsFirst ? 1 : -1;
  const cmp = compareCells(a, b);
  return cfg.dir === "desc" ? -cmp : cmp;
}

function buildPartitions(
  frame: DataFrame,
  partitionFns: readonly ((row: number) => CellValue)[],
): readonly (readonly number[])[] {
  const map = new Map<string, number[]>();
  for (let row = 0; row < frame.rowCount; row++) {
    const key = encodeKeyTuple(partitionFns.map((fn) => fn(row)));
    const bucket = map.get(key);
    if (bucket === undefined) map.set(key, [row]);
    else bucket.push(row);
  }
  return [...map.values()];
}

function sortPartition(rows: readonly number[], orderFns: readonly OrderConfig[]): number[] {
  if (orderFns.length === 0) return [...rows];
  const decorated = rows.map((row) => ({ row, keys: orderFns.map((cfg) => cfg.fn(row)) }));
  decorated.sort((a, b) => {
    for (let i = 0; i < orderFns.length; i++) {
      const cfg = orderFns[i];
      if (cfg === undefined) continue;
      const cmp = compareWithNulls(a.keys[i] ?? null, b.keys[i] ?? null, cfg);
      if (cmp !== 0) return cmp;
    }
    return (a.row ?? 0) - (b.row ?? 0);
  });
  return decorated.map((entry) => entry.row);
}

function sameOrderTuple(
  ordered: readonly number[],
  a: number,
  b: number,
  compiled: CompiledWindow,
): boolean {
  if (compiled.orderFns.length === 0) return false;
  for (const cfg of compiled.orderFns) {
    if (compareWithNulls(cfg.fn(ordered[a] ?? 0), cfg.fn(ordered[b] ?? 0), cfg) !== 0) return false;
  }
  return true;
}

function windowResultKind(spec: WindowSpec): ColumnMeta["kind"] {
  switch (spec.fn) {
    case "row_number":
    case "rank":
    case "dense_rank":
    case "ntile":
    case "running_sum":
    case "running_avg":
    case "running_min":
    case "running_max":
    case "running_count":
      return "number";
    case "lag":
    case "lead":
    case "first_value":
    case "last_value":
      return "string";
  }
}

function finalKind(frame: DataFrame, spec: WindowSpec): ColumnMeta["kind"] {
  const bareArg = spec.arg !== undefined && /^[A-Za-z_][A-Za-z0-9_.]*$/.test(spec.arg);
  if (
    bareArg &&
    ["lag", "lead", "first_value", "last_value"].includes(spec.fn) &&
    spec.arg !== undefined
  ) {
    return frame.column(spec.arg)?.kind ?? "string";
  }
  return windowResultKind(spec);
}

function computePartition(
  results: CellValue[],
  ordered: readonly number[],
  compiled: CompiledWindow,
): void {
  const spec = compiled.spec;
  const n = ordered.length;
  const argAt = (i: number): CellValue =>
    compiled.argFn === null ? null : compiled.argFn(ordered[i] ?? 0);

  switch (spec.fn) {
    case "row_number":
      for (let i = 0; i < n; i++) results[ordered[i] ?? 0] = i + 1;
      break;
    case "rank": {
      for (let i = 0; i < n; i++) {
        const previous = ordered[i - 1];
        const rank =
          i === 0 || previous === undefined || !sameOrderTuple(ordered, previous, i, compiled)
            ? i + 1
            : (results[previous] as number);
        results[ordered[i] ?? 0] = rank;
      }
      break;
    }
    case "dense_rank": {
      let dense = 0;
      for (let i = 0; i < n; i++) {
        const previous = ordered[i - 1];
        if (i === 0 || previous === undefined || !sameOrderTuple(ordered, previous, i, compiled)) dense++;
        results[ordered[i] ?? 0] = dense;
      }
      break;
    }
    case "lag":
    case "lead": {
      const offset = Math.max(1, Math.floor(spec.offset ?? 1));
      const direction = spec.fn === "lag" ? -1 : 1;
      for (let i = 0; i < n; i++) {
        const target = i + direction * offset;
        results[ordered[i] ?? 0] =
          target < 0 || target >= n ? (spec.defaultValue ?? null) : argAt(target);
      }
      break;
    }
    case "ntile": {
      const buckets = Math.floor(spec.buckets ?? 0);
      if (buckets < 1) throw dataError(DATA_ERROR_CODES.validation, "ntile requires buckets >= 1");
      const base = Math.floor(n / buckets);
      const remainder = n % buckets;
      let index = 0;
      for (let bucket = 0; bucket < Math.min(buckets, n); bucket++) {
        const size = base + (bucket < remainder ? 1 : 0);
        for (let k = 0; k < size && index < n; k++) {
          results[ordered[index] ?? 0] = bucket + 1;
          index++;
        }
      }
      break;
    }
    case "running_sum":
    case "running_avg":
    case "running_min":
    case "running_max":
    case "running_count": {
      const aggregateName =
        spec.fn === "running_sum"
          ? "sum"
          : spec.fn === "running_avg"
            ? "avg"
            : spec.fn === "running_min"
              ? "min"
              : spec.fn === "running_max"
                ? "max"
                : "count";
      const aggregator = createAggregator(aggregateName);
      for (let i = 0; i < n; i++) {
        aggregator.push(compiled.argFn === null ? 0 : argAt(i));
        results[ordered[i] ?? 0] = aggregator.result();
      }
      break;
    }
    case "first_value":
      for (let i = 0; i < n; i++) results[ordered[i] ?? 0] = argAt(0);
      break;
    case "last_value":
      for (let i = 0; i < n; i++) results[ordered[i] ?? 0] = argAt(n - 1);
      break;
  }
}

/** Append one computed column per window spec. */
export function windowOp(
  frame: DataFrame,
  specs: readonly WindowSpec[],
  limits: DataplaneLimits = DEFAULT_DATAPLANE_LIMITS,
): WindowOutcome {
  if (specs.length === 0) return { frame, addedColumns: [] };
  const seen = new Set(frame.columnNames);
  for (const spec of specs) {
    if (spec.name.length === 0) throw dataError(DATA_ERROR_CODES.validation, "window name is required");
    if (seen.has(spec.name)) {
      throw dataError(DATA_ERROR_CODES.conflict, `window column '${spec.name}' already exists`);
    }
    seen.add(spec.name);
    if (
      ["lag", "lead", "first_value", "last_value"].includes(spec.fn) &&
      spec.arg === undefined
    ) {
      throw dataError(DATA_ERROR_CODES.validation, `window fn '${spec.fn}' requires 'arg'`);
    }
    if (spec.fn === "ntile" && (spec.buckets === undefined || Math.floor(spec.buckets) < 1)) {
      throw dataError(DATA_ERROR_CODES.validation, "ntile requires buckets >= 1");
    }
  }

  const compiled = specs.map((spec) => compileWindow(frame, spec));
  const added: DataColumn[] = compiled.map((entry) => {
    const results: CellValue[] = new Array(frame.rowCount).fill(null);
    for (const partition of buildPartitions(frame, entry.partitionFns)) {
      computePartition(results, sortPartition(partition, entry.orderFns), entry);
    }
    return buildColumn(entry.spec.name, finalKind(frame, entry.spec), results);
  });

  const metas: ColumnMeta[] = [
    ...frame.schema.map((meta) => ({ ...meta })),
    ...specs.map((spec) => ({ name: spec.name, kind: finalKind(frame, spec) })),
  ];
  const columns: DataColumn[] = [
    ...frame.schema.map((meta) => frame.column(meta.name) as DataColumn),
    ...added,
  ];
  return {
    frame: composeFrame(metas, columns, limits),
    addedColumns: specs.map((spec) => spec.name),
  };
}
