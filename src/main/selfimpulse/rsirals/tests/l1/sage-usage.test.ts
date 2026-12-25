/**
 * Tests for SAGE Usage (arXiv:2512.17102): usage recording, decayed success
 * rates, epoch decay, rollout-gain estimates, and usage reports.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { SkillRegistry } from '../../src/l1/skill-library/registry.js';
import { MemorySkillStore } from '../../src/l1/skill-library/store.js';
import {
  SkillUsageTracker,
  recentRate,
  decayedRate,
  estimateRolloutGain,
  usageEfficiency,
} from '../../src/l1/skill-library/usage.js';
import { SkillCandidateSchema } from '../../src/l1/schemas/reflection.js';
import { candidateJson } from './fakes.js';

async function makeRegistryWithSkill() {
  const registry = new SkillRegistry(new MemorySkillStore());
  const parsed = SkillCandidateSchema.safeParse(candidateJson());
  const entry = await registry.createFromCandidate(parsed.data!, ['ep_1']);
  await registry.setStatus(entry.id, 'active');
  return { registry, entry };
}

describe('SkillUsageTracker', () => {
  let registry: SkillRegistry;
  let tracker: SkillUsageTracker;
  let skillId: string;

  beforeEach(async () => {
    const made = await makeRegistryWithSkill();
    registry = made.registry;
    skillId = made.entry.id;
    tracker = new SkillUsageTracker(registry, { decayHalfLife: 4 });
  });

  it('tracks retrievals, applications, successes and failures', async () => {
    await tracker.record({ skillId, applied: false, success: false });
    await tracker.record({ skillId, applied: true, success: true });
    await tracker.record({ skillId, applied: true, success: false });
    const entry = await registry.get(skillId);
    expect(entry.usage.retrievals).toBe(3);
    expect(entry.usage.applications).toBe(2);
    expect(entry.usage.successes).toBe(1);
    expect(entry.usage.failures).toBe(1);
    expect(entry.usage.recentSuccessRate).toBeCloseTo(0.5);
    expect(entry.usage.lastUsedAt).toBeTruthy();
    expect(entry.usage.history).toHaveLength(2);
  });

  it('computes a decayed success rate that weights recency', async () => {
    for (let i = 0; i < 5; i++) {
      await tracker.record({ skillId, applied: true, success: true, epoch: i });
    }
    for (let i = 5; i < 10; i++) {
      await tracker.record({ skillId, applied: true, success: false, epoch: i });
    }
    const entry = await registry.get(skillId);
    // early successes are far in the past → decayed rate below raw 0.5
    expect(entry.usage.decayedSuccessRate).toBeLessThan(0.5);
    expect(entry.usage.decayedSuccessRate).toBeGreaterThan(0.1);
  });

  it('estimates mean rollout gain from observations', async () => {
    await tracker.record({ skillId, applied: true, success: true, rolloutGain: 0.2 });
    await tracker.record({ skillId, applied: true, success: true, rolloutGain: 0.4 });
    const entry = await registry.get(skillId);
    expect(entry.usage.meanRolloutGain).toBeCloseTo(0.3);
  });

  it('decays stats for stale skills on epoch sweeps', async () => {
    await tracker.record({ skillId, applied: true, success: true, rolloutGain: 0.5 });
    const before = await registry.get(skillId);
    const decayed = await tracker.decayEpoch(skillId, before.epoch + 8);
    expect(decayed.usage.decayedSuccessRate).toBeLessThan(before.usage.decayedSuccessRate);
    expect(decayed.usage.meanRolloutGain).toBeLessThan(before.usage.meanRolloutGain);
    expect(decayed.epoch).toBe(before.epoch + 8);
  });

  it('recordBatch aggregates per skill', async () => {
    const parsed = SkillCandidateSchema.safeParse(candidateJson({ name: 'second-usage-skill' }));
    const secondEntry = await registry.createFromCandidate(parsed.data!, ['ep_2']);
    const results = await tracker.recordBatch([
      { skillId, applied: true, success: true },
      { skillId: secondEntry.id, applied: true, success: false },
      { skillId, applied: true, success: true },
    ]);
    expect(results).toHaveLength(2);
    expect((await registry.get(skillId)).usage.successes).toBe(2);
    expect((await registry.get(secondEntry.id)).usage.failures).toBe(1);
  });

  it('produces a library-level usage report', async () => {
    await tracker.record({ skillId, applied: true, success: true });
    const report = await tracker.report();
    expect(report.skills).toHaveLength(1);
    expect(report.totalApplications).toBe(1);
    expect(report.librarySuccessRate).toBe(1);
    expect(report.skills[0].successRate).toBe(1);
  });
  it('usageEfficiency blends application and success rates', async () => {
    await tracker.record({ skillId, applied: false, success: false });
    const entry = await registry.get(skillId);
    expect(usageEfficiency(entry)).toBeCloseTo(0, 1);
    await tracker.record({ skillId, applied: true, success: true });
    const updated = await registry.get(skillId);
    expect(usageEfficiency(updated)).toBeGreaterThan(0.3);
  });
});

describe('usage math helpers', () => {
  it('recentRate over the last window', () => {
    const history = [
      { at: '1', success: true },
      { at: '2', success: false },
      { at: '3', success: true },
    ];
    expect(recentRate(history, 2)).toBe(0.5);
    expect(recentRate(history, 3)).toBeCloseTo(2 / 3);
    expect(recentRate([], 5)).toBe(0);
  });

  it('decayedRate returns 0 with no applications', () => {
    expect(decayedRate([], 5, 8, 0, 0)).toBe(0);
  });

  it('decayedRate weights recent successes more', () => {
    const history = [
      { at: 'a', success: false },
      { at: 'b', success: true },
    ];
    const rate = decayedRate(history, 5, 2, 1, 2);
    expect(rate).toBeGreaterThan(0.5);
    expect(rate).toBeLessThan(1);
  });

  it('estimateRolloutGain is the mean paired delta', () => {
    expect(estimateRolloutGain([0.8, 0.6], [0.4, 0.4])).toBeCloseTo(0.3);
    expect(estimateRolloutGain([], [])).toBe(0);
  });
});
