/**
 * DPO loss math (Direct Preference Optimization, Rafailov et al. 2023,
 * arXiv:2305.18290) over preference pairs produced by the rejection sampler:
 *   implicit reward ŷ = β·(log π_θ(y|x) − log π_ref(y|x))
 *   loss  = −log σ(ŷ_w − ŷ_l)
 * Pure functions over per-pair logprob sums exported by the ModelClient port;
 * consumed by the training loop's DPO export mode and tests.
 */
import type { DPOPair } from '../types.js';

export interface DPOConfig {
  /** β temperature of the implicit reward (paper default 0.1). */
  beta: number;
  /** Label smoothing ε: target becomes (1−ε)·1 + ε·0 (robust DPO). */
  labelSmoothing: number;
  /** Clamp the log-ratio difference for numerical stability. */
  maxLogRatioDelta: number;
}

export const DEFAULT_DPO_CONFIG: DPOConfig = {
  beta: 0.1,
  labelSmoothing: 0,
  maxLogRatioDelta: 30,
};

export interface DPOPairLogprobs {
  /** Σ log π_θ over chosen completion tokens. */
  readonly policyChosen: number;
  /** Σ log π_θ over rejected completion tokens. */
  readonly policyRejected: number;
  /** Σ log π_ref over chosen completion tokens. */
  readonly referenceChosen: number;
  /** Σ log π_ref over rejected completion tokens. */
  readonly referenceRejected: number;
}

export interface DPOPairLoss {
  readonly pairId: string;
  /** β·(Δπ_w − Δπ_l) — implicit reward margin. */
  readonly implicitRewardMargin: number;
  /** −[(1−ε)·log σ(margin) + ε·log σ(−margin)]. */
  readonly loss: number;
  /** σ(margin) — model confidence the pair is ordered correctly. */
  readonly chosenProbability: number;
  /** Whether the model currently ranks the pair correctly. */
  readonly correct: boolean;
}

function logistic(x: number): number {
  if (x >= 0) return 1 / (1 + Math.exp(-x));
  const e = Math.exp(x);
  return e / (1 + e);
}

function clampDelta(x: number, limit: number): number {
  if (!Number.isFinite(x)) return 0;
  return Math.max(-limit, Math.min(limit, x));
}

/** Per-pair DPO loss for one pair with its logprob sums. */
export function dpoPairLoss(
  pair: Pick<DPOPair, 'pairId'>,
  logprobs: DPOPairLogprobs,
  config: DPOConfig,
): DPOPairLoss {
  const deltaChosen = clampDelta(logprobs.policyChosen - logprobs.referenceChosen, config.maxLogRatioDelta);
  const deltaRejected = clampDelta(logprobs.policyRejected - logprobs.referenceRejected, config.maxLogRatioDelta);
  const margin = config.beta * (deltaChosen - deltaRejected);
  const eps = Math.min(Math.max(config.labelSmoothing, 0), 1);
  // Numerically stable: log σ(m) = −log(1 + e^(−m)) computed via softplus.
  const logSigmoid = -log1pExp(-margin);
  const logSigmoidNeg = -log1pExp(margin);
  const loss = -((1 - eps) * logSigmoid + eps * logSigmoidNeg);
  return {
    pairId: pair.pairId,
    implicitRewardMargin: margin,
    loss,
    chosenProbability: logistic(margin),
    correct: margin > 0,
  };
}

/** log(1 + e^x), numerically stable. */
function log1pExp(x: number): number {
  if (x > 0) return x + Math.log1p(Math.exp(-x));
  return Math.log1p(Math.exp(x));
}

export interface DPOBatchStats {
  readonly meanLoss: number;
  /** Fraction of pairs the implicit reward ranks correctly. */
  readonly accuracy: number;
  /** Mean |implicit reward margin| across the batch. */
  readonly meanMargin: number;
  /** Mean implicit reward of chosen / rejected completions. */
  readonly meanChosenReward: number;
  readonly meanRejectedReward: number;
  readonly pairCount: number;
}

/** Aggregate DPO stats over a batch (loss sum, accuracy, implicit rewards). */
export function aggregateDPOBatch(losses: readonly DPOPairLoss[]): DPOBatchStats {
  if (losses.length === 0) {
    return { meanLoss: 0, accuracy: 0, meanMargin: 0, meanChosenReward: 0, meanRejectedReward: 0, pairCount: 0 };
  }
  const n = losses.length;
  return {
    meanLoss: losses.reduce((a, l) => a + l.loss, 0) / n,
    accuracy: losses.filter((l) => l.correct).length / n,
    meanMargin: losses.reduce((a, l) => a + l.implicitRewardMargin, 0) / n,
    meanChosenReward: 0,
    meanRejectedReward: 0,
    pairCount: n,
  };
}

/**
 * Batch aggregate including implicit-reward means, which need the raw logprob
 * sums (not just the loss outputs). β·Δπ per completion = implicit reward ŷ.
 */
export function aggregateDPOBatchFull(
  entries: readonly { loss: DPOPairLoss; logprobs: DPOPairLogprobs }[],
  config: DPOConfig,
): DPOBatchStats {
  if (entries.length === 0) {
    return { meanLoss: 0, accuracy: 0, meanMargin: 0, meanChosenReward: 0, meanRejectedReward: 0, pairCount: 0 };
  }
  const n = entries.length;
  const chosen = entries.map((e) => config.beta * (e.logprobs.policyChosen - e.logprobs.referenceChosen));
  const rejected = entries.map((e) => config.beta * (e.logprobs.policyRejected - e.logprobs.referenceRejected));
  return {
    meanLoss: entries.reduce((a, e) => a + e.loss.loss, 0) / n,
    accuracy: entries.filter((e) => e.loss.correct).length / n,
    meanMargin: entries.reduce((a, e) => a + e.loss.implicitRewardMargin, 0) / n,
    meanChosenReward: chosen.reduce((a, x) => a + x, 0) / n,
    meanRejectedReward: rejected.reduce((a, x) => a + x, 0) / n,
    pairCount: n,
  };
}

/**
 * Gradient of the DPO loss w.r.t. the implicit margin: dL/dm = −(1−ε)·σ(−m) + ε·σ(m).
 * Exposed for optimizer-side diagnostics (gradient-norm proxies in export mode).
 */
export function dpoLossGradient(margin: number, config: DPOConfig): number {
  const eps = Math.min(Math.max(config.labelSmoothing, 0), 1);
  return -(1 - eps) * logistic(-margin) + eps * logistic(margin);
}

/**
 * Extracts DPOPairLogprobs from pairs carrying reference logprob sums; policy
 * logprob sums must come from the current policy scorer (ModelClient port).
 */
export function pairLogprobsFromSums(
  pair: DPOPair,
  policyChosen: number,
  policyRejected: number,
): DPOPairLogprobs | undefined {
  if (pair.referenceLogprobChosen === undefined || pair.referenceLogprobRejected === undefined) {
    return undefined;
  }
  return {
    policyChosen,
    policyRejected,
    referenceChosen: pair.referenceLogprobChosen,
    referenceRejected: pair.referenceLogprobRejected,
  };
}
