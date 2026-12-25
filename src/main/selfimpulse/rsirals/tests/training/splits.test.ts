// Spec: stratified train/val/test splits — category × difficulty
// stratification with deterministic rank-based assignment, exact hand-checked
// proportions, split purity (no shared ids or content across splits) and
// fraction validation.

import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SPLIT_FRACTIONS,
  SPLIT_NAMES,
  splitAssignment,
  splitProportions,
  splitRank,
  stratumOf,
  stratifiedSplits,
  validateSplitFractions,
  verifyNoLeakage,
  type DatasetSplits,
  type SplitFractions,
} from '../../src/training/export/splits.js';
import { DatasetExportError } from '../../src/training/errors.js';
import { sha256 } from '../../src/core/utils/crypto.js';
import type { DatasetRecord } from '../../src/training/schema.js';
import { validRecord } from './helpers.js';

/** n distinct records in one stratum (category + difficulty fixed). */
function stratumRecords(count: number, difficulty = 2): DatasetRecord[] {
  return Array.from({ length: count }, (_, i) =>
    validRecord('behavior-persona', { difficulty: difficulty as 2, userTurn: `stratified request number ${i}` }),
  );
}

describe('validateSplitFractions', () => {
  it('accepts valid fractions', () => {
    expect(() => validateSplitFractions({ train: 0.8, val: 0.1, test: 0.1 })).not.toThrow();
    expect(() => validateSplitFractions({ train: 1, val: 0, test: 0 })).not.toThrow();
    expect(() => validateSplitFractions({ train: 0.5, val: 0.25, test: 0.25 })).not.toThrow();
    expect(DEFAULT_SPLIT_FRACTIONS).toEqual({ train: 0.8, val: 0.1, test: 0.1 });
    expect(SPLIT_NAMES).toEqual(['train', 'val', 'test']);
  });

  it('rejects negative fractions and sums off one', () => {
    expect(() => validateSplitFractions({ train: -0.1, val: 0.2, test: 0.9 })).toThrow(DatasetExportError);
    expect(() => validateSplitFractions({ train: 0.5, val: 0.4, test: 0.2 })).toThrow(DatasetExportError);
    try {
      validateSplitFractions({ train: 0.5, val: 0.4, test: 0.2 });
      expect.unreachable('must throw');
    } catch (err) {
      expect((err as DatasetExportError).message).toContain('sum to 1');
    }
  });
});

describe('stratifiedSplits', () => {
  it('splits a single stratum 8/1/1 for ten records (hand-computed)', () => {
    const records = stratumRecords(10);
    const splits = stratifiedSplits(records);
    expect(splits.train).toHaveLength(8); // ceil(10 * 0.8)
    expect(splits.val).toHaveLength(1); // ceil(10 * 0.1)
    expect(splits.test).toHaveLength(1);
    // Disjoint and complete.
    const ids = [...splits.train, ...splits.val, ...splits.test].map((r) => r.id);
    expect(new Set(ids).size).toBe(10);
    expect(splits.train.some((r) => splits.val.some((v) => v.id === r.id))).toBe(false);
  });

  it('stratifies per category × difficulty independently', () => {
    const behavior = stratumRecords(5, 2);
    const toolUse = Array.from({ length: 5 }, (_, i) =>
      validRecord('tool-use', { userTurn: `tool request ${i}` }),
    );
    const splits = stratifiedSplits([...behavior, ...toolUse]);
    // Each stratum: train = ceil(5*0.8) = 4, val = ceil(5*0.1) = 1, test = 0.
    expect(splits.train.filter((r) => r.category === 'behavior-persona')).toHaveLength(4);
    expect(splits.val.filter((r) => r.category === 'behavior-persona')).toHaveLength(1);
    expect(splits.train.filter((r) => r.category === 'tool-use')).toHaveLength(4);
    expect(splits.val.filter((r) => r.category === 'tool-use')).toHaveLength(1);
    expect(splits.test).toHaveLength(0);
  });

  it('honours custom fractions exactly', () => {
    const records = stratumRecords(4);
    const fractions: SplitFractions = { train: 0.5, val: 0.25, test: 0.25 };
    const splits = stratifiedSplits(records, fractions);
    expect(splits.train).toHaveLength(2); // ceil(4 * 0.5)
    expect(splits.val).toHaveLength(1); // ceil(4 * 0.25)
    expect(splits.test).toHaveLength(1); // remainder
  });

  it('assigns singleton strata to train', () => {
    const splits = stratifiedSplits([validRecord('memory-personalization')]);
    expect(splits.train).toHaveLength(1);
    expect(splits.val).toHaveLength(0);
    expect(splits.test).toHaveLength(0);
  });

  it('is a pure function of the record set (input order irrelevant)', () => {
    const records = [...stratumRecords(6), ...Array.from({ length: 6 }, (_, i) => validRecord('tool-use', { userTurn: `u${i}` }))];
    const a = splitAssignment(records);
    const reordered = [records[3]!, records[0]!, ...records.slice(4), records[1]!, records[2]!];
    const b = splitAssignment(reordered);
    for (const record of records) {
      expect(a.get(record.id)).toBe(b.get(record.id));
    }
  });

  it('produces deterministic assignments for a fixed set', () => {
    const records = stratumRecords(12);
    const a = splitAssignment(records);
    const b = splitAssignment(records);
    expect(a).toEqual(b);
    // And the assignment covers every record exactly once.
    expect(a.size).toBe(12);
    for (const record of records) expect(a.has(record.id)).toBe(true);
    for (const name of SPLIT_NAMES) {
      for (const record of records) {
        if (a.get(record.id) === name) {
          expect(stratifiedSplits(records)[name].some((r) => r.id === record.id)).toBe(true);
        }
      }
    }
  });

  it('sorts each stratum by sha256(record id) rank', () => {
    const records = stratumRecords(5);
    const splits = stratifiedSplits(records);
    const expectedOrder = [...records].sort((a, b) => (splitRank(a) < splitRank(b) ? -1 : 1));
    // All five land in train (ceil(5*0.8)=4? no — 4) so verify against the union.
    const union = [...splits.train, ...splits.val, ...splits.test];
    const unionIds = union.map((r) => r.id);
    expect(unionIds).toEqual(expectedOrder.map((r) => r.id));
    expect(stratumOf(records[0]!)).toBe('behavior-persona|d2');
    expect(splitRank(records[0]!)).toBe(sha256(records[0]!.id));
  });
});

