// TrajectoryCurator: end-to-end curation pipeline — filter winners, dedupe
// (minhash), contrastive pairing (SKILL-KD), difficulty stratification,
// token-budget-aware selection. Emits 'l3/curation.done'.

import type { Task, Trajectory } from '../base.js';
import type { EventBus } from '../eventbus.js';
import type { Verifier } from '../ports.js';
import type { CurationFilterResult, CurationResult, ContrastivePair, DifficultyBucket } from '../types.js';
import { applyFilters, withHeuristicQuality, DEFAULT_FILTER_CRITERIA } from './filters.js';
import type { FilterCriteria } from './filters.js';
import { dedupeTrajectories } from './minhash.js';
import { wordShingles } from '../util.js';
import { buildContrastivePairs, selectPairsWithinBudget } from './contrastive.js';
import { stratifyByDifficulty, balancedSelect, selectWithinTokenBudget } from './stratify.js';
import { estimateTokens } from '../base.js';

export interface CurationConfig {
  readonly criteria?: FilterCriteria;
  readonly dedupeThreshold?: number; // default 0.9 (near-duplicates only)
  readonly pairMinMargin?: number;
  readonly maxPairsPerTask?: number;
  readonly tokenBudget?: number; // budget for selected winners
  readonly pairTokenBudget?: number; // budget for contrastive pairs
  readonly dedupeShingleSize?: number;
}

export class TrajectoryCurator {
  private readonly config: Required<Omit<CurationConfig, 'criteria'>> & { criteria: FilterCriteria };

  constructor(
    private readonly bus: EventBus,
    config: CurationConfig = {},
  ) {
    this.config = {
      criteria: { ...DEFAULT_FILTER_CRITERIA, ...(config.criteria ?? {}) },
      dedupeThreshold: config.dedupeThreshold ?? 0.9,
      pairMinMargin: config.pairMinMargin ?? 0.2,
      maxPairsPerTask: config.maxPairsPerTask ?? 2,
      tokenBudget: config.tokenBudget ?? 200_000,
      pairTokenBudget: config.pairTokenBudget ?? 100_000,
      dedupeShingleSize: config.dedupeShingleSize ?? 3,
    };
  }

  /** Render a trajectory to comparable text (shingles over action+thought stream). */
  static trajectoryToText(t: Trajectory): string {
    return t.steps.map((s) => `${s.action} ${s.thought ?? ''} ${s.observation ?? ''}`).join(' ');
  }

  async curate(
    trajectories: readonly Trajectory[],
    tasks: readonly Task[],
    verifier?: Verifier,
  ): Promise<CurationResult> {
    const taskMap = new Map(tasks.map((t) => [t.id, t]));

    // 1) quality backfill + filters + live verifier
    const candidates = withHeuristicQuality(trajectories);
    const filtered = await applyFilters(candidates, taskMap, this.config.criteria, verifier);
    const passed = filtered.filter((f) => f.passed).map((f) => f.trajectory);
    const rejected = filtered.filter((f) => !f.passed);

    // 2) dedupe near-duplicate winners
    const { kept } = dedupeTrajectories(
      passed,
      (t) => TrajectoryCurator.trajectoryToText(t),
      this.config.dedupeThreshold,
      { shingleSize: this.config.dedupeShingleSize },
    );

    // 3) contrastive pairs: winners vs rejected-for-quality losers on same task
    const losers = filtered
      .filter((f) => !f.passed && f.reasons.some((r) => r.startsWith('quality:') || r.startsWith('score:') || r === 'outcome:not-success'))
      .map((f) => f.trajectory);
    const allPairs = buildContrastivePairs(kept, losers, {
      minMargin: this.config.pairMinMargin,
      maxPairsPerTask: this.config.maxPairsPerTask,
    });
    const pairs = selectPairsWithinBudget(allPairs, this.config.pairTokenBudget, (p) =>
      estimateTokens(TrajectoryCurator.trajectoryToText(p.positive)) +
      estimateTokens(TrajectoryCurator.trajectoryToText(p.negative)));

    // 4) stratify + token-budget selection
    const buckets = stratifyByDifficulty(kept, taskMap);
    const selected = selectWithinTokenBudget(balancedSelect(buckets), this.config.tokenBudget);

    this.bus.emit('l3/curation.done', {
      kept: selected.selected.length,
      dropped: trajectories.length - selected.selected.length,
      pairs: pairs.length,
    });

    return {
      winners: selected.selected,
      rejected,
      pairs,
      buckets,
      stats: {
        input: trajectories.length,
        passedFilters: passed.length,
        deduped: kept.length,
        stratified: kept.length,
        selected: selected.selected.length,
        pairs: pairs.length,
      },
    };
  }

  /** Expose shingle helper for tests of dedupe behavior. */
  shingles(text: string): string[] {
    return wordShingles(text, this.config.dedupeShingleSize);
  }
}

export type { CurationFilterResult, ContrastivePair, DifficultyBucket };
