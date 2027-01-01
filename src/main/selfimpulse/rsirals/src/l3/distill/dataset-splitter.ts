// Dataset splitting for distillation exports: stratified train/validation
// split with deterministic seeding, per-domain stratification, and leakage
// guards (same-task examples never straddle the split).

import { seededRandom } from '../base.js';
import type { SftExample, DpoPair, GuidancePack } from '../types.js';

export interface DatasetSplit<T> {
  readonly train: readonly T[];
  readonly validation: readonly T[];
}

export interface SplitOptions {
  readonly validationFraction: number; // 0..0.5
  readonly seed?: number;
}

function defaultStrata(item: { metadata?: Readonly<Record<string, string | number | boolean>>; taskId?: string }): string {
  if (item.taskId !== undefined) return String(item.taskId);
  const tid = item.metadata?.taskId;
  return tid === undefined ? 'default' : String(tid);
}

/**
 * Stratified split: group items by stratum, shuffle groups deterministically,
 * then allocate ceil(fraction) of each stratum's groups to validation.
 * Guarantees no stratum leaks across the split.
 */
export function stratifiedSplit<T>(
  items: readonly T[],
  options: SplitOptions,
  strataOf: (item: T) => string = defaultStrata as unknown as (item: T) => string,
): DatasetSplit<T> {
  if (options.validationFraction < 0 || options.validationFraction > 0.5) {
    throw new Error(`validationFraction must be within [0, 0.5], got ${options.validationFraction}`);
  }
  const rng = seededRandom(options.seed ?? 42);
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const key = strataOf(item);
    const list = groups.get(key) ?? [];
    list.push(item);
    groups.set(key, list);
  }

  // deterministic shuffle of group keys
  const keys = [...groups.keys()];
  for (let i = keys.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [keys[i], keys[j]] = [keys[j]!, keys[i]!];
  }

  const totalGroups = keys.length;
  const validationGroups = Math.round(totalGroups * options.validationFraction);
  const validationSet = new Set(keys.slice(0, validationGroups));

  const train: T[] = [];
  const validation: T[] = [];
  for (const key of keys) {
    const bucket = validationSet.has(key) ? validation : train;
    bucket.push(...groups.get(key)!);
  }
  return { train, validation };
}

/** Split an SFT export (strata: taskId metadata). */
export function splitSft(examples: readonly SftExample[], options: SplitOptions): DatasetSplit<SftExample> {
  return stratifiedSplit(examples, options);
}

/** Split a DPO export. */
export function splitDpo(pairs: readonly DpoPair[], options: SplitOptions): DatasetSplit<DpoPair> {
  return stratifiedSplit(pairs, options, (p) => p.taskId);
}

/** Split guidance packs (strata: taskId). */
export function splitGuidance(packs: readonly GuidancePack[], options: SplitOptions): DatasetSplit<GuidancePack> {
  return stratifiedSplit(packs, options, (p) => p.taskId);
}

/** Leakage audit: any taskId present in both sides is reported. */
export function auditLeakage(
  split: DatasetSplit<{ taskId?: string; metadata?: Readonly<Record<string, string | number | boolean>> }>,
): readonly string[] {
  const trainIds = new Set(split.train.map((i) => String(i.taskId ?? i.metadata?.taskId ?? '')));
  const leaked = new Set<string>();
  for (const item of split.validation) {
    const id = String(item.taskId ?? item.metadata?.taskId ?? '');
    if (trainIds.has(id)) leaked.add(id);
  }
  return [...leaked];
}
