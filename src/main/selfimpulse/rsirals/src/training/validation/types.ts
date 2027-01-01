/**
 * Shared validation types: typed issues, quarantine entries and the report
 * the validator pipeline produces. Records that fail any check are NEVER
 * silently dropped — they land in the quarantine list with the failing
 * check, the offending record id and a remediation hint.
 */
import type { DatasetCategory } from '../schema.js';

/** Machine-readable check identifiers (stable across releases). */
export const CHECK_NAMES = [
  'schema',
  'rubric-self-check',
  'refusal-consistency',
  'tool-call-consistency',
  'difficulty-calibration',
  'pii-scan',
  'near-duplicate',
  'preference-contrast',
] as const;
export type CheckName = (typeof CHECK_NAMES)[number];

/** One typed validation failure. */
export interface ValidationIssue {
  readonly check: CheckName;
  readonly message: string;
  readonly recordId?: string;
  /** Zod issue paths for schema failures, e.g. ['scenario', 'userTurns', 0]. */
  readonly path?: readonly (string | number)[];
  /** Similarity score for near-duplicate findings. */
  readonly similarity?: number;
}

/** A quarantined record: the full draft plus why it was rejected. */
export interface QuarantineEntry {
  readonly check: CheckName;
  readonly recordId: string;
  readonly category?: DatasetCategory;
  readonly message: string;
  /** The offending record content, serialized for the quarantine JSONL file. */
  readonly record: unknown;
  readonly remediation: string;
}

/** Aggregate report from a validation run. */
export interface ValidationReport {
  readonly accepted: number;
  readonly quarantined: number;
  readonly quarantines: readonly QuarantineEntry[];
  /** Per-check outcome tallies (accepted records only, post-quarantine). */
  readonly checkStats: Readonly<Record<string, CheckStat>>;
}

export interface CheckStat {
  readonly passed: number;
  readonly warned: number;
  readonly failed: number;
  readonly quarantined: number;
}

export function emptyCheckStat(): CheckStat {
  return { passed: 0, warned: 0, failed: 0, quarantined: 0 };
}

/** Merge a check stat (used to fold per-record outcomes into totals). */
export function mergeCheckStat(stat: CheckStat, outcome: 'pass' | 'warn' | 'fail' | 'quarantined'): CheckStat {
  return {
    passed: stat.passed + (outcome === 'pass' ? 1 : 0),
    warned: stat.warned + (outcome === 'warn' ? 1 : 0),
    failed: stat.failed + (outcome === 'fail' ? 1 : 0),
    quarantined: stat.quarantined + (outcome === 'quarantined' ? 1 : 0),
  };
}
