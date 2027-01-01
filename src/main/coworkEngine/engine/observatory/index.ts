/**
 * Observatory public surface.
 *
 * W3C context propagation, head and tail sampling, flamegraph projections,
 * a quantile-sketch rollup pyramid, an SLO burn-rate state machine and
 * silence rules. All algorithms are pure over injected clock and stores.
 */

// -- types -------------------------------------------------------------------
export type {
  FlameNode,
  FlamegraphLayer,
  FlamegraphOptions,
  FlamegraphResult,
  FoldedLine,
  FoldedResult,
  MetricLabels,
  MetricLabelValue,
  MetricWindowRecord,
  Millis,
  PropagationHeaders,
  RollupBucket,
  RollupQuery,
  RollupQueryResult,
  RollupSample,
  RollupTier,
  RollupWindowStats,
  SamplingDecision,
  SamplingDecisionRecord,
  SamplingStats,
  SamplingStrategy,
  SilenceDraft,
  SilenceRule,
  SilenceScope,
  SloAlertState,
  SloBurnAlertWindow,
  SloBurnWindowEvaluation,
  SloEvaluation,
  SloObjectiveDefinition,
  SloObjectiveDraft,
  SloStateRecord,
  SloTransition,
  SpanAttrValue,
  SpanAttributes,
  SpanEventRecord,
  SpanKind,
  SpanRecord,
  SpanStatus,
  SpanTreeNode,
  TailDecision,
  TailSamplingPolicy,
  TraceParentContext,
  TraceParentParse,
  TraceRecord,
  TraceStateEntry,
  TraceStateParse,
} from "./types";
export {
  ROLLUP_TIERS,
  SAMPLING_STRATEGIES,
  SLO_ALERT_STATES,
  SPAN_KINDS,
  SPAN_STATUSES,
} from "./types";

// -- ids ----------------------------------------------------------------------
export {
  bytesToHex,
  hashToUnitInterval,
  isSpanIdHex,
  isTraceIdHex,
  newSpanIdHex,
  newTraceIdHex,
} from "./ids";

// -- propagation --------------------------------------------------------------
export {
  buildTraceParent,
  continueFromHeader,
  isSampledFlag,
  parseTraceParent,
  parseTraceState,
  propagateHeaders,
  serializeTraceParent,
  serializeTraceState,
  upsertTraceStateMember,
  withSampledFlag,
} from "./propagation";

// -- windows and digest --------------------------------------------------------
export {
  allTiers,
  bucketCount,
  bucketStart,
  emptyAccumulator,
  finalizeAccumulator,
  isCoarserThan,
  iterateBuckets,
  mergeAccumulator,
  nextBucketStart,
  normalizeRange,
  pickTier,
  resolveTier,
  sourceBucketsPerTarget,
  startOfUtcDay,
  tierSpec,
  tierWindowMs,
  trailingBucketStarts,
  accumulate,
} from "./windows";
export type { RollupTierSpec, WindowAccumulator } from "./windows";
export {
  isSketchSnapshot,
  meanOfSamples,
  percentileOfSamples,
  QuantileSketch,
} from "./digest";
export type { SketchCentroid, SketchSnapshot } from "./digest";

// -- sampling ------------------------------------------------------------------
export { createSamplingStore, SamplerEngine } from "./sampler";
export type { SamplerEngineDeps, SamplingStore } from "./sampler";

// -- flamegraph ----------------------------------------------------------------
export {
  buildFlamegraphLayers,
  buildFoldedStacks,
  buildSpanTree,
  flamegraphDepth,
  foldedToText,
  selfTimeMs,
  unionLengthMs,
} from "./flamegraph";

// -- rollups -------------------------------------------------------------------
export { createMetricWindowStore, MetricsRollupEngine, metricSeriesKey } from "./rollups";
export type { DownsampleReport, FlushReport, MetricWindowStore, RollupEngineDeps } from "./rollups";

// -- burn rate and SLO ---------------------------------------------------------
export {
  computeBurnRate,
  computeErrorBudget,
  evaluateMultiWindow,
  projectExhaustionMs,
} from "./burnrate";
export type {
  BurnRateInput,
  BurnRateResult,
  BurnWindowSnapshot,
  ErrorBudgetInput,
  ErrorBudgetResult,
  EvaluatedBurnWindow,
  MultiWindowVerdict,
} from "./burnrate";
export {
  advanceAlertState,
  createSloStores,
  initialSloState,
  normalizeBurnAlerts,
  SloEngine,
  validateObjectiveDraft,
} from "./slo";
export type {
  SloDataSource,
  SloEngineDeps,
  SloObjectiveStore,
  SloStateStore,
  SloValidation,
  WindowCounts,
} from "./slo";

// -- silences ------------------------------------------------------------------
export {
  createSilence,
  createSilenceStore,
  isSilenceActive,
  scopeKeyOf,
  silenceMatches,
  SilenceBook,
} from "./silences";
export type { SilenceStore, SilenceValidation } from "./silences";

// -- config --------------------------------------------------------------------
export {
  DEFAULT_BURN_ALERTS,
  DEFAULT_SLO_WINDOW_MS,
  MS_PER_DAY,
  MS_PER_HOUR,
  MS_PER_MINUTE,
  resolveObservatoryConfig,
} from "./config";
export type { ObservatoryConfig, ObservatoryConfigInput } from "./config";
