// Public barrel for the activity-insights module.
//
// The algorithms are pure and operate on `ActivityFact[]`; the host owns
// collection, persistence and transport. Five surfaces are exposed:
// bucketing/series, top-N ranking, objective burn evaluation, the query
// language, and deterministic CSV/JSONL export.

export {
  BUCKET_MS,
  BUCKET_SIZES,
  DEFAULT_INSIGHTS_CONFIG,
  FACT_KINDS,
  METRIC_TABLE,
  MS_PER_DAY,
  MS_PER_HOUR,
  SERIES_METRIC_LIST,
  TOP_METRIC_LIST,
  UNGROUPED_KEY,
  bucketStartOf,
  dayKeyUtc,
  dayStartUtc,
  hourKeyUtc,
  hourStartUtc,
  microsToUsd,
  metricValueOfRow,
  monthStartUtc,
  normalizeRange,
  resolveInsightsConfig,
  usdToMicros,
  weekStartUtc,
} from './types';
export type {
  ActivityFact,
  AggregateMode,
  BucketSize,
  FactKind,
  InsightsConfig,
  JsonObject,
  JsonValue,
  Millis,
  MetricMeta,
  Result,
  SeriesMetric,
  TopMetric,
} from './types';
export { domainError, err, ok } from './types';
export type { DomainError, ErrorCode, Err, Ok } from './types';

export {
  aggregateMetric,
  bucketGrid,
  bucketStartFor,
  buildSeries,
  finalizeBucketValue,
  gridIsContiguous,
} from './series';
export type { BucketGrid, BucketSlot, SeriesPoint } from './series';

export {
  clampTopLimit,
  compareTopEntries,
  isTopMetric,
  rankTop,
  roundUsd,
} from './ranking';
export type { TopEntry } from './ranking';

export {
  MAX_BURN,
  computeBurnRates,
  evaluateObjective,
  isBreached,
  validateObjective,
} from './slo';
export type {
  AggregateOf,
  ObjectiveDefinition,
  ObjectiveRecord,
  ValidationResult,
} from './slo';

export {
  DSL_KEYWORDS,
  QUERY_BUCKETS,
  QUERY_CMP_OPS,
  QUERY_DIMENSIONS,
  QUERY_FIELDS,
  QUERY_METRICS,
  QueryParseError,
  aggregateMetric as aggregateQueryMetric,
  compareValues,
  dimensionValueOf,
  evaluateQuery,
  fieldValueOf,
  parseQuery,
  tokenizeQuery,
  tryParseQuery,
  evalCondition,
} from './query';
export type {
  DslCmpOp,
  DslDimension,
  DslExpr,
  DslField,
  DslMetric,
  DslQuery,
  DslValue,
  ParseDiagnostic,
  QueryResultSet,
  Token,
  TokenKind,
} from './query';

export {
  CSV_COLUMNS,
  csvEscape,
  csvLine,
  csvParse,
  toCsv,
  toExportRecord,
  toJsonl,
} from './export';
export type { FactExportRecord } from './export';

export {
  ALERT_OPS,
  compareWithOp,
  dedupeAllows,
  ruleDedupeKey,
  validateAlertRule,
} from './alerts';
export type { AlertOp, AlertRuleInput } from './alerts';

export {
  BUDGET_ACTIONS,
  BUDGET_SCOPES,
  BUDGET_WINDOWS,
  budgetWindowBounds,
  spendKindsFor,
  validateBudgetInput,
} from './budgets';
export type { BudgetAction, BudgetInput, BudgetScope, BudgetWindow } from './budgets';
