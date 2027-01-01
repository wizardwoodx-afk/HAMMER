/**
 * Seeded stratified dataset splitter for training exports: splits
 * DPO pairs / SFT examples into train/validation partitions per task domain
 * with deterministic shuffling (Fisher–Yates under an injectable rng) and
 * near-duplicate guardrail by example id. arXiv:2305.18290 §A.2 practice.
 */
import type { DPOPair, SFTExample } from '../../types.js';

export interface SplitConfig {
  /** Fraction assigned to validation in [0, 0.5]. */
  readonly validationFraction: number;
  /** Deterministic seed → linear congruential rng. */
  readonly seed: number;
  /** Stratify by taskId so every task appears in both partitions when possible. */
  readonly stratifyByTask: boolean;
}

export const DEFAULT_SPLIT_CONFIG: SplitConfig = {
  validationFraction: 0.1,
  seed: 0,
  stratifyByTask: true,
};

export interface SplitResult<T> {
  readonly train: readonly T[];
  readonly validation: readonly T[];
}

/** Deterministic LCG rng (Park–Miller) from an integer seed. */
export function lcgRng(seed: number): () => number {
  let s = seed >>> 0;
  if (s === 0) s = 0x2f6e2b1;
  return () => {
    s = (s * 0x2c3b3f81) >>> 0;
    return s / 0x100000000;
  };
}

/** In-place-free Fisher–Yates shuffle returning a new array. */
export function seededShuffle<T>(items: readonly T[], rng: () => number): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = out[i];
    out[i] = out[j];
    out[j] = tmp;
  }
  return out;
}

/**
 * Splits items so each stratum (taskId when stratified, global otherwise)
 * contributes round(valFrac·n_stratum) items to validation (at least 1 when
 * n_stratum ≥ 2), remainder to train. Deterministic under the seed.
 */
export function stratifiedSplit<T>(
  items: readonly T[],
  config: SplitConfig,
  keyOf: (item: T) => string,
  idOf: (item: T) => string,
): SplitResult<T> {
  const frac = Math.min(0.5, Math.max(0, config.validationFraction));
  const rng = lcgRng(config.seed);
  // Dedupe by id (export safety: a duplicated pair biases both partitions).
  const seen = new Set<string>();
  const unique = items.filter((it) => {
    const id = idOf(it);
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });

  const strata = new Map<string, T[]>();
  for (const it of unique) {
    const key = config.stratifyByTask ? keyOf(it) : '__global__';
    const bucket = strata.get(key);
    if (bucket === undefined) strata.set(key, [it]);
    else bucket.push(it);
  }

  const train: T[] = [];
  const validation: T[] = [];
  for (const key of [...strata.keys()].sort()) {
    const shuffled = seededShuffle(strata.get(key) as T[], rng);
    const nVal = Math.min(Math.floor(shuffled.length / 2), Math.max(shuffled.length >= 2 ? 1 : 0, Math.round(shuffled.length * frac)));
    validation.push(...shuffled.slice(0, nVal));
    train.push(...shuffled.slice(nVal));
  }
  // Final deterministic ordering: by original insertion order for reproducibility.
  const orderOf = new Map(unique.map((it, i) => [idOf(it), i] as const));
  const byOrder = (a: T, b: T): number => (orderOf.get(idOf(a)) ?? 0) - (orderOf.get(idOf(b)) ?? 0);
  train.sort(byOrder);
  validation.sort(byOrder);
  return { train, validation };
}

export function splitDpoPairs(pairs: readonly DPOPair[], config?: Partial<SplitConfig>): SplitResult<DPOPair> {
  return stratifiedSplit(pairs, { ...DEFAULT_SPLIT_CONFIG, ...config }, (p) => p.taskId, (p) => p.pairId);
}

export function splitSftExamples(examples: readonly SFTExample[], config?: Partial<SplitConfig>): SplitResult<SFTExample> {
  return stratifiedSplit(examples, { ...DEFAULT_SPLIT_CONFIG, ...config }, (e) => e.taskId, (e) => e.exampleId);
}
