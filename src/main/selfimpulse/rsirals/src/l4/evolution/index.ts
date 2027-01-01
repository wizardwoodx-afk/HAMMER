/** Barrel for the L4 evolution module (DGM loop + budgets + checkpoints). */
export { EvolutionBudget, type BudgetSnapshot, type BudgetLimits } from './budget.js';
export { CheckpointStore, makeCheckpoint } from './checkpoint.js';
export { ParallelEvaluator, type ParallelEvalItem, type ParallelEvalResult } from './parallel.js';
export {
  EvolutionLoop,
  synthesizeReports,
  type EvolutionLoopDeps,
  type IterationOutcome,
  type IterationResult,
  type RunSummary,
  type RunOptions,
} from './loop.js';
export { ResumePlanner, type ResumePlan, type ResumePlannerOptions } from './resume.js';
export {
  buildRunReport,
  renderRunReport,
  collectGateRejections,
  gateDecisionLog,
  type RunReport,
  type GateRejectionSlice,
  type ScorePoint,
} from './reporting.js';
export { EvolutionDiagnostics, type DiagnosticsReport, type DiagnosticFinding } from './diagnostics.js';
