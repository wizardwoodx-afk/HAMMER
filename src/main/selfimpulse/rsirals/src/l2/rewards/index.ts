/**
 * Barrel for the L2 reward subsystem (verifiable rewards, SAGE Eq.1 shaping,
 * sanity/hacking detection).
 */
export { VerifierRegistry, type VerifierFactory, type VerifierDeps, type RegisteredVerifier } from './verifier-registry.js';
export { UnitTestVerifier, NodeTestRunner, parseTestSummary, type TestRunnerPort, type TestSummary } from './verifiers/unit-test-verifier.js';
export { SchemaVerifier, validateAgainstSchema, extractJson } from './verifiers/schema-verifier.js';
export { TrajectoryFormatVerifier, saneAlternation } from './verifiers/trajectory-format-verifier.js';
export { TaskSuccessVerifier, looksLikeGiveUp, extractNumbers } from './verifiers/task-success-verifier.js';
export {
  containsCode,
  extractCode,
  normalizeWhitespace,
  type Verifier,
  type RolloutTrajectoryTaskRef,
} from './verifiers/base.js';
export { RewardShaper, combineBaseReward, trajectoryReusedChainSkill, type ShapedTrajectory, type ChainRewardInput, type RewardShaperOptions } from './reward-shaper.js';
export { formatRewardFor, giveUpPenaltyFor, stepPenaltyFor, tokenPenaltyFor } from './format-rewards.js';
export { RewardSanityChecker, computeStats, type RewardDistributionStats } from './sanity.js';
export { ConstraintVerifier } from './verifiers/constraint-verifier.js';
export { VerifierRunner, DEFAULT_VERIFIER_RUNNER_CONFIG, type VerifierRunnerConfig, type GroupVerificationReport } from './verifier-runner.js';
export {
  aggregateOutcomes,
  aggregateWithGating,
  normalizeWeights,
  detectEnsembleAnomalies,
  weightMapFromConfigs,
  DEFAULT_ENSEMBLE_CONFIG,
  type EnsembleConfig,
  type EnsembleResult,
} from './ensemble-aggregator.js';
export {
  VerifierCache,
  verifierCacheKey,
  cachedVerify,
  DEFAULT_VERIFIER_CACHE_CONFIG,
  type VerifierCacheConfig,
  type VerifierCacheStats,
} from './verifier-cache.js';
export {
  recomputeTotal,
  runAblationStudy,
  termRewardCorrelation,
  FULL_SHAPING,
  STANDARD_ABLATIONS,
  type ShapingTerm,
  type AblationSpec,
  type AblationResult,
  type AblationStudy,
} from './shaping-ablation.js';
export {
  trajectoryCost,
  efficiencySignal,
  overBudgetPenalty,
  groupCostReport,
  DEFAULT_COST_SHAPING_CONFIG,
  type CostShapingConfig,
  type EfficiencyResult,
  type GroupCostReport,
} from './cost-shaping.js';
