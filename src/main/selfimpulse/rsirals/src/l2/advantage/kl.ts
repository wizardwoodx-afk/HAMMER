/**
 * KL reference penalty: k3 estimator from Schulman's "Approximating KL
 * Divergence" — KL ≈ r − log r − 1 with r = π_new/π_ref per token. Low
 * variance, unbiased, and always ≥ 0 (up to numerical error); clamp guards
 * tiny ratios. Used by GRPO advantage subtraction and KL-drift metrics.
 */
export interface KLEstimatorConfig {
  /** β coefficient applied to the KL penalty. */
  coefficient: number;
  /** Clamp ratio into [e^{-eps}, e^{eps}] before the k3 formula. */
  epsilon: number;
}

export const DEFAULT_KL_CONFIG: KLEstimatorConfig = { coefficient: 0.0, epsilon: 1e-6 };

/**
 * k3 estimator per token: r − log r − 1. Equals 0 exactly at r=1, positive
 * otherwise. `logRatio = log π_new − log π_ref`.
 */
export function k3Estimator(logRatio: number): number {
  const clamped = clampLogRatio(logRatio);
  const r = Math.exp(clamped);
  return r - clamped - 1;
}

/** Low-variance absolute KL approximation: 0.5·(logRatio)² (first-order). */
export function quadraticKlApproximation(logRatio: number): number {
  const clamped = clampLogRatio(logRatio);
  return 0.5 * clamped * clamped;
}

function clampLogRatio(logRatio: number): number {
  if (!Number.isFinite(logRatio)) return 0;
  const maxLog = 30; // e^30 far beyond any sane ratio
  return Math.max(-maxLog, Math.min(maxLog, logRatio));
}

/**
 * Per-token KL penalties for a trajectory. `sampledLogprobs` are under the
 * sampling policy; `referenceLogprobs` under the frozen reference policy.
 * Missing reference logprobs (hosted-API mode) yield zero penalties.
 */
export function klPenalties(
  sampledLogprobs: readonly number[],
  referenceLogprobs: readonly number[] | undefined,
  config: KLEstimatorConfig,
): number[] {
  if (referenceLogprobs === undefined || config.coefficient === 0) {
    return new Array(sampledLogprobs.length).fill(0);
  }
  const n = Math.min(sampledLogprobs.length, referenceLogprobs.length);
  const penalties: number[] = new Array(sampledLogprobs.length).fill(0);
  for (let i = 0; i < n; i += 1) {
    const logRatio = sampledLogprobs[i] - referenceLogprobs[i];
    penalties[i] = config.coefficient * k3Estimator(logRatio);
  }
  return penalties;
}

/** Aggregate KL drift (nats/token) over a batch of trajectories. */
export function klDrift(
  trajectories: readonly { sampledLogprobs: readonly number[]; referenceLogprobs?: readonly number[] }[],
): number {
  let sum = 0;
  let count = 0;
  for (const t of trajectories) {
    if (t.referenceLogprobs === undefined) continue;
    const n = Math.min(t.sampledLogprobs.length, t.referenceLogprobs.length);
    for (let i = 0; i < n; i += 1) {
      sum += k3Estimator(t.sampledLogprobs[i] - t.referenceLogprobs[i]);
      count += 1;
    }
  }
  return count === 0 ? 0 : sum / count;
}

/**
 * Reference-policy penalty subtraction from a sequence advantage:
 * A' = A − β·KL(π_new ‖ π_ref) (per-token broadcast, GRPO style).
 */
export function subtractReferencePenalty(
  advantage: number,
  penalties: readonly number[],
): number {
  if (penalties.length === 0) return advantage;
  const meanKl = penalties.reduce((a, p) => a + p, 0) / penalties.length;
  return advantage - meanKl;
}
