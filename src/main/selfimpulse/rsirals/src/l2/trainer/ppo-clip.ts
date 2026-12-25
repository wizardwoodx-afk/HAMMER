/**
 * PPO-clip math for the on-policy export mode (Schulman et al. 2017,
 * arXiv:1707.06347) operating over sampled logprobs returned by the
 * ModelClient: importance ratios r = exp(logπ_new − logπ_old), clipped
 * surrogate L = min(r·A, clip(r)·A), value loss (clipped), entropy bonus,
 * and the approximate-KL early-stop signal used by the TrainingLoop.
 */
import type { PPOStepStats, TokenLogprobTriple, TurnPolicyEvaluation, TrajectoryAdvantage } from '../types.js';

export interface PPOClipConfig {
  epsilon: number;
  epsilonLow?: number;
  valueLossCoefficient: number;
  entropyBonusCoefficient: number;
  /** Value clip range (for clipped value loss); 0 disables. */
  valueClipRange: number;
  /** Max tokens evaluated per turn (tail truncated, head kept). */
  maxTokensPerTurn: number;
}

export const DEFAULT_PPO_CONFIG: PPOClipConfig = {
  epsilon: 0.2,
  valueLossCoefficient: 0.5,
  entropyBonusCoefficient: 0.01,
  valueClipRange: 0.2,
  maxTokensPerTurn: 4096,
};

export interface PPOComputeInputs {
  /** Per-turn policy evaluations with sampled/reference/new logprobs. */
  readonly turns: readonly TurnPolicyEvaluation[];
  /** Sequence-level advantage for this trajectory (from AdvantageEstimator). */
  readonly advantage: TrajectoryAdvantage;
  /** Optional per-token values old/new for value loss (absent → no value term). */
  readonly values?: { oldValues: readonly number[]; newValues: readonly number[]; returns: readonly number[] };
  /** Per-token logprob list for entropy estimation (softmax logits unavailable;
   *  we approximate entropy by the negative logprob mass of sampled tokens). */
  readonly config: PPOClipConfig;
}

/**
 * Computes the full PPO-clip objective for one trajectory.
 * Returns loss components (policy loss NEGATIVE of surrogate: training
 * minimizes) plus diagnostics (ratio stats, clipped fraction, approx KL).
 */
export function computePPOObjective(inputs: PPOComputeInputs): PPOStepStats {
  const { turns, advantage, config } = inputs;
  const epsHi = config.epsilon;
  const epsLo = config.epsilonLow ?? config.epsilon;

  let surrogateSum = 0;
  let valueLossSum = 0;
  let entropySum = 0;
  let tokenCount = 0;
  let clippedCount = 0;
  let ratioSum = 0;
  let ratioMax = Number.NEGATIVE_INFINITY;
  let klSum = 0;

  const tokenAdvantages = advantage.tokenAdvantages;
  let flatIndex = 0;

  for (const turn of turns) {
    const limit = Math.min(turn.tokens.length, config.maxTokensPerTurn);
    for (let i = 0; i < limit; i += 1) {
      const tok = turn.tokens[i];
      const A = tokenAdvantages[flatIndex] ?? advantage.advantage;
      flatIndex += 1;

      // ratio r = exp(Δ), Δ = logπ_new − logπ_old (numerically stable form)
      const delta = tok.logprobNew - tok.logprobSampled;
      const logRatio = clampLogRatio(delta);
      const ratio = Math.exp(logRatio);
      ratioSum += ratio;
      ratioMax = Math.max(ratioMax, ratio);

      // Clipped surrogate: min(r·A, clip(r, 1−ε_lo, 1+ε)·A)
      const clippedRatio = Math.min(Math.max(ratio, 1 - epsLo), 1 + epsHi);
      const unclipped = ratio * A;
      const clipped = clippedRatio * A;
      const surrogate = Math.min(unclipped, clipped);
      // Clipped when the min selected the clipped branch (and A ≠ 0): standard
      // PPO diagnosis — advantage > 0 with r above the upper clip, or
      // advantage < 0 with r below the lower clip.
      if (A !== 0 && ((A > 0 && ratio > 1 + epsHi) || (A < 0 && ratio < 1 - epsLo))) {
        clippedCount += 1;
      }
      surrogateSum += surrogate;

      // approximate KL diagnostic: mean of (1 − r + log r); signed (can be
      // slightly negative near r≈1) — early-stop logic consumes the mean.
      klSum += 1 - ratio + logRatio;

      // Entropy proxy: sampled token's information content −logπ_sampled.
      // GRPO/PPO recipes without logits use this average-negative-logprob term.
      entropySum += -tok.logprobSampled;
      tokenCount += 1;
    }
  }

  if (inputs.values !== undefined && inputs.values.newValues.length === inputs.values.returns.length) {
    valueLossSum = computeValueLoss(inputs.values, config.valueClipRange);
  }

  if (tokenCount === 0) {
    return {
      trajectoryId: turns[0]?.trajectoryId ?? 'empty',
      ratioMean: 1,
      ratioMax: 1,
      clippedFraction: 0,
      policyLoss: 0,
      valueLoss: 0,
      entropyBonus: 0,
      totalLoss: 0,
      approximateKl: 0,
      clipped: false,
    };
  }

  // Losses (minimized): L = −mean(surrogate) + c_v·valueLoss − c_e·entropy
  const policyLoss = -surrogateSum / tokenCount;
  const valueLoss = inputs.values !== undefined ? config.valueLossCoefficient * valueLossSum : 0;
  const entropyBonus = config.entropyBonusCoefficient * (entropySum / tokenCount);
  const approximateKl = klSum / tokenCount;

  return {
    trajectoryId: turns[0]?.trajectoryId ?? 'empty',
    ratioMean: ratioSum / tokenCount,
    ratioMax: ratioMax === Number.NEGATIVE_INFINITY ? 1 : ratioMax,
    clippedFraction: clippedCount / tokenCount,
    policyLoss,
    valueLoss,
    entropyBonus,
    totalLoss: policyLoss + valueLoss - entropyBonus,
    approximateKl,
    clipped: approximateKl > 1.5 * DEFAULT_PPO_CONFIG.epsilon * 3,
  };
}

