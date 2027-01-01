// Association edge weight functions and pairwise edge drafting.
//
// Edges are entirely signal-driven: a pair shares nothing produces no edge.
// Entity keys come from the shared extraction routine, co-occurrence uses
// token-set Jaccard, and temporal edges use exponential decay within a
// bounded window.

import { tokenizeForEmbedding } from './embed';
import { extractEntityKeySet } from './salience';
import {
  clamp01,
  roundTo,
  type CognitionConfig,
  type MemoryNode,
  type Millis,
} from './types';

export interface AssociationEdgeDraft {
  readonly fromId: string;
  readonly toId: string;
  readonly kind: 'co_occurrence' | 'temporal' | 'entity';
  readonly weight: number;
  readonly createdAt: Millis;
}

export function jaccardSimilarity(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  let intersection = 0;
  for (const token of small) if (large.has(token)) intersection += 1;
  const union = a.size + b.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

/** Zero outside the window; exponential decay with a quarter-window half-life. */
export function temporalWeight(gapMs: number, windowMs: number, halfLifeMs: number): number {
  if (gapMs < 0 || gapMs > windowMs) return 0;
  if (halfLifeMs <= 0) return gapMs === 0 ? 1 : 0;
  return Math.exp(-gapMs / halfLifeMs);
}

/** Compress a threshold-crossing Jaccard into a usable weight range. */
export function cooccurrenceWeight(jaccard: number, minSimilarity: number): number {
  const span = Math.max(0.001, 1 - minSimilarity);
  return clamp01((jaccard - minSimilarity) / span);
}

/** Saturating weight in the number of shared entities. */
export function entityWeight(sharedEntities: number, maxShared = 4): number {
  if (sharedEntities <= 0) return 0;
  return clamp01(1 - Math.exp(-sharedEntities / Math.max(1, maxShared)));
}

export function temporalHalfLife(windowMs: number): number {
  return Math.max(1, windowMs / 4);
}

export interface AssociationOptions {
  readonly temporalWindowMs: number;
  readonly temporalHalfLifeMs: number;
  readonly cooccurMinSimilarity: number;
  readonly entityMinShared: number;
  readonly maxPerNode: number;
}

export function associationOptionsFrom(config: CognitionConfig): AssociationOptions {
  return {
    temporalWindowMs: config.associationTemporalWindowMs,
    temporalHalfLifeMs: temporalHalfLife(config.associationTemporalWindowMs),
    cooccurMinSimilarity: config.associationCooccurMinSimilarity,
    entityMinShared: config.associationEntityMinShared,
    maxPerNode: config.associationMaxPerNode,
  };
}

/** Compute all association edges between two nodes. */
export function edgesForPair(
  a: MemoryNode,
  b: MemoryNode,
  options: AssociationOptions,
): readonly AssociationEdgeDraft[] {
  if (a.id === b.id) return Object.freeze([]);
  const drafts: AssociationEdgeDraft[] = [];
  const createdAt = Math.min(a.createdAt, b.createdAt);

  const entitiesA = extractEntityKeySet(a.text);
  const entitiesB = extractEntityKeySet(b.text);
  let shared = 0;
  for (const entity of entitiesA) if (entitiesB.has(entity)) shared += 1;
  if (shared >= options.entityMinShared) {
    drafts.push({
      fromId: a.id,
      toId: b.id,
      kind: 'entity',
      weight: roundTo(entityWeight(shared), 4),
      createdAt,
    });
  }

  const tokensA = new Set(tokenizeForEmbedding(a.text));
  const tokensB = new Set(tokenizeForEmbedding(b.text));
  const jaccard = jaccardSimilarity(tokensA, tokensB);
  if (jaccard >= options.cooccurMinSimilarity) {
    drafts.push({
      fromId: a.id,
      toId: b.id,
      kind: 'co_occurrence',
      weight: roundTo(cooccurrenceWeight(jaccard, options.cooccurMinSimilarity), 4),
      createdAt,
    });
  }

  const gap = Math.abs(a.createdAt - b.createdAt);
  const temporal = temporalWeight(gap, options.temporalWindowMs, options.temporalHalfLifeMs);
  if (temporal > 0) {
    drafts.push({
      fromId: a.id,
      toId: b.id,
      kind: 'temporal',
      weight: roundTo(temporal, 4),
      createdAt,
    });
  }
  return Object.freeze(drafts);
}
