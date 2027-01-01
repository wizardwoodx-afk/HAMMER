/**
 * Salience decay over time.
 *
 * A record's salience fades exponentially against its stability: after one
 * stability window it has lost half its distance to the floor. The floor keeps
 * memories from vanishing by decay alone — expiry is a separate, explicit
 * decision in consolidation. Every function takes `now` explicitly so the
 * module never reads the wall clock.
 */

import { DAY_MS } from "./clock.js";
import { resolveMemoryOptions } from "./types.js";
import type { EpochMs, MemoryOptions, MemoryRecord } from "./types.js";

/** Age of a timestamp at `now`, in days, never negative. */
export function ageDays(at: EpochMs, now: EpochMs): number {
  return Math.max(0, now - at) / DAY_MS;
}

/** Decay factor 0..1 for an age against a stability window. */
export function decayFactor(age: number, stabilityDays: number): number {
  const stability = Math.max(0.5, stabilityDays);
  return Math.pow(0.5, Math.max(0, age) / stability);
}

/**
 * Salience after decay:
 *
 *   decayed = floor + (salience - floor) * 0.5^(ageDays / stabilityDays)
 *
 * A salience already at or below the floor is returned untouched.
 */
export function decayedSalience(salience: number, age: number, stabilityDays: number, floor = 0.02): number {
  const s = Math.max(0, Math.min(1, salience));
  const f = Math.max(0, Math.min(1, floor));
  if (s <= f) return round4(s);
  return round4(f + (s - f) * decayFactor(age, stabilityDays));
}

/** One record's decay reading. */
export interface DecayReading {
  readonly id: string;
  readonly ageDays: number;
  readonly stabilityDays: number;
  readonly baseSalience: number;
  readonly effectiveSalience: number;
  readonly lostSalience: number;
}

/** Effective salience of a record at `now`, floor included. */
export function effectiveSalience(record: MemoryRecord, now: EpochMs, options?: Partial<MemoryOptions>): number {
  return decayReading(record, now, options).effectiveSalience;
}

/** The full decay reading for one record. */
export function decayReading(record: MemoryRecord, now: EpochMs, options?: Partial<MemoryOptions>): DecayReading {
  const opts = resolveMemoryOptions(options);
  const age = ageDays(record.createdAt, now);
  const stability = record.stabilityDays > 0 ? record.stabilityDays : opts.fallbackStabilityDays;
  const effective = decayedSalience(record.salience, age, stability, opts.salienceFloor);
  return {
    id: record.id,
    ageDays: round4(age),
    stabilityDays: stability,
    baseSalience: round4(record.salience),
    effectiveSalience: effective,
    lostSalience: round4(Math.max(0, record.salience - effective)),
  };
}

/** Decay readings for a batch, in input order. */
export function decaySweep(records: readonly MemoryRecord[], now: EpochMs, options?: Partial<MemoryOptions>): readonly DecayReading[] {
  return records.map((record) => decayReading(record, now, options));
}

/**
 * Days until a record's effective salience drops below `target`. Infinity
 * when the target sits at or below the floor (it will never be reached).
 */
export function daysUntilBelow(
  record: MemoryRecord,
  target: number,
  now: EpochMs,
  options?: Partial<MemoryOptions>,
): number {
  const opts = resolveMemoryOptions(options);
  const t = Math.max(0, Math.min(1, target));
  if (t <= opts.salienceFloor) return Number.POSITIVE_INFINITY;
  const current = decayedSalience(record.salience, ageDays(record.createdAt, now), record.stabilityDays, opts.salienceFloor);
  if (current <= t) return 0;
  const stability = Math.max(0.5, record.stabilityDays);
  // Invert floor + (s - floor) * 0.5^(age/stability) = target.
  const ratio = (t - opts.salienceFloor) / Math.max(1e-9, record.salience - opts.salienceFloor);
  if (ratio <= 0) return Number.POSITIVE_INFINITY;
  const ageAtTarget = -Math.log2(ratio) * stability;
  return round4(Math.max(0, ageAtTarget - ageDays(record.createdAt, now)));
}

/** Projected effective salience `daysAhead` from now. */
export function projectSalience(record: MemoryRecord, daysAhead: number, now: EpochMs, options?: Partial<MemoryOptions>): number {
  const opts = resolveMemoryOptions(options);
  const age = ageDays(record.createdAt, now) + Math.max(0, daysAhead);
  const stability = record.stabilityDays > 0 ? record.stabilityDays : opts.fallbackStabilityDays;
  return decayedSalience(record.salience, age, stability, opts.salienceFloor);
}

/**
 * Active records whose effective salience has fallen to the expiry floor.
 * The list is sorted weakest first, then by id, so expiry is deterministic.
 */
export function expiryCandidates(records: readonly MemoryRecord[], now: EpochMs, options?: Partial<MemoryOptions>): readonly MemoryRecord[] {
  const opts = resolveMemoryOptions(options);
  return records
    .filter((record) => record.status === "active" && effectiveSalience(record, now, opts) <= opts.expiryFloor)
    .sort((a, b) => effectiveSalience(a, now, opts) - effectiveSalience(b, now, opts) || (a.id < b.id ? -1 : 1));
}

/** Round to four decimals for stable comparisons. */
export function round4(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}