/** Clipped value loss: 0.5·max((V−R)², (clip(V, V_old±δ)−R)²). */
export function computeValueLoss(
  values: { oldValues: readonly number[]; newValues: readonly number[]; returns: readonly number[] },
  clipRange: number,
): number {
  const n = Math.min(values.newValues.length, values.returns.length);
  let sum = 0;
  for (let i = 0; i < n; i += 1) {
    const vNew = values.newValues[i];
    const vOld = values.oldValues[i] ?? vNew;
    const ret = values.returns[i];
    const unclipped = (vNew - ret) ** 2;
    if (clipRange <= 0) {
      sum += unclipped;
      continue;
    }
    const vClipped = vOld + Math.max(-clipRange, Math.min(clipRange, vNew - vOld));
    const clippedLoss = (vClipped - ret) ** 2;
    sum += Math.max(unclipped, clippedLoss);
  }
  return n === 0 ? 0 : 0.5 * (sum / n);
}

/** Builds TokenLogprobTriples from parallel logprob arrays. */
export function buildTokenTriples(
  sampled: readonly number[],
  reference: readonly number[],
  newlyScored: readonly number[],
): TokenLogprobTriple[] {
  const n = Math.min(sampled.length, reference.length, newlyScored.length);
  const out: TokenLogprobTriple[] = [];
  for (let i = 0; i < n; i += 1) {
    out.push({ tokenIndex: i, logprobSampled: sampled[i], logprobReference: reference[i], logprobNew: newlyScored[i] });
  }
  return out;
}

/**
 * Aggregate PPO statistics over a batch + target-KL early-stop decision.
 * `shouldStop` mirrors the standard "approx KL > 1.5×target ⇒ stop epoch" rule.
 */
export function aggregatePPOStats(
  stats: readonly PPOStepStats[],
  targetKl: number,
): { meanKl: number; maxKl: number; meanPolicyLoss: number; clippedFraction: number; shouldStop: boolean } {
  if (stats.length === 0) {
    return { meanKl: 0, maxKl: 0, meanPolicyLoss: 0, clippedFraction: 0, shouldStop: false };
  }
  const meanKl = stats.reduce((a, s) => a + s.approximateKl, 0) / stats.length;
  const maxKl = Math.max(...stats.map((s) => s.approximateKl));
  const meanPolicyLoss = stats.reduce((a, s) => a + s.policyLoss, 0) / stats.length;
  const clippedFraction = stats.reduce((a, s) => a + s.clippedFraction, 0) / stats.length;
  return { meanKl, maxKl, meanPolicyLoss, clippedFraction, shouldStop: meanKl > 1.5 * targetKl };
}

function clampLogRatio(x: number): number {
  if (!Number.isFinite(x)) return 0;
  return Math.max(-30, Math.min(30, x));
}