describe('verifyNoLeakage', () => {
  it('accepts the splits produced by stratifiedSplits', () => {
    const records = [...stratumRecords(8), ...Array.from({ length: 4 }, (_, i) => validRecord('refusal-safety', { userTurn: `r${i}` }))];
    const splits = stratifiedSplits(records);
    const check = verifyNoLeakage(splits);
    expect(check.ok).toBe(true);
    expect(check.violations).toEqual([]);
  });

  it('flags the same record id appearing in two splits', () => {
    const record = validRecord('behavior-persona', { userTurn: 'leaky' });
    const other = validRecord('behavior-persona', { userTurn: 'other' });
    const splits: DatasetSplits = {
      train: [record, other],
      val: [record], // leaked
      test: [],
    };
    const check = verifyNoLeakage(splits);
    expect(check.ok).toBe(false);
    // Both detectors fire: the duplicated id AND its duplicated content.
    expect(check.violations).toHaveLength(2);
    const idViolation = check.violations.find((v) => v.kind === 'duplicate-id')!;
    expect(idViolation.id).toBe(record.id);
    expect(idViolation.splits).toEqual(['train', 'val']);
    expect(check.violations.find((v) => v.kind === 'duplicate-content')).toBeDefined();
  });

  it('flags identical content under different ids across splits', () => {
    const a = validRecord('behavior-persona', { userTurn: 'shared user turn text' });
    const b = validRecord('behavior-persona', {
      userTurn: 'shared user turn text',
      system: 'a different system prompt changes the id only',
    });
    expect(a.id).not.toBe(b.id); // distinct ids…
    const splits: DatasetSplits = { train: [a], val: [], test: [b] }; // …but identical content
    const check = verifyNoLeakage(splits);
    expect(check.ok).toBe(false);
    expect(check.violations[0]!.kind).toBe('duplicate-content');
    expect(check.violations[0]!.splits).toEqual(['train', 'test']);
  });

  it('accepts duplicated content within a single split (dedupe is upstream)', () => {
    const a = validRecord('behavior-persona', { userTurn: 'shared user turn text' });
    const b = validRecord('behavior-persona', {
      userTurn: 'shared user turn text',
      system: 'a different system prompt changes the id only',
    });
    const check = verifyNoLeakage({ train: [a, b], val: [], test: [] });
    expect(check.ok).toBe(true);
  });

  it('accepts empty splits', () => {
    expect(verifyNoLeakage({ train: [], val: [], test: [] })).toEqual({ ok: true, violations: [] });
  });
});

describe('splitProportions', () => {
  it('reports the achieved proportions rounded to 3 decimals', () => {
    const records = stratumRecords(10);
    const splits = stratifiedSplits(records);
    const props = splitProportions(splits);
    expect(props.train).toBe(0.8);
    expect(props.val).toBe(0.1);
    expect(props.test).toBe(0.1);
    expect(Object.values(props).reduce((a, b) => a + b, 0)).toBeCloseTo(1, 10);
    expect(splitProportions({ train: [], val: [], test: [] }).train).toBe(0);
  });
});
