/**
 * Frontier tracker: absolute learning-progress scoring over the task pool
 * (arXiv:2607.13104 automatic curricula): LP(task) = |s'(b) − s(b)|, the
 * absolute change in success rate over a training window — tasks currently
 * being learned fast get the most rollouts; stagnant and mastered tasks drop.
 * Feeds the scheduler alongside band sampling (EMNLP 2026 frontier targeting).
 */
import type { RolloutTask, TaskStats } from '../types.js';

export interface FrontierTrackerConfig {
  /** Success-rate window length in attempts for the two-point measurement. */
  readonly windowAttempts: number;
  /** Exponential smoothing of the LP signal per observation. */
  readonly lpEmaAlpha: number;
  /** LP floor below which a task is considered stagnant. */
  readonly stagnantFloor: number;
}

export const DEFAULT_FRONTIER_CONFIG: FrontierTrackerConfig = {
  windowAttempts: 5,
  lpEmaAlpha: 0.3,
  stagnantFloor: 0.02,
};

export interface TaskFrontierRecord {
  readonly taskId: string;
  /** Success rate at the start of the current window. */
  windowStartSuccessRate: number;
  /** Attempts recorded inside the current window. */
  windowAttemptsSoFar: number;
  /** Smoothed absolute learning progress. */
  lpEma: number;
  /** Total observed attempts. */
  totalAttempts: number;
}

export class FrontierTracker {
  private readonly records = new Map<string, TaskFrontierRecord>();

  constructor(private readonly config: FrontierTrackerConfig = DEFAULT_FRONTIER_CONFIG) {}

  /** Registers (or re-registers without clobbering) a task. */
  registerTask(task: RolloutTask, priorSuccessRate: number): TaskFrontierRecord {
    let rec = this.records.get(task.id);
    if (rec === undefined) {
      rec = {
        taskId: task.id,
        windowStartSuccessRate: priorSuccessRate,
        windowAttemptsSoFar: 0,
        lpEma: 0,
        totalAttempts: 0,
      };
      this.records.set(task.id, rec);
    }
    return rec;
  }

  registerTasks(tasks: readonly RolloutTask[], stats: ReadonlyMap<string, TaskStats>): void {
    for (const t of tasks) {
      this.registerTask(t, stats.get(t.id)?.successRate ?? t.difficulty);
    }
  }

  /**
   * Observes one attempt outcome. Every `windowAttempts` observations the LP
   * signal |s_now − s_window_start| is smoothed into the EMA and the window
   * restarts at the current rate.
   */
  observe(taskId: string, succeeded: boolean, currentSuccessRate: number): { lp: number; windowClosed: boolean } {
    const rec = this.records.get(taskId);
    if (rec === undefined) {
      throw new Error(`frontier tracker: unknown task '${taskId}'`);
    }
    rec.totalAttempts += 1;
    rec.windowAttemptsSoFar += 1;
    if (rec.windowAttemptsSoFar >= this.config.windowAttempts) {
      const lp = Math.abs(currentSuccessRate - rec.windowStartSuccessRate);
      rec.lpEma = rec.lpEma === 0 ? lp : (1 - this.config.lpEmaAlpha) * rec.lpEma + this.config.lpEmaAlpha * lp;
      rec.windowStartSuccessRate = currentSuccessRate;
      rec.windowAttemptsSoFar = 0;
      return { lp, windowClosed: true };
    }
    return { lp: rec.lpEma, windowClosed: false };
  }

  /** Smoothed LP for a task (0 when no window has closed yet). */
  lpOf(taskId: string): number {
    return this.records.get(taskId)?.lpEma ?? 0;
  }

  /**
   * Learning-progress weights over the task set: w ∝ (LP + stagnantFloor) —
   * the floor keeps truly stagnant tasks a small nonzero share (robustness).
   * Mastered tasks (success ≈ 1) with near-zero LP naturally collapse to the floor.
   */
  lpWeights(tasks: readonly RolloutTask[]): Map<string, number> {
    const weights = new Map<string, number>();
    for (const t of tasks) {
      weights.set(t.id, this.lpOf(t.id) + this.config.stagnantFloor);
    }
    return weights;
  }

  /** Tasks whose smoothed LP fell below the stagnant floor. */
  stagnantTasks(): readonly string[] {
    return [...this.records.values()].filter((r) => r.lpEma < this.config.stagnantFloor).map((r) => r.taskId);
  }

  exportState(): Record<string, unknown> {
    return { config: this.config, records: [...this.records.values()] };
  }

  importState(state: { records?: TaskFrontierRecord[] }): void {
    for (const r of state.records ?? []) {
      this.records.set(r.taskId, { ...r });
    }
  }
}
