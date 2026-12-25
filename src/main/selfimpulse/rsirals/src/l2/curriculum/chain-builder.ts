/**
 * ChainBuilder — constructs SAGE sequential chained task pairs (q¹ → q²) from
 * the task pool (SAGE, arXiv:2512.17102 §sequential rollouts): q² is selected
 * so that the skill distilled from solving q¹ is plausibly required — same
 * domain, q² slightly harder, shared keyword overlap, no prior chain binding.
 */
import type { ChainedTaskPair, RolloutTask } from '../types.js';
import { CurriculumError } from '../errors.js';

export interface ChainBuildConfig {
  /** Max difficulty step between q¹ and q² (q² must be ≥ q¹ difficulty). */
  maxDifficultyStep: number;
  /** Min token-overlap (Jaccard) for "same skill family" tasks. */
  minOverlap: number;
  /** Chains built per invocation. */
  count: number;
  /** Require requiresSkillReuse=true only when overlap ≥ strict threshold. */
  strictReuseThreshold: number;
}

export const DEFAULT_CHAIN_CONFIG: ChainBuildConfig = {
  maxDifficultyStep: 0.4,
  minOverlap: 0.05,
  count: 4,
  strictReuseThreshold: 0.2,
};

export interface ChainCandidateScore {
  readonly first: RolloutTask;
  readonly second: RolloutTask;
  /** Composite pairing score (higher = more plausible skill transfer). */
  readonly score: number;
  readonly overlap: number;
  readonly requiresSkillReuse: boolean;
}

export class ChainBuilder {
  readonly config: ChainBuildConfig;
  private readonly usedPairs = new Set<string>();

  constructor(configInput?: Partial<ChainBuildConfig>) {
    this.config = { ...DEFAULT_CHAIN_CONFIG, ...configInput };
    if (this.config.minOverlap > this.config.strictReuseThreshold) {
      throw new CurriculumError('minOverlap must be ≤ strictReuseThreshold');
    }
  }

  /**
   * Scores every ordered pair (a, b) in the same domain where b is at most
   * maxDifficultyStep harder than a:
   *   score = overlap·2 + difficultyCloseness + reuseBonus
   * Deterministic ordering; pairs already used in previous builds are skipped
   * so successive epochs explore different chainings.
   */
  build(tasks: readonly RolloutTask[], rng: () => number = Math.random): readonly ChainedTaskPair[] {
    if (tasks.length < 2) {
      throw new CurriculumError('need at least 2 tasks to build chains');
    }
    const scored: ChainCandidateScore[] = [];
    for (const a of tasks) {
      for (const b of tasks) {
        if (a.id === b.id || a.domain !== b.domain) continue;
        if (b.difficulty < a.difficulty) continue;
        if (b.difficulty - a.difficulty > this.config.maxDifficultyStep) continue;
        const overlap = jaccard(tokenSet(a.prompt), tokenSet(b.prompt));
        if (overlap < this.config.minOverlap) continue;
        const reuse = overlap >= this.config.strictReuseThreshold;
        const difficultyCloseness = 1 - (b.difficulty - a.difficulty) / Math.max(1e-9, this.config.maxDifficultyStep);
        const score = overlap * 2 + difficultyCloseness + (reuse ? 0.5 : 0);
        scored.push({ first: a, second: b, score, overlap, requiresSkillReuse: reuse });
      }
    }
    scored.sort(
      (x, y) => y.score - x.score || x.first.id.localeCompare(y.first.id) || x.second.id.localeCompare(y.second.id),
    );

    const chains: ChainedTaskPair[] = [];
    const usedTasks = new Set<string>();
    for (const c of scored) {
      if (chains.length >= this.config.count) break;
      const key = `${c.first.id}->${c.second.id}`;
      if (this.usedPairs.has(key)) continue;
      // Greedy: don't reuse a task twice in one epoch's chain set (freshness),
      // but relax when the pool is too small to satisfy that.
      const mustRelax = chains.length + Math.ceil(tasks.length / 2) >= this.config.count;
      if (!mustRelax && (usedTasks.has(c.first.id) || usedTasks.has(c.second.id))) continue;
      this.usedPairs.add(key);
      usedTasks.add(c.first.id);
      usedTasks.add(c.second.id);
      // Tiny rng perturbation keeps ties non-degenerate across epochs while
      // remaining reproducible for a fixed seed.
      chains.push({
        chainId: `chain-${c.first.id}-${c.second.id}-${Math.floor(rng() * 1e6)}`,
        first: c.first,
        second: c.second,
        requiresSkillReuse: c.requiresSkillReuse,
      });
    }
    if (chains.length === 0) {
      throw new CurriculumError('no viable chain candidates — check domain diversity and overlap settings');
    }
    return chains;
  }

  /** Chains actually built so far (for analytics/checkpoint). */
  get usedChainKeys(): readonly string[] {
    return [...this.usedPairs];
  }

  reset(): void {
    this.usedPairs.clear();
  }
}

/** Whitespace/punctuation token set, lowercased, length ≥ 3. */
function tokenSet(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length >= 3),
  );
}

/** Jaccard similarity of two token sets. */
export function jaccard(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  if (a.size === 0 && b.size === 0) return 0;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter += 1;
  const union = a.size + b.size - inter;
  return union === 0 ? 0 : inter / union;
}
