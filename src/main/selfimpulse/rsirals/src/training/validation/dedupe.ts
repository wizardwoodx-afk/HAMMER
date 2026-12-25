/**
 * Dedupe detector: word-shingle (n-gram) extraction + MinHash signatures for
 * near-duplicate detection *within a category* (cross-category overlap is
 * legitimate — different taxonomy classes legitimately share phrasing).
 * Exact content-hash duplicates collapse first, then MinHash/Jaccard
 * estimates against the kept-first survivors. Mirrors the L3 curation
 * MinHash approach (src/l3/curation/minhash.ts) but is local to the dataset
 * framework so the module stays importable standalone.
 */
import { hashSeed } from '../../core/utils/rng.js';
import type { DatasetRecord } from '../schema.js';

export interface DedupeOptions {
  /** Word shingle size (default 3). */
  readonly shingleSize?: number;
  /** MinHash permutation count (default 64). */
  readonly permutations?: number;
  /** Similarity threshold in [0,1] above which records are duplicates (default 0.85). */
  readonly threshold?: number;
}

export interface DuplicateFinding {
  readonly id: string;
  readonly duplicateOf: string;
  readonly similarity: number;
}

export interface DedupeResult {
  readonly kept: readonly DatasetRecord[];
  readonly duplicates: readonly DuplicateFinding[];
}

/** Normalize + split into word n-gram shingles (order-preserving set). */
export function wordShingles(text: string, size: number): readonly string[] {
  const words = text.toLowerCase().replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
  if (words.length < size) return words.length === 0 ? [] : [words.join(' ')];
  const out: string[] = [];
  for (let i = 0; i <= words.length - size; i++) out.push(words.slice(i, i + size).join(' '));
  return out;
}

/** MinHash signature of a shingle set (fnv1a per permutation). */
export function minhashSignature(shingles: readonly string[], permutations: number): readonly number[] {
  const sig: number[] = new Array<number>(permutations).fill(0xffffffff);
  for (let p = 0; p < permutations; p++) {
    let min = 0xffffffff;
    for (const s of shingles) {
      const h = hashSeed(`${p}:${s}`) >>> 0;
      if (h < min) min = h;
    }
    sig[p] = min;
  }
  return sig;
}

/** Jaccard estimate from two signatures (fraction of equal components). */
export function signatureSimilarity(a: readonly number[], b: readonly number[]): number {
  let eq = 0;
  for (let i = 0; i < a.length; i++) if (a[i] === b[i]) eq++;
  return a.length === 0 ? 0 : eq / a.length;
}

/** Exact Jaccard over shingle sets (test oracle). */
export function exactJaccard(a: readonly string[], b: readonly string[]): number {
  const sa = new Set(a);
  const sb = new Set(b);
  let inter = 0;
  for (const x of sa) if (sb.has(x)) inter++;
  const union = sa.size + sb.size - inter;
  return union === 0 ? 1 : inter / union;
}

/** The dedupe text of a record: user turns + final answer (identity surface). */
export function dedupeText(record: DatasetRecord): string {
  return [
    ...record.scenario.userTurns.map((t) => t.content),
    record.idealResponse.final,
  ].join('\n');
}

/**
 * Remove near-duplicates within each category (keep-first, generation
 * order). Exact content-hash matches collapse at similarity 1.
 */
export function dedupeWithinCategory(
  records: readonly DatasetRecord[],
  options: DedupeOptions = {},
): DedupeResult {
  const shingleSize = options.shingleSize ?? 3;
  const permutations = options.permutations ?? 64;
  const threshold = options.threshold ?? 0.85;

  const kept: DatasetRecord[] = [];
  const keptMeta = new Map<string, { category: string; shingles: ReadonlySet<string>; sig: readonly number[] }>();
  const duplicates: DuplicateFinding[] = [];

  for (const record of records) {
    const text = dedupeText(record);
    const shingles = new Set(wordShingles(text, shingleSize));
    const sig = minhashSignature([...shingles], permutations);

    let dupOf: string | undefined;
    let bestSim = 0;
    for (const [candidateId, meta] of keptMeta) {
      if (meta.category !== record.category) continue;
      // Identical shingle sets produce identical signatures (sim = 1).
      const sim = signatureSimilarity(sig, meta.sig);
      if (sim >= threshold && sim > bestSim) {
        bestSim = sim;
        dupOf = candidateId;
      }
    }
    if (dupOf !== undefined) {
      duplicates.push({ id: record.id, duplicateOf: dupOf, similarity: Math.round(bestSim * 1000) / 1000 });
      continue;
    }
    kept.push(record);
    keptMeta.set(record.id, { category: record.category, shingles, sig });
  }
  return { kept, duplicates };
}
