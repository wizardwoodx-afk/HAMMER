/**
 * Archive insertion policy (DGM arXiv:2505.22954): a variant enters the
 * archive only if it is novel (descriptor distance to its k nearest
 * neighbors exceeds a threshold) OR improves on its parent by epsilon.
 * Everything else is recorded as rejected with a reason — the archive stays
 * a curated frontier, not a garbage dump.
 */
import { descriptorOf, descriptorSimilarity, type SelectionCandidate } from './parent-selection.js';
import type { VariantRecord } from '../schemas.js';

export interface InsertionPolicyOptions {
  mode: 'improvement' | 'novelty' | 'either' | 'both';
  improvementEpsilon: number;
  noveltyThreshold: number;
  noveltyK: number;
}

export interface InsertionDecision {
  accepted: boolean;
  reason: string;
  improved: boolean;
  novel: boolean;
  noveltyDistance: number;
}

export class ArchiveInsertionPolicy {
  constructor(private readonly options: InsertionPolicyOptions) {}

  /**
   * Decide whether `child` (with its composite score + descriptor) enters
   * the archive. `existing` are current archive members (latest revisions).
   */
  evaluate(input: {
    child: { id: string; compositeScore: number; descriptor: string };
    parentScore: number;
    existing: ReadonlyArray<{ id: string; descriptor: string; compositeScore: number }>;
  }): InsertionDecision {
    const improved = input.child.compositeScore >= input.parentScore + this.options.improvementEpsilon;

    // Novelty: distance to the k-th nearest existing member (excluding self).
    const others = input.existing.filter((e) => e.id !== input.child.id);
    const k = Math.min(this.options.noveltyK, Math.max(1, others.length));
    const sims = others
      .map((e) => descriptorSimilarity(input.child.descriptor, e.descriptor))
      .sort((a, b) => b - a) // most similar first
      .slice(0, k);
    const noveltyDistance = sims.length === 0 ? 1 : 1 - sims[0]!;
    const novel = noveltyDistance >= this.options.noveltyThreshold;

    const mode = this.options.mode;
    const accept =
      mode === 'improvement' ? improved
      : mode === 'novelty' ? novel
      : mode === 'either' ? improved || novel
      : improved && novel;

    const reason = accept
      ? improved && novel
        ? 'improved over parent and novel'
        : improved
          ? `composite >= parent + ${this.options.improvementEpsilon}`
          : `novel: distance ${noveltyDistance.toFixed(3)} >= ${this.options.noveltyThreshold}`
      : mode === 'both'
        ? `needs BOTH improvement and novelty: improved=${improved} novel=${novel}`
        : `neither improvement (delta=${(input.child.compositeScore - input.parentScore).toFixed(4)}) nor novelty (distance=${noveltyDistance.toFixed(3)})`;

    return { accepted: accept, reason, improved, novel, noveltyDistance };
  }
}

/** Convenience: descriptor + candidate view of an archive record. */
export function asCandidate(record: VariantRecord, pulls: number, meanChildScore: number): SelectionCandidate {
  return { record, pulls, meanChildScore };
}

/** Descriptor of a record (re-exported for loop convenience). */
export const recordDescriptor = descriptorOf;
