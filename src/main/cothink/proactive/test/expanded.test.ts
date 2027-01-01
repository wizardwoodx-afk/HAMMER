import { describe, expect, it } from 'vitest';
import {
  ProactiveCadencePoliciesRegistry,
  cadenceMorningPushEvaluate,
  cadenceMorningPushExplain,
  cadenceMorningPushRank,
  proactiveCadencePoliciesCount,
  proactiveCadencePoliciesKeys,
  pbMorningLandingFires,
  pbMorningLandingMissing,
  pbMorningLandingRender,
  pbMorningLandingMeta,
} from '@co-think/proactive';

describe('proactive cadence policies', () => {
  it('weights and gates candidates deterministically', () => {
    const allowed = cadenceMorningPushEvaluate({ id: 'a', kind: 'morning', tags: ['morning'], metrics: { timing: 1 } });
    expect(allowed.allowed).toBe(true);
    expect(allowed.score).toBe(1);
    expect(allowed.reasons.join(' ')).toContain('clears the 0.6 gate');

    const denied = cadenceMorningPushEvaluate({ id: 'b', kind: 'night', tags: [], metrics: {} });
    expect(denied.allowed).toBe(false);
    expect(denied.score).toBe(0);
  });

  it('ranks best-first with a stable id tie-break', () => {
    const ranked = cadenceMorningPushRank([
      { id: 'b', kind: 'morning', tags: [], metrics: { timing: 0.5 } },
      { id: 'a', kind: 'morning', tags: [], metrics: { timing: 0.5 } },
      { id: 'c', kind: 'night', tags: [], metrics: {} },
    ]);
    expect(ranked.map((r) => r.candidate.id)).toEqual(['a', 'b', 'c']);
    expect(cadenceMorningPushExplain()).toContain('Morning Push Cadence');
  });

  it('exposes every cadence policy through the registry', () => {
    expect(proactiveCadencePoliciesCount()).toBe(6);
    expect(proactiveCadencePoliciesKeys()).toEqual([...proactiveCadencePoliciesKeys()].sort());
    expect(ProactiveCadencePoliciesRegistry['cadence-morning-push'].meta.key).toBe('cadence-morning-push');
  });
});

describe('proactive playbook templates', () => {
  it('renders deterministic sections and reports missing required ones', () => {
    const rendered = pbMorningLandingRender({ trigger: 'Morning check-in', step: 'landed', mark: 'done' });
    expect(rendered.title).toBe('Morning Landing Playbook');
    expect(rendered.sections.length).toBeGreaterThan(0);
    expect(rendered.trimmed).toBe(false);
    expect(pbMorningLandingMissing({})).toContain('trigger');
    expect(pbMorningLandingMissing({ trigger: 'x', step: 'y', mark: 'z' })).toEqual([]);
    expect(pbMorningLandingFires(['daily'])).toBe(true);
    expect(pbMorningLandingFires(['weekly'])).toBe(false);
    expect(pbMorningLandingMeta.key).toBe('pb-morning-landing');
  });
});
