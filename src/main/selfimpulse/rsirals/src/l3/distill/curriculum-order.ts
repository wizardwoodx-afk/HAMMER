// Curriculum ordering for SFT exports (EDGE experience distillation):
// sequence training examples easy→hard so the student's loss landscape is
// smooth; supports interleaving and difficulty scoring from metadata.

import type { SftExample } from '../types.js';

export type CurriculumMode = 'easy-to-hard' | 'hard-to-easy' | 'interleaved';

export interface DifficultyScored {
  readonly index: number;
  readonly difficulty: number; // 0..1, higher = harder
}

/**
 * Heuristic difficulty of an SFT example: blends completion length, step
 * count metadata, and lexical rarity (numbers/structure). 0..1.
 */
export function scoreDifficulty(example: SftExample): number {
  const completionLen = example.completion.length;
  const steps = typeof example.metadata.steps === 'number' ? example.metadata.steps : 3;
  const tokens = typeof example.metadata.tokens === 'number' ? example.metadata.tokens : completionLen / 4;

  const lengthComponent = Math.min(1, completionLen / 4000);
  const stepComponent = Math.min(1, steps / 16);
  const tokenComponent = Math.min(1, tokens / 6000);
  // weight: steps dominate (they proxy task complexity), then tokens, then length
  return 0.5 * stepComponent + 0.3 * tokenComponent + 0.2 * lengthComponent;
}

/** Score all examples, preserving their input order in `index`. */
export function scoreDataset(examples: readonly SftExample[]): readonly DifficultyScored[] {
  return examples.map((e, index) => ({ index, difficulty: scoreDifficulty(e) }));
}

/**
 * Order the dataset by curriculum mode. Interleaved spreads difficulty:
 * alternates between the easiest and hardest remaining examples to keep
 * gradient variance stable across the epoch.
 */
export function orderCurriculum(
  examples: readonly SftExample[],
  mode: CurriculumMode = 'easy-to-hard',
): readonly SftExample[] {
  const scored = scoreDataset(examples);
  const ordered = [...scored].sort((a, b) =>
    mode === 'hard-to-easy' ? b.difficulty - a.difficulty : a.difficulty - b.difficulty,
  );

  if (mode !== 'interleaved') {
    return ordered.map((s) => examples[s.index]!);
  }

  const ascending = [...scored].sort((a, b) => a.difficulty - b.difficulty);
  const out: DifficultyScored[] = [];
  let lo = 0;
  let hi = ascending.length - 1;
  let takeEasy = true;
  while (lo <= hi) {
    out.push(takeEasy ? ascending[lo++]! : ascending[hi--]!);
    takeEasy = !takeEasy;
  }
  return out.map((s) => examples[s.index]!);
}

/** Chunked curriculum: buckets of similar difficulty, easy buckets first. */
export function bucketedCurriculum(
  examples: readonly SftExample[],
  buckets = 3,
): readonly (readonly SftExample[])[] {
  const scored = [...scoreDataset(examples)].sort((a, b) => a.difficulty - b.difficulty);
  const size = Math.max(1, Math.ceil(scored.length / buckets));
  const out: SftExample[][] = [];
  for (let i = 0; i < scored.length; i += size) {
    out.push(scored.slice(i, i + size).map((s) => examples[s.index]!));
  }
  return out;
}

/** Staleness-aware ordering: keep a fraction of examples at random positions
 * (seeded) to avoid over-fitting the curriculum pattern itself. */
export function shuffledCurriculum(
  examples: readonly SftExample[],
  mode: CurriculumMode,
  shuffleFraction: number,
  seed: number,
): readonly SftExample[] {
  const ordered = [...orderCurriculum(examples, mode)];
  const n = ordered.length;
  const swaps = Math.floor(n * shuffleFraction);
  let a = seed >>> 0;
  const rand = () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  for (let i = 0; i < swaps; i++) {
    const x = Math.floor(rand() * n);
    const y = Math.floor(rand() * n);
    [ordered[x], ordered[y]] = [ordered[y]!, ordered[x]!];
  }
  return ordered;
}
