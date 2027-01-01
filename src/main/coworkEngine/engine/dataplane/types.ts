/**
 * @cowork/engine — dataplane: shared vocabulary.
 *
 * The dataplane is a pure tabular-analytics subsystem. It ingests delimited
 * text into an in-memory columnar frame, evaluates a bounded expression
 * language over that frame, and offers relational/window/pivot operations,
 * profiling, columnar serialization and chart specs. Every capability that
 * touches the world (time, resource limits) is injected; the core never
 * reads a clock, a file or the network directly.
 */

/** Epoch milliseconds. Injected by the caller; never produced with Date.now here. */
export type Millis = number;

/** The five logical column kinds. `null` is a valid (all-null) kind. */
export type ColumnKind = "number" | "string" | "boolean" | "datetime" | "null";

/** Column kinds that carry values. */
export type ValuedColumnKind = Exclude<ColumnKind, "null">;

/** One cell. Numbers are finite; NaN/Infinity never enter a frame. */
export type CellValue = null | string | number | boolean;

/** Frozen list of every column kind. */
export const COLUMN_KINDS: readonly ColumnKind[] = Object.freeze([
  "number",
  "string",
  "boolean",
  "datetime",
  "null",
]);

/**
 * Type guard for the cell union. Arrays, objects and non-finite numbers are
 * not cells (CONVENTIONS §4: validate at the boundary).
 */
export function isCellValue(value: unknown): value is CellValue {
  return (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean" ||
    (typeof value === "number" && Number.isFinite(value))
  );
}

/** Normalize a number into the frame's finite domain. */
export function sanitizeNumber(value: number): number | null {
  return Number.isFinite(value) ? value : null;
}

/** A column's name and logical kind. */
export interface ColumnMeta {
  readonly name: string;
  readonly kind: ColumnKind;
}

/** Why a column was cast or kept the way it was during ingest. */
export interface SchemaWarning {
  readonly column: string;
  readonly code:
    | "lossy_cast"
    | "cast_failures"
    | "mixed_types"
    | "low_confidence"
    | "empty_column";
  readonly detail: string;
}

/** Result of ingesting raw rows into a frame. */
export interface IngestResult {
  readonly frame: import("./frame").DataFrame;
  readonly schema: readonly ColumnMeta[];
  readonly warnings: readonly SchemaWarning[];
  readonly rows: number;
  readonly columns: number;
}

/** One ORDER BY key. `auto` places nulls last for asc and first for desc. */
export interface OrderKey {
  readonly key: string;
  readonly dir: "asc" | "desc";
  readonly nulls: "first" | "last" | "auto";
}

/** Aggregate function names (single source of truth for validation). */
export type AggregateFnName =
  | "count"
  | "sum"
  | "min"
  | "max"
  | "avg"
  | "first"
  | "last"
  | "countDistinct"
  | "percentile"
  | "stddev"
  | "variance";

/** Frozen list of aggregate function names. */
export const AGGREGATE_FN_NAMES: readonly AggregateFnName[] = Object.freeze([
  "count",
  "sum",
  "min",
  "max",
  "avg",
  "first",
  "last",
  "countDistinct",
  "percentile",
  "stddev",
  "variance",
]);

/** One aggregate over a column/expression with an output name. */
export interface AggregateSpec {
  readonly name?: string;
  readonly fn: AggregateFnName;
  /** `count` may omit it to count rows. */
  readonly arg?: string;
  /** Percentile point in (0, 100]; required for `percentile`. */
  readonly p?: number;
}

/** Equality join kinds. */
export type JoinType = "inner" | "left" | "right" | "full";

/** Frozen list of join kinds. */
export const JOIN_TYPES: readonly JoinType[] = Object.freeze([
  "inner",
  "left",
  "right",
  "full",
]);

/** A pair of equality join keys (column names or expressions). */
export interface JoinKeyPair {
  readonly left: string;
  readonly right: string;
}

/** A join specification. */
export interface JoinSpec {
  readonly type: JoinType;
  readonly on: readonly JoinKeyPair[];
  /** Suffix for colliding right-side columns (default `_right`). */
  readonly suffix?: string;
}

/** Pivot long data wide: aggregate `value` across `columns` per `index`. */
export interface PivotSpec {
  readonly index: readonly string[];
  readonly columns: string;
  readonly value: string;
  readonly fn: AggregateFnName;
  readonly p?: number;
  readonly fillValue?: CellValue;
  readonly sortColumns?: boolean;
  readonly maxColumns?: number;
}

/** Melt wide data narrow into variable/value pairs. */
export interface UnpivotSpec {
  readonly idColumns: readonly string[];
  readonly valueColumns: readonly string[];
  readonly variableName?: string;
  readonly valueName?: string;
  readonly dropNulls?: boolean;
}

/** Window function names. */
export type WindowFnName =
  | "row_number"
  | "rank"
  | "dense_rank"
  | "lag"
  | "lead"
  | "ntile"
  | "running_sum"
  | "running_avg"
  | "running_min"
  | "running_max"
  | "running_count"
  | "first_value"
  | "last_value";

/** Frozen list of window function names. */
export const WINDOW_FN_NAMES: readonly WindowFnName[] = Object.freeze([
  "row_number",
  "rank",
  "dense_rank",
  "lag",
  "lead",
  "ntile",
  "running_sum",
  "running_avg",
  "running_min",
  "running_max",
  "running_count",
  "first_value",
  "last_value",
]);

