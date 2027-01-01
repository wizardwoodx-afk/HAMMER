/**
 * Seeded minibatch construction for PPO/DPO update steps: grouped minibatching
 * that keeps GRPO candidates of one prompt together (advantages are only
 * meaningful within a group), with deterministic seeded shuffling, drop-last
 * semantics, and optional domain stratification so no domain monopolizes a
 * step. Complements dataset-splitter.js (which handles train/val partitioning).
 */
import { TrainingLoopError } from '../errors.js';

export interface MinibatchConfig {
  /** Groups per minibatch (group = all G candidates of one prompt). */
  readonly groupsPerBatch: number;
  /** Drop the final partial batch (stabilizes step statistics). */
  readonly dropLast: boolean;
  /** Stratify by domain: interleave domains round-robin before batching. */
  readonly stratifyByDomain: boolean;
  /** Seed for the deterministic shuffle. */
  readonly seed: number;
}

export const DEFAULT_MINIBATCH_CONFIG: MinibatchConfig = {
  groupsPerBatch: 4,
  dropLast: true,
  stratifyByDomain: true,
  seed: 0,
};

/** A trainable group: one prompt's candidates + shared metadata. */
export interface TrainableGroup<T> {
  readonly taskId: string;
  readonly domain: string;
  readonly items: readonly T[];
}

/** Deterministic LCG shuffle (mirrors dataset-splitter's lcgRng contract). */
export function lcgShuffle<T>(items: readonly T[], seed: number): T[] {
  let state = seed >>> 0 || 1;
  const next = (): number => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return state / 0x1_0000_0000;
  };
  const out = [...items];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(next() * (i + 1));
    const tmp = out[i]; out[i] = out[j]; out[j] = tmp;
  }
  return out;
}

/** Round-robin interleave groups across domains (minority-domain friendly). */
export function stratifyByDomain<T>(groups: readonly TrainableGroup<T>[]): TrainableGroup<T>[] {
  const byDomain = new Map<string, TrainableGroup<T>[]>();
  for (const g of groups) {
    const bucket = byDomain.get(g.domain);
    if (bucket === undefined) byDomain.set(g.domain, [g]);
    else bucket.push(g);
  }
  const queues = [...byDomain.values()];
  const out: TrainableGroup<T>[] = [];
  let progressed = true;
  for (let idx = 0; progressed; idx += 1) {
    progressed = false;
    for (const queue of queues) {
      if (idx < queue.length) {
        out.push(queue[idx]);
        progressed = true;
      }
    }
  }
  return out;
}

export interface Minibatch<T> {
  readonly batchIndex: number;
  readonly groups: readonly TrainableGroup<T>[];
  readonly itemCount: number;
  readonly domainCounts: ReadonlyMap<string, number>;
}

export interface EpochPlan<T> {
  readonly batches: readonly Minibatch<T>[];
  /** Groups excluded by drop-last. */
  readonly droppedGroups: number;
  readonly totalGroups: number;
  readonly totalItems: number;
}

/**
 * Plans one epoch's minibatches over groups. Order: seeded shuffle → optional
 * domain stratification (applied after shuffle; stratification preserves
 * determinism since the shuffle is seeded) → chunking by groupsPerBatch.
 */
export function planEpoch<T>(
  groups: readonly TrainableGroup<T>[],
  config: Partial<MinibatchConfig> = {},
): EpochPlan<T> {
  const cfg = { ...DEFAULT_MINIBATCH_CONFIG, ...config };
  if (cfg.groupsPerBatch < 1) throw new TrainingLoopError('groupsPerBatch must be ≥ 1');
  const shuffled = lcgShuffle(groups, cfg.seed);
  const ordered = cfg.stratifyByDomain ? stratifyByDomain(shuffled) : shuffled;

  const batches: Minibatch<T>[] = [];
  const perBatch = cfg.groupsPerBatch;
  const fullBatches = Math.floor(ordered.length / perBatch);
  const usable = cfg.dropLast ? fullBatches * perBatch : ordered.length;
  for (let start = 0; start < usable; start += perBatch) {
    const slice = ordered.slice(start, start + perBatch);
    const domainCounts = new Map<string, number>();
    for (const g of slice) domainCounts.set(g.domain, (domainCounts.get(g.domain) ?? 0) + 1);
    batches.push({
      batchIndex: batches.length,
      groups: slice,
      itemCount: slice.reduce((a, g) => a + g.items.length, 0),
      domainCounts,
    });
  }
  return {
    batches,
    droppedGroups: ordered.length - usable,
    totalGroups: ordered.length,
    totalItems: ordered.reduce((a, g) => a + g.items.length, 0),
  };
}

/**
 * Multi-epoch iterator: each epoch reshuffles with a seed derived from the
 * base seed + epoch, yielding fresh batch orders without group mixing.
 */
export class EpochBatchIterator<T> {
  private epoch = 0;

  constructor(
    private readonly groups: readonly TrainableGroup<T>[],
    private readonly config: Partial<MinibatchConfig> = {},
  ) {}

  /** Next epoch's plan; auto-advances the internal epoch counter. */
  next(): EpochPlan<T> {
    const plan = planEpoch(this.groups, { ...this.config, seed: ((this.config.seed ?? DEFAULT_MINIBATCH_CONFIG.seed) + this.epoch * 7_919) >>> 0 });
    this.epoch += 1;
    return plan;
  }

  get currentEpoch(): number { return this.epoch; }

  /** Resets the iterator (resume-from-checkpoint). */
  reset(epoch = 0): void { this.epoch = epoch; }
}
