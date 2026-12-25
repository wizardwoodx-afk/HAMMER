// SKILL-KD post-processing: dedupe/merge near-identical skills across runs,
// and resolve conflicts when a new skill contradicts an existing library
// entry (same domain + similar instruction but divergent evidence).

import type { SkillCandidate } from '../types.js';
import type { LibrarySkill } from '../ports.js';
import { wordShingles, jaccard } from '../util.js';

export interface SkillMergeOptions {
  readonly similarityThreshold: number; // instruction jaccard for "same skill"
  readonly conflictThreshold: number; // partial overlap treated as conflict
  readonly prefer: 'newer' | 'higher-quality';
}

export interface MergeOutcome {
  readonly merged: readonly SkillCandidate[];
  readonly conflicts: readonly { skill: SkillCandidate; against: string; similarity: number }[];
  readonly collapsed: number; // how many raw candidates collapsed into others
}

/**
 * Pairwise merge of candidate skills (exact near-dupes collapse). O(n^2),
 * acceptable at SKILL-KD scale (<= a few hundred candidates per run).
 */
export function mergeSkillCandidates(
  candidates: readonly SkillCandidate[],
  existingLibrary: readonly LibrarySkill[] = [],
  options: SkillMergeOptions = { similarityThreshold: 0.8, conflictThreshold: 0.45, prefer: 'higher-quality' },
): MergeOutcome {
  const collapsed = candidates.length;
  const remaining: SkillCandidate[] = [];
  const conflicts: Array<{ skill: SkillCandidate; against: string; similarity: number }> = [];

  for (const candidate of candidates) {
    const key = instructionKey(candidate.instruction);
    const dupIndex = remaining.findIndex((r) => {
      const sim = similarity(r.instruction, candidate.instruction);
      return sim >= options.similarityThreshold && domainOf(r) === domainOf(candidate);
    });

    if (dupIndex >= 0) {
      const existing = remaining[dupIndex]!;
      remaining[dupIndex] = combine(existing, candidate, options.prefer);
      continue;
    }

    // conflict check against library: similar instruction, same domain, different quality evidence
    const libMatch = existingLibrary.find((lib) => {
      const sim = similarity(lib.instruction, candidate.instruction);
      return sim >= options.conflictThreshold && sim < options.similarityThreshold
        && (lib.domain ?? 'general') === domainOf(candidate);
    });
    if (libMatch) {
      conflicts.push({ skill: candidate, against: libMatch.id, similarity: similarity(libMatch.instruction, candidate.instruction) });
    }
    remaining.push({ ...candidate, id: `${candidate.id}_${key.slice(0, 8)}` });
  }

  return { merged: remaining, conflicts, collapsed: collapsed - remaining.length };
}

/** Union-merge two equivalent candidates keeping the richer evidence. */
function combine(a: SkillCandidate, b: SkillCandidate, prefer: 'newer' | 'higher-quality'): SkillCandidate {
  const useB = prefer === 'newer' ? true : b.evidence.meanQuality > a.evidence.meanQuality;
  const primary = useB ? b : a;
  const secondary = useB ? a : b;
  return {
    ...primary,
    clusterSize: a.clusterSize + b.clusterSize,
    evidence: {
      trajectoryIds: [...new Set([...a.evidence.trajectoryIds, ...b.evidence.trajectoryIds])],
      positiveExample: primary.evidence.positiveExample,
      negativeCounterExample:
        primary.evidence.negativeCounterExample ?? secondary.evidence.negativeCounterExample,
      contrastiveRationale: [a.evidence.contrastiveRationale, b.evidence.contrastiveRationale]
        .filter((r) => r.length > 0)
        .join(' | ')
        .slice(0, 600),
      meanQuality: (a.evidence.meanQuality * a.clusterSize + b.evidence.meanQuality * b.clusterSize) /
        (a.clusterSize + b.clusterSize),
    },
  };
}

function instructionKey(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9 ]/g, '').replace(/\s+/g, ' ').trim();
}

function similarity(a: string, b: string): number {
  const sa = new Set(wordShingles(a, 3));
  const sb = new Set(wordShingles(b, 3));
  return jaccard(sa, sb);
}

function domainOf(c: SkillCandidate): string {
  return c.domain ?? 'general';
}
