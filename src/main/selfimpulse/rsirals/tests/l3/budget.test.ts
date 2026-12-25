// Spec: budget guardrails (hard stops, scoped budgets, warnings) + util.

import { describe, expect, it } from 'vitest';
import { BudgetGuard, ScopedBudget } from '../../src/l3/budget.js';
import { BudgetExceededError } from '../../src/l3/errors.js';
import { renderTemplate, wordShingles, toJsonl, fromJsonl, truncate, sha256Hex } from '../../src/l3/util.js';

describe('BudgetGuard', () => {
  it('charges and reports snapshots', () => {
    const guard = new BudgetGuard({ totalTokens: 100 });
    guard.charge(30, 'team');
    guard.chargeText('x'.repeat(40), 'text'); // 10 tokens
    expect(guard.snapshot()).toMatchObject({ used: 40, limit: 100, remaining: 60, exhausted: false });
    expect(guard.usageBySource()).toEqual({ 'team': 30, 'text': 10 });
  });

  it('throws BudgetExceededError past the hard cap and never overspends', () => {
    const guard = new BudgetGuard({ totalTokens: 100 });
    guard.charge(80, 'a');
    expect(() => guard.charge(30, 'b')).toThrow(BudgetExceededError);
    expect(guard.snapshot().used).toBe(80); // nothing was charged
    expect(guard.snapshot().remaining).toBe(20);
  });

  it('emits warning at the configured ratio and stop at cap', () => {
    const events: Array<{ event: string; used: number; limit: number; reason: string }> = [];
    const guard = new BudgetGuard({ totalTokens: 100, warningRatio: 0.8 }, (event, used, limit, reason) =>
      events.push({ event, used, limit, reason }));
    guard.charge(85, 'a');
    expect(events.some((e) => e.event === 'warning')).toBe(true);
    guard.charge(15, 'b');
    expect(events.some((e) => e.event === 'stop')).toBe(true);
  });

  it('tryReserve reserves atomically', () => {
    const guard = new BudgetGuard({ totalTokens: 100 });
    expect(guard.tryReserve(60, 'a')).toBe(true);
    expect(guard.tryReserve(60, 'b')).toBe(false);
    expect(guard.tryReserve(40, 'c')).toBe(true);
    expect(guard.snapshot().exhausted).toBe(true);
  });

  it('rejects non-positive limits and ignores invalid charges', () => {
    expect(() => new BudgetGuard({ totalTokens: 0 })).toThrow(BudgetExceededError);
    const guard = new BudgetGuard({ totalTokens: 10 });
    expect(() => guard.charge(-5, 'x')).not.toThrow();
    expect(() => guard.charge(Number.NaN, 'x')).not.toThrow();
    expect(guard.snapshot().used).toBe(0);
  });
});

describe('ScopedBudget', () => {
  it('hard-stops the scope before exhausting the parent', () => {
    const parent = new BudgetGuard({ totalTokens: 1000 });
    const scope = new ScopedBudget(parent, 100, 'search');
    scope.charge(60, 'gen0');
    expect(scope.remaining()).toBe(40);
    expect(() => scope.charge(60, 'gen1')).toThrow(BudgetExceededError);
    expect(parent.snapshot().used).toBe(60); // parent unaffected by failed charge
  });
});

describe('util', () => {
  it('renderTemplate fills all known slots', () => {
    const out = renderTemplate('T:{task} H:{history} R:{role} S:{scratchpad}', {
      task: 'x', history: 'h', role: 'critic', scratchpad: 's',
    });
    expect(out).toBe('T:x H:h R:critic S:s');
    expect(renderTemplate('T:{task}', {})).toBe('T:');
  });

  it('wordShingles produces overlapping n-grams', () => {
    expect(wordShingles('a b c d', 2)).toEqual(['a b', 'b c', 'c d']);
    expect(wordShingles('  A   B  ', 3)).toEqual(['a b']);
    expect(wordShingles('', 3)).toEqual([]);
  });

  it('JSONL round-trips', () => {
    const records = [{ a: 1 }, { b: 'x' }];
    const text = toJsonl(records);
    expect(fromJsonl(text)).toEqual(records);
    expect(fromJsonl('\n\n')).toEqual([]);
    expect(toJsonl([])).toBe('');
  });

  it('truncate and sha256 basics', () => {
    expect(truncate('abcdefghij', 5)).toHaveLength(5);
    expect(truncate('abc', 10)).toBe('abc');
    expect(sha256Hex('abc')).toBe(sha256Hex('abc'));
    expect(sha256Hex('abc')).not.toBe(sha256Hex('abd'));
  });

  it('pipeline stage errors carry typed codes (conventions: typed errors)', async () => {
    const { PipelineStageError } = await import('../../src/l3/errors.js');
    const err = new PipelineStageError('sft', 'too few examples');
    expect(err.code).toBe('L3/PIPELINE_STAGE');
    expect(err.details.stage).toBe('sft');
  });
});
