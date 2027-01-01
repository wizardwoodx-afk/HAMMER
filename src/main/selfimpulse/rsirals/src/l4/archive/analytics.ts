/**
 * Lineage analytics for the variant archive (DGM arXiv:2505.22954 analysis
 * tooling): score-vs-generation curves, branching factor, dead-end detection
 * and diversity statistics. Pure functions over archive records — consumed by
 * reports, dashboards and the stagnation escape planner.
 */
import type { VariantRecord } from '../schemas.js';

export interface GenerationCurvePoint {
  generation: number;
  count: number;
  bestScore: number;
  meanScore: number;
  accepted: number;
}

export interface ArchiveAnalytics {
  /** Best score per generation (monotone-frontier view). */
  curve: GenerationCurvePoint[];
  /** Mean number of children per non-leaf variant. */
  branchingFactor: number;
  /** Variants with no children (leaf nodes) count. */
  leafCount: number;
  /** Accepted variants whose descendants all score lower (dead ends). */
  deadEnds: Array<{ id: string; score: number; generationsSince: number }>;
  /** Fraction of accepted variants that improved on their parent. */
  improvementRate: number;
  /** Distinct tree hashes → structural diversity proxy. */
  distinctTreeHashes: number;
  /** Patch-kind distribution across all variants. */
  patchKindCounts: Record<string, number>;
}

export function computeAnalytics(records: readonly VariantRecord[]): ArchiveAnalytics {
  const byGeneration = new Map<number, VariantRecord[]>();
  for (const r of records) {
    const list = byGeneration.get(r.generation) ?? [];
    list.push(r);
    byGeneration.set(r.generation, list);
  }
  const curve: GenerationCurvePoint[] = [...byGeneration.entries()]
    .sort(([a], [b]) => a - b)
    .map(([generation, rs]) => ({
      generation,
      count: rs.length,
      bestScore: Math.max(...rs.map((r) => r.compositeScore)),
      meanScore: rs.reduce((a, r) => a + r.compositeScore, 0) / rs.length,
      accepted: rs.filter((r) => r.status === 'accepted').length,
    }));

  // children map (root excluded from its own parentage)
  const children = new Map<string, string[]>();
  for (const r of records) {
    if (r.id === r.parentId) continue;
    const list = children.get(r.parentId) ?? [];
    list.push(r.id);
    children.set(r.parentId, list);
  }
  const parents = [...children.values()];
  const branchingFactor =
    parents.length > 0 ? parents.reduce((a, ids) => a + ids.length, 0) / parents.length : 0;

  // max descendant generation per variant (memoized walk)
  const maxDescGen = new Map<string, number>();
  const maxGenOf = (id: string): number => {
    if (maxDescGen.has(id)) return maxDescGen.get(id)!;
    const own = records.find((r) => r.id === id);
    let m = own?.generation ?? 0;
    for (const child of children.get(id) ?? []) {
      m = Math.max(m, maxGenOf(child));
    }
    maxDescGen.set(id, m);
    return m;
  };

  const deadEnds: ArchiveAnalytics['deadEnds'] = [];
  for (const r of records) {
    if (r.status !== 'accepted') continue;
    const kids = children.get(r.id) ?? [];
    if (kids.length === 0) continue;
    const kidRecords = kids.map((k) => records.find((x) => x.id === k)!).filter(Boolean);
    const allWorse =
      kidRecords.length > 0 && kidRecords.every((k) => k.compositeScore <= r.compositeScore);
    if (allWorse) {
      deadEnds.push({
        id: r.id,
        score: r.compositeScore,
        generationsSince: maxGenOf(r.id) - r.generation,
      });
    }
  }
  deadEnds.sort((a, b) => b.generationsSince - a.generationsSince);

  let acceptedWithParent = 0;
  let improved = 0;
  for (const r of records) {
    if (r.status !== 'accepted' || r.id === r.parentId) continue;
    const parent = records.find((p) => p.id === r.parentId);
    if (!parent) continue;
    acceptedWithParent++;
    if (r.compositeScore > parent.compositeScore) improved++;
  }

  const patchKindCounts: Record<string, number> = {};
  for (const r of records) {
    for (const p of r.patches) {
      patchKindCounts[p.kind] = (patchKindCounts[p.kind] ?? 0) + 1;
    }
  }

  return {
    curve,
    branchingFactor: Math.round(branchingFactor * 1000) / 1000,
    /** Leaves: variants with zero children (root counts only if childless). */
    leafCount: records.filter((r) => (children.get(r.id) ?? []).length === 0).length,
    deadEnds,
    improvementRate: acceptedWithParent > 0 ? improved / acceptedWithParent : 0,
    distinctTreeHashes: new Set(records.map((r) => r.treeHash)).size,
    patchKindCounts,
  };
}

/**
 * Best-score frontier: for each generation, the max score over all variants
 * up to that generation (the DGM "running best" curve).
 */
export function runningBest(curve: readonly GenerationCurvePoint[]): Array<{ generation: number; best: number }> {
  let best = 0;
  return curve.map((p) => {
    best = Math.max(best, p.bestScore);
    return { generation: p.generation, best: Math.round(best * 10_000) / 10_000 };
  });
}
