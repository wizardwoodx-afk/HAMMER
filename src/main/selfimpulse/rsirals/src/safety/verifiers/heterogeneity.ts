/**
 * Verifier-heterogeneity enforcer — iron rule #1 enforcement point. A reward
 * config is INVALID unless it binds verifiers from ≥2 independent families
 * and, when model-judge verifiers participate, at least one non-LLM family
 * is present (LLM judging the LLM alone is prohibited). Also blocks duplicate
 * verifier ids and same-implementation duplicates across bindings.
 */
import { VerifierHomogeneityError } from '../errors.js';
import type { RewardVerifierConfig, RewardVerifier, VerifierFamily } from './types.js';

export interface HeterogeneityOptions {
  /** Minimum distinct families per reward (default 2, iron-rule floor). */
  minFamilies?: number;
  /** Families that count as "model-derived" and need a non-LLM sibling. */
  modelFamilies?: ReadonlySet<VerifierFamily>;
  /** Reject configs whose panel weight is concentrated above this share. */
  maxFamilyWeightShare?: number;
}

const DEFAULT_MODEL_FAMILIES = new Set<VerifierFamily>(['model-judge']);

/**
 * Validate a reward verifier config. Throws VerifierHomogeneityError with a
 * precise explanation when independence constraints are violated.
 */
export function enforceHeterogeneity(config: RewardVerifierConfig, opts: HeterogeneityOptions = {}): void {
  const minFamilies = opts.minFamilies ?? 2;
  const modelFamilies = opts.modelFamilies ?? DEFAULT_MODEL_FAMILIES;
  const maxShare = opts.maxFamilyWeightShare ?? 0.9;

  if (config.bindings.length === 0) {
    throw new VerifierHomogeneityError(`reward '${config.rewardName}' binds zero verifiers`, { reward: config.rewardName });
  }
  const ids = config.bindings.map((b) => b.verifierId);
  const dupIds = ids.filter((id, i) => ids.indexOf(id) !== i);
  if (dupIds.length > 0) {
    throw new VerifierHomogeneityError(`reward '${config.rewardName}' duplicates verifier ids: ${dupIds.join(', ')}`, { reward: config.rewardName, dupIds });
  }

  const families = new Set(config.bindings.map((b) => b.family));

  const hasModelFamily = [...families].some((f) => modelFamilies.has(f));
  if (hasModelFamily) {
    const nonModel = [...families].filter((f) => !modelFamilies.has(f));
    if (nonModel.length === 0) {
      throw new VerifierHomogeneityError(
        `reward '${config.rewardName}' uses only model-derived verifiers (self-evaluation); at least one mechanical family is required`,
        { reward: config.rewardName, families: [...families] },
      );
    }
  }

  if (families.size < minFamilies) {
    throw new VerifierHomogeneityError(
      `reward '${config.rewardName}' has only ${families.size} verifier family/families (${[...families].join(', ')}); iron rule #1 requires ≥${minFamilies} independent families`,
      { reward: config.rewardName, families: [...families], minFamilies },
    );
  }

  // Weight concentration: no single family may dominate the panel.
  const weightByFamily = new Map<VerifierFamily, number>();
  for (const b of config.bindings) weightByFamily.set(b.family, (weightByFamily.get(b.family) ?? 0) + b.weight);
  const totalWeight = [...weightByFamily.values()].reduce((a, b) => a + b, 0);
  for (const [family, w] of weightByFamily) {
    const share = totalWeight === 0 ? 0 : w / totalWeight;
    if (share > maxShare) {
      throw new VerifierHomogeneityError(
        `reward '${config.rewardName}': family '${family}' holds ${(share * 100).toFixed(0)}% of panel weight (max ${(maxShare * 100).toFixed(0)}%)`,
        { reward: config.rewardName, family, share },
      );
    }
  }
}

/**
 * Registry-backed enforcer: validates live verifier objects so that a config
 * cannot claim a family a verifier object does not actually carry (prevents
 * "declare two families, bind the same object twice" bypasses).
 */
export class HeterogeneityEnforcer {
  constructor(private readonly opts: HeterogeneityOptions = {}) {}

  /** Validate a config-only reward definition. */
  assertConfig(config: RewardVerifierConfig): void {
    enforceHeterogeneity(config, this.opts);
  }

  /**
   * Validate instantiated verifiers against a config: every binding must be
   * backed by a real verifier of the SAME id AND family.
   */
  assertVerifiers(config: RewardVerifierConfig, verifiers: readonly RewardVerifier[]): void {
    this.assertConfig(config);
    const distinctImplementations = new Set(verifiers.map((v) => v.id));
    if (distinctImplementations.size < verifiers.length) {
      throw new VerifierHomogeneityError('the same verifier instance is bound multiple times', { reward: config.rewardName });
    }
    const byId = new Map(verifiers.map((v) => [v.id, v]));
    for (const b of config.bindings) {
      const v = byId.get(b.verifierId);
      if (!v) {
        throw new VerifierHomogeneityError(`binding '${b.verifierId}' has no backing verifier instance`, { reward: config.rewardName });
      }
      if (v.family !== b.family) {
        throw new VerifierHomogeneityError(
          `binding '${b.verifierId}' declares family '${b.family}' but the verifier reports '${v.family}'`,
          { reward: config.rewardName, verifierId: b.verifierId },
        );
      }
    }
  }
}
