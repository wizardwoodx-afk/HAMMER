/**
 * Curriculum sampling distribution utilities: weighted band sampler and
 * frontier sampler used by the scheduler and by task-set bootstrap.
 * Papers: arXiv:2607.13104 (band curricula), EMNLP 2026 tool-use (frontier).
 */
import type { CurriculumDecision, RolloutTask, TaskStats } from '../types.js';

export interface WeightedSampler {
  /** Draws a task according to the configured weights; rng injectable. */
  draw(tasks: readonly RolloutTask[], stats: ReadonlyMap<string, TaskStats>, rng?: () => number): CurriculumDecision;
  /** Exact sampling distribution (taskId → probability), sums to 1. */
  distribution(tasks: readonly RolloutTask[], stats: ReadonlyMap<string, TaskStats>): Map<string, number>;
}

/** Sampling weights ∝ band weight of the task's current success rate. */
export class BandSampler implements WeightedSampler {
  constructor(private readonly frontierTarget = 0.5) {}

  draw(tasks: readonly RolloutTask[], stats: ReadonlyMap<string, TaskStats>, rng: () => number = Math.random): CurriculumDecision {
    const dist = this.distribution(tasks, stats);
    const chosen = drawFromDistribution(tasks, dist, rng);
    return { taskId: chosen.id, reason: 'band', score: dist.get(chosen.id) ?? 0 };
  }

  distribution(tasks: readonly RolloutTask[], stats: ReadonlyMap<string, TaskStats>): Map<string, number> {
    const weights = tasks.map((t) => {
      const s = stats.get(t.id);
      // Band weight by success rate: low/mid/high thirds.
      const sr = s?.successRate ?? t.difficulty;
      const w = sr < 0.3 ? 0.25 : sr < 0.7 ? 1.0 : 0.5;
      return w;
    });
    const total = weights.reduce((a, w) => a + w, 0);
    const dist = new Map<string, number>();
    tasks.forEach((t, i) => dist.set(t.id, total === 0 ? 1 / tasks.length : weights[i] / total));
    return dist;
  }

  get target(): number {
    return this.frontierTarget;
  }
}

/**
 * Frontier sampler: sampling mass concentrated on tasks whose success rate is
 * closest to the frontier target (learning-progress frontier); tasks already
 * mastered (success ≈ 1) or hopeless (≈ 0) get little mass.
 */
export class FrontierSampler implements WeightedSampler {
  constructor(
    private readonly target = 0.5,
    private readonly sharpness = 4,
  ) {}

  draw(tasks: readonly RolloutTask[], stats: ReadonlyMap<string, TaskStats>, rng: () => number = Math.random): CurriculumDecision {
    const dist = this.distribution(tasks, stats);
    const chosen = drawFromDistribution(tasks, dist, rng);
    return { taskId: chosen.id, reason: 'frontier', score: dist.get(chosen.id) ?? 0 };
  }

  distribution(tasks: readonly RolloutTask[], stats: ReadonlyMap<string, TaskStats>): Map<string, number> {
    const weights = tasks.map((t) => {
      const sr = stats.get(t.id)?.successRate ?? t.difficulty;
      // Gaussian-like proximity kernel around the frontier target.
      const d = Math.abs(sr - this.target);
      return Math.exp(-this.sharpness * d * d);
    });
    const total = weights.reduce((a, w) => a + w, 0);
    const dist = new Map<string, number>();
    tasks.forEach((t, i) => dist.set(t.id, total === 0 ? 1 / tasks.length : weights[i] / total));
    return dist;
  }
}

/**
 * Inverse-CDF sampling over the exact distribution. Tasks are visited in
 * ascending-probability order so ties at rng≈0 deterministically select the
 * lowest-probability (most neglected) task; the mapping stays uniform.
 */
function drawFromDistribution(
  tasks: readonly RolloutTask[],
  dist: ReadonlyMap<string, number>,
  rng: () => number,
): RolloutTask {
  const ordered = [...tasks].sort(
    (a, b) => (dist.get(a.id) ?? 0) - (dist.get(b.id) ?? 0) || a.id.localeCompare(b.id),
  );
  const u = rng();
  let cumulative = 0;
  for (const task of ordered) {
    const p = dist.get(task.id) ?? 0;
    if (p <= 0) continue;
    cumulative += p;
    if (cumulative > u) return task;
  }
  const last = ordered[ordered.length - 1];
  if (last === undefined) throw new Error('cannot draw from an empty task set');
  return last;
}

/** Mixes two samplers: p draws from A, 1−p from B (exploration mix). */
export class MixedSampler implements WeightedSampler {
  constructor(
    private readonly a: WeightedSampler,
    private readonly b: WeightedSampler,
    private readonly pA = 0.8,
  ) {}

  draw(tasks: readonly RolloutTask[], stats: ReadonlyMap<string, TaskStats>, rng: () => number = Math.random): CurriculumDecision {
    return rng() < this.pA ? this.a.draw(tasks, stats, rng) : this.b.draw(tasks, stats, rng);
  }

  distribution(tasks: readonly RolloutTask[], stats: ReadonlyMap<string, TaskStats>): Map<string, number> {
    const da = this.a.distribution(tasks, stats);
    const db = this.b.distribution(tasks, stats);
    const mixed = new Map<string, number>();
    for (const t of tasks) {
      mixed.set(t.id, this.pA * (da.get(t.id) ?? 0) + (1 - this.pA) * (db.get(t.id) ?? 0));
    }
    return mixed;
  }
}
