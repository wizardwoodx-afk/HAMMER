/**
 * @cowork/engine/context — the Context Engine (F3, Spec §3.3).
 *
 * Public surface, one named export per symbol (CONVENTIONS §8). The runtime
 * composition layer and the service shell import from here exclusively:
 *
 * - composition: `createContextEngine` (`tick` = assemble → maybeCompact →
 *   budget check, the per-model-call integration surface).
 * - assembly: `ContextAssembler`, `assemblePrompt`, `buildContextInput`,
 *   `SECTION_ORDER`, `cacheGroupFor`, `promptDigestOf`, `renderSection`,
 *   `reciteTodo`, `cachePlan`, `allocateSectionBudgets`.
 * - history: `HistoryLine`, `historyLine`, `HistoryRenderer`,
 *   `HistoryProjector`, `renderHistory`, `serializeForSummary`,
 *   `selectWorkingSet`, `appendHistoryLine`.
 * - compaction: `Compactor`, `maybeCompact`, `simulateCompaction`,
 *   `raiseThrash`, `degradationHints`, `CompactionSummarySchema`,
 *   `COMPACTION_SUMMARY_SYSTEM_PROMPT`.
 * - budget: `ContextBudgetWatcher`, `bandsFor`, `checkBudgetRatio`,
 *   `projectedExhaustion`.
 * - hygiene: `hyphenObservation`, `observationFromError`,
 *   `ObservationBudgetLedger`, `maskIrrelevantTools`, `toolDigestText`,
 *   `toolSurfaceForStep`.
 * - cache assertions: `promptDigest`, `prefixStabilityIndex`,
 *   `assertStablePrefix`, `sectionStabilityReport`.
 */

// -- contracts ---------------------------------------------------------------
export type {
  AssembledPrompt,
  Clock,
  CompactionOutcome,
  CompactionReason,
  CompactionState,
  ContextDeps,
  ContextEngineState,
  ContextEvents,
  ContextInput,
  ContextSection,
  ContextSectionName,
  ContextTickOptions,
  ContextTickResult,
  ContextUsage,
  ContextUsageInput,
  DegradationHint,
  PromptCachePlan,
  PromptSectionStability,
  SectionBudgetAllocation,
} from "./types";
export {
  DEFAULT_SECTION_BUDGETS,
  DEFAULT_WARN_RATIO,
  roundRatio,
  validateCompactionState,
  validateContextEngineState,
  validateContextInput,
  validateRunConfigForContext,
} from "./types";

// -- assembly ----------------------------------------------------------------
export {
  BANNER_GLYPH,
  EMPTY_SECTION_BODY,
  SECTION_DISPLAY_NAMES,
  SECTION_ORDER,
  TODO_RECITATION_MAX_LINES,
  ContextAssembler,
  allocateSectionBudgets,
  assemblePrompt,
  buildContextInput,
  cacheGroupFor,
  cachePlan,
  normalizeSectionBody,
  promptDigestOf,
  reciteTodo,
  renderConversationBlock,
  renderSection,
  sectionBanner,
  sectionBodies,
} from "./assembly";
export type { ContextInputParts } from "./assembly";

// -- history -----------------------------------------------------------------
export {
  DEFAULT_HISTORY_RENDERER,
  EMPTY_HISTORY_PLACEHOLDER,
  FAILURE_NOTE_MARKER,
  HISTORY_DIGEST_CHARS,
  HISTORY_KINDS,
  HistoryProjector,
  HistoryRenderer,
  SUMMARY_LINE_CHARS,
  SUMMARY_SERIALIZE_CHARS,
  WORKING_SET_RECENT_LINES,
  appendHistoryLine,
  historyLine,
  historyTokens,
  isAlwaysKept,
  isFailureNote,
  lastCompactionCutoff,
  lastCompactionSeq,
  renderHistory,
  renderHistoryLine,
  renderOrder,
  selectWorkingSet,
  serializeForSummary,
  sortHistory,
} from "./history";
export type { HistoryKind, HistoryLine, ProjectableEvent } from "./history";

// -- compaction --------------------------------------------------------------
export {
  COMPACTION_SUMMARY_SYSTEM_PROMPT,
  ESTIMATED_SUMMARY_LINE_TOKENS,
  FUTILITY_FLOOR_RATIO,
  KEY_FACTS_MAX,
  KEY_FACT_CHARS,
  SUMMARY_MAX_CHARS,
  SUMMARY_MAX_TOKENS,
  SUMMARY_TEMPERATURE,
  CompactionSummarySchema,
  Compactor,
  buildSummaryText,
  clampSummary,
  compactionSavedTokens,
  degradationHints,
  estimateProjectionTokens,
  maybeCompact,
  raiseThrash,
  simulateCompaction,
} from "./compaction";
export type {
  CompactionSimulation,
  CompactionSummary,
  ThrashContext,
} from "./compaction";

// -- budget ------------------------------------------------------------------
export {
  BAND_COUNT,
  BAND_STEP,
  ContextBudgetWatcher,
  MAX_BAND_RATIO,
  MAX_WARN_RATIO,
  MIN_PROJECTION_SAMPLES,
  MIN_WARN_RATIO,
  bandsFor,
  checkBudgetRatio,
  projectedExhaustion,
} from "./budget";
export type { BudgetCheckResult, ExhaustionProjection } from "./budget";

// -- hygiene -----------------------------------------------------------------
export {
  CHARS_PER_TOKEN,
  DEFAULT_OBSERVATION_BUDGET_TOKENS,
  MIN_OBSERVATION_CHARS,
  OBSERVATION_DIGEST_CHARS,
  OBSERVATION_WINDOW_SHARE,
  OBJECT_CLIP_LINES,
  ObservationBudgetLedger,
  TOOL_DESCRIPTION_CHARS,
  digestObservationText,
  hyphenObservation,
  maskIrrelevantTools,
  observationCharBudget,
  observationFromError,
  toObservationEventFields,
  toolDigestLine,
  toolDigestText,
  toolSurfaceForStep,
  toolsInDigest,
} from "./hygiene";
export type { ObservationLine } from "./hygiene";

// -- prompt digests / cache assertions ----------------------------------------
export {
  assertStablePrefix,
  commonPrefixChars,
  prefixStabilityIndex,
  promptDigest,
  sectionStabilityReport,
} from "./promptDigest";
export type {
  PrefixStabilityIndex,
  SectionStabilityReport,
  SectionStabilityRow,
  StablePrefixOptions,
} from "./promptDigest";

// -- composition --------------------------------------------------------------
export { createContextEngine } from "./createContextEngine";
export type { ContextEngine } from "./createContextEngine";
