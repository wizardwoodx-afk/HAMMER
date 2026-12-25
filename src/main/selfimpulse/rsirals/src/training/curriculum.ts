/**
 * Curriculum grouping: assign validated records to difficulty/success-rate
 * bands (warmup / core / advanced / frontier) per category so trainers can
 * schedule easy-to-hard batches. Band assignment is a pure function of the
 * record set (plus optional observed success rates): difficulty maps to a
 * base band, and records with an observed success rate below 0.5 are demoted
 * one band (they are harder than their nominal difficulty suggests).
 */
import {
  type CurriculumBand,
  type CurriculumGroup,
  type DatasetRecord,
  type Difficulty,
} from './schema.js';

export interface CurriculumOptions {
  /** Observed solve rate per record id (offline evals); unknown ids fall back to default. */
  readonly successRates?: ReadonlyMap<string, number>;
  /** Assumed solve rate when no observation exists (default 0.85). */
  readonly defaultSuccessRate?: number;
  /** Below this observed rate a record is demoted one band (default 0.5). */
  readonly demoteBelow?: number;
}

const BAND_ORDER: readonly CurriculumBand[] = ['warmup', 'core', 'advanced', 'frontier'];

/** Base band for a difficulty level. */
export function bandForDifficulty(difficulty: Difficulty): CurriculumBand {
  if (difficulty <= 2) return 'warmup';
  if (difficulty === 3) return 'core';
  if (difficulty === 4) return 'advanced';
  return 'frontier';
}

function demote(band: CurriculumBand): CurriculumBand {
  const idx = BAND_ORDER.indexOf(band);
  return BAND_ORDER[Math.max(0, idx - 1)]!;
}

/** Effective band for one record given its observed success rate. */
export function effectiveBand(record: DatasetRecord, options: CurriculumOptions = {}): CurriculumBand {
  const base = bandForDifficulty(record.difficulty);
  const observed = options.successRates?.get(record.id) ?? options.defaultSuccessRate ?? 0.85;
  if (observed < (options.demoteBelow ?? 0.5)) return demote(base);
  return base;
}

/** Build curriculum groups (one per category × effective band with members). */
export function buildCurriculumGroups(
  records: readonly DatasetRecord[],
  options: CurriculumOptions = {},
): CurriculumGroup[] {
  const defaultRate = options.defaultSuccessRate ?? 0.85;
  const buckets = new Map<string, { category: DatasetRecord['category']; band: CurriculumBand; members: DatasetRecord[]; rates: number[] }>();
  for (const record of records) {
    const band = effectiveBand(record, options);
    const key = `${record.category}|${band}`;
    const bucket = buckets.get(key) ?? { category: record.category, band, members: [], rates: [] };
    bucket.members.push(record);
    bucket.rates.push(options.successRates?.get(record.id) ?? defaultRate);
    buckets.set(key, bucket);
  }
  const groups: CurriculumGroup[] = [];
  for (const key of [...buckets.keys()].sort()) {
    const bucket = buckets.get(key)!;
    if (bucket.members.length === 0) continue;
    const difficulties = bucket.members.map((m) => m.difficulty);
    const mean = bucket.rates.reduce((a, b) => a + b, 0) / bucket.rates.length;
    const demoted = bucket.members.some((m) => effectiveBand(m, options) !== bandForDifficulty(m.difficulty));
    groups.push({
      groupId: `cur_${bucket.category}_${bucket.band}`,
      category: bucket.category,
      band: bucket.band,
      difficultyRange: [Math.min(...difficulties), Math.max(...difficulties)],
      recordIds: bucket.members.map((m) => m.id),
      successRate: Math.round(mean * 1000) / 1000,
      bandRationale: demoted
        ? `base band by difficulty, demoted for observed success rate below ${(options.demoteBelow ?? 0.5) * 100}%`
        : `difficulty band ${bucket.band} (d${Math.min(...difficulties)}–d${Math.max(...difficulties)})`,
    });
  }
  return groups;
}
