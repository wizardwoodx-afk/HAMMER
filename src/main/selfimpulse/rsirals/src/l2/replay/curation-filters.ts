/**
 * Off-policy curation filters for replay (composable, declarative):
 * quality gates that keep replay a source of *useful* gradients — min reward,
 * step budget, status exclusion, skill-reuse requirement, advantage quantiles.
 */
import type { CurationFilter, ReplayEntry } from '../types.js';

export function minRewardFilter(min: number): CurationFilter {
  return {
    id: `min-reward-${min}`,
    description: `keep entries with reward >= ${min}`,
    predicate: (e) => e.reward >= min,
  };
}

export function maxStepsFilter(maxSteps: number): CurationFilter {
  return {
    id: `max-steps-${maxSteps}`,
    description: `drop rambling trajectories with more than ${maxSteps} turns`,
    predicate: (e) => e.trajectory.turns.length <= maxSteps,
  };
}

export function excludeStatusFilter(statuses: readonly string[]): CurationFilter {
  return {
    id: `exclude-status-${statuses.join('-')}`,
    description: `drop entries with status in [${statuses.join(', ')}]`,
    predicate: (e) => !statuses.includes(e.trajectory.status),
  };
}

export function requireSkillsFilter(): CurationFilter {
  return {
    id: 'require-skills',
    description: 'keep only trajectories that reused at least one skill (SAGE reuse signal)',
    predicate: (e) => e.trajectory.skillsUsed.length > 0,
  };
}

/** Keeps entries with |advantage| above the batch q-quantile. */
export function advantageQuantileFilter(quantile: number, reference: readonly number[]): CurationFilter {
  const sorted = [...reference].sort((a, b) => Math.abs(a) - Math.abs(b));
  const idx = Math.min(sorted.length - 1, Math.floor(quantile * sorted.length));
  const threshold = sorted.length > 0 ? Math.abs(sorted[Math.max(0, idx)]) : 0;
  return {
    id: `advantage-quantile-${quantile}`,
    description: `keep |advantage| >= ${threshold.toFixed(4)} (q=${quantile})`,
    predicate: (e) => Math.abs(e.advantage) >= threshold,
  };
}

/** Deduplication: near-identical trajectories waste replay capacity. */
export function dedupeFilter(): CurationFilter {
  const seen = new Set<string>();
  return {
    id: 'dedupe',
    description: 'drop entries whose trajectory text hash was already stored',
    predicate: (e: ReplayEntry) => {
      const key = e.trajectory.turns
        .map((t) => `${t.role}:${t.content.slice(0, 120)}`)
        .join('\n');
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    },
  };
}

/** Chains filters: an entry must pass ALL of them. */
export function composeFilters(...filters: readonly CurationFilter[]): CurationFilter {
  return {
    id: `compose(${filters.map((f) => f.id).join(',')})`,
    description: filters.map((f) => f.description).join(' AND '),
    predicate: (e) => filters.every((f) => f.predicate(e)),
  };
}
