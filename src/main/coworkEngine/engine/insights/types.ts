// Local contracts and frozen vocabularies for the activity-insights module.
//
// The Result envelope re-pins the shared error channel onto DomainError. The
// algorithms in this module are pure and operate on plain records; storage and
// transport stay with the host.

import type { DomainError } from '../shared/wireErrors';
import type { Result as SharedResult } from '../shared/result';

export type Result<T, E = DomainError> = SharedResult<T, E>;
export { err, ok } from '../shared/result';
export type { Err, Ok } from '../shared/result';
export { domainError, Errors } from '../shared/wireErrors';
export type { DomainError, ErrorCode } from '../shared/wireErrors';

/** Wall-clock milliseconds since the epoch. */
export type Millis = number;

/** A JSON-safe object. */
export type JsonObject = Record<string, unknown>;

/** A JSON-safe scalar or structure. */
export type JsonValue = string | number | boolean | null | JsonValue[] | JsonObject;

export const MS_PER_HOUR = 3_600_000;
export const MS_PER_DAY = 86_400_000;

/* ------------------------------------------------------------------------- */
/* Recorded workspace facts                                                  */
/* ------------------------------------------------------------------------- */

export const FACT_KINDS = Object.freeze([
  'model',
  'tool',
  'approval',
  'objective_start',
  'rollup',
  'error',
  'adjustment',
] as const);
export type FactKind = (typeof FACT_KINDS)[number];

/**
 * One fact derived from workspace activity. Costs are integer micro-dollars
 * so small repeated calls never accumulate float drift; conversion to a
 * decimal happens once at a reporting boundary.
 */
export interface ActivityFact {
  readonly id: string;
  readonly ts: Millis;
  readonly actorId: string | null;
  readonly objectiveId: string | null;
  readonly model: string | null;
  readonly provider: string | null;
  readonly kind: FactKind;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
  readonly costUsdMicros: number;
  readonly tool: string | null;
  readonly ok: boolean | null;
  readonly durationMs: number | null;
  readonly purpose: string | null;
  readonly detail: JsonObject;
  readonly sourceEventId: string;
  readonly sourceSeq: number;
  readonly ingestedAt: Millis;
}

/* ------------------------------------------------------------------------- */
/* Metric vocabularies                                                       */
/* ------------------------------------------------------------------------- */

export const BUCKET_SIZES = Object.freeze(['hour', 'day', 'week'] as const);
export type BucketSize = (typeof BUCKET_SIZES)[number];

export const BUCKET_MS: Readonly<Record<BucketSize, number>> = Object.freeze({
  hour: MS_PER_HOUR,
  day: MS_PER_DAY,
  week: 7 * MS_PER_DAY,
});

export type SeriesMetric =
  | 'tokens'
  | 'cost'
  | 'tool_calls'
  | 'approvals'
  | 'objective_starts'
  | 'errors';

export type AggregateMode = 'sum_tokens' | 'sum_cost' | 'count';

export interface MetricMeta {
  readonly metric: SeriesMetric;
  readonly kinds: readonly FactKind[];
  readonly aggregate: AggregateMode;
  readonly unit: string;
}

export const METRIC_TABLE: Readonly<Record<SeriesMetric, MetricMeta>> = Object.freeze({
  tokens: Object.freeze({
    metric: 'tokens',
    kinds: Object.freeze(['model'] as readonly FactKind[]),
    aggregate: 'sum_tokens',
    unit: 'tokens',
  }),
  cost: Object.freeze({
    metric: 'cost',
    kinds: Object.freeze(['model'] as readonly FactKind[]),
    aggregate: 'sum_cost',
    unit: 'usd',
  }),
  tool_calls: Object.freeze({
    metric: 'tool_calls',
    kinds: Object.freeze(['tool'] as readonly FactKind[]),
    aggregate: 'count',
    unit: 'calls',
  }),
  approvals: Object.freeze({
    metric: 'approvals',
    kinds: Object.freeze(['approval'] as readonly FactKind[]),
    aggregate: 'count',
    unit: 'approvals',
  }),
  objective_starts: Object.freeze({
    metric: 'objective_starts',
    kinds: Object.freeze(['objective_start'] as readonly FactKind[]),
    aggregate: 'count',
    unit: 'objectives',
  }),
  errors: Object.freeze({
    metric: 'errors',
    kinds: Object.freeze(['error'] as readonly FactKind[]),
    aggregate: 'count',
    unit: 'errors',
  }),
});

export const SERIES_METRIC_LIST: readonly SeriesMetric[] = Object.freeze(
  Object.keys(METRIC_TABLE) as SeriesMetric[],
);

export type TopMetric = 'actors' | 'models' | 'tools' | 'objectives';

export const TOP_METRIC_LIST: readonly TopMetric[] = Object.freeze([
  'actors',
  'models',
  'tools',
  'objectives',
]);

/** Grouping key used when a fact has no value for the requested dimension. */
export const UNGROUPED_KEY = '(unassigned)';

/* ------------------------------------------------------------------------- */
/* Configuration                                                             */
/* ------------------------------------------------------------------------- */

export interface InsightsConfig {
  readonly maxSeriesPoints: number;
  readonly defaultRangeSpanMs: number;
  readonly maxRangeSpanMs: number;
  readonly maxLookaheadMs: number;
  readonly burnFastMs: number;
  readonly burnSlowMs: number;
  readonly warnRatio: number;
  readonly alertDedupeMs: number;
  readonly maxTopLimit: number;
  readonly defaultQueryLimit: number;
  readonly maxQueryLimit: number;
}

