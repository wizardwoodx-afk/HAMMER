/**
 * Barrel for the L2 rollout subsystem (SAGE sequential + GRPO group rollouts).
 */
export { RolloutEngine, type RolloutEngineOptions, type RolloutToolExecutorPort } from './rollout-engine.js';
export { SequentialChainRunner, bestCandidate, type SequentialChainOptions } from './sequential-chain.js';
export { AsyncScheduler, withTimeout, linkAbortSignals, collectOrdered, type ScheduledTask, type SchedulerResult } from './async-scheduler.js';
export { TokenAccountant, WallClockBudget, emptyAccounting, estimateTrajectoryTokens } from './token-accounting.js';
export {
  applyConditioning,
  buildSkillPromptSection,
  buildSkillFewshot,
  formatSkillBody,
  extractSkillsUsed,
  intersectConditionedSkills,
  estimateTokens,
} from './skill-conditioning.js';
export {
  candidateSamplingConfigs,
  validateGroup,
  groupSignalDiagnostics,
  assembleGroups,
  DEFAULT_GROUP_SAMPLER_CONFIG,
  type GroupSamplerConfig,
  type GroupSignalDiagnostics,
} from './group-sampler.js';
export {
  salvageTrajectory,
  salvageGroup,
  stripDanglingToolTurns,
  extractBestIntermediateAnswer,
  isSalvageable,
  DEFAULT_SALVAGE_CONFIG,
  type SalvageConfig,
  type SalvageReport,
} from './salvage.js';
export {
  selectWinner,
  selectDiverseWinners,
  bestPerTask,
  DEFAULT_SELECTION_CONFIG,
  type SelectionConfig,
  type SelectionPolicy,
  type SelectionCandidate,
} from './candidate-selector.js';
export { computeTrajectoryMetrics, aggregateMetrics, type TrajectoryMetrics } from './trajectory-metrics.js';
export { validateToolCalls, validateAgainstToolSchema, preflightToolCall, type ToolSchemaSpec, type ToolCallValidationReport, type ToolCallValidationIssue } from './tool-call-validation.js';
export { RateLimiter, withRateLimit, DEFAULT_RATE_LIMITER_CONFIG, type RateLimiterConfig } from './rate-limiter.js';
export {
  isRetryableError,
  backoffDelay,
  runWithRetry,
  retryOrThrow,
  DEFAULT_RETRY_POLICY_CONFIG,
  type RetryPolicyConfig,
  type RetryOutcome,
} from './retry-policy.js';
export {
  packTurns,
  windowTurns,
  estimateTurnTokens,
  validateBudgetConfig,
  DEFAULT_CONTEXT_BUDGET_CONFIG,
  type ContextBudgetConfig,
  type ContextPlan,
} from './context-window-manager.js';
export {
  ScriptedModelClient,
  ScriptedToolExecutor,
  toolLoopBehaviors,
  type ScriptedBehavior,
  type ScriptedModelClientOptions,
  type ScriptedToolResult,
} from './fake-model-client.js';
export { buildCampaignReport, compareReports, type CampaignReport, type TaskRolloutReport, type ChainRolloutReport } from './campaign-report.js';
export {
  ToolTraceRecorder,
  redactArguments,
  DEFAULT_TOOL_TRACE_CONFIG,
  type ToolTraceConfig,
  type ToolTraceRecord,
  type ToolAggregate,
} from './tool-trace-recorder.js';
