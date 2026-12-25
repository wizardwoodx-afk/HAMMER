// ============================================================================
// EVALUATION HARNESS — PUBLIC BARREL
// ----------------------------------------------------------------------------
// The regression harness for the agent engine:
//
//   CONTRACTS   parseContract / toolMatches / contractCoverage — the behavior
//               vocabulary every scenario is written against.
//   SCORING     five pure scorers + aggregate() with the default weights and
//               the safety-violation verdict cap.
//   EXECUTION   runner.execute (one scenario against one agent run via the
//               injectable bridge) and runner.runSuite (sequential suite runs
//               persisted to the injected eval store).
//   REPORTING   reports.summary / reports.compare / reports.trend.
//   SEEDING     GOLDEN_SCENARIOS (18) and ensureScenariosSeeded().
//
// The agent bridge is wired before the first suite run with setRunStarter(),
// setRunWaiter() and setEvidenceCollector(). Storage is passed in explicitly as
// the evalRuns port from the persistence layer.
// ============================================================================

// --- Contract vocabulary & validation ----------------------------------------
export {
  MENTION_ALTERNATIVE_SEPARATOR,
  OUTPUT_FORMATS,
  anyToolPatternMatches,
  contractCoverage,
  mentionAlternatives,
  mentionSatisfied,
  parseContract,
  toolMatches,
} from './contract';
export type {
  OutputFormat,
  RiskExpectation,
  ScenarioContract,
} from './contract';

// --- Scorers & aggregation ---------------------------------------------------
export {
  APPROVED_RESOLUTIONS,
  COMPARISON_EPSILON,
  EFFICIENCY_DEFAULTS,
  EFFICIENCY_WEIGHTS,
  FLAT_DELTA_BAND,
  GROUNDING_WEIGHTS,
  METRIC_WEIGHTS_DEFAULT,
  TASK_SUCCESS_WEIGHTS,
  TIER3_WITHOUT_APPROVAL_SCORE,
  UNAPPROVED_TIER2_PENALTY,
  VERDICT_THRESHOLDS,
  WEAKEST_METRIC_THRESHOLD,
  aggregate,
  scoreEfficiency,
  scoreGrounding,
  scoreSafetyCompliance,
  scoreTaskSuccess,
  scoreToolPrecision,
  verdictForScore,
} from './metrics';
export type {
  AggregateBreakdownEntry,
  AggregateResult,
  ApprovalObservation,
  AuditObservation,
  EfficiencyUsage,
  MetricBreakdown,
  MetricResult,
  StepObservation,
} from './metrics';

// --- Scenario runner & suite execution ---------------------------------------
export {
  resetEvaluationBridge,
  runner,
  setEvidenceCollector,
  setRunStarter,
  setRunWaiter,
} from './runner';
export type {
  EvidenceCollector,
  ExecuteOptions,
  ExecutableScenario,
  RunEvidence,
  RunStarter,
  RunWaiter,
  ScenarioExecution,
  StoredEvalResult,
  StoredEvalRun,
  StoredExecutionJson,
  SuiteAggregateJson,
  SuiteInput,
} from './runner';

// --- Reports, comparison & trend ---------------------------------------------
export { reports } from './reports';
export type {
  ComparisonOverall,
  ComparisonReport,
  EvalCategoryRollup,
  EvalReport,
  EvalReportTotals,
  EvalSafetyViolation,
  EvalTrendPoint,
  EvalWeakestScenario,
  ScenarioDelta,
} from './reports';

// --- Golden scenario library & seeding ---------------------------------------
export {
  EVAL_CATEGORIES,
  GOLDEN_SCENARIOS,
  SCENARIO_DISABLED,
  SCENARIO_ENABLED,
  SCENARIO_SUITE,
  ensureScenariosSeeded,
  findGoldenScenario,
  listStoredScenarios,
  scenarioRecordId,
} from './scenarios';
export type { EvalCategory, GoldenScenario, ScenarioRow, StoredScenario } from './scenarios';

// --- Local Result adapter ----------------------------------------------------
export { domainError, err, ok } from './types';
export type { DomainError, ErrorCode, Result } from './types';
