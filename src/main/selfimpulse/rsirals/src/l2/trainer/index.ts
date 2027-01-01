/**
 * Barrel for the L2 trainer subsystem (training loop, PPO-clip, exports,
 * checkpoints, metrics, early stopping).
 */
export { TrainingLoop, type TrainingLoopDeps, type EpochResult, type TrainingRunSummary } from './training-loop.js';
export {
  computePPOObjective,
  computeValueLoss,
  buildTokenTriples,
  aggregatePPOStats,
  DEFAULT_PPO_CONFIG,
  type PPOClipConfig,
  type PPOComputeInputs,
} from './ppo-clip.js';
export {
  buildPairsFromGroup,
  buildPairsByRejectionSampling,
  DEFAULT_PAIR_CONFIG,
  type PairConstructionConfig,
  type ScoredTrajectory,
} from './export/rejection-sampler.js';
export {
  JsonlExportWriter,
  serializeJsonl,
  sha256,
  assembleDpoExport,
  assembleSftExport,
  type JsonlWriterOptions,
} from './export/jsonl-export.js';
export { CheckpointStore, type TrainingCheckpoint, type CheckpointPayload } from './checkpoint.js';
export { EarlyStopController, EvalHookRegistry, type EvalResult, type EarlyStoppingState } from './early-stopping.js';
export { TrainerMetricsCollector, type EpochRawInputs, type SkillReuseReport } from './metrics.js';
export {
  dpoPairLoss,
  aggregateDPOBatch,
  aggregateDPOBatchFull,
  dpoLossGradient,
  pairLogprobsFromSums,
  DEFAULT_DPO_CONFIG,
  type DPOConfig,
  type DPOPairLogprobs,
  type DPOPairLoss,
  type DPOBatchStats,
} from './dpo.js';
export {
  learningRateAt,
  AdaptiveKLController,
  StepTracker,
  DEFAULT_STEP_SCHEDULER_CONFIG,
  type StepSchedulerConfig,
  type LRScheduleKind,
  type KLControllerState,
} from './step-scheduler.js';
export {
  correctTrajectory,
  gateReplayBatch,
  truncateRatio,
  effectiveSampleSize,
  DEFAULT_OFF_POLICY_CONFIG,
  type OffPolicyCorrectionConfig,
  type CorrectedEntry,
} from './off-policy-correction.js';
export { ValueBaseline, DEFAULT_VALUE_BASELINE_CONFIG, type ValueBaselineConfig } from './value-baseline.js';
export {
  compareEvals,
  matchSamples,
  EvalHistory,
  type EvalSample,
  type EvalComparison,
} from './eval-comparator.js';
export { splitDpoPairs, splitSftExamples, stratifiedSplit, seededShuffle, lcgRng, DEFAULT_SPLIT_CONFIG, type SplitConfig, type SplitResult } from './export/dataset-splitter.js';
export { buildExportBundle, bundleToManifestEntries, type ExportBundleInput, type ExportBundle, type ExportPartition } from './export/training-export-bundle.js';
export {
  PromptEvolutionTracker,
  applySystemPromptPatch,
  DEFAULT_PROMPT_EVOLUTION_CONFIG,
  type PromptEvolutionConfig,
  type PromptCandidate,
} from './prompt-evolution.js';
export {
  planEpoch,
  lcgShuffle,
  stratifyByDomain,
  EpochBatchIterator,
  DEFAULT_MINIBATCH_CONFIG,
  type MinibatchConfig,
  type TrainableGroup,
  type Minibatch,
  type EpochPlan,
} from './minibatch-sampler.js';
export {
  samplePoints,
  runHyperparameterSearch,
  importanceReport,
  DEFAULT_SEARCH_SPACE,
  DEFAULT_SEARCH_CONFIG,
  type SearchSpace,
  type SearchPoint,
  type TrialResult,
  type SearchConfig,
  type SearchOutcome,
  type ObjectiveFn,
} from './hyperparameter-search.js';
export {
  ContinualGuard,
  emaRate,
  DEFAULT_CONTINUAL_GUARD_CONFIG,
  type SliceEvalSample,
  type ContinualGuardConfig,
  type ForgettingSignal,
  type GuardReport,
} from './continual-guard.js';
export {
  applyExportGates,
  registerChosenHashes,
  trajectoryContentHash,
  DEFAULT_QUALITY_GATE_CONFIG,
  type QualityGateConfig,
  type GateFinding,
  type GateReport,
  type GateAction,
  type ExportGateContext,
} from './export/quality-gates.js';
export {
  LossDiagnosticsMonitor,
  DEFAULT_LOSS_DIAGNOSTICS_CONFIG,
  type LossDiagnosticsConfig,
  type LossHealthFinding,
  type LossHealthReport,
  type HealthAction,
} from './loss-diagnostics.js';
export {
  UpdateLedger,
  updateContentHash,
  DEFAULT_UPDATE_LEDGER_CONFIG,
  type LedgerEntry,
  type LedgerEntryStatus,
  type UpdateLedgerConfig,
} from './update-ledger.js';
