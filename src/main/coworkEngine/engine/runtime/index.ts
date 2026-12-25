// runtime/index.ts — the runtime module's public barrel (CONVENTIONS §8).
/**
 * The composition layer's public surface: the engine factory
 * ({@link createCoWork}), the {@link CoWorkApi} it returns, the per-run
 * {@link RunHandle}, and every public type the service shell needs. The
 * orchestrator class (CoWorkRun), the ledger writer and the run-scoped
 * gateway stay addressable for tests and tooling, but the sanctioned
 * composition path is `createCoWork` exclusively.
 */

// -- composition root ---------------------------------------------------------
export { createCoWork } from "./composition";
export type { CoWorkApi, CoWorkDeps } from "./composition";

// -- public contracts -----------------------------------------------------------
export type {
  EngineConfig,
  RunConfigInput,
  PermissionRequest,
  RunStats,
  RunEventsPage,
  CheckpointSummary,
  CheckpointRestoreOutcome,
  PlanEdits,
  HealthCheckRow,
  HealthReport,
  GovernorSnapshot,
  PolicyUpsertInput,
  SkillProposalInput,
  RunListItem,
  MemoryListItem,
  MemoryRecordInputDto,
  RunRecord,
} from "./types";

// -- enterprise control plane ---------------------------------------------------------
export { ENTERPRISE_POLICY_PACKS, enterprisePack, EnterpriseControlPlane } from "../enterprise";
export type {
  EnterpriseConfig,
  EnterpriseEvidenceExport,
  EnterprisePackApplyResult,
  EnterprisePolicyPack,
  EnterpriseSnapshot,
} from "../enterprise";

// -- run handles -------------------------------------------------------------------
export type { RunHandle } from "./runHandle";
export { createRunHandle, createDetachedHandle, RunNotActiveError } from "./runHandle";

// -- state machine -------------------------------------------------------------------
export {
  InvalidTransitionError,
  RunStatusTracker,
  allowedNext,
  canTransition,
  terminalStatus,
  transition,
} from "./states";
export type { StatusTransitionSink } from "./states";

// -- scratchpad (U1) -------------------------------------------------------------------
export { WorkspaceScratchpad, ScratchpadPathError, NOTE_PAYLOAD_MAX_CHARS } from "./scratchpad";
export type { ScratchpadLayout, TodoReadResult, NoteAppendedPayload } from "./scratchpad";

// -- permissions (C2) ---------------------------------------------------------------------
export { PermissionBroker, UnknownQuestionError } from "./permissions";

// -- replay / fork (U3) ----------------------------------------------------------------------
export { ReplayEngine, clonePrefix, REPLAY_SAMPLE_STRIDE, REPLAY_SAMPLE_THRESHOLD } from "./replay";
export type {
  ReplayDeps,
  ReplayProjectionPoint,
  ReplayResult,
  ReplayError as ReplayErrorType,
  ForkSpawner,
} from "./replay";

// -- resume (durable execution) -----------------------------------------------------------------
export {
  RESUMABLE_STATUSES,
  applyProjectionToPlan,
  loadResumableState,
  resumeRun,
} from "./resume";
export type { ResumableState, ResumeError } from "./resume";

// -- synthesis ----------------------------------------------------------------------------------
export {
  ANSWER_MAX_CHARS,
  SynthesisSchema,
  SYNTHESIS_SYSTEM,
  buildSynthesisInput,
  extractKeyFacts,
  mergeAnswerDoc,
} from "./synthesize";
export type { SynthesisModel, SynthesisSources } from "./synthesize";

// -- orchestrator internals (tests, tooling, the service shell's diagnostics) ---------------------
export {
  CoWorkRun,
  LedgerWriter,
  RunScopedGateway,
  countStepStats,
  historyFromLedger,
  resolveBudget,
  resolveRunConfig,
} from "./runLoop";
export type {
  PreloadedRunState,
  RunLoopHooks,
  RuntimeDeps,
  PolicySnapshotEntry,
  RunScopedGatewayOptions,
} from "./runLoop";
