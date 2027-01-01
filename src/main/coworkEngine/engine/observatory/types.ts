/**
 * Observatory shared vocabulary.
 *
 * Observatory is the engine's durable observability layer: distributed trace
 * records with W3C context propagation, head and tail sampling, flamegraph
 * projections, a downsampled metric rollup pyramid with a quantile sketch, a
 * multi-window burn-rate alert state machine, and time-windowed silence
 * rules. This file holds every type shared across those pieces so the module
 * has one vocabulary. All records are plain JSON-safe data.
 */

/** Wall-clock milliseconds since the epoch. */
export type Millis = number;

/* ------------------------------------------------------------------------- */
/* Traces and spans                                                          */
/* ------------------------------------------------------------------------- */

/** Terminal status of a span or a rolled-up trace. */
export type SpanStatus = "unset" | "ok" | "error" | "cancelled";

export const SPAN_STATUSES: readonly SpanStatus[] = Object.freeze([
  "unset",
  "ok",
  "error",
  "cancelled",
]);

/** OpenTelemetry-style span kind, kept as a closed union. */
export type SpanKind = "internal" | "client" | "server" | "producer" | "consumer";

export const SPAN_KINDS: readonly SpanKind[] = Object.freeze([
  "internal",
  "client",
  "server",
  "producer",
  "consumer",
]);

/** JSON-safe leaf value stored in a span attribute map. */
export type SpanAttrValue = string | number | boolean | null;

/** Immutable span attribute map. */
export type SpanAttributes = Readonly<Record<string, SpanAttrValue>>;

/** A timestamped annotation on a span. */
export interface SpanEventRecord {
  readonly name: string;
  readonly at: Millis;
  readonly attributes: SpanAttributes;
}

/** One stored span. An absent `endedAt` means the span is still open. */
export interface SpanRecord {
  readonly spanId: string;
  readonly traceId: string;
  readonly parentSpanId: string | null;
  readonly name: string;
  readonly kind: SpanKind;
  readonly status: SpanStatus;
  readonly statusCode: string | null;
  readonly startedAt: Millis;
  readonly endedAt: Millis | null;
  readonly durationMs: number | null;
  readonly attributes: SpanAttributes;
  readonly events: readonly SpanEventRecord[];
  readonly createdAt: Millis;
}

/** One stored trace, acting as the root of a distributed operation. */
export interface TraceRecord {
  readonly traceId: string;
  readonly name: string;
  readonly rootSpanId: string | null;
  readonly status: SpanStatus;
  readonly startedAt: Millis;
  readonly endedAt: Millis | null;
  readonly durationMs: number | null;
  readonly spanCount: number;
  readonly errorCount: number;
  readonly attributes: SpanAttributes;
  readonly endState: "active" | "completed" | "dropped";
}

/* ------------------------------------------------------------------------- */
/* W3C Trace Context propagation                                             */
/* ------------------------------------------------------------------------- */

/** Parsed `traceparent` header (W3C Trace Context). */
export interface TraceParentContext {
  readonly version: string;
  readonly traceId: string;
  readonly parentId: string;
  readonly flags: string;
}

/** Result of parsing a propagation header. */
export type TraceParentParse =
  | { readonly ok: true; readonly context: TraceParentContext }
  | { readonly ok: false; readonly reason: string };

/** Outbound header bundle for a span. */
export interface PropagationHeaders {
  readonly traceparent: string;
  readonly tracestate: string | null;
}

/** One `key=value` member of a `tracestate` header. */
export interface TraceStateEntry {
  readonly key: string;
  readonly value: string;
}

/** Result of parsing a `tracestate` header. */
export type TraceStateParse =
  | { readonly ok: true; readonly entries: readonly TraceStateEntry[] }
  | { readonly ok: false; readonly reason: string };

/* ------------------------------------------------------------------------- */
/* Sampling                                                                  */
/* ------------------------------------------------------------------------- */

export type SamplingStrategy = "always" | "never" | "probabilistic" | "rate_limited";

export const SAMPLING_STRATEGIES: readonly SamplingStrategy[] = Object.freeze([
  "always",
  "never",
  "probabilistic",
  "rate_limited",
]);

/** Head-sampling outcome for a new trace. */
export interface SamplingDecision {
  readonly sampled: boolean;
  readonly reason: string;
  readonly strategy: SamplingStrategy | "inherited" | "forced";
  readonly traceId: string;
  readonly at: Millis;
}

export type TailDecision = "keep" | "drop" | "keep_forced";

