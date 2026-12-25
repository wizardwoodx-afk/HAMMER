// Task difficulty estimation from rollout outcomes (Elo-style, from the L2
// curriculum Elo scheme): tasks gain/lose rating as teams succeed/fail; used
// by curation stratification and search batch composition.

import type { Task } from '../base.js';

export interface RatedTask {
  readonly taskId: string;
  readonly rating: number; // Elo rating, start 1000
  readonly attempts: number;
  readonly successes: number;
  readonly lastUpdatedAt: number;
}

export interface DifficultyUpdate {
  readonly taskId: string;
  readonly previous: number;
  readonly updated: number;
  readonly expected: number; // predicted success probability
  readonly outcome: 'success' | 'failure';
}

export interface DifficultyEstimatorOptions {
  readonly initialRating: number;
  readonly kFactor: number;
  readonly teamRating: number; // assumed rating of the solving team
}

export const DEFAULT_ESTIMATOR_OPTIONS: DifficultyEstimatorOptions = {
  initialRating: 1000,
  kFactor: 24,
  teamRating: 1000,
};

export class DifficultyEstimator {
  private readonly ratings = new Map<string, RatedTask>();
  private readonly options: DifficultyEstimatorOptions;

  constructor(options: Partial<DifficultyEstimatorOptions> = {}) {
    this.options = { ...DEFAULT_ESTIMATOR_OPTIONS, ...options };
  }

  /** Seed ratings from task difficulty labels (easy 900 / medium 1000 / hard 1100). */
  seedFromTasks(tasks: readonly Task[]): void {
    for (const t of tasks) {
      if (this.ratings.has(t.id)) continue;
      const base = t.difficulty === 'easy' ? 900 : t.difficulty === 'hard' ? 1100 : this.options.initialRating;
      this.ratings.set(t.id, {
        taskId: t.id,
        rating: base,
        attempts: 0,
        successes: 0,
        lastUpdatedAt: Date.now(),
      });
    }
  }

  get(taskId: string): RatedTask | undefined {
    return this.ratings.get(taskId);
  }

  all(): readonly RatedTask[] {
    return [...this.ratings.values()].sort((a, b) => b.rating - a.rating);
  }

  /** Predicted success probability (logistic, scale 400 Elo). */
  expectedSuccess(taskId: string): number {
    const task = this.ratings.get(taskId);
    const rating = task?.rating ?? this.options.initialRating;
    return 1 / (1 + 10 ** ((this.options.teamRating - rating) / 400));
  }

  /** Update after a rollout outcome. K shrinks with attempts (confidence growth). */
  recordOutcome(taskId: string, success: boolean): DifficultyUpdate {
    const task = this.ratings.get(taskId) ?? {
      taskId,
      rating: this.options.initialRating,
      attempts: 0,
      successes: 0,
      lastUpdatedAt: Date.now(),
    };
    const expected = 1 / (1 + 10 ** ((this.options.teamRating - task.rating) / 400));
    const actual = success ? 1 : 0;
    const k = this.options.kFactor / (1 + task.attempts * 0.1); // diminishing K
    const updated = task.rating + k * (actual - expected);
    const next: RatedTask = {
      ...task,
      rating: updated,
      attempts: task.attempts + 1,
      successes: task.successes + (success ? 1 : 0),
      lastUpdatedAt: Date.now(),
    };
    this.ratings.set(taskId, next);
    return { taskId, previous: task.rating, updated, expected, outcome: success ? 'success' : 'failure' };
  }

  /** Difficulty band from rating: easy <950, medium 950–1050, hard >1050. */
  bandOf(taskId: string): 'easy' | 'medium' | 'hard' {
    const r = this.ratings.get(taskId)?.rating ?? this.options.initialRating;
    if (r < 950) return 'easy';
    if (r <= 1050) return 'medium';
    return 'hard';
  }

  /** Pick a batch spanning the difficulty frontier (adaptive evaluation sets). */
  frontierBatch(tasks: readonly Task[], size: number): Task[] {
    const seeded = tasks.filter((t) => this.ratings.has(t.id));
    const unseeded = tasks.filter((t) => !this.ratings.has(t.id));
    const sorted = [...seeded].sort(
      (a, b) => Math.abs((this.ratings.get(b.id)?.rating ?? 0) - this.options.teamRating) -
        Math.abs((this.ratings.get(a.id)?.rating ?? 0) - this.options.teamRating),
    );
    // prefer tasks near the frontier (rating close to team rating), then unseen tasks
    const near = sorted.slice(-size);
    const remaining = size - near.length;
    const picked = [...near, ...unseeded.slice(0, Math.max(0, remaining))];
    return picked.slice(0, size);
  }

  /** Summary stats for reports. */
  summary(): { rated: number; meanRating: number; stdRating: number } {
    const rs = [...this.ratings.values()].map((r) => r.rating);
    const m = rs.length === 0 ? 0 : rs.reduce((s, r) => s + r, 0) / rs.length;
    const variance = rs.length === 0 ? 0 : rs.reduce((s, r) => s + (r - m) ** 2, 0) / rs.length;
    return { rated: rs.length, meanRating: m, stdRating: Math.sqrt(variance) };
  }
}
