/**
 * Barrel for the L2 advantage subsystem (GRPO variants, k3 KL estimator).
 */
export {
  AdvantageEstimator,
  meanOf,
  stdOf,
  broadcastTokenAdvantage,
  rewardsFromBreakdowns,
  isMultiTurn,
  defaultAdvantageConfig,
  type AdvantageInput,
} from './grpo.js';
export {
  k3Estimator,
  quadraticKlApproximation,
  klPenalties,
  klDrift,
  subtractReferencePenalty,
  DEFAULT_KL_CONFIG,
  type KLEstimatorConfig,
} from './kl.js';
export {
  estimateGAE,
  estimateGAEBatch,
  gaeFromTurnValues,
  gaeToTurnEvaluations,
  gaeConfigFromAdvantage,
  DEFAULT_GAE_CONFIG,
  type GAEConfig,
  type GAETrajectoryInput,
  type GAETrajectoryOutput,
} from './gae.js';
export {
  RunningNormalizer,
  DomainNormalizers,
} from './running-normalizer.js';
export {
  rlooAdvantages,
  maxSubtractAdvantages,
  medianAdvantages,
  estimateBaseline,
  compareBaselines,
  applyBaselineToTrajectories,
  type BaselineKind,
  type BaselineEstimate,
  type BaselineComparison,
} from './rloo-baselines.js';
export {
  discountedTurnAdvantages,
  leaveOneOutTurnAdvantages,
  alignTurnEvaluations,
  expandTurnCreditToTokens,
  DEFAULT_TURN_CREDIT_CONFIG,
  type TurnCreditConfig,
} from './credit-assignment.js';
export {
  rewardScaleReport,
  applyRewardScale,
  DEFAULT_REWARD_SCALE_CONFIG,
  type RewardScaleConfig,
  type RewardScaleReport,
} from './reward-scale.js';
