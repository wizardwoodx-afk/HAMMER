/**
 * Verifier ensemble aggregation: combines multiple VerifierOutcomes for one
 * trajectory into a single base reward with normalized weights, gating
 * semantics (any gating failure ⇒ r = 0, safety iron rule #2), and
 * disagreement diagnostics (verifiers that contradict the majority signal
 * noisy or gameable checks to the sanity layer).
 */
import type { RewardHackingFlag, VerifierOutcome } from '../types.js';
import { VerifierConfigError } from '../errors.js';

export interface EnsembleConfig {
  /** Any gating verifier failing forces baseReward = 0. */
  readonly enforceGating: boolean;
  /** Flag verifiers whose outcome contradicts the weighted-majority verdict. */
  readonly disagreementDetection: boolean;
  /** Weighted-majority threshold for the ensemble verdict. */
  readonly verdictThreshold: number;
  /** Reward floor applied after aggregation (clamp). */
  readonly minScore: number;
  readonly maxScore: number;
}

export const DEFAULT_ENSEMBLE_CONFIG: EnsembleConfig = {
  enforceGating: true,
  disagreementDetection: true,
  verdictThreshold: 0.5,
  minScore: 0,
  maxScore: 1,
};

export interface EnsembleResult {
  /** Weighted combination of non-gating verifier scores (or 0 when gated). */
  readonly baseReward: number;
  readonly gated: boolean;
  readonly gatingFailure?: string;
  /** Weighted-majority verdict of the ensemble. */
  readonly verdict: boolean;
  /** Verifier ids contradicting the verdict (disagreement diagnostics). */
  readonly dissent: readonly string[];
  readonly usedVerifiers: readonly string[];
}

/** Normalizes weights to sum to 1 over active outcomes. */
export function normalizeWeights(outcomes: readonly VerifierOutcome[], weights: ReadonlyMap<string, number>): Map<string, number> {
  const total = outcomes.reduce((a, o) => a + (weights.get(o.verifierId) ?? 1), 0);
  const normalized = new Map<string, number>();
  if (total <= 0) {
    for (const o of outcomes) normalized.set(o.verifierId, outcomes.length === 0 ? 0 : 1 / outcomes.length);
    return normalized;
  }
  for (const o of outcomes) {
    normalized.set(o.verifierId, (weights.get(o.verifierId) ?? 1) / total);
  }
  return normalized;
}

/**
 * Aggregates verifier outcomes into one base reward.
 *   gated → 0; otherwise Σ w_i·score_i (weights normalized over the ensemble).
 */
export function aggregateOutcomes(
  outcomes: readonly VerifierOutcome[],
  weights: ReadonlyMap<string, number>,
  config: EnsembleConfig = DEFAULT_ENSEMBLE_CONFIG,
): EnsembleResult {
  if (outcomes.length === 0) {
    return { baseReward: 0, gated: false, verdict: false, dissent: [], usedVerifiers: [] };
  }
  const normalized = normalizeWeights(outcomes, weights);
  let baseReward = 0;
  let weightedVerdict = 0;
  const used: string[] = [];
  for (const o of outcomes) {
    const w = normalized.get(o.verifierId) ?? 0;
    baseReward += w * o.score;
    weightedVerdict += w * (o.passed ? 1 : 0);
    used.push(o.verifierId);
  }
  const verdict = weightedVerdict >= config.verdictThreshold;
  const dissent = config.disagreementDetection
    ? outcomes.filter((o) => o.passed !== verdict).map((o) => o.verifierId)
    : [];
  return {
    baseReward: Math.max(config.minScore, Math.min(config.maxScore, baseReward)),
    gated: false,
    verdict,
    dissent,
    usedVerifiers: used,
  };
}

/**
 * Gating-aware aggregation used by the RewardShaper: `gatingIds` lists
 * verifier ids whose failure zeroes the whole reward.
 */
export function aggregateWithGating(
  outcomes: readonly VerifierOutcome[],
  weights: ReadonlyMap<string, number>,
  gatingIds: ReadonlySet<string>,
  config: EnsembleConfig = DEFAULT_ENSEMBLE_CONFIG,
): EnsembleResult {
  if (config.enforceGating) {
    const failedGate = outcomes.find((o) => gatingIds.has(o.verifierId) && !o.passed);
    if (failedGate !== undefined) {
      return {
        baseReward: 0,
        gated: true,
        gatingFailure: failedGate.verifierId,
        verdict: false,
        dissent: [],
        usedVerifiers: outcomes.map((o) => o.verifierId),
      };
    }
  }
  const nonGating = outcomes.filter((o) => !gatingIds.has(o.verifierId));
  const softResult = aggregateOutcomes(nonGating, weights, config);
  return {
    ...softResult,
    usedVerifiers: outcomes.map((o) => o.verifierId),
  };
}

/**
 * Converts verifier-weight mismatches into hacking flags: verifiers with
 * weight 0 that still ran, duplicate verifier ids, or scores outside [0,1]
 * indicate reward-pipeline tampering (defensive reward hygiene).
 */
export function detectEnsembleAnomalies(
  outcomes: readonly VerifierOutcome[],
  weights: ReadonlyMap<string, number>,
): RewardHackingFlag[] {
  const flags: RewardHackingFlag[] = [];
  const seen = new Set<string>();
  for (const o of outcomes) {
    if (seen.has(o.verifierId)) {
      flags.push({
        detectorId: 'duplicate-verifier-outcome',
        severity: 'warn',
        message: `verifier '${o.verifierId}' produced multiple outcomes for one trajectory`,
        evidence: { verifierId: o.verifierId },
      });
    }
    seen.add(o.verifierId);
    if (o.score < 0 || o.score > 1 || !Number.isFinite(o.score)) {
      flags.push({
        detectorId: 'verifier-score-out-of-range',
        severity: 'critical',
        message: `verifier '${o.verifierId}' returned score ${o.score} outside [0,1]`,
        evidence: { verifierId: o.verifierId, score: o.score },
      });
    }
    const w = weights.get(o.verifierId);
    if (w !== undefined && w === 0) {
      flags.push({
        detectorId: 'zero-weight-verifier-ran',
        severity: 'info',
        message: `verifier '${o.verifierId}' has weight 0 but was executed`,
        evidence: { verifierId: o.verifierId },
      });
    }
  }
  return flags;
}

/** Builds the weight map from RewardBreakdown-style verifier configs. */
export function weightMapFromConfigs(configs: readonly { id: string; weight: number; enabled: boolean }[]): Map<string, number> {
  const map = new Map<string, number>();
  for (const c of configs) {
    if (!c.enabled) continue;
    if (c.weight < 0 || c.weight > 1) {
      throw new VerifierConfigError(`verifier '${c.id}' weight ${c.weight} outside [0,1]`);
    }
    map.set(c.id, c.weight);
  }
  return map;
}
