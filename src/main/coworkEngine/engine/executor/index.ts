// The executor module — public surface barrel (CONVENTIONS §8).
/**
 * The executor is the agent's actuator: it schedules the plan DAG (Spec §3.1),
 * binds `$ref` placeholders (Spec §6.5), gates every world-touching call,
 * records observations as run-store artifacts with compact digests, verifies
 * steps through mechanical checks (inner verifier horizon), checkpoints the
 * workspace before mutations (Spec §4.2), keeps todo.md in sync with the
 * plan, retries then replans on failure (Spec §6.6), and projects run state
 * back out of the event log for resume (Spec §5.3 U3).
 *
 * Composition: the runtime builds everything through {@link createExecutor}
 * (fail-closed defaults for the security-critical seams) or calls
 * {@link runPlan}/{@link executeOneStep} directly with a resolved
 * {@link ExecutorDeps}. No export here touches the environment — every
 * capability arrives through ports (hexagonal boundary, CONVENTIONS §1–2).
 */

// -- vocabulary, deps and the events port -----------------------------------
export type {
  CheckCommandRunner,
  CustomCheckContext,
  CustomCheckGrade,
  CustomCheckGrader,
  ExecutorConfig,
  ExecutorDeps,
  ExecutorDepsInput,
  ExecutorEventName,
  ExecutorEvents,
  ReplanTrigger,
  RunResult,
  RunResultKind,
  RunStatusString,
  StepResultValue,
  StepOutcome,
  StepTerminalStatus,
} from "./types";
export {
  DEFAULT_EXECUTOR_CONFIG,
  EXECUTOR_EVENT_NAMES,
  NullEvents,
  describeStepForLog,
  fnvDigest16,
  isExecutorEventName,
  isTerminalStatus,
  resolveExecutorConfig,
  stepLabel,
} from "./types";

// -- $ref binding (Spec §6.5) -------------------------------------------------
export type { BindingReportEntry, PreflightReport, PreflightStep, ResolvedArgs } from "./bind";
export {
  describeBoundValue,
  inspectBindings,
  listRefTokens,
  preflightBindings,
  reportFromError,
  resolveArgs,
} from "./bind";

// -- observations (Spec §3.3 hygiene) -----------------------------------------
export type { Observation, ObservationCost, ObservationInputs, ObservationPayload } from "./observation";
export {
  artifactRefFor,
  attemptArtifactKey,
  buildObservation,
  observationCost,
  observationDigest,
  shortResultPreview,
} from "./observation";

// -- checks (inner verifier horizon) ------------------------------------------
export type {
  CheckCapability,
  CheckEvaluation,
  ChecksVerdict,
  UnavailableCheck,
} from "./checks/evaluator";
export { describeCheck, evaluateChecks, summarizeVerdict, unavailableChecks } from "./checks/evaluator";
export type {
  PrimitiveTypeName,
  ShapeMatchResult,
  ShapePathAssertion,
  ShapeSpec,
  ShapeSpecObject,
} from "./checks/matchesShape";
export { describeShape, flattenShapePaths, matchesShape } from "./checks/matchesShape";

// -- retry & replan policy (Spec §6.6) ----------------------------------------
export type { FailureClass, RetryDecision } from "./retry";
export { buildReflection, classifyFailure, explainDecision, retryDelayMs, shouldRetry } from "./retry";

// -- checkpoints (Spec §4.2 C2) ------------------------------------------------
export type {
  CheckpointIo,
  CheckpointManagerOptions,
  CheckpointRestoreResult,
  CheckpointSnapshotResult,
  CheckpointVerifyResult,
} from "./checkpoints";
export {
  CheckpointManager,
  confinePath,
  joinPath,
  listCheckpointsChronological,
  looksBinary,
  normalizePosixPath,
  parentDir,
  relativeToRoot,
  snapshotSummaryLine,
} from "./checkpoints";

// -- todo.md (Spec §3.3 protocol / §4.2 plan review) ---------------------------
export type {
  TodoIo,
  TodoStatusSnapshot,
  TodoTrigger,
  TodoWriteResult,
  UserEditProbe,
  UserStatusApplyResult,
} from "./todo";
export { TodoManager, applyUserStatuses, todoEditSummary } from "./todo";

// -- single-step execution ------------------------------------------------------
export type { ReasonRequestArgs, StepRunContext } from "./step";
export { executeOneStep, parseReasonArgs } from "./step";

// -- the scheduler (Spec §3.1 runPlan loop) -------------------------------------
export type { BatchInfo, RunPlanHooks } from "./runner";
export {
  batchSummaryLine,
  formatReplanTrigger,
  guardReplacement,
  planDiff,
  planHealth,
  runPlan,
  stepById,
  validateReplacementPlan,
  withStepPatch,
} from "./runner";
export type { PlanDiff, PlanHealth } from "./runner";

// -- event-log projection (Spec §5.3 U3 resume) ----------------------------------
export type {
  HydratedResults,
  PassedCheck,
  ProjectedEventLike,
  ProjectionIssue,
  ProjectedState,
} from "./projection";
export { applyPlanDelta, hydrateResults, projectState, summarizeProjection } from "./projection";

// -- the workspace journal (touched paths) ----------------------------------------
export type { WorkspaceJournal } from "./journal";
export {
  InMemoryWorkspaceJournal,
  collectTouchedPaths,
  normalizeJournalPath,
} from "./journal";

// -- factory + fail-closed defaults -------------------------------------------------
export type { DefaultsReport, Executor, ExecutorLogger, LogEntry } from "./createExecutor";
export {
  FAIL_CLOSED_GRADER,
  UNWIRED_CHECK_COMMAND_RUNNER,
  createBufferedLogger,
  createExecutor,
  describeDefaults,
  resolveExecutorDeps,
  sequencedCheckpointIdFactory,
} from "./createExecutor";
