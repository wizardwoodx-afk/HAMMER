/**
 * HuggingFace-style stratified splits (train/val/test). Stratification is by
 * category × difficulty; within each stratum records are ordered by sha256
 * of their record id (the deterministic content hash), so assignment is a
 * pure function of the record set — identical content always lands in the
 * same split, and no record id or content hash can appear in two splits.
 */
import { sha256 } from '../../core/utils/crypto.js';
import { DatasetExportError } from '../errors.js';
import type { DatasetRecord } from '../schema.js';

export const SPLIT_NAMES = ['train', 'val', 'test'] as const;
export type SplitName = (typeof SPLIT_NAMES)[number];

export interface SplitFractions {
  readonly train: number;
  readonly val: number;
  readonly test: number;
}

export const DEFAULT_SPLIT_FRACTIONS: SplitFractions = { train: 0.8, val: 0.1, test: 0.1 };

/** Validate split fractions (each ≥ 0, sum ≈ 1); throws DatasetExportError. */
export function validateSplitFractions(fractions: SplitFractions): void {
  const { train, val, test } = fractions;
  if (train < 0 || val < 0 || test < 0) {
    throw new DatasetExportError('split fractions must be non-negative');
  }
  const sum = train + val + test;
  if (Math.abs(sum - 1) > 1e-9) {
    throw new DatasetExportError(`split fractions must sum to 1 (got ${sum})`);
  }
}

export interface DatasetSplits {
  readonly train: readonly DatasetRecord[];
  readonly val: readonly DatasetRecord[];
  readonly test: readonly DatasetRecord[];
}

/** Stratum key: category × difficulty. */
export function stratumOf(record: DatasetRecord): string {
  return `${record.category}|d${record.difficulty}`;
}

/** Deterministic per-record ordering key: sha256(record.id). */
export function splitRank(record: DatasetRecord): string {
  return sha256(record.id);
}

/**
 * Stratified split assignment. Within each stratum, records are sorted by
 * splitRank and assigned: first ⌈n·train⌉ to train, next ⌈n·val⌉ to val,
 * the rest to test. Output order within a split is stable (stratum name
 * then rank), so the export is a pure function of the input set.
 */
export function stratifiedSplits(
  records: readonly DatasetRecord[],
  fractions: SplitFractions = DEFAULT_SPLIT_FRACTIONS,
): DatasetSplits {
  validateSplitFractions(fractions);
  const strata = new Map<string, DatasetRecord[]>();
  for (const record of records) {
    const key = stratumOf(record);
    const bucket = strata.get(key);
    if (bucket === undefined) strata.set(key, [record]);
    else bucket.push(record);
  }
  const train: DatasetRecord[] = [];
  const val: DatasetRecord[] = [];
  const test: DatasetRecord[] = [];
  for (const key of [...strata.keys()].sort()) {
    const stratum = [...(strata.get(key) ?? [])].sort((a, b) => (splitRank(a) < splitRank(b) ? -1 : 1));
    const n = stratum.length;
    const nTrain = Math.ceil(n * fractions.train);
    const nVal = Math.ceil(n * fractions.val);
    train.push(...stratum.slice(0, nTrain));
    val.push(...stratum.slice(nTrain, nTrain + nVal));
    test.push(...stratum.slice(nTrain + nVal));
  }
  return { train, val, test };
}

/** Map every record id to its split name (single-pass assignment). */
export function splitAssignment(
  records: readonly DatasetRecord[],
  fractions: SplitFractions = DEFAULT_SPLIT_FRACTIONS,
): ReadonlyMap<string, SplitName> {
  const splits = stratifiedSplits(records, fractions);
  const assignment = new Map<string, SplitName>();
  for (const name of SPLIT_NAMES) {
    for (const record of splits[name]) assignment.set(record.id, name);
  }
  return assignment;
}

export interface LeakageViolation {
  readonly kind: 'duplicate-id' | 'duplicate-content';
  readonly id: string;
  readonly splits: readonly SplitName[];
}

/**
 * Verify no leakage across splits: record ids must be pairwise disjoint and
 * (stronger) the scenario/answer content hash must never repeat across two
 * splits — two records with identical content but different provenance ids
 * are still a leak.
 */
export function verifyNoLeakage(splits: DatasetSplits): { ok: boolean; violations: readonly LeakageViolation[] } {
  const violations: LeakageViolation[] = [];
  const idSplits = new Map<string, SplitName[]>();
  const contentSplits = new Map<string, SplitName[]>();
  const contentOf = (r: DatasetRecord): string =>
    sha256([...r.scenario.userTurns.map((u) => u.content), r.idealResponse.final].join('\u0000'));
  for (const name of SPLIT_NAMES) {
    for (const record of splits[name]) {
      idSplits.set(record.id, [...(idSplits.get(record.id) ?? []), name]);
      const content = contentOf(record);
      contentSplits.set(content, [...(contentSplits.get(content) ?? []), name]);
    }
  }
  for (const [id, names] of idSplits) {
    if (new Set(names).size > 1) violations.push({ kind: 'duplicate-id', id, splits: names });
  }
  for (const [content, names] of contentSplits) {
    if (new Set(names).size > 1) violations.push({ kind: 'duplicate-content', id: content.slice(0, 16), splits: names });
  }
  return { ok: violations.length === 0, violations };
}

/** Split proportions actually achieved (for reporting). */
export function splitProportions(splits: DatasetSplits): Readonly<Record<SplitName, number>> {
  const total = splits.train.length + splits.val.length + splits.test.length;
  const round = (n: number): number => (total === 0 ? 0 : Math.round((n / total) * 1000) / 1000);
  return { train: round(splits.train.length), val: round(splits.val.length), test: round(splits.test.length) };
}
