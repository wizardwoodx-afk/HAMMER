// DPO training configuration (preference optimization stage): validated
// hyperparameter config with paper-aligned defaults (beta ~0.1, low LR,
// 1-3 epochs), loss accounting helpers, and serialization for job manifests.

export interface DpoTrainingConfig {
  readonly beta: number; // KL penalty strength
  readonly learningRate: number;
  readonly epochs: number;
  readonly batchSize: number;
  readonly maxPromptTokens: number;
  readonly maxCompletionTokens: number;
  readonly warmupSteps: number;
  readonly labelSmoothing: number; // cDPO robustness, 0 = vanilla DPO
}

export const PAPER_ALIGNED_DPO_DEFAULTS: DpoTrainingConfig = {
  beta: 0.1,
  learningRate: 5e-7,
  epochs: 1,
  batchSize: 32,
  maxPromptTokens: 2048,
  maxCompletionTokens: 2048,
  warmupSteps: 20,
  labelSmoothing: 0,
};

export interface DpoConfigIssue {
  readonly field: string;
  readonly message: string;
}

/** Validate a DPO config; returns issues (empty = valid). */
export function validateDpoConfig(config: DpoTrainingConfig): readonly DpoConfigIssue[] {
  const issues: DpoConfigIssue[] = [];
  if (!(config.beta > 0) || config.beta > 1) {
    issues.push({ field: 'beta', message: `beta must be in (0, 1], got ${config.beta}` });
  }
  if (config.learningRate <= 0 || config.learningRate > 1e-4) {
    issues.push({ field: 'learningRate', message: `learningRate ${config.learningRate} outside sane range (0, 1e-4]` });
  }
  if (!Number.isInteger(config.epochs) || config.epochs < 1 || config.epochs > 5) {
    issues.push({ field: 'epochs', message: `epochs must be 1..5, got ${config.epochs}` });
  }
  if (!Number.isInteger(config.batchSize) || config.batchSize < 1 || config.batchSize > 512) {
    issues.push({ field: 'batchSize', message: `batchSize must be 1..512, got ${config.batchSize}` });
  }
  if (config.maxPromptTokens < 128 || config.maxCompletionTokens < 128) {
    issues.push({ field: 'maxTokens', message: 'max prompt/completion tokens must be >= 128' });
  }
  if (config.labelSmoothing < 0 || config.labelSmoothing >= 0.5) {
    issues.push({ field: 'labelSmoothing', message: `labelSmoothing must be in [0, 0.5), got ${config.labelSmoothing}` });
  }
  if (config.warmupSteps < 0 || config.warmupSteps > 1000) {
    issues.push({ field: 'warmupSteps', message: `warmupSteps must be 0..1000, got ${config.warmupSteps}` });
  }
  return issues;
}

/** Parse + validate with defaults merged in; throws on invalid overrides. */
export function resolveDpoConfig(overrides: Partial<DpoTrainingConfig> = {}): DpoTrainingConfig {
  const config = { ...PAPER_ALIGNED_DPO_DEFAULTS, ...overrides };
  const issues = validateDpoConfig(config);
  if (issues.length > 0) {
    throw new Error(`invalid DPO config: ${issues.map((i) => `${i.field}: ${i.message}`).join('; ')}`);
  }
  return config;
}

/** DPO implicit reward: beta * (log π(y|x) - log πref(y|x)) (Rafailov 2023). */
export function implicitReward(beta: number, logProb: number, refLogProb: number): number {
  return beta * (logProb - refLogProb);
}

/** DPO loss for one pair (Rafailov et al. 2023, Eq. 7, with optional cDPO smoothing). */
export function dpoPairLoss(
  policyChosenLogp: number,
  policyRejectedLogp: number,
  refChosenLogp: number,
  refRejectedLogp: number,
  beta: number,
  labelSmoothing = 0,
): number {
  const logits = beta * ((policyChosenLogp - refChosenLogp) - (policyRejectedLogp - refRejectedLogp));
  if (labelSmoothing === 0) return -logSigmoid(logits);
  // cDPO (Eric Mitchell robust DPO): interpolate target labels
  return -(1 - labelSmoothing) * logSigmoid(logits) - labelSmoothing * logSigmoid(-logits);
}

function logSigmoid(x: number): number {
  return -Math.log1p(Math.exp(-x));
}

/** Steps estimate for a dataset (for scheduler manifests). */
export function estimateTrainingSteps(pairCount: number, config: DpoTrainingConfig): number {
  return Math.max(1, Math.ceil((pairCount * config.epochs) / config.batchSize));
}

/** Serialize config into manifest metadata (all primitives). */
export function dpoConfigMetadata(config: DpoTrainingConfig): Readonly<Record<string, string | number | boolean>> {
  return {
    dpoBeta: config.beta,
    dpoLr: config.learningRate,
    dpoEpochs: config.epochs,
    dpoBatchSize: config.batchSize,
    dpoLabelSmoothing: config.labelSmoothing,
    dpoWarmupSteps: config.warmupSteps,
  };
}
