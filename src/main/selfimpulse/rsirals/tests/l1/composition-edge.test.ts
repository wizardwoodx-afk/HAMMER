/**
 * Tests for skill composition (subskills, merge, reparenting) and the EDGE
 * enforcer (downweight/delete by rollout gain and decayed success rate).
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { SkillRegistry } from '../../src/l1/skill-library/registry.js';
import { MemorySkillStore } from '../../src/l1/skill-library/store.js';
import { SkillComposer, triggerOverlap } from '../../src/l1/skill-library/composition.js';
import { EdgeEnforcer, edgeGuidanceWeight, pairedGainEstimate, purgeQuarantined } from '../../src/l1/skill-library/edge.js';
import { SkillCandidateSchema } from '../../src/l1/schemas/reflection.js';
import { candidateJson } from './fakes.js';

async function seedSkill(registry: SkillRegistry, name: string, status: 'active' | 'draft' = 'active') {
  const parsed = SkillCandidateSchema.safeParse(candidateJson({ name }));
  const entry = await registry.createFromCandidate(parsed.data!, ['ep_1']);
  if (status === 'active') await registry.setStatus(entry.id, 'active');
  return entry;
}

describe('SkillComposer', () => {
  let registry: SkillRegistry;
  let composer: SkillComposer;
  let a: Awaited<ReturnType<typeof seedSkill>>;
  let b: Awaited<ReturnType<typeof seedSkill>>;

  beforeEach(async () => {
    registry = new SkillRegistry(new MemorySkillStore());
    composer = new SkillComposer(registry);
    a = await seedSkill(registry, 'detect-error-patterns');
    b = await seedSkill(registry, 'apply-retry-backoff');
  });

  it('composes a composite skill with stitched body and subskill links', async () => {
    const composite = await composer.compose({
      name: 'robust-http-flow',
      description: 'Detect errors then retry with backoff.',
      trigger: 'HTTP workload with transient failures',
      subskillIds: [a.id, b.id],
      tags: ['http'],
    });
    expect(composite.metadata.origin).toBe('composition');
    expect(composite.metadata.subskillIds).toEqual([a.id, b.id]);
    expect(composite.versions[0].body).toContain('## Step 1: detect-error-patterns');
    expect(composite.versions[0].body).toContain('## Step 2: apply-retry-backoff');
    expect(composite.versions[0].evidenceEpisodes).toEqual(['ep_1']);
  });

  it('rejects compositions with fewer than 2 subskills', async () => {
    await expect(
      composer.compose({ name: 'single', description: 'x'.repeat(20), trigger: 'y'.repeat(10), subskillIds: [a.id] }),
    ).rejects.toThrow(/>= 2 subskills/);
  });

  it('rejects unknown subskills and deprecated ones', async () => {
    await expect(
      composer.compose({ name: 'ghost-comp', description: 'x'.repeat(20), trigger: 'y'.repeat(10), subskillIds: ['skill_none'] }),
    ).rejects.toThrow();
    await registry.setStatus(b.id, 'deprecated', a.id);
    await expect(
      composer.compose({ name: 'dep-comp', description: 'x'.repeat(20), trigger: 'y'.repeat(10), subskillIds: [a.id, b.id] }),
    ).rejects.toThrow(/deprecated/);
  });

  it('detects composition cycles', async () => {
    const composite = await composer.compose({
      name: 'cyc-comp',
      description: 'x'.repeat(20),
      trigger: 'y'.repeat(10),
      subskillIds: [a.id, b.id],
    });
    // composing a skill whose subskill is itself a composite that includes the new roots
    await expect(
      composer.compose({
        name: 'cycle-maker',
        description: 'x'.repeat(20),
        trigger: 'y'.repeat(10),
        subskillIds: [composite.id, b.id],
      }),
    ).rejects.toThrow(/cycle/);
  });

  it('decomposes composites transitively', async () => {
    const composite = await composer.compose({
      name: 'parent-flow',
      description: 'x'.repeat(20),
      trigger: 'y'.repeat(10),
      subskillIds: [a.id, b.id],
    });
    const inner = await composer.compose({
      name: 'inner-flow',
      description: 'x'.repeat(20),
      trigger: 'y'.repeat(10),
      subskillIds: [composite.id],
    });
    void inner;
    const parts = await composer.decompose(composite.id);
    expect(parts.map((p) => p.metadata.name).sort()).toEqual(['apply-retry-backoff', 'detect-error-patterns']);
  });

  it('merges a loser into a winner with usage aggregation', async () => {
    const winner = await seedSkill(registry, 'retry-flow-winner');
    const loser = await seedSkill(registry, 'retry-flow-loser');
    // give the winner some usage history
    const winnerEntry = await registry.get(winner.id);
    await registry.put({
      ...winnerEntry,
      usage: { ...winnerEntry.usage, applications: 4, successes: 3, failures: 1, meanRolloutGain: 0.2 },
    });
    const merged = await composer.merge(loser.id, winner.id);
    expect(merged.usage.applications).toBe(4);
    expect(merged.usage.successes).toBe(3);
    expect(merged.versions[merged.versions.length - 1].body).toContain("Merged from 'retry-flow-loser'");
    const loserAfter = await registry.get(loser.id);
    expect(loserAfter.status).toBe('merged');
    expect(loserAfter.supersededBy).toBe(winner.id);
  });

  it('refuses self-merge', async () => {
    await expect(composer.merge(a.id, a.id)).rejects.toThrow(/itself/);
  });

  it('reparents children when a skill is superseded', async () => {
    const composite = await composer.compose({
      name: 'reparent-me',
      description: 'x'.repeat(20),
      trigger: 'y'.repeat(10),
      subskillIds: [a.id, b.id],
    });
    const replacement = await seedSkill(registry, 'replacement-skill');
    const touched = await composer.reparentChildren(a.id, replacement.id);
    expect(touched).toBe(1);
    const after = await registry.get(composite.id);
    expect(after.metadata.subskillIds).toContain(replacement.id);
    expect(after.metadata.subskillIds).not.toContain(a.id);
  });

  it('triggerOverlap measures shared trigger vocabulary', () => {
    expect(triggerOverlap(a, b)).toBeGreaterThanOrEqual(0);
  });
});

describe('EdgeEnforcer', () => {
  let registry: SkillRegistry;
  beforeEach(async () => {
    registry = new SkillRegistry(new MemorySkillStore());
  });

  it('archives skills whose rollout gain collapses below delete threshold', async () => {
    const entry = await seedSkill(registry, 'bad-skill');
    const current = await registry.get(entry.id);
    await registry.put({
      ...current,
      usage: {
        ...current.usage,
        applications: 10,
        successes: 0,
        failures: 10,
        meanRolloutGain: -0.3,
        history: Array.from({ length: 10 }, (_, i) => ({ at: `t${i}`, success: false, gain: -0.3 })),
      },
    });
    const edge = new EdgeEnforcer(registry);
    const report = await edge.sweep();
    expect(report.actions).toHaveLength(1);
    expect(report.actions[0].action).toBe('archived');
    expect((await registry.get(entry.id)).status).toBe('deprecated');
  });

  it('downweights (quarantines) skills with mildly negative gain', async () => {
    const entry = await seedSkill(registry, 'meh-skill');
    const current = await registry.get(entry.id);
    await registry.put({
      ...current,
      usage: {
        ...current.usage,
        applications: 10,
        successes: 4,
        failures: 6,
        meanRolloutGain: -0.05,
        history: Array.from({ length: 10 }, (_, i) => ({ at: `t${i}`, success: i < 4, gain: -0.05 })),
      },
    });
    const edge = new EdgeEnforcer(registry);
    const action = await edge.evaluate(await registry.get(entry.id));
    expect(action.action).toBe('downweighted');
    expect((await registry.get(entry.id)).status).toBe('quarantined');
  });

  it('deletes low-decayed-success-rate skills when softDelete is off', async () => {
    const entry = await seedSkill(registry, 'hopeless-skill');
    const current = await registry.get(entry.id);
    await registry.put({
      ...current,
      usage: {
        ...current.usage,
        applications: 20,
        successes: 1,
        failures: 19,
        decayedSuccessRate: 0.05,
        history: Array.from({ length: 20 }, (_, i) => ({ at: `t${i}`, success: i === 0 })),
      },
    });
    const edge = new EdgeEnforcer(registry, { softDelete: false });
    const action = await edge.evaluate(await registry.get(entry.id));
    expect(action.action).toBe('deleted');
    expect(await registry.find(entry.id)).toBeNull();
  });

  it('spares skills below the minimum application count', async () => {
    const entry = await seedSkill(registry, 'young-skill');
    const current = await registry.get(entry.id);
    await registry.put({
      ...current,
      usage: { ...current.usage, applications: 2, successes: 0, failures: 2, meanRolloutGain: -0.5 },
    });
    const edge = new EdgeEnforcer(registry);
    const action = await edge.evaluate(await registry.get(entry.id));
    expect(action.action).toBe('none');
  });

  it('spares meta-skills from the sweep', async () => {
    await registry.createManual(
      {
        name: 'meta-one',
        description: 'meta skill for filtering',
        trigger: 'when filtering',
        tags: ['meta'],
        isMeta: true,
        metaOperation: 'filter',
        subskillIds: [],
        mergedFrom: [],
      },
      '# meta body that is long enough',
    );
    const edge = new EdgeEnforcer(registry);
    const report = await edge.sweep();
    expect(report.actions).toHaveLength(0);
  });
});

describe('edge helpers', () => {
  it('edgeGuidanceWeight scales with gain relative to threshold', () => {
    expect(edgeGuidanceWeight(0.5, 0)).toBe(1);
    expect(edgeGuidanceWeight(-0.05, 0)).toBeLessThan(1);
    expect(edgeGuidanceWeight(-1, 0)).toBe(0.25);
  });

  it('pairedGainEstimate computes paired deltas with sign confidence', () => {
    const { gain, confidence } = pairedGainEstimate([
      { withSkill: 0.8, baseline: 0.5 },
      { withSkill: 0.7, baseline: 0.6 },
      { withSkill: 0.9, baseline: 0.4 },
    ]);
    expect(gain).toBeCloseTo(0.3);
    expect(confidence).toBeCloseTo(1);
    expect(pairedGainEstimate([])).toEqual({ gain: 0, confidence: 0 });
  });

  it('purgeQuarantined hard-deletes stale quarantined skills', async () => {
    const registry = new SkillRegistry(new MemorySkillStore());
    const entry = await seedSkill(registry, 'purge-me');
    await registry.setStatus(entry.id, 'quarantined');
    const purged = await purgeQuarantined(registry, new Date(Date.now() + 1000).toISOString());
    expect(purged).toEqual([entry.id]);
    expect(await registry.count()).toBe(0);
  });
});
