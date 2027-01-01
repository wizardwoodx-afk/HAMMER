/**
 * Value baseline for GRPO/GAE: per-task and per-domain running value
 * estimates learned from observed shaped rewards (moving-average baseline),
 * replacing the group mean when groups are small or singleton rollouts are
 * trained off-policy. Complements advantage/grpo.ts (arXiv:2402.03300) and
 * feeds advantage/gae.ts turn-value estimation.
 */
import type { RolloutTrajectory } from '../types.js';
import { WelfordAccumulator } from '../metrics/statistics.js';

export interface ValueBaselineConfig {
  /** Prior value for unseen tasks (neutral midpoint). */
  readonly priorValue: number;
  /** Max observations retained per task (FIFO — policies drift). */
  readonly maxObservationsPerTask: number;
  /** Min observations before the baseline is trusted over the prior. */
  readonly minObservations: number;
  /** Exponential decay factor applied to stale task statistics per epoch. */
  readonly epochDecay: number;
}

export const DEFAULT_VALUE_BASELINE_CONFIG: ValueBaselineConfig = {
  priorValue: 0.5,
  maxObservationsPerTask: 32,
  minObservations: 3,
  epochDecay: 0.98,
};

export class ValueBaseline {
  private readonly perTask = new Map<string, TaskValueStats>();
  private readonly perDomain = new Map<string, WelfordAccumulator>();
  private epoch = 0;

  constructor(private readonly config: ValueBaselineConfig = DEFAULT_VALUE_BASELINE_CONFIG) {}

  /** Baseline estimate for a task: observed mean when trusted, prior otherwise. */
  baselineFor(taskId: string): number {
    const stats = this.perTask.get(taskId);
    if (stats === undefined || stats.count < this.config.minObservations) {
      return this.config.priorValue;
    }
    return stats.running.meanValue();
  }

  /** Domain-level baseline (used when task stats are too sparse). */
  baselineForDomain(domain: string): number {
    const acc = this.perDomain.get(domain);
    if (acc === undefined || acc.countValue < this.config.minObservations) {
      return this.config.priorValue;
    }
    return acc.meanValue();
  }

  /** Best available baseline: task stats, else domain stats, else prior. */
  bestBaseline(taskId: string, domainTag: string): number {
    const task = this.perTask.get(taskId);
    if (task !== undefined && task.count >= this.config.minObservations) return this.baselineFor(taskId);
    const domainAcc = this.perDomain.get(domainTag);
    if (domainAcc !== undefined && domainAcc.countValue >= this.config.minObservations) return this.baselineForDomain(domainTag);
    return this.config.priorValue;
  }

  /** Records one observation (shaped reward of a trajectory on its task). */
  observe(taskId: string, domain: string, reward: number): void {
    let stats = this.perTask.get(taskId);
    if (stats === undefined) {
      stats = { count: 0, running: new WelfordAccumulator(), recent: [] };
      this.perTask.set(taskId, stats);
    }
    stats.count += 1;
    stats.running.push(reward);
    stats.recent.push(reward);
    if (stats.recent.length > this.config.maxObservationsPerTask) stats.recent.shift();
    let domainAcc = this.perDomain.get(domain);
    if (domainAcc === undefined) {
      domainAcc = new WelfordAccumulator();
      this.perDomain.set(domain, domainAcc);
    }
    domainAcc.push(reward);
  }

  /** Bulk observation from a group's candidates + rewards map. */
  observeGroup(
    candidates: readonly RolloutTrajectory[],
    domain: string,
    rewards: ReadonlyMap<string, number>,
  ): void {
    for (const c of candidates) {
      const reward = rewards.get(c.trajectoryId);
      if (reward !== undefined) this.observe(c.taskId, domain, reward);
    }
  }

  /**
   * Epoch decay: damps task statistics toward the prior so baselines track
   * policy improvement (a stale "easy task = reward 1" prior mis-baselines
   * improved policies). Implements decay by blending recent mean toward prior.
   */
  advanceEpoch(): void {
    this.epoch += 1;
    for (const stats of this.perTask.values()) {
      if (stats.count === 0) continue;
      const damped = this.config.epochDecay * stats.running.meanValue() + (1 - this.config.epochDecay) * this.config.priorValue;
      // Rebuild the accumulator from the damped mean, preserving weight.
      const running = new WelfordAccumulator();
      for (let i = 0; i < stats.count; i += 1) running.push(damped);
      stats.running = running;
    }
  }

  currentEpoch(): number {
    return this.epoch;
  }

  /** Per-task baseline snapshot for checkpointing/analytics. */
  snapshot(): readonly { taskId: string; count: number; baseline: number }[] {
    return [...this.perTask.entries()].map(([taskId, s]) => ({
      taskId,
      count: s.count,
      baseline: s.count >= this.config.minObservations ? s.running.meanValue() : this.config.priorValue,
    }));
  }
}

interface TaskValueStats {
  count: number;
  running: WelfordAccumulator;
  recent: number[];
}