/** One window column: `fn` over an optional `arg`, partitioned and ordered. */
export interface WindowSpec {
  readonly name: string;
  readonly fn: WindowFnName;
  readonly arg?: string;
  readonly offset?: number;
  readonly defaultValue?: CellValue;
  readonly buckets?: number;
  readonly partitionBy?: readonly string[];
  readonly orderBy?: readonly OrderKey[];
}

/** Chart kinds produced by the chart compiler. */
export type ChartKind = "bar" | "line" | "scatter" | "pie" | "histogram" | "boxplot";

/** Frozen list of chart kinds. */
export const CHART_KINDS: readonly ChartKind[] = Object.freeze([
  "bar",
  "line",
  "scatter",
  "pie",
  "histogram",
  "boxplot",
]);

/** One chart axis descriptor. */
export interface ChartAxis {
  readonly label: string;
  readonly scale: "linear" | "log" | "category" | "time";
  readonly unit?: string;
}

/** One chart series. `layout` tells a renderer how to read `points`. */
export interface ChartSeries {
  readonly name: string;
  readonly color: string;
  readonly points: readonly (readonly CellValue[])[];
  readonly layout: "xy" | "value" | "box" | "bucket";
}

/** A renderer-agnostic chart specification. */
export interface ChartSpec {
  readonly kind: ChartKind;
  readonly title: string;
  readonly axes: { readonly x?: ChartAxis; readonly y?: ChartAxis };
  readonly series: readonly ChartSeries[];
  readonly palette: readonly string[];
  readonly warnings: readonly string[];
}

/** A recommendation emitted by the profiler. */
export interface ChartRecommendation {
  readonly kind: ChartKind;
  readonly score: number;
  readonly reason: string;
  readonly x?: string;
  readonly y?: string;
}

/** One histogram bucket. */
export interface HistogramBucket {
  readonly from: number;
  readonly to: number;
  readonly count: number;
}

/** One value-frequency entry. */
export interface FrequencyEntry {
  readonly value: string;
  readonly count: number;
  readonly ratio: number;
}

/** Per-column profile produced by `profile.ts`. */
export interface ColumnProfile {
  readonly name: string;
  readonly kind: ColumnKind;
  readonly count: number;
  readonly nullCount: number;
  readonly distinctCount: number;
  readonly min: CellValue;
  readonly max: CellValue;
  readonly mean: number | null;
  readonly topFrequencies: readonly FrequencyEntry[];
  readonly histogram: readonly HistogramBucket[];
}

/** Dataset-wide profile. */
export interface DatasetProfile {
  readonly rowCount: number;
  readonly columnCount: number;
  readonly nullCells: number;
  readonly duplicateRows: number;
  readonly columns: readonly ColumnProfile[];
  readonly warnings: readonly string[];
  readonly recommendations: readonly ChartRecommendation[];
  readonly at: Millis;
}

/**
 * Resource bounds for every dataplane operation. All values are positive and
 * clamped by {@link resolveDataplaneLimits} so a caller cannot disable a guard.
 */
export interface DataplaneLimits {
  readonly maxRows: number;
  readonly maxColumns: number;
  readonly maxInputChars: number;
  readonly maxExpressionChars: number;
  readonly maxExpressionNodes: number;
  readonly maxExpressionDepth: number;
  readonly maxPivotColumns: number;
  readonly maxProfileRows: number;
  readonly maxHistogramBuckets: number;
  readonly topK: number;
}

/** Conservative defaults; every operation stays well inside these caps. */
export const DEFAULT_DATAPLANE_LIMITS: Readonly<DataplaneLimits> = Object.freeze({
  maxRows: 200_000,
  maxColumns: 512,
  maxInputChars: 16_000_000,
  maxExpressionChars: 8_192,
  maxExpressionNodes: 4_096,
  maxExpressionDepth: 48,
  maxPivotColumns: 256,
  maxProfileRows: 100_000,
  maxHistogramBuckets: 24,
  topK: 8,
});

/**
 * Merge caller overrides over the defaults with per-field clamping. Bad
 * values fall back to the default instead of widening a guard.
 *
 * @param overrides - partial, untrusted limit overrides.
 * @returns a fully populated, bounded limit set.
 */
export function resolveDataplaneLimits(overrides?: Partial<DataplaneLimits>): DataplaneLimits {
  const base = DEFAULT_DATAPLANE_LIMITS;
  if (overrides === undefined) return { ...base };
  const pick = (
    value: number | undefined,
    fallback: number,
    min: number,
    max: number,
  ): number => {
    if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
    return Math.min(max, Math.max(min, Math.floor(value)));
  };
  return {
    maxRows: pick(overrides.maxRows, base.maxRows, 1, 5_000_000),
    maxColumns: pick(overrides.maxColumns, base.maxColumns, 1, 16_384),
    maxInputChars: pick(overrides.maxInputChars, base.maxInputChars, 1_000, 200_000_000),
    maxExpressionChars: pick(overrides.maxExpressionChars, base.maxExpressionChars, 64, 65_536),
    maxExpressionNodes: pick(overrides.maxExpressionNodes, base.maxExpressionNodes, 16, 65_536),
    maxExpressionDepth: pick(overrides.maxExpressionDepth, base.maxExpressionDepth, 4, 256),
    maxPivotColumns: pick(overrides.maxPivotColumns, base.maxPivotColumns, 2, 4_096),
    maxProfileRows: pick(overrides.maxProfileRows, base.maxProfileRows, 100, 2_000_000),
    maxHistogramBuckets: pick(overrides.maxHistogramBuckets, base.maxHistogramBuckets, 2, 512),
    topK: pick(overrides.topK, base.topK, 1, 100),
  };
}