/** Tail-sampling policy evaluated when a trace completes. */
export interface TailSamplingPolicy {
  readonly keepErrors: boolean;
  readonly slowThresholdMs: number;
  readonly residualKeepRatio: number;
  readonly keepPerMinuteCap: number;
}

/** A recorded sampling decision, one per head or tail evaluation. */
export interface SamplingDecisionRecord {
  readonly id: string;
  readonly traceId: string;
  readonly phase: "head" | "tail";
  readonly decision: string;
  readonly strategy: SamplingDecision["strategy"];
  readonly reason: string;
  readonly sampled: boolean;
  readonly at: Millis;
}

/** Aggregated sampler counters. */
export interface SamplingStats {
  readonly headSampled: number;
  readonly headDropped: number;
  readonly tailKept: number;
  readonly tailDropped: number;
}

/* ------------------------------------------------------------------------- */
/* Flamegraph                                                                */
/* ------------------------------------------------------------------------- */

/** Options for the JSON flamegraph projection. */
export interface FlamegraphOptions {
  readonly groupSiblings?: boolean;
  readonly minWidth?: number;
  readonly maxDepth?: number;
}

/** One rectangle in a depth-normalized flamegraph layer. */
export interface FlameNode {
  readonly spanId: string;
  readonly name: string;
  readonly depth: number;
  readonly x: number;
  readonly width: number;
  readonly totalMs: number;
  readonly selfMs: number;
  readonly status: SpanStatus;
  readonly childCount: number;
  readonly percentOfTrace: number;
  readonly mergedCount: number | null;
  readonly collapsedChildren: number | null;
}

/** One row of the JSON flamegraph projection. */
export interface FlamegraphLayer {
  readonly depth: number;
  readonly nodes: readonly FlameNode[];
}

/** JSON flamegraph projection. */
export interface FlamegraphResult {
  readonly format: "json";
  readonly traceId: string;
  readonly rootName: string;
  readonly totalMs: number;
  readonly layers: readonly FlamegraphLayer[];
  readonly spanCount: number;
  readonly orphanCount: number;
  readonly grouped: boolean;
}

/** One line of the folded-stack projection. */
export interface FoldedLine {
  readonly stack: string;
  readonly valueMs: number;
  readonly kind: "total" | "self";
}

/** Folded-stack projection. */
export interface FoldedResult {
  readonly format: "folded";
  readonly traceId: string;
  readonly lines: readonly FoldedLine[];
  readonly totalMs: number;
  readonly spanCount: number;
}

/** Span tree node carrying self-time derived from the interval union. */
export interface SpanTreeNode {
  readonly span: SpanRecord;
  readonly children: readonly SpanTreeNode[];
  readonly orphaned: boolean;
  readonly selfMs: number;
}

/* ------------------------------------------------------------------------- */
/* Rollups                                                                   */
/* ------------------------------------------------------------------------- */

export type MetricLabelValue = string | number | boolean;
export type MetricLabels = Readonly<Record<string, MetricLabelValue>>;

/** One metric sample entering the rollup buffer. */
export interface RollupSample {
  readonly name: string;
  readonly labels: MetricLabels;
  readonly value: number;
  readonly at?: Millis;
}

export type RollupTier = "raw" | "5m" | "1h" | "6h";

export const ROLLUP_TIERS: readonly RollupTier[] = Object.freeze([
  "raw",
  "5m",
  "1h",
  "6h",
]);

/** Aggregates carried by every stored window. */
export interface RollupWindowStats {
  readonly count: number;
  readonly sum: number;
  readonly min: number;
  readonly max: number;
  readonly avg: number;
}

/** One stored window row, including its serialized quantile sketch. */
export interface MetricWindowRecord {
  readonly seriesKey: string;
  readonly metric: string;
  readonly labels: MetricLabels;
  readonly tier: RollupTier;
  readonly windowMs: number;
  readonly windowStart: Millis;
  readonly sampleCount: number;
  readonly sum: number;
  readonly min: number;
  readonly max: number;
  readonly sketchJson: string;
  readonly updatedAt: Millis;
}

/** One aggregated bucket returned by a rollup query. */
export interface RollupBucket extends RollupWindowStats {
  readonly tier: RollupTier;
  readonly windowStart: Millis;
  readonly windowMs: number;
  readonly p50: number | null;
  readonly p95: number | null;
  readonly p99: number | null;
  readonly labels: MetricLabels;
}

/** Rollup query with optional exact-label filter and tier override. */
export interface RollupQuery {
  readonly name: string;
  readonly labels?: MetricLabels;
  readonly from: Millis;
  readonly to: Millis;
  readonly tier?: RollupTier;
  readonly maxBuckets?: number;
}

