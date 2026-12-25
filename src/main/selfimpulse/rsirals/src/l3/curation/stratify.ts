// Difficulty stratification + token-budget-aware selection over curated
// winning trajectories (MASS/SKILL-KD curation stage 3).

import type { Trajectory, Task } from '../base.js';
import type { DifficultyBucket } from '../types.js';

export type Difficulty = 'easy' | 'medium' | 'hard';

/** Infer difficulty from task metadata, else from trajectory token/step cost. */
export function inferDifficulty(task: Task | undefined, t: Trajectory): Difficulty {
  if (task?.difficulty) return task.difficulty;
  const steps = t.steps.length;
  const tokens = t.tokensSpent;
  if (steps <= 3 && tokens < 2000) return 'easy';
  if (steps <= 12 && tokens < 8000) return 'medium';
  return 'hard';
}

export function stratifyByDifficulty(
  trajectories: readonly Trajectory[],
  tasks: ReadonlyMap<string, Task>,
): DifficultyBucket[] {
  const buckets: Record<Difficulty, Trajectory[]> = { easy: [], medium: [], hard: [] };
  for (const t of trajectories) {
    buckets[inferDifficulty(tasks.get(t.taskId), t)].push(t);
  }
  return (['easy', 'medium', 'hard'] as const).map((d) => ({ difficulty: d, trajectories: buckets[d] }));
}

export interface BalancedSelectionOptions {
  /** Proportions per bucket, e.g. { easy: 0.3, medium: 0.4, hard: 0.3 } (normalized). */
  readonly mix?: Readonly<Record<Difficulty, number>>;
  readonly maxPerBucket?: number;
}

const DEFAULT_MIX: Readonly<Record<Difficulty, number>> = { easy: 0.25, medium: 0.45, hard: 0.3 };

/** Balanced selection across difficulty buckets (default mix emphasizes
 * medium/hard — the informative region for distillation). */
export function balancedSelect(buckets: readonly DifficultyBucket[], options: BalancedSelectionOptions = {}): Trajectory[] {
  const mix = options.mix ?? DEFAULT_MIX;
  const total = Object.values(mix).reduce((a, b) => a + b, 0) || 1;
  const out: Trajectory[] = [];
  for (const bucket of buckets) {
    const share = (mix[bucket.difficulty] ?? 0) / total;
    const cap = options.maxPerBucket ?? Number.POSITIVE_INFINITY;
    const n = Math.min(bucket.trajectories.length, cap, Math.ceil(share * 1000) === 0 ? 0 : Math.max(1, Math.round(share * totalCount(buckets))));
    // Prefer highest-quality trajectories within each bucket.
    const sorted = [...bucket.trajectories].sort(
      (a, b) => (b.outcome.qualityScore ?? b.outcome.score) - (a.outcome.qualityScore ?? a.outcome.score),
    );
    out.push(...sorted.slice(0, n));
  }
  return out;
}

function totalCount(buckets: readonly DifficultyBucket[]): number {
  return buckets.reduce((acc, b) => acc + b.trajectories.length, 0);
}

/** Token-budget knapsack: greedily fill budget with highest quality-per-token
 * trajectories (quality/token greedy; deterministic, stable order). */
export function selectWithinTokenBudget(
  trajectories: readonly Trajectory[],
  tokenBudget: number,
): { selected: readonly Trajectory[]; usedTokens: number } {
  const ranked = [...trajectories]
    .map((t) => ({ t, qpt: (t.outcome.qualityScore ?? t.outcome.score) / Math.max(1, t.tokensSpent) }))
    .sort((a, b) => b.qpt - a.qpt);
  const selected: Trajectory[] = [];
  let used = 0;
  for (const { t } of ranked) {
    if (used + t.tokensSpent > tokenBudget) continue;
    selected.push(t);
    used += t.tokensSpent;
  }
  return { selected, usedTokens: used };
}
