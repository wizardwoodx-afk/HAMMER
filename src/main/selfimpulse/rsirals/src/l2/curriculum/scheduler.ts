/**
 * Task curriculum scheduler for the SAGE RL layer. Combines two strategies:
 *  1. Success-rate-band sampling (survey arXiv:2607.13104): tasks whose observed
 *     success rate falls in the highest-weight band are preferred — train where
 *     the agent is "almost there".
 *  2. Frontier-targeted sampling (EMNLP 2026 tool-use paper): score tasks by
 *     |success − frontierTarget| so the near-frontier band gets the most rollouts.
 * Exploration term (UCB1-style) keeps neglected tasks alive.
 */
import type { CurriculumConfig, CurriculumDecision, RolloutTask, TaskStats } from '../types.js';
import { CurriculumError } from '../errors.js';
import { CurriculumConfigSchema, type CurriculumConfigInput } from '../schemas.js';

export interface BandDefinition {
  lower: number;
  upper: number;
  weight: number;
}

export const DEFAULT_CURRICULUM_CONFIG: CurriculumConfigInput = {
  bands: [
    { lower: 0.0, upper: 0.3, weight: 0.2 },
    { lower: 0.3, upper: 0.7, weight: 1.0 },
    { lower: 0.7, upper: 1.0, weight: 0.5 },
  ],
  frontierTarget: 0.5,
  frontierWeight: 1.0,
  explorationWeight: 0.1,
  successEmaAlpha: 0.2,
  maxRepeatsPerTask: 3,
};

export class CurriculumScheduler {
  readonly config: CurriculumConfig;
  private readonly stats = new Map<string, TaskStats>();
  private lastDecision: CurriculumDecision | undefined;

  constructor(configInput?: Partial<CurriculumConfigInput>) {
    const parsed = CurriculumConfigSchema.safeParse({ ...DEFAULT_CURRICULUM_CONFIG, ...configInput });
    if (!parsed.success) {
      throw new CurriculumError(`invalid curriculum config: ${parsed.error.message}`);
    }
    this.config = parsed.data as CurriculumConfig;
    for (const band of this.config.bands) {
      if (band.upper < band.lower) {
        throw new CurriculumError(`invalid band [${band.lower}, ${band.upper}]: upper < lower`);
      }
    }
  }

  /** Registers task stats (seeded from difficulty priors when unseen). */
  registerTask(task: RolloutTask): TaskStats {
    let s = this.stats.get(task.id);
    if (s === undefined) {
      s = {
        taskId: task.id,
        domain: task.domain,
        difficulty: task.difficulty,
        successRate: task.difficulty, // prior: hard tasks assumed rarely solved
        attempts: 0,
        repeats: 0,
        lastSampledAt: 0,
      };
      this.stats.set(task.id, s);
    }
    return s;
  }

  registerTasks(tasks: readonly RolloutTask[]): void {
    for (const t of tasks) this.registerTask(t);
  }

  /**
   * Observes an attempt outcome and updates the success-rate EMA.
   * EMA: s ← (1−α)·s + α·outcome. Curriculum moves tasks between bands as
   * the agent improves (automatic curricula, arXiv:2607.13104).
   */
  recordOutcome(taskId: string, succeeded: boolean): TaskStats {
    const s = this.stats.get(taskId);
    if (s === undefined) {
      throw new CurriculumError(`unknown task '${taskId}' — registerTask first`);
    }
    s.attempts += 1;
    s.successRate =
      (1 - this.config.successEmaAlpha) * s.successRate + this.config.successEmaAlpha * (succeeded ? 1 : 0);
    return s;
  }