/** Result of a rollup query. */
export interface RollupQueryResult {
  readonly buckets: readonly RollupBucket[];
  readonly tier: RollupTier;
  readonly seriesMatched: number;
}

/* ------------------------------------------------------------------------- */
/* SLO engine                                                                */
/* ------------------------------------------------------------------------- */

export type SloKind = "latency_ms" | "threshold" | "error_ratio";
export type SloComparison = "lte" | "gte";

export interface SloMetricSelector {
  readonly name: string;
  readonly labels?: MetricLabels;
}

/** One window of a multi-window burn alert. */
export interface SloBurnAlertWindow {
  readonly windowMs: number;
  readonly factor: number;
}

/** An objective definition. */
export interface SloObjectiveDefinition {
  readonly id: string;
  readonly name: string;
  readonly kind: SloKind;
  readonly metric: SloMetricSelector;
  readonly totalMetric: SloMetricSelector | null;
  readonly threshold: number;
  readonly comparison: SloComparison;
  readonly target: number;
  readonly windowMs: number;
  readonly burnAlerts: readonly SloBurnAlertWindow[];
  readonly enabled: boolean;
  readonly createdAt: Millis;
  readonly updatedAt: Millis;
}

/** Input for defining or updating an objective. */
export interface SloObjectiveDraft {
  readonly name: string;
  readonly kind: SloKind;
  readonly metric: SloMetricSelector;
  readonly totalMetric?: SloMetricSelector | null;
  readonly threshold?: number;
  readonly comparison?: SloComparison;
  readonly target?: number;
  readonly windowMs?: number;
  readonly burnAlerts?: readonly SloBurnAlertWindow[];
  readonly enabled?: boolean;
}

export type SloAlertState = "healthy" | "arming" | "acknowledged" | "breaching" | "breached";

export const SLO_ALERT_STATES: readonly SloAlertState[] = Object.freeze([
  "healthy",
  "arming",
  "acknowledged",
  "breaching",
  "breached",
]);

/** Per-window burn evaluation carried by an SLO evaluation. */
export interface SloBurnWindowEvaluation {
  readonly windowMs: number;
  readonly factor: number;
  readonly totalEvents: number;
  readonly badEvents: number;
  readonly badFraction: number;
  readonly burnRate: number;
  readonly breached: boolean;
  readonly bucketCount: number;
}

/** Budget and burn rates for one evaluation pass of one objective. */
export interface SloEvaluation {
  readonly objectiveId: string;
  readonly at: Millis;
  readonly totalEvents: number;
  readonly badEvents: number;
  readonly budgetTotal: number;
  readonly budgetUsed: number;
  readonly budgetRemainingFraction: number;
  readonly budgetConsumedFraction: number;
  readonly burnWindows: readonly SloBurnWindowEvaluation[];
  readonly errorBudgetExhausted: boolean;
}

/** Persisted state of one objective's alert state machine. */
export interface SloStateRecord {
  readonly objectiveId: string;
  readonly state: SloAlertState;
  readonly since: Millis;
  readonly lastEvalAt: Millis | null;
  readonly lastEval: SloEvaluation | null;
  readonly breachTicks: number;
  readonly recoveryTicks: number;
  readonly mutedState: "breaching" | "breached" | null;
  readonly acknowledgedBy: string | null;
  readonly acknowledgedAt: Millis | null;
}

/** Emitted when an objective changes alert state. */
export interface SloTransition {
  readonly objectiveId: string;
  readonly fromState: SloAlertState;
  readonly toState: SloAlertState;
  readonly evaluation: SloEvaluation;
  readonly at: Millis;
}

/* ------------------------------------------------------------------------- */
/* Silences                                                                  */
/* ------------------------------------------------------------------------- */

export type SilenceScope =
  | { readonly kind: "global" }
  | { readonly kind: "objective"; readonly objectiveId: string }
  | { readonly kind: "rule"; readonly ruleId: string }
  | { readonly kind: "metric"; readonly name: string };

/** A time-window rule that mutes alert notifications. */
export interface SilenceRule {
  readonly id: string;
  readonly scope: SilenceScope;
  readonly startsAt: Millis;
  readonly endsAt: Millis;
  readonly reason: string;
  readonly createdBy: string;
  readonly createdAt: Millis;
  readonly cancelledAt: Millis | null;
}

/** Input for creating a silence. */
export interface SilenceDraft {
  readonly scope: SilenceScope;
  readonly startsAt?: Millis;
  readonly endsAt: Millis;
  readonly reason: string;
  readonly createdBy: string;
}
