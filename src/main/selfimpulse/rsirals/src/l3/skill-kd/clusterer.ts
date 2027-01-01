// SKILL-KD clustering: group similar skill candidates via MinHash similarity
// over instruction text; merge clusters into single skills with evidence.

import type { SkillCandidate } from '../types.js';
import { clusterNearDuplicates } from '../curation/minhash.js';
import { wordShingles } from '../util.js';

export interface ClusterOptions {
  readonly similarityThreshold: number; // e.g. 0.55
  readonly minClusterSize: number;
  readonly maxSkills: number;
  readonly shingleSize?: number;
}

/** Merge a cluster of candidates into one representative skill. */
export function mergeCluster(cluster: readonly SkillCandidate[]): SkillCandidate {
  if (cluster.length === 1) return cluster[0];
  // Representative = highest mean quality; instruction is the best member's.
  const sorted = [...cluster].sort((a, b) => b.evidence.meanQuality - a.evidence.meanQuality);
  const best = sorted[0];
  const allTrajectoryIds = cluster.flatMap((c) => c.evidence.trajectoryIds);
  const meanQuality = cluster.reduce((acc, c) => acc + c.evidence.meanQuality, 0) / cluster.length;
  const negatives = cluster.filter((c) => c.evidence.negativeCounterExample).map((c) => c.evidence.negativeCounterExample!);
  const rationale = cluster.map((c) => c.evidence.contrastiveRationale).join(' | ').slice(0, 500);
  return {
    ...best,
    id: best.id,
    clusterSize: cluster.length,
    evidence: {
      trajectoryIds: [...new Set(allTrajectoryIds)],
      positiveExample: sorted[0].evidence.positiveExample,
      negativeCounterExample: negatives[0],
      contrastiveRationale: rationale,
      meanQuality,
    },
  };
}

/** Cluster candidates by instruction similarity and merge each cluster. */
export function clusterSkillCandidates(
  candidates: readonly SkillCandidate[],
  options: ClusterOptions,
): SkillCandidate[] {
  if (candidates.length === 0) return [];
  const shingleSize = options.shingleSize ?? 4;
  const clusters = clusterNearDuplicates(
    candidates.map((c) => ({ id: c.id, text: shingleText(c) })),
    options.similarityThreshold,
    { numPermutations: 64, shingleSize },
  );
  const byId = new Map(candidates.map((c) => [c.id, c]));
  const merged: SkillCandidate[] = [];
  for (const clusterIds of clusters) {
    const members = clusterIds.map((id) => byId.get(id)!).filter(Boolean);
    if (members.length < options.minClusterSize) continue;
    merged.push(mergeCluster(members));
  }
  // Rank by evidence strength (cluster size * mean quality) and cap.
  return merged
    .sort((a, b) => b.clusterSize * b.evidence.meanQuality - a.clusterSize * a.evidence.meanQuality)
    .slice(0, options.maxSkills);
}

function shingleText(c: SkillCandidate): string {
  return `${c.name} ${c.instruction}`;
}

export { wordShingles as skillShingles };
