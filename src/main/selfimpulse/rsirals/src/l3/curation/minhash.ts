// MinHash dedupe over trajectory content (curation): 128-permutation band
// signature, Jaccard estimates, near-duplicate clustering.

import { fnv1a } from '../base.js';
import { wordShingles } from '../util.js';

export interface MinHashOptions {
  readonly numPermutations?: number; // default 128
  readonly shingleSize?: number; // default 3
}

export interface DedupeCandidate {
  readonly id: string;
  readonly text: string;
}

export interface DedupeResult {
  readonly kept: readonly DedupeCandidate[];
  readonly duplicates: ReadonlyArray<{ readonly duplicateOf: string; readonly id: string; readonly similarity: number }>;
}

function signature(text: string, opts: Required<MinHashOptions>): number[] {
  const shingles = wordShingles(text, opts.shingleSize);
  const sig: number[] = [];
  for (let p = 0; p < opts.numPermutations; p++) {
    let min = 0xffffffff;
    for (const s of shingles) {
      const h = fnv1a(`${p}:${s}`);
      if (h < min) min = h;
    }
    sig.push(min === 0xffffffff ? 0 : min);
  }
  return sig;
}

function similarityFromSignatures(a: readonly number[], b: readonly number[]): number {
  let eq = 0;
  for (let i = 0; i < a.length; i++) if (a[i] === b[i]) eq++;
  return eq / a.length;
}

/** Near-duplicate removal via MinHash signatures; first occurrence wins. */
export function dedupeByMinHash(candidates: readonly DedupeCandidate[], threshold: number, options: MinHashOptions = {}): DedupeResult {
  const opts: Required<MinHashOptions> = {
    numPermutations: options.numPermutations ?? 128,
    shingleSize: options.shingleSize ?? 3,
  };
  const sigs = candidates.map((c) => signature(c.text, opts));
  const kept: DedupeCandidate[] = [];
  const keptSigs: number[][] = [];
  const duplicates: Array<{ duplicateOf: string; id: string; similarity: number }> = [];

  for (let i = 0; i < candidates.length; i++) {
    let dupOf: string | undefined;
    let bestSim = 0;
    for (let j = 0; j < kept.length; j++) {
      const sim = similarityFromSignatures(sigs[i], keptSigs[j]);
      if (sim >= threshold && sim > bestSim) {
        bestSim = sim;
        dupOf = kept[j].id;
      }
    }
    if (dupOf) duplicates.push({ duplicateOf: dupOf, id: candidates[i].id, similarity: bestSim });
    else {
      kept.push(candidates[i]);
      keptSigs.push(sigs[i]);
    }
  }
  return { kept, duplicates };
}

/** Exact Jaccard similarity (test oracle for the MinHash estimate). */
export function exactJaccard(a: string, b: string, shingleSize = 3): number {
  const sa = new Set(wordShingles(a, shingleSize));
  const sb = new Set(wordShingles(b, shingleSize));
  let inter = 0;
  for (const x of sa) if (sb.has(x)) inter++;
  const union = sa.size + sb.size - inter;
  return union === 0 ? 1 : inter / union;
}

/** Deduplicate trajectories by rendering them to text then MinHash-filtering. */
export function dedupeTrajectories<T extends { id: string }>(
  trajectories: readonly T[],
  toText: (t: T) => string,
  threshold: number,
  options: MinHashOptions = {},
): { kept: readonly T[]; duplicates: ReadonlyArray<{ duplicateOf: string; id: string; similarity: number }> } {
  const result = dedupeByMinHash(
    trajectories.map((t) => ({ id: t.id, text: toText(t) })),
    threshold,
    options,
  );
  const keptIds = new Set(result.kept.map((k) => k.id));
  return {
    kept: trajectories.filter((t) => keptIds.has(t.id)),
    duplicates: result.duplicates,
  };
}

/** Cluster candidates into near-duplicate groups (union of pairwise matches). */
export function clusterNearDuplicates(
  candidates: readonly DedupeCandidate[],
  threshold: number,
  options: MinHashOptions = {},
): readonly (readonly string[])[] {
  const sigs = candidates.map((c) => signature(c.text, {
    numPermutations: options.numPermutations ?? 128,
    shingleSize: options.shingleSize ?? 3,
  }));
  const parent = candidates.map((_, i) => i);
  const find = (x: number): number => (parent[x] === x ? x : (parent[x] = find(parent[x])));
  for (let i = 0; i < candidates.length; i++) {
    for (let j = i + 1; j < candidates.length; j++) {
      if (similarityFromSignatures(sigs[i], sigs[j]) >= threshold) {
        parent[find(i)] = find(j);
      }
    }
  }
  const clusters = new Map<number, string[]>();
  candidates.forEach((c, i) => {
    const root = find(i);
    clusters.set(root, [...(clusters.get(root) ?? []), c.id]);
  });
  return [...clusters.values()];
}
