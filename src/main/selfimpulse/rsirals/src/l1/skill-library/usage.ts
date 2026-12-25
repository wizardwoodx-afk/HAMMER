/**
 * SAGE Usage operation (arXiv:2512.17102): tracks how often a skill is
 * retrieved/applied and whether its reuse succeeded; maintains decayed
 * success rates (recency-weighted), rollout-gain estimates and per-epoch
 * decay of unused skills. Pure statistics — retrieval lives elsewhere.
 */
import { clamp, decayFactor, nowIso } from '../utils.js';
import type { SkillEntry, SkillUsageStats } from '../schemas/skill.js';
import type { SkillRegistry } from './registry.js';

export interface UsageOptions {
  /** Half-life (in epochs) for the decayed success rate. */
  decayHalfLife?: number;
  /** Max (episode, success) history pairs retained per skill. */
  maxHistory?: number;
  /** Window for the recent success rate. */
  recentWindow?: number;
}

const DEFAULTS: Required<UsageOptions> = {
  decayHalfLife: 8,
  maxHistory: 50,
  recentWindow: 10,
};

/** Record of one skill reuse outcome (called from the L1 engine after a rollout). */
export interface UsageObservation {
  skillId: string;
  /** Was the skill actually applied in the rollout (vs merely retrieved)? */
  applied: boolean;
  /** Did the rollout succeed? */
  success: boolean;
  /** Reward delta vs baseline when known (EDGE rollout gain). */
  rolloutGain?: number;
  episodeId?: string;
  /** Current epoch counter (increments across the improvement loop). */
  epoch?: number;
}

export class SkillUsageTracker {
  private readonly opts: Required<UsageOptions>;

  constructor(
    private readonly registry: SkillRegistry,
    options: UsageOptions = {},
  ) {
    this.opts = { ...DEFAULTS, ...options };
  }

  /**
   * Record a single reuse observation and persist updated stats.
   * Decayed success rate: SAGE Eq. (recency-weighted success ratio) —
   *   r_decayed = Σ w_i·s_i / Σ w_i, w_i = 0.5^((epoch_now - epoch_i)/halfLife)
   */
  async record(observation: UsageObservation, signal?: AbortSignal): Promise<SkillEntry> {
    const entry = await this.registry.resolve(observation.skillId, signal).then((r) => r.entry);
    const usage: SkillUsageStats = { ...entry.usage };
    const epoch = observation.epoch ?? entry.epoch;
    const now = nowIso();

    usage.retrievals++;
    if (observation.applied) {
      usage.applications++;
      if (observation.success) usage.successes++;
      else usage.failures++;
      usage.history = [
        ...usage.history,
        { at: now, success: observation.success, gain: observation.rolloutGain },
      ].slice(-this.opts.maxHistory);
      usage.lastUsedAt = now;
      usage.recentSuccessRate = recentRate(usage.history, this.opts.recentWindow);
      if (observation.rolloutGain !== undefined) {
        const gains = usage.history
          .map((h) => h.gain)
          .filter((g): g is number => g !== undefined);
        usage.meanRolloutGain = gains.length === 0 ? 0 : gains.reduce((s, g) => s + g, 0) / gains.length;
      }
    }
    usage.decayedSuccessRate = decayedRate(usage.history, epoch, this.opts.decayHalfLife, usage.successes, usage.applications);

    const updated: SkillEntry = {
      ...entry,
      usage,
      epoch: Math.max(entry.epoch, epoch),
      updatedAt: now,
    };
    await this.registry.put(updated, signal);
    return updated;
  }

  /** Batch record observations (one store write per skill). */
  async recordBatch(observations: UsageObservation[], signal?: AbortSignal): Promise<SkillEntry[]> {
    const bySkill = new Map<string, UsageObservation[]>();
    for (const o of observations) {
      const arr = bySkill.get(o.skillId) ?? [];
      arr.push(o);
      bySkill.set(o.skillId, arr);
    }
    const out: SkillEntry[] = [];
    for (const obs of bySkill.values()) {
      let entry: SkillEntry | null = null;
      for (const o of obs) {
        entry = await this.record(o, signal);
      }
      if (entry) out.push(entry);
    }
    return out;
  }