export const DEFAULT_INSIGHTS_CONFIG: Readonly<InsightsConfig> = Object.freeze({
  maxSeriesPoints: 500,
  defaultRangeSpanMs: 7 * MS_PER_DAY,
  maxRangeSpanMs: 400 * MS_PER_DAY,
  maxLookaheadMs: 60_000,
  burnFastMs: MS_PER_HOUR,
  burnSlowMs: 6 * MS_PER_HOUR,
  warnRatio: 0.8,
  alertDedupeMs: 30 * 60_000,
  maxTopLimit: 100,
  defaultQueryLimit: 100,
  maxQueryLimit: 1_000,
});

/** Derive a config from the defaults; bad numbers fall back to the default. */
export function resolveInsightsConfig(
  overrides?: Partial<InsightsConfig>,
): Readonly<InsightsConfig> {
  const base = DEFAULT_INSIGHTS_CONFIG;
  if (overrides === undefined) return base;
  const numeric = (value: unknown, fallback: number): number =>
    typeof value === 'number' && Number.isFinite(value) && value > 0
      ? Math.floor(value)
      : fallback;
  const ratio = (value: unknown, fallback: number): number =>
    typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= 1
      ? value
      : fallback;
  return Object.freeze({
    maxSeriesPoints: numeric(overrides.maxSeriesPoints, base.maxSeriesPoints),
    defaultRangeSpanMs: numeric(overrides.defaultRangeSpanMs, base.defaultRangeSpanMs),
    maxRangeSpanMs: numeric(overrides.maxRangeSpanMs, base.maxRangeSpanMs),
    maxLookaheadMs: numeric(overrides.maxLookaheadMs, base.maxLookaheadMs),
    burnFastMs: numeric(overrides.burnFastMs, base.burnFastMs),
    burnSlowMs: numeric(overrides.burnSlowMs, base.burnSlowMs),
    warnRatio: ratio(overrides.warnRatio, base.warnRatio),
    alertDedupeMs: numeric(overrides.alertDedupeMs, base.alertDedupeMs),
    maxTopLimit: numeric(overrides.maxTopLimit, base.maxTopLimit),
    defaultQueryLimit: numeric(overrides.defaultQueryLimit, base.defaultQueryLimit),
    maxQueryLimit: numeric(overrides.maxQueryLimit, base.maxQueryLimit),
  });
}

/* ------------------------------------------------------------------------- */
/* UTC time math                                                             */
/* ------------------------------------------------------------------------- */

export function hourStartUtc(at: Millis): Millis {
  return Math.floor(at / MS_PER_HOUR) * MS_PER_HOUR;
}

export function dayStartUtc(at: Millis): Millis {
  const d = new Date(at);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
}

export function weekStartUtc(at: Millis): Millis {
  const day = dayStartUtc(at);
  const weekday = new Date(day).getUTCDay();
  return day - ((weekday + 6) % 7) * MS_PER_DAY;
}

export function monthStartUtc(at: Millis): Millis {
  const d = new Date(at);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
}

export function bucketStartOf(at: Millis, bucket: BucketSize): Millis {
  switch (bucket) {
    case 'hour':
      return hourStartUtc(at);
    case 'day':
      return dayStartUtc(at);
    case 'week':
      return weekStartUtc(at);
  }
}

export function dayKeyUtc(at: Millis): string {
  return new Date(at).toISOString().slice(0, 10);
}

export function hourKeyUtc(at: Millis): string {
  return new Date(at).toISOString().slice(11, 13);
}

/**
 * Normalize a caller-supplied range into a finite, ordered window. Inverted
 * bounds are swapped; the far edge is clamped to now + lookahead and the
 * span is clamped from the right edge.
 */
export function normalizeRange(
  range: { readonly from: Millis; readonly to: Millis } | undefined,
  now: Millis,
  config: Readonly<InsightsConfig>,
): { readonly from: Millis; readonly to: Millis } {
  const rawTo = range?.to;
  const rawFrom = range?.from;
  let to = typeof rawTo === 'number' && Number.isFinite(rawTo) ? Math.floor(rawTo) : now;
  let from =
    typeof rawFrom === 'number' && Number.isFinite(rawFrom)
      ? Math.floor(rawFrom)
      : to - config.defaultRangeSpanMs;
  if (from > to) {
    const swap = from;
    from = to;
    to = swap;
  }
  const lookaheadCap = now + config.maxLookaheadMs;
  if (to > lookaheadCap) to = lookaheadCap;
  if (to - from > config.maxRangeSpanMs) from = to - config.maxRangeSpanMs;
  if (from < 0) from = 0;
  return { from, to };
}

export function microsToUsd(micros: number): number {
  return micros / 1_000_000;
}

export function usdToMicros(usd: number): number {
  if (!Number.isFinite(usd) || usd <= 0) return 0;
  return Math.round(usd * 1_000_000);
}

/** Contribution of one fact to one metric (0 when the kind does not feed it). */
export function metricValueOfRow(metric: SeriesMetric, fact: ActivityFact): number {
  const meta = METRIC_TABLE[metric];
  if (!meta.kinds.includes(fact.kind)) return 0;
  switch (meta.aggregate) {
    case 'sum_tokens':
      return fact.inputTokens + fact.outputTokens;
    case 'sum_cost':
      return fact.costUsdMicros;
    case 'count':
      return 1;
  }
}
