/**
 * Observability module public surface (Spec §4.3 C3).
 *
 * GenAI-convention spans (tracer), the metrics registry, the cost dashboard
 * folds and the TraceView projection. Everything consumes the structural
 * `TraceEventLike` stream the runtime forwards from the ledger.
 */

// -- contracts ---------------------------------------------------------------
export type {
  ContextAssembledData,
  ContextCompactedData,
  EconomicsCacheRatioData,
  ErrorRaisedData,
  InjectionSuspectedData,
  ModelCallCompletedData,
  ModelCallFailedData,
  ModelCallStartedData,
  ObservedEvent,
  ObserveDeps,
  ObserveEvents,
  PermissionAutoData,
  PermissionDeniedData,
  PermissionRequestedData,
  PermissionRespondedData,
  PlanProposedData,
  RunCompletedData,
  RunFailedData,
  RunSpanSnapshot,
  RunStartedData,
  RunStatusChangedData,
  Span,
  SpanContext,
  SpanEvent,
  SpanNode,
  StepChecksEvaluatedData,
  StepDispatchedData,
  StepEventData,
  StepObservationData,
  StepOutcomeData,
  StepToolInvokedData,
  TimelineEntry,
  ToolDeniedData,
  ToolEventData,
  ToolFailedData,
  ToolInvokedData,
  ToolSucceededData,
  TraceEventLike,
} from "./types";
export { isRecord, payloadOf } from "./types";

// -- spans (GenAI semantic conventions) ---------------------------------------
export {
  COWORK_ATTR,
  GENAI_ATTR,
  applyModelCallCompletion,
  applyModelCallFailure,
  applyRunTerminal,
  applyStepOutcome,
  applyToolOutcome,
  mergeAttrs,
  RUN_ROOT_SPAN_NAME,
  SEMANTIC_ATTRIBUTE_NAMES,
  spanFromContextAssembled,
  spanFromContextCompacted,
  spanFromModelCallCompleted,
  spanFromModelCallFailed,
  spanFromModelCallStarted,
  spanFromPermissionEvent,
  spanFromPermissionResponse,
  spanFromPlanProposed,
  spanFromRunStarted,
  spanFromStepEvent,
  spanFromToolLifecycle,
  spanIdFor,
  TOOL_TYPE,
} from "./spans";
export type {
  PermissionToolEventData,
  StepEventKind,
  ToolLifecycleKind,
} from "./spans";

// -- tracer -------------------------------------------------------------------
export { Tracer } from "./tracer";
export type { EndSpanPatch, ManualSpanSpec } from "./tracer";

// -- metrics ------------------------------------------------------------------
export { MetricsRegistry } from "./metrics";
export type {
  HistogramSeries,
  HistogramStats,
  MetricLabels,
  MetricSeries,
  MetricsSnapshot,
  ModelCallFacts,
} from "./metrics";

// -- cost dashboard -------------------------------------------------------------
export { DashboardService } from "./costDashboard";
export {
  CACHE_RATIO_THRESHOLD,
  COST_PER_CHECK_THRESHOLD_USD,
  DEFAULT_BUCKET_COUNT,
} from "./costDashboard";
export type {
  BudgetPacing,
  EconomicsScore,
  ModelClassMix,
  ModelSpend,
  RunBreakdown,
  SeriesBucket,
  TaskSpend,
  TokensSummary,
  WorkspaceSeries,
} from "./costDashboard";

// -- trace view ------------------------------------------------------------------
export { projectRun } from "./traceView";
export type {
  CheckView,
  ErrorView,
  ModelCallView,
  PermissionView,
  PhaseSpan,
  RunProjection,
  RunProjectionHeader,
  ToolCallView,
} from "./traceView";

// -- factory ---------------------------------------------------------------------
export { createObservability } from "./createObservability";
export type { Observability, SubscribeFn } from "./createObservability";
