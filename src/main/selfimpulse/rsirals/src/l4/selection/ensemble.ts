/**
 * EnsembleSelector — a portfolio over parent-selection strategies (DGM
 * arXiv:2505.22954 uses exploration-aware selection; portfolio rotation
 * avoids committing to one selection bias across a whole campaign, ReHarness
 * arXiv:2610.12668 anti-mode-collapse). Strategies rotate per call
 * (round-robin) or are picked by weighted vote; per-strategy outcome stats
 * are tracked so dashboards can see which strategy produced acceptances.
 */
import { ValidationError } from '../../core/errors/index.js';
import { makeSelector, type ParentSelection, type SelectionCandidate } from './parent-selection.js';

export type EnsembleMode = 'round-robin' | 'weighted';

export interface EnsembleOptions {
  /** Strategy names in rotation order (default: greedy, ucb, novelty). */
  strategies?: Array<'greedy' | 'ucb' | 'novelty'>;
  mode?: EnsembleMode;
  /** Weights per strategy for 'weighted' mode (default: equal). */
  weights?: Partial<Record<'greedy' | 'ucb' | 'novelty', number>>;
  ucbExploration?: number;
}

export interface EnsembleStats {
  strategy: 'greedy' | 'ucb' | 'novelty';
  selections: number;
  /** Number of children from this strategy's selections that were accepted. */
  acceptances: number;
  /** Mean composite score of children selected by this strategy. */
  meanChildScore: number;
}

export class EnsembleSelector implements ParentSelection {
  readonly name = 'ensemble' as const;
  private readonly delegates: ParentSelection[];
  private readonly names: Array<'greedy' | 'ucb' | 'novelty'>;
  private readonly mode: EnsembleMode;
  private readonly weights: Record<string, number>;
  private cursor = 0;
  private readonly stats = new Map<string, { selections: number; childScores: number[]; acceptances: number }>();

  constructor(options: EnsembleOptions = {}) {
    this.names = options.strategies ?? ['greedy', 'ucb', 'novelty'];
    if (this.names.length === 0) throw new ValidationError('ensemble requires at least one strategy');
    if (new Set(this.names).size !== this.names.length) throw new ValidationError('ensemble strategies must be unique');
    this.mode = options.mode ?? 'round-robin';
    this.weights = {};
    for (const n of this.names) {
      this.weights[n] = options.weights?.[n] ?? 1;
      this.stats.set(n, { selections: 0, childScores: [], acceptances: 0 });
    }
    this.delegates = this.names.map((n) => makeSelector(n, options.ucbExploration ?? 1.414));
  }

  /** Pick the next delegate: round-robin cursor or argmax weight draw. */
  private nextStrategy(): number {
    if (this.mode === 'round-robin') {
      const idx = this.cursor % this.delegates.length;
      this.cursor++;
      return idx;
    }
    let bestIdx = 0;
    let best = -Infinity;
    this.names.forEach((n, i) => {
      const score = this.weights[n]! + (this.stats.get(n)!.acceptances / Math.max(1, this.stats.get(n)!.selections));
      if (score > best) {
        best = score;
        bestIdx = i;
      }
    });
    return bestIdx;
  }

  select(input: { candidates: SelectionCandidate[]; recentDescriptors?: string[] }): SelectionCandidate {
    if (input.candidates.length === 0) throw new ValidationError('no selection candidates');
    const idx = this.nextStrategy();
    const chosen = this.delegates[idx]!.select(input);
    const name = this.names[idx]!;
    const s = this.stats.get(name)!;
    s.selections++;
    s.childScores.push(chosen.record.compositeScore);
    return chosen;
  }

  /** Record the outcome of a child produced by the last selection. */
  recordAcceptance(strategy: 'greedy' | 'ucb' | 'novelty', childScore: number): void {
    const s = this.stats.get(strategy);
    if (s) {
      s.acceptances++;
      s.childScores.push(childScore);
    }
  }

  /** Per-strategy statistics (monitoring + campaign reports). */
  statsView(): EnsembleStats[] {
    return this.names.map((n) => {
      const s = this.stats.get(n)!;
      return {
        strategy: n,
        selections: s.selections,
        acceptances: s.acceptances,
        meanChildScore: s.childScores.length === 0
          ? 0
          : s.childScores.reduce((a, b) => a + b, 0) / s.childScores.length,
      };
    });
  }
}

/** Build a selector from a config name; 'ensemble' maps to the portfolio. */
export function makeSelectorOrEnsemble(
  name: 'greedy' | 'ucb' | 'novelty' | 'ensemble',
  options?: EnsembleOptions,
): ParentSelection {
  if (name === 'ensemble') return new EnsembleSelector(options);
  return makeSelector(name, options?.ucbExploration);
}