  /**
   * Picks the next task. Composite score:
   *   bandScore(task)  · w_band
   * + frontierScore(task) · frontierWeight
   * + explorationBonus(task) · explorationWeight
   * minus a repeat penalty (rotation). Highest score wins; ties broken by id.
   */
  next(tasks: readonly RolloutTask[]): CurriculumDecision {
    if (tasks.length === 0) {
      throw new CurriculumError('cannot sample from an empty task set');
    }
    for (const task of tasks) this.registerTask(task);
    // Hard rotation: tasks at maxRepeats are excluded from selection entirely;
    // when every task is exhausted the repeat counters reset (fresh cycle).
    let candidates = tasks.filter((t) => (this.stats.get(t.id)?.repeats ?? 0) < this.config.maxRepeatsPerTask);
    if (candidates.length === 0) {
      for (const s of this.stats.values()) s.repeats = 0;
      candidates = [...tasks];
    }
    let bestTask = candidates[0];
    let bestScore = Number.NEGATIVE_INFINITY;
    let bestReason: CurriculumDecision['reason'] = 'band';
    const scores: { task: RolloutTask; score: number; reason: CurriculumDecision['reason'] }[] = [];

    for (const task of candidates) {
      const s = this.stats.get(task.id) as TaskStats;
      const band = this.bandFor(s.successRate);
      const bandScore = band?.weight ?? 0;

      // Frontier targeting: proximity of success rate to the frontier target.
      const frontierScore = 1 - Math.abs(s.successRate - this.config.frontierTarget);

      // Exploration: UCB-style bonus for under-sampled tasks.
      const totalAttempts = Math.max(1, [...this.stats.values()].reduce((a, x) => a + x.attempts, 0));
      const explorationScore = Math.sqrt(Math.log(totalAttempts) / Math.max(1, s.attempts));

      // Repeat penalty grows toward exclusion as the task is hammered.
      const repeatPenalty = s.repeats / this.config.maxRepeatsPerTask;

      const score =
        bandScore * 0.5 +
        this.config.frontierWeight * frontierScore +
        this.config.explorationWeight * explorationScore -
        repeatPenalty;

      const reason: CurriculumDecision['reason'] =
        frontierScore > 0.8 && s.attempts > 0
          ? 'frontier'
          : s.attempts === 0
            ? 'exploration'
            : bandScore > 0
              ? 'band'
              : 'rotation';

      scores.push({ task, score, reason });
      if (score > bestScore || (score === bestScore && task.id < bestTask.id)) {
        bestScore = score;
        bestTask = task;
        bestReason = reason;
      }
    }

    const chosen = this.stats.get(bestTask.id);
    if (chosen !== undefined) {
      chosen.repeats += 1;
      chosen.lastSampledAt = Date.now();
    }
    const decision: CurriculumDecision = { taskId: bestTask.id, reason: bestReason, score: bestScore };
    this.lastDecision = decision;
    return decision;
  }

  /** Weighted band distribution over the task set (for tests/analytics). */
  bandDistribution(tasks: readonly RolloutTask[]): Map<string, number> {
    const dist = new Map<string, number>();
    for (const task of tasks) {
      const s = this.registerTask(task);
      const band = this.bandFor(s.successRate);
      const key = band ? `[${band.lower},${band.upper}]` : 'none';
      dist.set(key, (dist.get(key) ?? 0) + 1);
    }
    return dist;
  }

  /** The band containing x (half-open [lower, upper), last band closed). */
  bandFor(x: number): BandDefinition | undefined {
    const bands = [...this.config.bands].sort((a, b) => a.lower - b.lower);
    for (let i = 0; i < bands.length; i += 1) {
      const b = bands[i];
      const isLast = i === bands.length - 1;
      if (x >= b.lower && (x < b.upper || (isLast && x <= b.upper))) return b;
    }
    return undefined;
  }

  getTaskStats(taskId: string): TaskStats | undefined {
    return this.stats.get(taskId);
  }

  allStats(): readonly TaskStats[] {
    return [...this.stats.values()];
  }

  get lastPicked(): CurriculumDecision | undefined {
    return this.lastDecision;
  }

  /** Snapshot for checkpointing. */
  exportState(): Record<string, unknown> {
    return {
      config: this.config,
      stats: [...this.stats.values()],
    };
  }

  /** Restores stats from a checkpoint snapshot. */
  importState(state: { stats?: TaskStats[] }): void {
    for (const s of state.stats ?? []) {
      this.stats.set(s.taskId, { ...s });
    }
  }
}
