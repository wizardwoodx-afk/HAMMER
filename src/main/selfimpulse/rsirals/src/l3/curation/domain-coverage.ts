// Domain-coverage selection (SKILL-KD §4.2): when the token budget allows
// fewer winners than candidates, choose a subset whose domain/difficulty
// distribution matches the task pool rather than greedily highest-quality —
// avoids distilling a skewed curriculum.

import type { Task, Trajectory } from '../base.js';

export interface DomainCounts {
  readonly counts: Readonly<Record<string, number>>;
  readonly total: number;
}

/** Count the distribution of a key over records. */
export function distribution<K extends string>(
  records: readonly { key: K; weight?: number }[],
): Readonly<Record<string, number>> {
  const counts: Record<string, number> = {};
  for (const r of records) {
    counts[r.key] = (counts[r.key] ?? 0) + (r.weight ?? 1);
  }
  return counts;
}

/** L1-normalize counts into a probability vector (missing keys = 0). */
export function normalize(counts: Readonly<Record<string, number>>): Readonly<Record<string, number>> {
  const total = Object.values(counts).reduce((s, v) => s + v, 0);
  if (total === 0) return {};
  return Object.fromEntries(Object.entries(counts).map(([k, v]) => [k, v / total]));
}

/** Total variation distance between two normalized distributions. */
export function totalVariation(a: Readonly<Record<string, number>>, b: Readonly<Record<string, number>>): number {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  let tv = 0;
  for (const k of keys) tv += Math.abs((a[k] ?? 0) - (b[k] ?? 0));
  return tv / 2;
}

export interface CoverageSelection {
  readonly selected: readonly Trajectory[];
  readonly finalDistribution: Readonly<Record<string, number>>;
  readonly targetDistance: number; // TV distance between selected and target
  readonly iterations: number;
}

export interface CoverageOptions {
  /** Key extractor for a trajectory (domain, difficulty band, etc). */
  readonly keyOf: (t: Trajectory) => string;
  /** Target distribution over keys (e.g. the task pool). Empty = uniform. */
  readonly target?: Readonly<Record<string, number>>;
  /** Quality score per trajectory used to break ties. */
  readonly qualityOf: (t: Trajectory) => number;
}

/**
 * Greedy distribution-matching selection: repeatedly pick the trajectory
 * whose key most under-represents the target distribution, preferring
 * higher quality within a key. O(n*k).
 */
export function selectMatchingDistribution(
  candidates: readonly Trajectory[],
  k: number,
  options: CoverageOptions,
): CoverageSelection {
  const target = options.target && Object.keys(options.target).length > 0
    ? normalize(options.target)
    : uniformOver(candidates.map(options.keyOf));

  const byKey = new Map<string, Trajectory[]>();
  for (const t of candidates) {
    const key = options.keyOf(t);
    const list = byKey.get(key) ?? [];
    list.push(t);
    byKey.set(key, list);
  }
  for (const list of byKey.values()) {
    list.sort((a, b) => options.qualityOf(b) - options.qualityOf(a));
  }

  const selected: Trajectory[] = [];
  const picked: Record<string, number> = {};
  let iterations = 0;

  while (selected.length < k) {
    iterations++;
    const current = normalize(picked);
    // key with largest deficit vs target among keys that still have candidates
    let bestKey: string | undefined;
    let bestDeficit = -Infinity;
    for (const [key, list] of byKey) {
      if (list.length === 0) continue;
      const deficit = (target[key] ?? 0) - (current[key] ?? 0);
      if (deficit > bestDeficit) {
        bestDeficit = deficit;
        bestKey = key;
      }
    }
    if (!bestKey) break; // all exhausted
    const chosen = byKey.get(bestKey)!.shift()!;
    selected.push(chosen);
    picked[bestKey] = (picked[bestKey] ?? 0) + 1;
  }

  const finalDistribution = normalize(picked);
  return {
    selected,
    finalDistribution,
    targetDistance: totalVariation(finalDistribution, target),
    iterations,
  };
}

function uniformOver(keys: readonly string[]): Readonly<Record<string, number>> {
  const set = new Set(keys);
  if (set.size === 0) return {};
  return Object.fromEntries([...set].map((k) => [k, 1 / set.size]));
}

/** Task-pool distribution helper: counts tasks per domain (default 'unknown'). */
export function taskPoolDistribution(tasks: readonly Task[]): Readonly<Record<string, number>> {
  return distribution(tasks.map((t) => ({ key: t.domain ?? 'unknown' })));
}

/** Difficulty-band distribution over tasks (default 'medium'). */
export function difficultyDistribution(tasks: readonly Task[]): Readonly<Record<string, number>> {
  return distribution(tasks.map((t) => ({ key: t.difficulty ?? 'medium' })));
}