  /**
   * Per-epoch decay sweep: skills not applied within `staleEpochs` get their
   * decayedSuccessRate recomputed with an extra decay factor — eventually
   * crossing the EDGE threshold (see edge.ts) and being downweighted.
   */
  async decayEpoch(skillId: string, currentEpoch: number, signal?: AbortSignal): Promise<SkillEntry> {
    const entry = await this.registry.resolve(skillId, signal).then((r) => r.entry);
    const staleEpochs = Math.max(0, currentEpoch - entry.epoch);
    const factor = decayFactor(staleEpochs, this.opts.decayHalfLife);
    const usage: SkillUsageStats = {
      ...entry.usage,
      decayedSuccessRate: clamp(entry.usage.decayedSuccessRate * factor, 0, 1),
      meanRolloutGain: entry.usage.meanRolloutGain * factor,
    };
    const updated: SkillEntry = { ...entry, usage, epoch: currentEpoch, updatedAt: nowIso() };
    await this.registry.put(updated, signal);
    return updated;
  }

  /** Aggregate report over the whole library (observability). */
  async report(signal?: AbortSignal): Promise<UsageReport> {
    const all = await this.registry.list(signal);
    const skills = all.map((e) => ({
      id: e.id,
      name: e.metadata.name,
      status: e.status,
      retrievals: e.usage.retrievals,
      applications: e.usage.applications,
      successes: e.usage.successes,
      successRate: e.usage.applications > 0 ? e.usage.successes / e.usage.applications : 0,
      decayedSuccessRate: e.usage.decayedSuccessRate,
      meanRolloutGain: e.usage.meanRolloutGain,
      lastUsedAt: e.usage.lastUsedAt,
    }));
    const totalApplications = skills.reduce((s, x) => s + x.applications, 0);
    const totalSuccesses = skills.reduce((s, x) => s + x.successes, 0);
    return {
      generatedAt: nowIso(),
      skills,
      totalApplications,
      librarySuccessRate: totalApplications === 0 ? 0 : totalSuccesses / totalApplications,
      neverUsed: skills.filter((s) => s.retrievals === 0).length,
    };
  }
}

export interface UsageReport {
  generatedAt: string;
  skills: Array<{
    id: string;
    name: string;
    status: string;
    retrievals: number;
    applications: number;
    successes: number;
    successRate: number;
    decayedSuccessRate: number;
    meanRolloutGain: number;
    lastUsedAt?: string;
  }>;
  totalApplications: number;
  librarySuccessRate: number;
  neverUsed: number;
}

/** Raw success rate over the last `window` applications. */
export function recentRate(history: SkillUsageStats['history'], window: number): number {
  const tail = history.slice(-window);
  if (tail.length === 0) return 0;
  return tail.filter((h) => h.success).length / tail.length;
}

/**
 * Decayed success rate (SAGE). Weights each application by
 * 0.5^((currentEpoch - applicationEpoch)/halfLife); applications without
 * explicit epochs fall back to position-based pseudo-epochs (newest = current).
 */
export function decayedRate(
  history: SkillUsageStats['history'],
  currentEpoch: number,
  halfLife: number,
  totalSuccesses: number,
  totalApplications: number,
): number {
  if (totalApplications === 0) return 0;
  const n = history.length;
  if (n === 0) return 0;
  let wSum = 0;
  let sSum = 0;
  for (let i = 0; i < n; i++) {
    const pseudoEpoch = currentEpoch - (n - 1 - i);
    const w = decayFactor(Math.max(0, currentEpoch - pseudoEpoch), halfLife);
    wSum += w;
    if (history[i].success) sSum += w;
  }
  if (wSum === 0) return 0;
  return clamp(sSum / wSum, 0, 1);
}

/**
 * Rollout-gain estimate helper for EDGE: computes mean(gain_with_skill) -
 * mean(gain_baseline) over paired observations supplied by the engine.
 */
export function estimateRolloutGain(
  withSkill: number[],
  baseline: number[],
): number {
  const mean = (xs: number[]) => (xs.length === 0 ? 0 : xs.reduce((s, x) => s + x, 0) / xs.length);
  return mean(withSkill) - mean(baseline);
}

/**
 * Usage-efficiency score combining retrieval hit-rate and success rate —
 * used by meta-skills (Skill∞) to decide which skills to emulate.
 */
export function usageEfficiency(entry: SkillEntry): number {
  if (entry.usage.retrievals === 0) return 0;
  const appliedRate = entry.usage.applications / entry.usage.retrievals;
  const successRate = entry.usage.applications === 0 ? 0 : entry.usage.successes / entry.usage.applications;
  return clamp(0.4 * appliedRate + 0.6 * successRate, 0, 1);
}
