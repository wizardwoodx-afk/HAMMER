/**
 * Parent-selection strategies (DGM arXiv:2505.22954 Fig. 3): the next
 * self-modification branches from an archive variant chosen by
 *  - greedy best (exploit the champion),
 *  - UCB (UCB1 bandit over variants: exploitation + exploration bonus),
 *  - novelty (pick the variant whose descriptor is least similar to recent
 *    proposals — anti-mode-collapse, ReHarness arXiv:2610.12668).
 * All strategies branch from ANY historical version, not only the champion.
 */
import { Rng } from '../../core/utils/rng.js';
import { ValidationError } from '../../core/errors/index.js';
import type { VariantRecord } from '../schemas.js';

/** Selection-time view of a variant (no mutable archive access). */
export interface SelectionCandidate {
  record: VariantRecord;
  /** Times this variant was selected as a parent before (UCB arm pulls). */
  pulls: number;
  /** Mean composite score of children produced from this variant. */
  meanChildScore: number;
}

export interface ParentSelection {
  readonly name: 'greedy' | 'ucb' | 'novelty' | 'ensemble';
  select(input: {
    candidates: SelectionCandidate[];
    /** Descriptor strings of recently selected parents (novelty mode). */
    recentDescriptors?: string[];
    rng?: Rng;
  }): SelectionCandidate;
}

/** Descriptor for novelty: concatenated metadata string fields + name. */
export function descriptorOf(record: VariantRecord): string {
  const meta = Object.entries(record.metadata)
    .filter(([k]) => k !== 'lineageNote')
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}=${v}`)
    .join('|');
  return `${record.name}#${meta}`;
}

/** Jaccard similarity over word-shingled descriptors (embedding-free). */
export function descriptorSimilarity(a: string, b: string): number {
  const setA = new Set(a.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 0));
  const setB = new Set(b.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 0));
  if (setA.size === 0 && setB.size === 0) return 1;
  let intersection = 0;
  for (const w of setA) if (setB.has(w)) intersection++;
  const union = setA.size + setB.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

/** Greedy-best: highest composite score; ties broken by lowest pulls. */
export class GreedyBestSelector implements ParentSelection {
  readonly name = 'greedy' as const;
  select(input: { candidates: SelectionCandidate[] }): SelectionCandidate {
    if (input.candidates.length === 0) throw new ValidationError('no selection candidates');
    return [...input.candidates].sort(
      (a, b) => b.record.compositeScore - a.record.compositeScore || a.pulls - b.pulls,
    )[0]!;
  }
}

/**
 * UCB1 (Auer et al. 2002): score = meanChildScore + c*sqrt(ln N / pulls),
 * with N = total pulls. Untried variants score +Infinity (try first).
 */
export class UCBSelector implements ParentSelection {
  readonly name = 'ucb' as const;
  constructor(private readonly explorationC = 1.414) {}

  select(input: { candidates: SelectionCandidate[] }): SelectionCandidate {
    if (input.candidates.length === 0) throw new ValidationError('no selection candidates');
    const totalPulls = input.candidates.reduce((a, c) => a + c.pulls, 0);
    let best = input.candidates[0]!;
    let bestScore = -Infinity;
    for (const c of input.candidates) {
      const score =
        c.pulls === 0
          ? Infinity
          : c.meanChildScore + this.explorationC * Math.sqrt(Math.log(Math.max(1, totalPulls)) / c.pulls);
      if (score > bestScore) {
        bestScore = score;
        best = c;
      }
    }
    return best;
  }
}

/**
 * Novelty-based: maximize the minimum distance to recent descriptors
 * (least-similar parent). Falls back to greedy among ties using score.
 */
export class NoveltySelector implements ParentSelection {
  readonly name = 'novelty' as const;
  select(input: { candidates: SelectionCandidate[]; recentDescriptors?: string[] }): SelectionCandidate {
    if (input.candidates.length === 0) throw new ValidationError('no selection candidates');
    const recent = input.recentDescriptors ?? [];
    let best = input.candidates[0]!;
    let bestScore = -Infinity;
    for (const c of input.candidates) {
      const d = descriptorOf(c.record);
      const minSim = recent.length === 0 ? 0 : Math.min(...recent.map((r) => descriptorSimilarity(d, r)));
      const novelty = 1 - minSim;
      const score = novelty * 0.7 + c.record.compositeScore * 0.3;
      if (score > bestScore) {
        bestScore = score;
        best = c;
      }
    }
    return best;
  }
}

/** Strategy lookup by config name. */
export function makeSelector(name: 'greedy' | 'ucb' | 'novelty', ucbExploration = 1.414): ParentSelection {
  switch (name) {
    case 'greedy':
      return new GreedyBestSelector();
    case 'ucb':
      return new UCBSelector(ucbExploration);
    case 'novelty':
      return new NoveltySelector();
  }
}
