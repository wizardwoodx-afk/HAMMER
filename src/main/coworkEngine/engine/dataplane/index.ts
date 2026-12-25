/**
 * @cowork/engine — dataplane: public surface.
 *
 * A pure tabular-analytics module. Every function takes explicit inputs plus
 * optional resource limits; `createDataplane` binds a limit set and an
 * injected clock into a single facade for callers that prefer a configured
 * instance. No file/network I/O and no direct clock reads live here.
 */

// -- contracts ---------------------------------------------------------------
export type {
  AggregateFnName,
  AggregateSpec,
  CellValue,
  ChartAxis,
  ChartKind,
  ChartRecommendation,
  ChartSeries,
  ChartSpec,
  ColumnKind,
  ColumnMeta,
  ColumnProfile,
  DatasetProfile,
  DataplaneLimits,
  FrequencyEntry,
  HistogramBucket,
  IngestResult,
  JoinKeyPair,
  JoinSpec,
  JoinType,
  Millis,
  OrderKey,
  PivotSpec,
  SchemaWarning,
  UnpivotSpec,
  ValuedColumnKind,
  WindowFnName,
  WindowSpec,
} from "./types";
export {
  AGGREGATE_FN_NAMES,
  CHART_KINDS,
  COLUMN_KINDS,
  DEFAULT_DATAPLANE_LIMITS,
  JOIN_TYPES,
  WINDOW_FN_NAMES,
  isCellValue,
  resolveDataplaneLimits,
  sanitizeNumber,
} from "./types";

// -- errors ------------------------------------------------------------------
export { DATA_ERROR_CODES, dataError, toToolErrorPayload } from "./errors";
export type { DataErrorCode, ToolErrorPayload } from "./errors";

// -- frame -------------------------------------------------------------------
export type { DataColumn, DataFrame } from "./frame";
export {
  ColumnBuilder,
  FrameBuilder,
  assertValidColumnName,
  cellEquals,
  coerceCell,
  compareCells,
  createFrame,
  encodeKeyCell,
  encodeKeyTuple,
  frameFromRows,
  packColumn,
  renderCellForOutput,
  renderCellToString,
  renderDatetime,
  truthy,
} from "./frame";

// -- expression --------------------------------------------------------------
export type {
  BinaryNode,
  BinaryOp,
  CallNode,
  ExprNode,
  IdentNode,
  InListNode,
  IsNullNode,
  LiteralNode,
  TernaryNode,
  UnaryNode,
  UnaryOp,
} from "./expr/ast";
export { BINARY_OPS, collectIdents, exprToString } from "./expr/ast";
export type { Token, TokenType } from "./expr/lexer";
export { lex, lexOrThrow } from "./expr/lexer";
export { parseExpression, tryParseExpression } from "./expr/parser";
export type { EvalContext, RowFn } from "./expr/eval";
export {
  compileExpression,
  inferExprKind,
  makeEvalContext,
} from "./expr/eval";
export type { ScalarFunction } from "./expr/functions";
export {
  applyScalarFunction,
  checkFunctionArity,
  listScalarFunctions,
  lookupScalarFunction,
} from "./expr/functions";

// -- ingest ------------------------------------------------------------------
export {
  CANDIDATE_DELIMITERS,
  detectHeader,
  normalizeColumnNames,
  sniffDelimiter,
} from "./ingest/detect";
export type { DelimiterProbe, HeaderDecision, HeaderScore } from "./ingest/detect";
export type { CsvParseOptions, CsvParseResult } from "./ingest/csv";
export { parseCsv, parseDelimited, parseTsv, stripBom, toCsvText } from "./ingest/csv";
export type { CastOutcome, ColumnInference, DatetimeProbe, InferredSchema } from "./schema";
export {
  buildFrameFromRaw,
  castColumn,
  inferColumnKind,
  inferSchema,
  parseBooleanToken,
  probeDatetime,
} from "./schema";

// -- ops ---------------------------------------------------------------------
export type { Aggregator, AggregatorOptions } from "./ops/aggregators";
export {
  createAggregator,
  defaultAggregateName,
  keyToDisplay,
  validateAggregatorSpec,
} from "./ops/aggregators";
export type { AggregateOutcome, AggregateQuery } from "./ops/aggregate";
export { aggregateFrame } from "./ops/aggregate";
export type { ProjectionItem, SelectOutcome, SelectSpec } from "./ops/select";
export {
  applySelect,
  buildColumn,
  compileValueFn,
  composeFrame,
  filterToIndices,
  frameEvalContext,
  parseFilterExpression,
  previewCell,
  projectColumnRows,
} from "./ops/select";
export type { JoinOutcome } from "./ops/join";
export { joinFrames, naturalJoinKeys } from "./ops/join";
export type { PivotOutcome, UnpivotOutcome } from "./ops/pivot";
export { pivotFrame, unpivotFrame } from "./ops/pivot";
export type { WindowOutcome } from "./ops/window";
export { windowOp } from "./ops/window";
export { distinctFrame, limitFrame, sortFrame, unionFrames } from "./ops/basic";

// -- storage -----------------------------------------------------------------
export { crc32, crc32Bytes, crc32Hex, fnv1a, fnv1aHex } from "./storage/checksum";
export { COLUMNAR_MAGIC, readColumnar, writeColumnar } from "./storage/columnar";
export type { ReadColumnarOutcome, WriteColumnarOptions } from "./storage/columnar";

// -- profile + charts --------------------------------------------------------
export { profileFrame } from "./profile";
export { buildChart, CHART_PALETTE } from "./charts";
export type { ChartRequest } from "./charts";

// -- facade ------------------------------------------------------------------
import type { DataplaneLimits } from "./types";
import { resolveDataplaneLimits } from "./types";
import { parseCsv } from "./ingest/csv";

/**
 * A configured dataplane facade. The limits are resolved once; the clock is
 * injected by the composition layer (derived from host.time) and used only
 * by operations that stamp an output.
 */
export interface Dataplane {
  readonly limits: DataplaneLimits;
  /** Current injected wall-clock milliseconds. */
  now(): number;
  /** Convenience: compile a text frame from CSV with the bound limits. */
  fromCsv(text: string): import("./ingest/csv").CsvParseResult;
}

/**
 * Bind resource limits and an injected clock into a dataplane facade.
 *
 * @param deps - clock and optional limit overrides.
 */
export function createDataplane(deps: {
  readonly now: () => number;
  readonly limits?: Partial<DataplaneLimits>;
}): Dataplane {
  const limits = resolveDataplaneLimits(deps.limits);
  return {
    limits,
    now: deps.now,
    fromCsv: (text) => parseCsv(text, { limits }),
  };
}
