/**
 * Off-policy correction for replayed trajectories: importance-sampling weights
 * ρ_t = π_new/π_old per token, truncated at ρ̄ (V-trace-style clipping, Esipova
 * et al. 2018, arXiv:1802.01561) and the k3 KL proxy guard against stale
 * off-policy data dominating on-policy GRPO updates (arXiv:2402.03300 §ref).
 */
import { ReplayError } from '../errors.js';

export interface OffPolicyCorrectionConfig {
  /** Truncation level c̄ on per-token IS ratios (V-trace ρ̄). */
  readonly rhoBar: number;
  /** Clipping level c on the trace-weighting ratios (V-trace c̄). */
  readonly cBar: number;
  /** Reject entries whose estimated KL vs sampled policy exceeds this. */
  readonly maxKl: number;
  /** Epsilon floor on old logprobs to avoid division blowups. */
  readonly logprobFloor: number;
}

export const DEFAULT_OFF_POLICY_CONFIG: OffPolicyCorrectionConfig = {
  rhoBar: 1.0,
  cBar: 1.0,
  maxKl: 1.0,
  logprobFloor: -30,
};

export interface CorrectedEntry {
  readonly trajectoryId: string;
  /** Truncated IS weight ρ̄-clipped, averaged over tokens. */
  readonly truncatedISWeight: number;
  /** Trace weight ΐ = Σ ΐ_t / T with ΐ_t = min(c̄, ρ_t). */
  readonly traceWeight: number;
  /** Max per-token ratio (pre-clip) — staleness diagnostic. */
  readonly maxTokenRatio: number;
  /** k3 KL proxy mean between sampled and current policy logprobs. */
  readonly klProxy: number;
  /** True when the entry passed the maxKl gate. */
  readonly accepted: boolean;
}

/** V-trace-style truncation of one token ratio. */
export function truncateRatio(ratio: number, bar: number): number {
  return Math.min(bar, Math.max(0, ratio));
}

/**
 * Computes off-policy corrections for one trajectory given sampled (old) and
 * current-policy per-token logprobs. Entries exceeding maxKl are rejected.
 */
export function correctTrajectory(
  trajectoryId: string,
  sampledLogprobs: readonly number[],
  currentLogprobs: readonly number[],
  config: OffPolicyCorrectionConfig,
): CorrectedEntry {
  const n = Math.min(sampledLogprobs.length, currentLogprobs.length);
  if (n === 0) {
    return { trajectoryId, truncatedISWeight: 0, traceWeight: 0, maxTokenRatio: 0, klProxy: 0, accepted: false };
  }
  let truncatedSum = 0;
  let traceSum = 0;
  let klSum = 0;
  let maxRatio = 0;
  for (let i = 0; i < n; i += 1) {
    const old = Math.max(config.logprobFloor, sampledLogprobs[i]);
    const cur = Math.max(config.logprobFloor, currentLogprobs[i]);
    const logRatio = cur - old;
    const ratio = Math.exp(logRatio);
    maxRatio = Math.max(maxRatio, ratio);
    truncatedSum += truncateRatio(ratio, config.rhoBar);
    traceSum += truncateRatio(ratio, config.cBar);
    // k3 proxy: r − log r − 1 ≥ 0.
    klSum += ratio - logRatio - 1;
  }
  const klProxy = klSum / n;
  return {
    trajectoryId,
    truncatedISWeight: truncatedSum / n,
    traceWeight: traceSum / n,
    maxTokenRatio: maxRatio,
    klProxy,
    accepted: klProxy <= config.maxKl,
  };
}

/**
 * Batch gate: filters + weights a replay sample. Rejected entries are dropped
 * (never silently zero-weighted — the caller must know what was consumed).
 * Throws ReplayError when the batch is empty after gating.
 */
export function gateReplayBatch(
  entries: readonly { trajectoryId: string; sampledLogprobs: readonly number[]; currentLogprobs: readonly number[] }[],
  config: OffPolicyCorrectionConfig,
): { corrections: readonly CorrectedEntry[]; weights: readonly number[]; rejected: readonly string[] } {
  const corrections: CorrectedEntry[] = [];
  const rejected: string[] = [];
  for (const e of entries) {
    const c = correctTrajectory(e.trajectoryId, e.sampledLogprobs, e.currentLogprobs, config);
    if (c.accepted) corrections.push(c);
    else rejected.push(e.trajectoryId);
  }
  if (entries.length > 0 && corrections.length === 0) {
    throw new ReplayError(`all ${entries.length} replay entries rejected by the off-policy KL gate (maxKl=${config.maxKl})`);
  }
  // Normalize weights so the gated batch behaves like a bounded IS estimator.
  const maxW = Math.max(...corrections.map((c) => c.truncatedISWeight), 1e-12);
  const weights = corrections.map((c) => Math.min(1, c.truncatedISWeight / maxW));
  return { corrections, weights, rejected };
}

/** Effective sample size of the gated batch: (Σw)²/Σw² — IS-health diagnostic. */
export function effectiveSampleSize(weights: readonly number[]): number {
  const sum = weights.reduce((a, w) => a + w, 0);
  const sumSq = weights.reduce((a, w) => a + w * w, 0);
  if (sumSq === 0) return 0;
  return (sum * sum) / sumSq;
}
