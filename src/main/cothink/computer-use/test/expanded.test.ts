import { describe, expect, it } from 'vitest';
import {
  ComputeruseZonePatternsRegistry,
  computeruseZonePatternsCount,
  computeruseZonePatternsKeys,
  cuActionBudgetEvaluate,
  cuActionBudgetExplain,
  cuActionBudgetRank,
} from '@co-think/computer-use';

describe('computer-use policy expansions', () => {
  it('scores and denies action-budget candidates', () => {
    const allowed = cuActionBudgetEvaluate({ id: 'a', kind: 'within-budget', tags: ['within-budget'], metrics: { throttle: 1 } });
    expect(allowed.allowed).toBe(true);
    expect(allowed.score).toBe(1);

    const denied = cuActionBudgetEvaluate({ id: 'b', kind: 'over-budget', tags: [], metrics: {} });
    expect(denied.allowed).toBe(false);
    expect(denied.score).toBe(0);
    expect(cuActionBudgetExplain()).toContain('Action Budget Policy');
  });

  it('ranks deterministically with an id tie-break', () => {
    const ranked = cuActionBudgetRank([
      { id: 'z', kind: 'within-budget', tags: [], metrics: { throttle: 0.5 } },
      { id: 'a', kind: 'within-budget', tags: [], metrics: { throttle: 0.5 } },
    ]);
    expect(ranked.map((r) => r.candidate.id)).toEqual(['a', 'z']);
  });

  it('registers all six safety-zone patterns', () => {
    expect(computeruseZonePatternsCount()).toBe(6);
    expect(computeruseZonePatternsKeys()).toEqual([...computeruseZonePatternsKeys()].sort());
    expect(ComputeruseZonePatternsRegistry['cu-zone-privacy-incognito'].meta.key).toBe('cu-zone-privacy-incognito');
  });
});
