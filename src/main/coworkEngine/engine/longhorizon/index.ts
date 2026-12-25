// Public barrel for the long-horizon module.
//
// The exported surface is pure: graph algorithms, drift heuristics, goal
// decomposition and recovery proposals. Callers own storage, clocks and ids.

export {
  COURSE_CORRECTION_PREFIX,
  DECOMPOSE_PROGRESS_THRESHOLD,
  DEFAULT_DRIFT_THRESHOLDS,
  DEFAULT_HANDOFF_TTL_MS,
  DEFAULT_MISSION_CADENCE_MS,
  DEFAULT_STALENESS_MS,
  DEFAULT_STARVATION_MS,
  LH_ALIVE_TASK_STATUSES,
  LH_DRIFT_KINDS,
  LH_HANDOFF_STATUSES,
  LH_MISSION_STATUSES,
  LH_RECOVERY_ACTIONS,
  LH_TERMINAL_TASK_STATUSES,
  LH_TASK_KINDS,
  LH_TASK_STATUSES,
  LONGHORIZON_TICK_MS,
  MAX_DEPENDENCIES,
  MAX_HANDOFF_TTL_MS,
  MAX_HORIZON_DAYS,
  MAX_MISSION_CADENCE_MS,
  MIN_HANDOFF_TTL_MS,
  MIN_HORIZON_DAYS,
  MIN_MISSION_CADENCE_MS,
  MS_PER_DAY,
  RECOVERY_EST_MINUTES,
  RECOVERY_RETRY_ATTEMPT_CEILING,
  RETRY_BACKOFF_BASE_MS,
  domainError,
  err,
  ok,
} from './types';
export type {
  DomainError,
  DriftThresholds,
  ErrorCode,
  Err,
  JsonObject,
  LhDriftFinding,
  LhDriftKind,
  LhDriftSeverity,
  LhHandoff,
  LhHandoffCreateInput,
  LhHandoffStatus,
  LhHandoffUrgency,
  LhMission,
  LhMissionCreateInput,
  LhMissionFilter,
  LhMissionStatus,
  LhPlanInput,
  LhPlanResult,
  LhRecoveryAction,
  LhRecoveryPlan,
  LhRecoveryStep,
  LhTask,
  LhTaskCreateInput,
  LhTaskGraphView,
  LhTaskKind,
  LhTaskStatus,
  LhTickSummary,
  LonghorizonStats,
  Millis,
  Ok,
  Result,
} from './types';

export { detectCycle, graphDepth, topologicalOrder } from './graph';
export type { DagNodeView } from './graph';

export {
  DEFAULT_DRIFT_THRESHOLDS as DRIFT_DEFAULTS,
  findingKey,
  isTerminal,
  persistedFindingKey,
  recomputeDerivedStatus,
  scheduleOpen,
  scanDrift,
  summarizeFindings,
} from './drift';
export type { DriftScanDeps } from './drift';

export { decomposeGoal, goalClauses, missionTitleForGoal } from './planner';
export type { PlannerTaskSpec } from './planner';

export {
  buildRecoveryPlan,
  buildRecoverySteps,
  decomposeTitles,
  isTerminalStatus,
  orderRootCauseFirst,
  planTotals,
} from './recovery';
