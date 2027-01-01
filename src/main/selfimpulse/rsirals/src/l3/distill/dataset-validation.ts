// Dataset validation for distillation exports: pre-flight checks over SFT
// and DPO JSONL payloads — schema conformance, near-dup prompts, length
// outliers, prompt/completion degeneracy — producing a blocking report.

import type { SftExample, DpoPair } from '../types.js';
import { SftExampleSchema, DpoPairSchema } from '../schemas.js';
import { wordShingles, jaccard } from '../util.js';

export interface ValidationIssue {
  readonly kind: 'schema' | 'duplicate' | 'degenerate' | 'length-outlier' | 'empty';
  readonly severity: 'error' | 'warning';
  readonly index: number;
  readonly message: string;
}

export interface DatasetValidationReport {
  readonly kind: 'sft' | 'dpo';
  readonly count: number;
  readonly issues: readonly ValidationIssue[];
  readonly errors: number;
  readonly warnings: number;
  readonly passed: boolean;
  readonly stats: {
    readonly meanPromptChars: number;
    readonly meanCompletionChars: number;
    readonly duplicatePairs: number;
  };
}

export interface ValidationOptions {
  readonly dedupeShingles?: number;
  readonly dedupeThreshold?: number; // jaccard threshold to flag near-dup prompts
  readonly maxCompletionChars?: number;
  readonly maxPromptChars?: number;
  readonly allowEmptySystem?: boolean;
}

const DEFAULTS: Required<Omit<ValidationOptions, 'allowEmptySystem'>> = {
  dedupeShingles: 3,
  dedupeThreshold: 0.85,
  maxCompletionChars: 32_000,
  maxPromptChars: 16_000,
};

/** Validate an SFT export. */
export function validateSftDataset(examples: readonly SftExample[], options: ValidationOptions = {}): DatasetValidationReport {
  const cfg = { ...DEFAULTS, ...options };
  const issues: ValidationIssue[] = [];

  examples.forEach((e, i) => {
    const parsed = SftExampleSchema.safeParse(e);
    if (!parsed.success) {
      issues.push({ kind: 'schema', severity: 'error', index: i, message: parsed.error.issues.map((x) => x.message).join('; ') });
      return;
    }
    if (e.completion.trim().length === 0) {
      issues.push({ kind: 'empty', severity: 'error', index: i, message: 'empty completion' });
    }
    if (e.prompt === e.completion) {
      issues.push({ kind: 'degenerate', severity: 'error', index: i, message: 'prompt equals completion' });
    }
    if (e.completion.length > cfg.maxCompletionChars) {
      issues.push({ kind: 'length-outlier', severity: 'warning', index: i, message: `completion ${e.completion.length} > ${cfg.maxCompletionChars}` });
    }
    if (e.prompt.length > cfg.maxPromptChars) {
      issues.push({ kind: 'length-outlier', severity: 'warning', index: i, message: `prompt ${e.prompt.length} > ${cfg.maxPromptChars}` });
    }
    if (!e.system && options.allowEmptySystem === false) {
      issues.push({ kind: 'schema', severity: 'error', index: i, message: 'missing system prompt (required by policy)' });
    }
  });

  const dupes = nearDuplicatePrompts(examples.map((e) => e.prompt), cfg.dedupeShingles, cfg.dedupeThreshold);
  for (const d of dupes) {
    issues.push({ kind: 'duplicate', severity: 'warning', index: d.a, message: `prompt near-duplicate of #${d.b} (jaccard=${d.sim.toFixed(3)})` });
  }

  return finalize('sft', examples.length, issues, {
    meanPromptChars: meanOf(examples.map((e) => e.prompt.length)),
    meanCompletionChars: meanOf(examples.map((e) => e.completion.length)),
    duplicatePairs: dupes.length,
  });
}

/** Validate a DPO export: chosen must differ from rejected, margins sane. */
export function validateDpoDataset(pairs: readonly DpoPair[], options: ValidationOptions = {}): DatasetValidationReport {
  const cfg = { ...DEFAULTS, ...options };
  const issues: ValidationIssue[] = [];

  pairs.forEach((p, i) => {
    const parsed = DpoPairSchema.safeParse(p);
    if (!parsed.success) {
      issues.push({ kind: 'schema', severity: 'error', index: i, message: parsed.error.issues.map((x) => x.message).join('; ') });
      return;
    }
    if (p.chosen.trim() === p.rejected.trim()) {
      issues.push({ kind: 'degenerate', severity: 'error', index: i, message: 'chosen equals rejected' });
    }
    if (p.margin <= 0) {
      issues.push({ kind: 'degenerate', severity: 'warning', index: i, message: `non-positive margin ${p.margin}` });
    }
    if (p.chosen.length > cfg.maxCompletionChars || p.rejected.length > cfg.maxCompletionChars) {
      issues.push({ kind: 'length-outlier', severity: 'warning', index: i, message: 'oversized chosen/rejected' });
    }
    // length-bias: chosen should not be systematically only-longer without quality
    if (p.chosen.length > p.rejected.length * 4 && p.chosen.length > 2000) {
      issues.push({ kind: 'degenerate', severity: 'warning', index: i, message: 'chosen is much longer than rejected (length bias risk)' });
    }
  });

  const dupes = nearDuplicatePrompts(pairs.map((p) => p.prompt), cfg.dedupeShingles, cfg.dedupeThreshold);
  for (const d of dupes) {
    issues.push({ kind: 'duplicate', severity: 'warning', index: d.a, message: `prompt near-duplicate of #${d.b} (jaccard=${d.sim.toFixed(3)})` });
  }

  return finalize('dpo', pairs.length, issues, {
    meanPromptChars: meanOf(pairs.map((p) => p.prompt.length)),
    meanCompletionChars: meanOf(pairs.map((p) => (p.chosen.length + p.rejected.length) / 2)),
    duplicatePairs: dupes.length,
  });
}

/** O(n^2) near-dup prompt detection — fine at export sizes (pre-flight). */
export function nearDuplicatePrompts(
  prompts: readonly string[],
  shingleSize: number,
  threshold: number,
): readonly { a: number; b: number; sim: number }[] {
  const sets = prompts.map((p) => new Set(wordShingles(p, shingleSize)));
  const out: Array<{ a: number; b: number; sim: number }> = [];
  for (let i = 0; i < sets.length; i++) {
    for (let j = i + 1; j < sets.length; j++) {
      const sim = jaccard(sets[i]!, sets[j]!);
      if (sim >= threshold) out.push({ a: i, b: j, sim });
    }
  }
  return out;
}

function finalize(
  kind: 'sft' | 'dpo',
  count: number,
  issues: ValidationIssue[],
  stats: DatasetValidationReport['stats'],
): DatasetValidationReport {
  const errors = issues.filter((i) => i.severity === 'error').length;
  return {
    kind,
    count,
    issues,
    errors,
    warnings: issues.length - errors,
    passed: errors === 0 && count > 0,
    stats,
  };
}

function meanOf(xs: readonly number[]): number {
  return xs.length === 0 ? 0 : xs.reduce((s, x) => s + x, 0) / xs.length;
}
