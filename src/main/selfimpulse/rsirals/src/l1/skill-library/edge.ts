/**
 * EDGE (EMNLP 2026) skill lifecycle enforcement: delete/downweight skills
 * whose measured rollout gain falls below threshold. Runs as a periodic
 * sweep over the registry using usage statistics maintained by SAGE Usage.
 */
import { nowIso } from '../utils.js';
import type { SkillEntry } from '../schemas/skill.js';
import type { SkillRegistry } from './registry.js';

export interface EdgeConfig {
  /** Mean rollout gain below which a skill is downweighted. */
  gainDownweightThreshold?: number;
  /** Mean rollout gain below which a skill is deleted entirely. */
  gainDeleteThreshold?: number;
  /** Min applications before gain statistics are trusted. */
  minApplications?: number;
  /** Decayed success rate below which (with enough use) the skill is deleted. */
  successRateDeleteThreshold?: number;
  /** Min applications before success-rate deletion is allowed. */
  minApplicationsForSuccessDelete?: number;
  /** Deleted skills are archived (soft delete) unless false. */
  softDelete?: boolean;
}

export const DEFAULT_EDGE_CONFIG: Required<EdgeConfig> = {
  gainDownweightThreshold: 0.0,
  gainDeleteThreshold: -0.15,
  minApplications: 5,
  successRateDeleteThreshold: 0.2,
  minApplicationsForSuccessDelete: 10,
  softDelete: true,
};

export interface EdgeAction {
  skillId: string;
  name: string;
  action: 'none' | 'downweighted' | 'deleted' | 'archived' | 'quarantined';
  reason: string;
  gain: number;
  successRate: number;
  applications: number;
  at: string;
}

export interface EdgeSweepReport {
  ranAt: string;
  considered: number;
  actions: EdgeAction[];
}

export class EdgeEnforcer {
  private readonly config: Required<EdgeConfig>;

  constructor(private readonly registry: SkillRegistry, config: EdgeConfig = {}) {
    this.config = { ...DEFAULT_EDGE_CONFIG, ...config };
  }

  /**
   * One EDGE sweep: for every skill with enough applications, compare mean
   * rollout gain (and decayed success rate) against thresholds and apply:
   *   gain < deleteThreshold        -> delete (or archive when softDelete)
   *   gain < downweightThreshold    -> downweight (quarantine; excluded from retrieval)
   *   decayedSuccessRate < successDeleteThreshold with enough use -> delete
   */
  async sweep(signal?: AbortSignal): Promise<EdgeSweepReport> {
    const all = await this.registry.list(signal);
    const actions: EdgeAction[] = [];
    for (const entry of all) {
      signal?.throwIfAborted();
      if (entry.status === 'deprecated' || entry.status === 'merged') continue;
      if (entry.metadata.isMeta) continue; // meta-skills governed by meta.ts
      const action = await this.evaluate(entry, signal);
      if (action.action !== 'none') actions.push(action);
    }
    return { ranAt: nowIso(), considered: all.length, actions };
  }

  /** Evaluate + act on a single skill. Returns the action taken. */
  async evaluate(entry: SkillEntry, signal?: AbortSignal): Promise<EdgeAction> {
    const usage = entry.usage;
    const applications = usage.applications;
    const successRate = applications === 0 ? 0 : usage.successes / applications;
    const base: Omit<EdgeAction, 'action' | 'reason'> = {
      skillId: entry.id,
      name: entry.metadata.name,
      gain: usage.meanRolloutGain,
      successRate,
      applications,
      at: nowIso(),
    };
    const hasGainStats = applications >= this.config.minApplications && usage.history.some((h) => h.gain !== undefined);
    const hasSuccessStats = applications >= this.config.minApplicationsForSuccessDelete;

    if (hasGainStats && usage.meanRolloutGain < this.config.gainDeleteThreshold) {
      return this.apply(base, this.config.softDelete ? 'archived' : 'deleted', `mean rollout gain ${usage.meanRolloutGain.toFixed(3)} < delete threshold ${this.config.gainDeleteThreshold}`);
    }
    if (hasGainStats && usage.meanRolloutGain < this.config.gainDownweightThreshold) {
      return this.apply(base, 'downweighted', `mean rollout gain ${usage.meanRolloutGain.toFixed(3)} < downweight threshold ${this.config.gainDownweightThreshold}`);
    }
    if (hasSuccessStats && usage.decayedSuccessRate < this.config.successRateDeleteThreshold) {
      return this.apply(
        base,
        this.config.softDelete ? 'archived' : 'deleted',
        `decayed success rate ${usage.decayedSuccessRate.toFixed(3)} < ${this.config.successRateDeleteThreshold} over ${applications} applications`,
      );
    }
    return { ...base, action: 'none', reason: 'within thresholds' };
  }

  private async apply(base: Omit<EdgeAction, 'action' | 'reason'>, action: EdgeAction['action'], reason: string): Promise<EdgeAction> {
    switch (action) {
      case 'deleted':
        await this.registry.delete(base.skillId);
        break;
      case 'archived':
      case 'downweighted':
        if (action === 'archived') {
          await this.registry.archive(base.skillId, reason);
        } else {
          await this.registry.setStatus(base.skillId, 'quarantined');
        }
        break;
      case 'quarantined':
        await this.registry.setStatus(base.skillId, 'quarantined');
        break;
      case 'none':
        break;
    }
    return { ...base, action, reason };
  }
}

/**
 * Downweight function used by the retriever's usage prior: EDGE-style scaled
 * guidance injection. The pack includes only a fraction of a downweighted
 * skill's body proportional to its gain relative to the threshold.
 */
export function edgeGuidanceWeight(meanRolloutGain: number, threshold: number): number {
  if (meanRolloutGain >= threshold) return 1;
  // Linear ramp: one unit of gain below the threshold steps from full weight
  // down to the 0.25 floor (EDGE-style graded guidance injection).
  return Math.max(0.25, 1 - (threshold - meanRolloutGain));
}

/**
 * Paired-gain estimator (EDGE): with-skill vs baseline rewards collected in
 * matched pairs; returns the mean paired delta and a simple sign confidence.
 */
export function pairedGainEstimate(
  pairs: Array<{ withSkill: number; baseline: number }>,
): { gain: number; confidence: number } {
  if (pairs.length === 0) return { gain: 0, confidence: 0 };
  const deltas = pairs.map((p) => p.withSkill - p.baseline);
  const gain = deltas.reduce((s, d) => s + d, 0) / deltas.length;
  const positives = deltas.filter((d) => d > 0).length;
  const confidence = Math.abs(positives / deltas.length - 0.5) * 2;
  return { gain, confidence };
}

/**
 * Emergency purge: delete quarantined skills older than cutoff (hard delete
 * path for storage hygiene; distinct from the threshold-based sweep).
 */
export async function purgeQuarantined(
  registry: SkillRegistry,
  cutoffUpdatedAtIso: string,
  signal?: AbortSignal,
): Promise<string[]> {
  const all = await registry.list(signal);
  const purged: string[] = [];
  for (const e of all) {
    signal?.throwIfAborted();
    if (e.status === 'quarantined' && e.updatedAt < cutoffUpdatedAtIso) {
      if (await registry.delete(e.id, signal)) purged.push(e.id);
    }
  }
  return purged;
}
