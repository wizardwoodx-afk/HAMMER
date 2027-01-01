// Pareto-front selection for multi-objective workflow search (MASS): genomes
// trade off task score vs token cost. Non-dominated sorting + crowding
// distance ( Deb & Agrawal NSGA-II ) preserve quality/efficiency diversity.

import type { ScoredGenome } from '../types.js';

export interface ParetoPoint {
  readonly id: string;
  readonly score: number; // maximize
  readonly tokens: number; // minimize
}

export interface RankedFront<T extends ParetoPoint> {
  readonly front: readonly T[];
  readonly rank: number;
}

/** True if `a` dominates `b`: no worse on both, strictly better on one. */
export function dominates(a: ParetoPoint, b: ParetoPoint): boolean {
  const betterOrEqual = a.score >= b.score && a.tokens <= b.tokens;
  const strictlyBetter = a.score > b.score || a.tokens < b.tokens;
  return betterOrEqual && strictlyBetter;
}

/** Non-dominated sorting into fronts (NSGA-II). Deterministic. */
export function paretoFronts<T extends ParetoPoint>(points: readonly T[]): readonly RankedFront<T>[] {
  const remaining = [...points];
  const fronts: RankedFront<T>[] = [];
  let rank = 0;
  while (remaining.length > 0) {
    const front: T[] = [];
    for (const p of remaining) {
      const dominated = remaining.some((q) => q !== p && dominates(q, p));
      if (!dominated) front.push(p);
    }
    if (front.length === 0) {
      // safety: numeric tie protection — flush remainder
      fronts.push({ front: remaining, rank });
      break;
    }
    fronts.push({ front, rank });
    for (const f of front) {
      const idx = remaining.indexOf(f);
      remaining.splice(idx, 1);
    }
    rank++;
  }
  return fronts;
}

/** Crowding distance: spread metric within a single front. */
export function crowdingDistance(front: readonly ParetoPoint[]): Readonly<Record<string, number>> {
  if (front.length <= 2) {
    return Object.fromEntries(front.map((p) => [p.id, Number.POSITIVE_INFINITY]));
  }
  const dist: Record<string, number> = Object.fromEntries(front.map((p) => [p.id, 0]));
  for (const key of ['score', 'tokens'] as const) {
    const sorted = [...front].sort((a, b) => a[key] - b[key]);
    const lo = sorted[0]![key];
    const hi = sorted.at(-1)![key];
    const span = hi - lo;
    dist[sorted[0]!.id] = Number.POSITIVE_INFINITY;
    dist[sorted.at(-1)!.id] = Number.POSITIVE_INFINITY;
    if (span === 0) continue;
    for (let i = 1; i < sorted.length - 1; i++) {
      const p = sorted[i]!;
      dist[p.id] += (sorted[i + 1]![key] - sorted[i - 1]![key]) / span;
    }
  }
  return dist;
}

/**
 * NSGA-II style selection: fill `k` slots front by front; inside the last
 * partially-filled front prefer higher crowding distance.
 */
export function selectPareto<T extends ParetoPoint>(
  points: readonly T[],
  k: number,
): readonly T[] {
  if (points.length <= k) return [...points];
  const fronts = paretoFronts(points);
  const selected: T[] = [];
  for (const { front } of fronts) {
    if (selected.length >= k) break;
    if (selected.length + front.length <= k) {
      selected.push(...front);
    } else {
      const dist = crowdingDistance(front);
      const ordered = [...front].sort(
        (a, b) => (dist[b.id] ?? 0) - (dist[a.id] ?? 0) || a.id.localeCompare(b.id),
      );
      selected.push(...ordered.slice(0, k - selected.length));
    }
  }
  return selected;
}

/** Project ScoredGenome list to Pareto points (score vs tokensPerTask). */
export function scoredGenomePoints(scored: readonly ScoredGenome[]): readonly (ScoredGenome & ParetoPoint)[] {
  return scored.map((s) => ({
    ...s,
    id: s.genome.id,
    score: s.evaluation.score,
    tokens: s.evaluation.tokensPerTask,
  }));
}

/**
 * Hypervolume proxy: fraction of the (score, tokens) rectangle dominated by
 * the first front relative to a reference worst point. 0..1.
 */
export function hypervolumeProxy(points: readonly ParetoPoint[], refScore = 0, refTokens = Number.MAX_SAFE_INTEGER): number {
  const fronts = paretoFronts(points);
  if (fronts.length === 0) return 0;
  const idealScore = Math.max(...points.map((p) => p.score), refScore);
  const idealTokens = Math.min(...points.map((p) => p.tokens), refTokens);
  const width = Math.max(0, idealScore - refScore);
  const height = Math.max(0, refTokens - idealTokens);
  const area = width * height;
  if (area === 0) return 0;
  let dominatedArea = 0;
  for (const p of fronts[0]!.front) {
    dominatedArea += (p.score - refScore) * (refTokens - p.tokens);
  }
  return Math.min(1, dominatedArea / area);
}
