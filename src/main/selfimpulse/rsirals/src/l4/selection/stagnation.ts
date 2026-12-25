/**
 * Stagnation detection + escape strategies (DGM arXiv:2505.22954 "escaping
 * local optima by branching from older versions"; ReHarness arXiv:2610.12668
 * re-harnessing on plateau). The detector watches the accepted-variant
 * window; escapes diversify the search instead of letting the loop spin.
 */
import { EvolutionLoopError } from '../errors.js';

export interface StagnationWindowEntry {
  iteration: number;
  accepted: boolean;
  compositeScore: number;
  variantId: string;
}

export interface StagnationState {
  stagnant: boolean;
  iterationsSinceAcceptance: number;
  windowSize: number;
  bestInWindow: number;
}

export class StagnationDetector {
  private readonly history: StagnationWindowEntry[] = [];

  constructor(private readonly windowSize: number) {
    if (windowSize < 2) throw new EvolutionLoopError('stagnation window must be >= 2');
  }

  /** Record one iteration's outcome. */
  record(entry: StagnationWindowEntry): void {
    this.history.push(entry);
    if (this.history.length > this.windowSize * 4) {
      this.history.splice(0, this.history.length - this.windowSize * 4);
    }
  }

  /** Evaluate stagnation over the last `windowSize` iterations. */
  assess(): StagnationState {
    const window = this.history.slice(-this.windowSize);
    const lastAccept = [...this.history].reverse().find((e) => e.accepted);
    const iterationsSinceAcceptance = lastAccept
      ? this.history[this.history.length - 1]!.iteration - lastAccept.iteration
      : this.history.length;
    return {
      stagnant: window.length >= this.windowSize && window.every((e) => !e.accepted),
      iterationsSinceAcceptance,
      windowSize: window.length,
      bestInWindow: window.length > 0 ? Math.max(...window.map((e) => e.compositeScore)) : 0,
    };
  }

  /** Full outcome history (for diagnostics + checkpoints). */
  get window(): readonly StagnationWindowEntry[] {
    return this.history;
  }

  reset(): void {
    this.history.length = 0;
  }
}

export type EscapeStrategyName = 'branch-from-ancestor' | 'novelty-mode' | 'raise-exploration';

export interface EscapePlan {
  strategy: EscapeStrategyName;
  /** Variant id to branch from (branch-from-ancestor). */
  branchFromId?: string;
  /** Extra temperature for the next proposal (raise-exploration). */
  extraTemperature?: number;
  /** Force novelty selection for the next iteration. */
  forceNovelty?: boolean;
  reason: string;
}

export interface EscapeOptions {
  escapeAncestorDepth: number;
  /** Raise proposal temperature by this much on raise-exploration. */
  temperatureBoost?: number;
}

/**
 * Choose an escape. Preference order:
 *  1. branch-from-ancestor when a healthy ancestor at least
 *     `escapeAncestorDepth` generations back exists (DGM's core move),
 *  2. otherwise branch from the oldest healthy ancestor when the lineage is
 *     deep enough to have real alternatives (>= 2 healthy older versions),
 *  3. novelty-mode selection on shallow lineages,
 *  4. raise-exploration as the last resort.
 */
export function planEscape(input: {
  ancestry: Array<{ id: string; generation: number; compositeScore: number; status: string }>;
  currentBestScore: number;
  options: EscapeOptions;
}): EscapePlan {
  if (input.ancestry.length === 0) {
    throw new EvolutionLoopError('cannot plan escape with empty ancestry');
  }
  const lastGen = input.ancestry[input.ancestry.length - 1]!.generation;
  const healthy = input.ancestry.filter((a) => a.status !== 'rejected');
  // 1. depth-qualified ancestors: at least `depth` generations back.
  const depthQualified = healthy.filter((a) => a.generation <= lastGen - input.options.escapeAncestorDepth);
  if (depthQualified.length > 0) {
    const best = depthQualified.reduce((b, c) => (c.compositeScore > b.compositeScore ? c : b));
    return {
      strategy: 'branch-from-ancestor',
      branchFromId: best.id,
      reason: `stagnation escape: branching from ancestor ${best.id} (gen ${best.generation}, score ${best.compositeScore.toFixed(3)})`,
    };
  }
  // 2. oldest healthy ancestors other than the current tip.
  const healthyOlder = healthy.filter((a) => a.generation < lastGen);
  if (healthyOlder.length >= 2) {
    const oldest = healthyOlder.reduce((b, c) => (c.generation < b.generation ? c : b));
    return {
      strategy: 'branch-from-ancestor',
      branchFromId: oldest.id,
      reason: `stagnation escape: no depth-qualified ancestor; branching from oldest healthy ${oldest.id} (gen ${oldest.generation})`,
    };
  }
  // 3. shallow lineage: diversify via novelty-based selection.
  if (input.ancestry.length >= 2) {
    return {
      strategy: 'novelty-mode',
      forceNovelty: true,
      reason: 'stagnation escape: no qualifying ancestor; forcing novelty-based parent selection',
    };
  }
  // 4. last resort: raise proposal exploration.
  return {
    strategy: 'raise-exploration',
    extraTemperature: input.options.temperatureBoost ?? 0.3,
    reason: 'stagnation escape: raising proposal exploration temperature',
  };
}
