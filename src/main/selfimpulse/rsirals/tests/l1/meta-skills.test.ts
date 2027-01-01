/**
 * Tests for Skill∞ meta-skills: config gating, meta-reflection application
 * (merges/deprecations/meta-skill creation), heuristic meta-reflection.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { SkillRegistry } from '../../src/l1/skill-library/registry.js';
import { MemorySkillStore } from '../../src/l1/skill-library/store.js';
import { SkillUsageTracker } from '../../src/l1/skill-library/usage.js';
import {
  MetaSkillManager,
  heuristicMetaReflection,
  isMetaOperationAllowed,
} from '../../src/l1/skill-library/meta.js';
import { SkillCandidateSchema } from '../../src/l1/schemas/reflection.js';
import { candidateJson, FakeModelClient } from './fakes.js';

async function seed(registry: SkillRegistry, name: string) {
  const parsed = SkillCandidateSchema.safeParse(candidateJson({ name }));
  const entry = await registry.createFromCandidate(parsed.data!, ['ep_1']);
  await registry.setStatus(entry.id, 'active');
  return registry.get(entry.id);
}

describe('MetaSkillManager gating', () => {
  let registry: SkillRegistry;
  let manager: MetaSkillManager;
  beforeEach(() => {
    registry = new SkillRegistry(new MemorySkillStore());
    manager = new MetaSkillManager(registry, null, { enabled: false });
  });

  it('is disabled by default and no-ops reflection', async () => {
    await seed(registry, 'some-skill');
    const outcome = await manager.reflect(await new SkillUsageTracker(registry).report(), []);
    expect(outcome.applied).toBe(false);
    expect(outcome.notes.join(' ')).toContain('disabled');
    await expect(
      manager.createMetaSkill({ name: 'meta-nope', description: 'x', trigger: 'y', procedure: 'z', metaOperation: 'filter' }),
    ).rejects.toThrow(/disabled/);
  });

  it('blocks generate-mutation unless allowGenerationMutation', async () => {
    const enabled = new MetaSkillManager(registry, null, { enabled: true });
    await expect(
      enabled.createMetaSkill({
        name: 'meta-generate',
        description: 'Rewrite generation prompts.',
        trigger: 'when generating',
        procedure: 'Adjust the extraction prompt to require evidence quotes.',
        metaOperation: 'generate',
      }),
    ).rejects.toThrow(/allowGenerationMutation/);
    const permissive = new MetaSkillManager(registry, null, { enabled: true, allowGenerationMutation: true });
    const created = await permissive.createMetaSkill({
      name: 'meta-generate-2',
      description: 'Rewrite generation prompts.',
      trigger: 'when generating',
      procedure: 'Adjust the extraction prompt to require evidence quotes.',
      metaOperation: 'generate',
    });
    expect(created.metadata.isMeta).toBe(true);
    expect(created.metadata.origin).toBe('meta');
    expect(created.status).toBe('active');
    expect(created.versions[0].body).toContain('Meta-skill');
    expect(isMetaOperationAllowed({ enabled: true, maxMetaSkills: 8, allowGenerationMutation: false }, 'filter')).toBe(true);
    expect(isMetaOperationAllowed({ enabled: true, maxMetaSkills: 8, allowGenerationMutation: false }, 'generate')).toBe(false);
  });

  it('caps the number of meta-skills', async () => {
    const mgr = new MetaSkillManager(registry, null, { enabled: true, maxMetaSkills: 1 });
    await mgr.createMetaSkill({ name: 'meta-a', description: 'first meta skill here', trigger: 't', procedure: 'p', metaOperation: 'filter' });
    await expect(
      mgr.createMetaSkill({ name: 'meta-b', description: 'second meta skill here', trigger: 't', procedure: 'p', metaOperation: 'filter' }),
    ).rejects.toThrow();
  });
});

describe('MetaSkillManager.reflect', () => {
  let registry: SkillRegistry;
  let tracker: SkillUsageTracker;
  beforeEach(async () => {
    registry = new SkillRegistry(new MemorySkillStore());
    tracker = new SkillUsageTracker(registry);
  });

  it('applies model-proposed deprecations and merges when enabled', async () => {
    const a = await seed(registry, 'duplicate-skill-one');
    const b = await seed(registry, 'duplicate-skill-two');
    const model = new FakeModelClient();
    model.replyWithText = JSON.stringify({
      merge: [],
      deprecate: ['duplicate-skill-two'],
      metaSkill: {
        name: 'meta-demote-failing',
        description: 'Deprecate skills with three consecutive failures.',
        trigger: 'during periodic reflection',
        procedure: '1. Collect failure streaks. 2. Deprecate skills failing 3+ times.',
        metaOperation: 'filter',
      },
    });
    const manager = new MetaSkillManager(registry, model as never, { enabled: true });
    const outcome = await manager.reflect(await tracker.report(), ['http:429']);
    expect(outcome.applied).toBe(true);
    expect(outcome.deprecations).toEqual(['duplicate-skill-two']);
    expect((await registry.get(b.id)).status).toBe('deprecated');
    expect(await registry.byName('meta-demote-failing')).not.toBeNull();
    expect(a.status).toBe('active');
  });

  it('applies merges by marking losers as merged', async () => {
    await seed(registry, 'winner-skill');
    await seed(registry, 'loser-skill');
    const model = new FakeModelClient();
    model.replyWithText = JSON.stringify({
      merge: [{ from: ['loser-skill'], into: 'winner-skill' }],
      deprecate: [],
      metaSkill: null,
    });
    const manager = new MetaSkillManager(registry, model as never, { enabled: true });
    const outcome = await manager.reflect(await tracker.report(), []);
    expect(outcome.applied).toBe(true);
    const loser = await registry.byName('loser-skill');
    expect(loser!.status).toBe('merged');
    expect(loser!.supersededBy).toBe((await registry.byName('winner-skill'))!.id);
  });

  it('records notes when the model output is unusable', async () => {
    await seed(registry, 'whatever-skill');
    const model = new FakeModelClient();
    model.replyWithText = 'definitely not json';
    const manager = new MetaSkillManager(registry, model as never, { enabled: true });
    const outcome = await manager.reflect(await tracker.report(), []);
    expect(outcome.applied).toBe(true);
    expect(outcome.notes.join(' ')).toContain('JSON error');
  });

  it('uses heuristic meta-reflection without a model', async () => {
    const weak = await seed(registry, 'weak-skill');
    const current = await registry.get(weak.id);
    await registry.put({
      ...current,
      usage: { ...current.usage, applications: 12, successes: 1, failures: 11, decayedSuccessRate: 0.1 },
    });
    const manager = new MetaSkillManager(registry, null, { enabled: true });
    const outcome = await manager.reflect(await tracker.report(), []);
    expect(outcome.applied).toBe(true);
    expect(outcome.deprecations).toContain('weak-skill');
    expect(outcome.notes.join(' ')).toContain('heuristic');
  });

  it('metaSkillsFor returns active meta-skills per operation', async () => {
    const mgr = new MetaSkillManager(registry, null, { enabled: true });
    await mgr.createMetaSkill({ name: 'meta-filter-x', description: 'filter helper meta skill', trigger: 't', procedure: 'p', metaOperation: 'filter' });
    await mgr.createMetaSkill({ name: 'meta-update-x', description: 'update helper meta skill', trigger: 't', procedure: 'p', metaOperation: 'update' });
    expect((await mgr.metaSkillsFor('filter')).map((e) => e.metadata.name)).toEqual(['meta-filter-x']);
    expect(await mgr.metaSkillsFor('generate')).toEqual([]);
  });
});

describe('heuristicMetaReflection (pure)', () => {
  it('deprecates never-used and low-success skills, merges same-prefix skills', () => {
    const report = {
      generatedAt: 'now',
      skills: [
        { id: '1', name: 'never-used-skill', status: 'active', retrievals: 0, applications: 0, successRate: 0, decayedSuccessRate: 0, meanRolloutGain: 0 },
        { id: '2', name: 'weak-http-skill', status: 'active', retrievals: 10, applications: 10, successes: 1, failures: 9, successRate: 0.1, decayedSuccessRate: 0.1, meanRolloutGain: -0.1 },
        { id: '5', name: 'weak-shell-skill', status: 'active', retrievals: 10, applications: 10, successes: 1, failures: 9, successRate: 0.1, decayedSuccessRate: 0.1, meanRolloutGain: -0.1 },
        { id: '6', name: 'weak-git-skill', status: 'active', retrievals: 10, applications: 10, successes: 1, failures: 9, successRate: 0.1, decayedSuccessRate: 0.1, meanRolloutGain: -0.1 },
        { id: '3', name: 'parse-html-table-fast', status: 'active', retrievals: 10, applications: 10, successes: 9, failures: 1, successRate: 0.9, decayedSuccessRate: 0.9, meanRolloutGain: 0.4 },
        { id: '4', name: 'parse-html-table-slow', status: 'active', retrievals: 10, applications: 10, successes: 8, failures: 2, successRate: 0.8, decayedSuccessRate: 0.8, meanRolloutGain: 0.3 },
      ],
      totalApplications: 50,
      librarySuccessRate: 20 / 50,
      neverUsed: 1,
    };
    const outcome = heuristicMetaReflection(report as never);
    expect(outcome.deprecations).toContain('never-used-skill');
    expect(outcome.deprecations).toContain('weak-http-skill');
    expect(outcome.deprecations).not.toContain('parse-html-table-fast');
    expect(outcome.merges.length).toBeGreaterThan(0);
    expect(outcome.metaSkill).not.toBeNull();
    expect(outcome.metaSkill!.metaOperation).toBe('filter');
  });

  it('proposes no meta-skill when success rates are healthy', () => {
    const report = {
      generatedAt: 'now',
      skills: [
        { id: '1', name: 'good-skill', status: 'active', retrievals: 10, applications: 10, successes: 9, failures: 1, successRate: 0.9, decayedSuccessRate: 0.9, meanRolloutGain: 0.4 },
      ],
      totalApplications: 10,
      librarySuccessRate: 0.9,
      neverUsed: 0,
    };
    expect(heuristicMetaReflection(report as never).metaSkill).toBeNull();
  });
});
