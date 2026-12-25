/**
 * Elo-based task difficulty estimation: each task holds a rating; each rollout
 * attempt is a "match" between the agent (policy rating) and the task. Task
 * ratings drift toward the level at which the agent succeeds ~50% of the time,
 * giving the curriculum scheduler a calibrated difficulty signal that adapts
 * as the policy improves (classic Elo/GLICKO practice in adaptive curricula).
 */
import type { RolloutTask } from '../types.js';
import { CurriculumError } from '../errors.js';

export interface EloConfig {
  /** Base rating for new tasks (lower = easier in our convention). */
  readonly baseRating: number;
  /** K-factor: max rating movement per attempt. */
  readonly kFactor: number;
  /** Agent (policy) rating anchor; constant across an epoch. */
  readonly agentRating: number;
  /** Rating scale divisor (400 in chess Elo). */
  readonly scale: number;
  /** Confidence shrinkage toward baseRating for low-attempt tasks. */
  readonly shrinkAttempts: number;
}

export const DEFAULT_ELO_CONFIG: EloConfig = {
  baseRating: 1200,
  kFactor: 24,
  agentRating: 1200,
  scale: 400,
  shrinkAttempts: 5,
};

export interface TaskEloRecord {
  readonly taskId: string;
  rating: number;
  attempts: number;
  successes: number;
  /** Last update epoch (for reporting). */
  updatedAt: number;
}

/** Expected success probability given the rating gap (logistic). */
export function expectedSuccess(taskRating: number, agentRating: number, scale: number): number {
  return 1 / (1 + 10 ** ((taskRating - agentRating) / scale));
}

/**
 * Updates a task's rating after one attempt. Outcome 1 = success, 0 = failure.
 * K is annealed by attempt count (high early movement, stable later) and the
 * update is shrunk toward the base rating while attempts < shrinkAttempts.
 */
export function applyEloUpdate(
  record: TaskEloRecord,
  success: boolean,
  epoch: number,
  config: Partial<EloConfig> = {},
): TaskEloRecord {
  const cfg = { ...DEFAULT_ELO_CONFIG, ...config };
  const expected = expectedSuccess(record.rating, cfg.agentRating, cfg.scale);
  const annealedK = cfg.kFactor / Math.sqrt(1 + record.attempts / 10);
  const raw = record.rating + annealedK * ((success ? 1 : 0) - expected);
  const shrink = Math.min(1, record.attempts / Math.max(1, cfg.shrinkAttempts));
  const rating = raw * shrink + cfg.baseRating * (1 - shrink);
  return {
    ...record,
    rating,
    attempts: record.attempts + 1,
    successes: record.successes + (success ? 1 : 0),
    updatedAt: epoch,
  };
}

export interface DifficultyEstimate {
  readonly taskId: string;
  /** Normalized difficulty in [0,1]: rating mapped from [base−2·scale, base+2·scale]. */
  readonly difficulty: number;
  readonly rating: number;
  /** Rating uncertainty proxy: kFactor/√attempts (large early, decaying). */
  readonly uncertainty: number;
  readonly attempts: number;
  readonly empiricalSuccessRate: number;
}

/**
 * Tracks ratings for a task pool. Integrates with CurriculumScheduler by
 * exposing `difficultyOf(taskId)` as a drop-in calibrated difficulty.
 */
export class EloDifficultyTracker {
  private readonly records = new Map<string, TaskEloRecord>();
  private readonly cfg: EloConfig;

  constructor(config: Partial<EloConfig> = {}, tasks: readonly Pick<RolloutTask, 'id' | 'difficulty'>[] = []) {
    this.cfg = { ...DEFAULT_ELO_CONFIG, ...config };
    // Seed ratings from the static difficulty hints (difficulty 0..1 → rating).
    for (const task of tasks) {
      this.records.set(task.id, {
        taskId: task.id,
        rating: this.ratingFromHint(task.difficulty),
        attempts: 0,
        successes: 0,
        updatedAt: 0,
      });
    }
  }

  /** Maps a static difficulty hint [0,1] onto the rating scale. */
  ratingFromHint(difficulty: number): number {
    if (difficulty < 0 || difficulty > 1) throw new CurriculumError('difficulty hint must be in [0,1]');
    // Higher difficulty → higher task rating → lower expected success.
    return this.cfg.baseRating + (difficulty - 0.5) * 2 * this.cfg.scale / 2;
  }

  /** Records one attempt outcome (drives the rating update). */
  recordAttempt(taskId: string, success: boolean, epoch: number): DifficultyEstimate {
    const existing = this.records.get(taskId);
    const record: TaskEloRecord = existing ?? { taskId, rating: this.cfg.baseRating, attempts: 0, successes: 0, updatedAt: epoch };
    this.records.set(taskId, applyEloUpdate(record, success, epoch, this.cfg));
    return this.estimate(taskId);
  }

  /** Full difficulty estimate for a task (0 rating when unknown). */
  estimate(taskId: string): DifficultyEstimate {
    const record = this.records.get(taskId);
    if (record === undefined) {
      return { taskId, difficulty: 0.5, rating: this.cfg.baseRating, uncertainty: this.cfg.kFactor, attempts: 0, empiricalSuccessRate: 0 };
    }
    const lo = this.cfg.baseRating - this.cfg.scale;
    const hi = this.cfg.baseRating + this.cfg.scale;
    const difficulty = Math.min(1, Math.max(0, (record.rating - lo) / (hi - lo)));
    return {
      taskId,
      difficulty,
      rating: record.rating,
      uncertainty: this.cfg.kFactor / Math.sqrt(1 + record.attempts),
      attempts: record.attempts,
      empiricalSuccessRate: record.attempts === 0 ? 0 : record.successes / record.attempts,
    };
  }

  /** Estimates for all tracked tasks, sorted by difficulty ascending. */
  ranked(): readonly DifficultyEstimate[] {
    return [...this.records.keys()].map((id) => this.estimate(id)).sort((a, b) => a.rating - b.rating);
  }

  /** Tasks whose uncertainty is still high (prioritize exploration). */
  uncertain(threshold: number): readonly string[] {
    return this.ranked().filter((e) => e.uncertainty > threshold).map((e) => e.taskId);
  }

  get size(): number { return this.records.size; }
}
