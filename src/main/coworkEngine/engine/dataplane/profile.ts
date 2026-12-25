/**
 * @cowork/engine — dataplane: dataset profiler.
 *
 * Produces per-column statistics (counts, distinct values, min/max, mean,
 * frequency table, histogram) and dataset-wide signals (duplicate rows,
 * null cells). Work is bounded by `maxProfileRows` and `topK`; above the row
 * cap the profiler samples evenly instead of scanning every row. Charts are
 * recommended from the observed column kinds. The clock is injected.
 */

import type {
  CellValue,
  ChartRecommendation,
  ColumnProfile,
  DataplaneLimits,
  DatasetProfile,
  FrequencyEntry,
  HistogramBucket,
} from "./types";
import { DEFAULT_DATAPLANE_LIMITS } from "./types";
import { compareCells, encodeKeyTuple, renderCellToString } from "./frame";
import type { DataFrame } from "./frame";

function numeric(value: CellValue): number | null {
  return typeof value === "number" ? value : null;
}

function sampleRows(rowCount: number, maxRows: number): readonly number[] {
  if (rowCount <= maxRows) return Array.from({ length: rowCount }, (_, i) => i);
  const step = rowCount / maxRows;
  const out: number[] = [];
  for (let i = 0; i < maxRows; i++) out.push(Math.min(rowCount - 1, Math.floor(i * step)));
  return out;
}

function histogram(
  values: readonly number[],
  buckets: number,
): readonly HistogramBucket[] {
  if (values.length === 0) return [];
  let min = Infinity;
  let max = -Infinity;
  for (const value of values) {
    if (value < min) min = value;
    if (value > max) max = value;
  }
  if (min === max) return [{ from: min, to: max, count: values.length }];
  const width = (max - min) / buckets;
  const counts = new Array<number>(buckets).fill(0);
  for (const value of values) {
    const index = Math.min(buckets - 1, Math.max(0, Math.floor((value - min) / width)));
    counts[index] = (counts[index] ?? 0) + 1;
  }
  return counts.map((count, i) => ({ from: min + i * width, to: min + (i + 1) * width, count }));
}

function topFrequencies(
  values: readonly CellValue[],
  topK: number,
): readonly FrequencyEntry[] {
  const counts = new Map<string, number>();
  for (const value of values) {
    const key = value === null ? "null" : renderCellToString(value);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([value, count]) => ({ value, count, ratio: count / Math.max(1, values.length) }))
    .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value))
    .slice(0, topK);
}

/** Profile one column over the sampled rows. */
function profileColumn(
  frame: DataFrame,
  name: string,
  rows: readonly number[],
  limits: DataplaneLimits,
): ColumnProfile {
  const column = frame.column(name);
  const kind = column?.kind ?? "null";
  const cells = column === undefined ? [] : rows.map((row) => column.at(row));
  const nonNull = cells.filter((cell) => cell !== null);
  const nullCount = cells.length - nonNull.length;
  const numbers = nonNull.map(numeric).filter((value): value is number => value !== null);
  const distinct = new Set<string>();
  for (const cell of nonNull) distinct.add(encodeKeyTuple([cell]));
  let min: CellValue = null;
  let max: CellValue = null;
  for (const cell of nonNull) {
    if (min === null || compareCells(cell, min) < 0) min = cell;
    if (max === null || compareCells(cell, max) > 0) max = cell;
  }
  const mean =
    numbers.length === 0 ? null : numbers.reduce((a, b) => a + b, 0) / numbers.length;
  return {
    name,
    kind,
    count: cells.length,
    nullCount,
    distinctCount: distinct.size,
    min,
    max,
    mean,
    topFrequencies: topFrequencies(nonNull, limits.topK),
    histogram: histogram(numbers, limits.maxHistogramBuckets),
  };
}

function recommend(columns: readonly ColumnProfile[]): readonly ChartRecommendation[] {
  const out: ChartRecommendation[] = [];
  const numericColumns = columns.filter((column) => column.kind === "number");
  const categorical = columns.find((column) => column.kind === "string" && column.distinctCount > 1);
  if (numericColumns.length >= 1 && categorical !== undefined) {
    out.push({
      kind: "bar",
      score: 0.9,
      reason: "one categorical key and one numeric measure",
      x: categorical.name,
      y: numericColumns[0]?.name,
    });
  }
  if (numericColumns.length >= 2) {
    out.push({
      kind: "scatter",
      score: 0.7,
      reason: "two numeric measures",
      x: numericColumns[0]?.name,
      y: numericColumns[1]?.name,
    });
  }
  if (numericColumns.length === 1 && categorical === undefined) {
    out.push({
      kind: "histogram",
      score: 0.6,
      reason: "single numeric distribution",
      x: numericColumns[0]?.name,
    });
  }
  return out.sort((a, b) => b.score - a.score);
}

/**
 * Profile a frame. The `at` timestamp is injected so identical frames profile
 * to identical reports under a fixed clock.
 */
export function profileFrame(
  frame: DataFrame,
  at: number,
  limits: DataplaneLimits = DEFAULT_DATAPLANE_LIMITS,
): DatasetProfile {
  const rows = sampleRows(frame.rowCount, limits.maxProfileRows);
  const columns = frame.columnNames.map((name) => profileColumn(frame, name, rows, limits));
  const uniqueRows = new Set<string>();
  let duplicates = 0;
  for (const row of rows) {
    const key = encodeKeyTuple(frame.rowAt(row));
    if (uniqueRows.has(key)) duplicates++;
    else uniqueRows.add(key);
  }
  const nullCells = columns.reduce((sum, column) => sum + column.nullCount, 0);
  const warnings: string[] = [];
  for (const column of columns) {
    if (column.count > 0 && column.nullCount / column.count > 0.5) {
      warnings.push(`column '${column.name}' is more than half null`);
    }
  }
  return {
    rowCount: frame.rowCount,
    columnCount: frame.columnNames.length,
    nullCells,
    duplicateRows: duplicates,
    columns,
    warnings,
    recommendations: recommend(columns),
    at,
  };
}
