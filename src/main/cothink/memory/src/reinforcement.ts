/**
 * Reinforcement on use.
 *
 * Recalling a memory is evidence that it matters: each recall lifts salience
 * toward its ceiling, grows the record's stability so it decays slower next
 * time, and advances a spaced-review ladder. Gains diminish with repeated
 * recalls so a memory cannot be inflated by hammering the same query.
 */

import { DAY_MS } from "./clock.js";
import { round4 } from "./decay.js";
import { resolveMemoryOptions } from "./types.js";
import type { EpochMs, MemoryId, MemoryOptions, MemoryRecord } from "./types.js";

/** Expanding review ladder, in days, indexed by recall count. */
export const REVIEW_LADDER_DAYS: readonly number[] = [1, 3, 7, 21, 60];

/** Clamp a salience into [0, 1]. */
function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

/** Salience after a reinforcement of `amount` of the remaining headroom. */
export function reinforcedSalience(salience: number, amount: number): number {
  const s = clamp01(salience);
  const a = clamp01(amount);
  return round4(s + a * (1 - s));
}

/** Stability after reinforcement, capped at the option ceiling. */
export function reinforcedStability(stabilityDays: number, growthDays: number, maxStabilityDays: number): number {
  return round4(Math.min(Math.max(0.5, maxStabilityDays), Math.max(0.5, stabilityDays) + Math.max(0, growthDays)));
}

/**
 * Reinforcement amount for a record: the base rate scaled down as the record
 * accumulates recalls, never below a quarter of the base.
 */
export function reinforcementAmount(record: MemoryRecord, options?: Partial<MemoryOptions>): number {
  const opts = resolveMemoryOptions(options);
  const cap = Math.max(1, opts.maxReinforcedRecalls);
  const used = Math.min(record.recallCount, cap);
  const scale = 1 - (used / cap) * 0.75;
  return round4(opts.recallReinforcement * scale);
}

/**
 * Apply one recall to a record: salience up, stability up, recall count up,
 * last-recalled stamp set. Pure: returns a new record.
 */
export function reinforcedRecord(record: MemoryRecord, at: EpochMs, options?: Partial<MemoryOptions>): MemoryRecord {
  const opts = resolveMemoryOptions(options);
  const amount = reinforcementAmount(record, opts);
  return {
    ...record,
    salience: reinforcedSalience(record.salience, amount),
    stabilityDays: reinforcedStability(record.stabilityDays, opts.stabilityGrowthDays, opts.maxStabilityDays),
    recallCount: record.recallCount + 1,
    lastRecalledAt: at,
    updatedAt: at,
  };
}

/** Review interval for a recall count: the ladder, saturating at the last rung. */
export function reviewIntervalDays(recallCount: number): number {
  const index = Math.min(Math.max(0, Math.floor(recallCount)), REVIEW_LADDER_DAYS.length - 1);
  return REVIEW_LADDER_DAYS[index]!;
}

/** When a record is next due for review, from its last touch. */
export function nextReviewAt(record: MemoryRecord): EpochMs {
  const anchor = record.lastRecalledAt ?? record.createdAt;
  return anchor + reviewIntervalDays(record.recallCount) * DAY_MS;
}

/** Whether a record's review date has arrived at `now`. */
export function isDueForReview(record: MemoryRecord, now: EpochMs): boolean {
  return record.status === "active" && nextReviewAt(record) <= now;
}

/**
 * Reinforce a set of records by id in one pass. Missing ids are skipped;
 * the returned map holds only the records that changed.
 */
export function reinforceAll(
  records: readonly MemoryRecord[],
  ids: readonly MemoryId[],
  at: EpochMs,
  options?: Partial<MemoryOptions>,
): { readonly records: readonly MemoryRecord[]; readonly reinforced: readonly MemoryRecord[] } {
  const wanted = new Set(ids);
  const reinforced: MemoryRecord[] = [];
  const next = records.map((record) => {
    if (!wanted.has(record.id)) return record;
    const updated = reinforcedRecord(record, at, options);
    reinforced.push(updated);
    return updated;
  });
  return { records: next, reinforced };
}
