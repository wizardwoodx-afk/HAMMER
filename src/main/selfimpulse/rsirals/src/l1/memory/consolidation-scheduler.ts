/**
 * ConsolidationScheduler — decides WHEN to run long-term memory consolidation
 * (near-duplicate merging + eviction) based on store growth, duplication rate
 * and staleness, instead of a fixed cadence. Implements a cheap hysteresis
 * policy: trigger when the estimated duplicate fraction crosses a threshold or
 * the store grows N items since the last pass, with a cooldown to avoid
 * thrashing.
 */
import type { MemoryItem } from '../schemas/memory.js';
import type { LongTermMemoryStore } from './store.js';
import { tokenize, nowIso } from '../utils.js';

export interface ConsolidationSchedulerOptions {
  /** Store-growth increment that triggers a pass. */
  growthTrigger?: number;
  /** Estimated duplicate fraction that triggers a pass. */
  duplicateTrigger?: number;
  /** Minimum ms between passes (cooldown). */
  cooldownMs?: number;
  /** Sample size for the duplicate estimate (0 = count all). */
  sampleSize?: number;
  /** Token-overlap threshold counting a pair as near-duplicate. */
  duplicateOverlap?: number;
}

const DEFAULTS: Required<ConsolidationSchedulerOptions> = {
  growthTrigger: 15,
  duplicateTrigger: 0.25,
  cooldownMs: 30_000,
  sampleSize: 200,
  duplicateOverlap: 0.6,
};

export interface SchedulerState {
  /** Items present at the last consolidation pass. */
  lastCountAtPass: number;
  lastPassAt: string | null;
  passesRun: number;
  /** Items removed by passes so far. */
  itemsRemoved: number;
}

export interface ConsolidationDecision {
  shouldRun: boolean;
  reason: string;
  /** Estimated near-duplicate fraction of the sampled store. */
  estimatedDuplicateFraction: number;
  growthSinceLastPass: number;
  inCooldown: boolean;
}

/** Token-overlap ratio between two memory contents (min-set intersection). */
function overlapRatio(a: string, b: string): number {
  const ta = new Set(tokenize(a));
  const tb = new Set(tokenize(b));
  if (ta.size === 0 || tb.size === 0) return 0;
  let inter = 0;
  for (const t of ta) if (tb.has(t)) inter++;
  return inter / Math.min(ta.size, tb.size);
}

/**
 * The scheduler: stateful, cheap (samples the store, no writes). The caller
 * executes the actual consolidation via MemoryConsolidator when
 * `shouldRunConsolidation` says so, then reports back via `markRan`.
 */
export class ConsolidationScheduler {
  private readonly opts: Required<ConsolidationSchedulerOptions>;
  private state: SchedulerState = { lastCountAtPass: 0, lastPassAt: null, passesRun: 0, itemsRemoved: 0 };

  constructor(options: ConsolidationSchedulerOptions = {}) {
    this.opts = { ...DEFAULTS, ...options };
  }

  /** Current scheduler state (persistable). */
  getState(): Readonly<SchedulerState> {
    return this.state;
  }

  /** Restore persisted state (e.g., after engine restart). */
  setState(s: SchedulerState): void {
    this.state = { ...s };
  }

  /**
   * Estimate the near-duplicate fraction by sampling the store pairwise
   * against a hash bucket of first-8-token keys (O(n) approximate).
   */
  async estimateDuplicateFraction(store: LongTermMemoryStore, signal?: AbortSignal): Promise<number> {
    const items = await store.list({ limit: this.opts.sampleSize }, signal);
    if (items.length < 2) return 0;
    const buckets = new Map<string, MemoryItem[]>();
    for (const m of items) {
      // Coarse bucket key (first 4 content tokens) — fine discrimination is
      // done by the pairwise overlap check inside each bucket.
      const key = tokenize(m.content).slice(0, 4).join(' ');
      const arr = buckets.get(key) ?? [];
      arr.push(m);
      buckets.set(key, arr);
    }
    let dupes = 0;
    let comparisons = 0;
    for (const bucket of buckets.values()) {
      if (bucket.length < 2) continue;
      for (let i = 0; i < bucket.length; i++) {
        for (let j = i + 1; j < bucket.length; j++) {
          comparisons++;
          if (overlapRatio(bucket[i].content, bucket[j].content) >= this.opts.duplicateOverlap) dupes++;
        }
      }
    }
    if (comparisons === 0) return 0;
    // Fraction of items involved in at least one near-duplicate pair.
    const dupItems = new Set<string>();
    for (const bucket of buckets.values()) {
      if (bucket.length < 2) continue;
      for (let i = 0; i < bucket.length; i++) {
        for (let j = i + 1; j < bucket.length; j++) {
          if (overlapRatio(bucket[i].content, bucket[j].content) >= this.opts.duplicateOverlap) {
            dupItems.add(bucket[i].id);
            dupItems.add(bucket[j].id);
          }
        }
      }
    }
    return dupItems.size / items.length;
  }

  /** Decide whether a consolidation pass should run now. */
  async shouldRunConsolidation(store: LongTermMemoryStore, signal?: AbortSignal): Promise<ConsolidationDecision> {
    const count = await store.count(signal);
    const growth = count - this.state.lastCountAtPass;
    const duplicateFraction = await this.estimateDuplicateFraction(store, signal);
    let inCooldown = false;
    if (this.state.lastPassAt !== null) {
      const elapsed = Date.now() - Date.parse(this.state.lastPassAt);
      if (elapsed < this.opts.cooldownMs) inCooldown = true;
    }
    if (inCooldown) {
      return { shouldRun: false, reason: `cooldown (${this.opts.cooldownMs}ms since last pass)`, estimatedDuplicateFraction: duplicateFraction, growthSinceLastPass: growth, inCooldown: true };
    }
    if (duplicateFraction >= this.opts.duplicateTrigger) {
      return { shouldRun: true, reason: `duplicate fraction ${duplicateFraction.toFixed(2)} ≥ ${this.opts.duplicateTrigger}`, estimatedDuplicateFraction: duplicateFraction, growthSinceLastPass: growth, inCooldown: false };
    }
    if (this.state.lastPassAt === null && count >= this.opts.growthTrigger) {
      return { shouldRun: true, reason: `initial pass at count=${count}`, estimatedDuplicateFraction: duplicateFraction, growthSinceLastPass: growth, inCooldown: false };
    }
    if (growth >= this.opts.growthTrigger) {
      return { shouldRun: true, reason: `store grew by ${growth} ≥ ${this.opts.growthTrigger} since last pass`, estimatedDuplicateFraction: duplicateFraction, growthSinceLastPass: growth, inCooldown: false };
    }
    return { shouldRun: false, reason: `no trigger (growth=${growth}, dup=${duplicateFraction.toFixed(2)})`, estimatedDuplicateFraction: duplicateFraction, growthSinceLastPass: growth, inCooldown: false };
  }

  /** Record that a pass ran (with the store size observed after the pass). */
  markRan(countAfterPass: number, itemsRemoved: number): void {
    this.state = {
      lastCountAtPass: countAfterPass,
      lastPassAt: nowIso(),
      passesRun: this.state.passesRun + 1,
      itemsRemoved: this.state.itemsRemoved + Math.max(0, itemsRemoved),
    };
  }
}
