/**
 * Tests for prospective memory (intention registration, trigger matching,
 * firing budgets, pruning) and the usage-analytics helpers.
 */
import { describe, it, expect } from 'vitest';
import { ProspectiveMemory, InMemoryIntentionStore, matchesTrigger } from '../../src/l1/memory/prospective.js';
import { SkillEntrySchema, type SkillEntry } from '../../src/l1/schemas/skill.js';
import { skillInsights, effectivenessMatrix, coRetrievalPatterns, triggerConflicts, recommend } from '../../src/l1/skill-library/usage-analytics.js';
import { nowIso, l1Id } from '../../src/l1/utils.js';

function makeEntry(overrides: {
  id?: string;
  name?: string;
  taskType?: string;
  trigger?: string;
  retrievals?: number;
  applications?: number;
  successes?: number;
  failures?: number;
  status?: SkillEntry['status'];
}): SkillEntry {
  const parsed = SkillEntrySchema.safeParse({
    id: overrides.id ?? l1Id('sk'),
    metadata: {
      name: overrides.name ?? 'test-skill',
      description: 'A skill used by analytics tests with sufficient description.',
      trigger: overrides.trigger ?? 'when deploying services to staging',
      taskType: overrides.taskType,
      tags: [],
    },
    status: overrides.status ?? 'active',
    versions: [{ version: 1, body: 'Do the procedure carefully.', createdAt: nowIso(), digest: l1Id('dg'), changelog: '' }],
    usage: {
      retrievals: overrides.retrievals ?? 0,
      applications: overrides.applications ?? 0,
      successes: overrides.successes ?? 0,
      failures: overrides.failures ?? 0,
      decayedSuccessRate: (overrides.applications ?? 0) === 0 ? 0 : (overrides.successes ?? 0) / (overrides.applications ?? 1),
    },
    createdAt: nowIso(),
    updatedAt: nowIso(),
  });
  if (!parsed.success) throw new Error(`invalid entry: ${parsed.error.message}`);
  return parsed.data;
}

describe('ProspectiveMemory', () => {
  it('fires matching intentions once per episode context', async () => {
    const store = new InMemoryIntentionStore();
    const pm = new ProspectiveMemory(store);
    await pm.register({
      action: 'check that the sandbox flag is enabled before running shell tools',
      trigger: { taskTypeEquals: 'shell-task' },
      priority: 0.9,
    });
    const fired = await pm.fireMatching({ taskType: 'shell-task', taskInput: 'run the script' });
    expect(fired).toHaveLength(1);
    expect(fired[0].matchedOn).toContain('taskType=shell-task');
    expect(fired[0].reminder).toContain('Reminder');
    // Counter incremented exactly once.
    const live = await pm.live();
    expect(live[0].firings).toBe(1);
    expect(await pm.fireMatching({ taskType: 'other' })).toHaveLength(0);
  });

  it('matches text and tag triggers but requires all trigger conditions', async () => {
    expect(matchesTrigger({ textContains: 'kubernetes' }, { taskInput: 'Deploy to Kubernetes cluster' })).toContain('text~');
    expect(matchesTrigger({ hasTag: 'urgent' }, { tags: ['urgent', 'prod'] })).toBe('tag=urgent');
    expect(matchesTrigger({ toolNamed: 'shell' }, { plannedTools: ['shell', 'git'] })).toBe('tool=shell');
    // Empty trigger never fires.
    expect(matchesTrigger({}, { taskType: 'x' })).toBeNull();
    // Non-matching conditions return null.
    expect(matchesTrigger({ taskTypeEquals: 'a', hasTag: 'b' }, { taskType: 'a', tags: [] })).toBeNull();
  });

  it('dedupes identical action+trigger registrations', async () => {
    const store = new InMemoryIntentionStore();
    const pm = new ProspectiveMemory(store);
    const trigger = { taskTypeEquals: 'build' };
    await pm.register({ action: 'verify lockfile freshness before install', trigger });
    await pm.register({ action: 'verify lockfile freshness before install', trigger, priority: 0.9 });
    expect(await store.list()).toHaveLength(1);
    expect((await store.list())[0].priority).toBe(0.9);
  });

  it('respects maxFirings budgets and prunes exhaustions', async () => {
    const store = new InMemoryIntentionStore();
    const pm = new ProspectiveMemory(store, { maxIntentions: 10 });
    await pm.register({
      action: 'rotate the api token before the next deploy run',
      trigger: { taskTypeEquals: 'deploy' },
      maxFirings: 2,
    });
    await pm.fireMatching({ taskType: 'deploy' });
    await pm.fireMatching({ taskType: 'deploy' });
    const third = await pm.fireMatching({ taskType: 'deploy' });
    expect(third).toHaveLength(0);
    expect(await pm.prune()).toBe(1); // exhausted → removed
    expect(await pm.live()).toHaveLength(0);
  });

  it('prunes expired intentions and enforces capacity', async () => {
    const store = new InMemoryIntentionStore();
    const pm = new ProspectiveMemory(store, { maxIntentions: 2 });
    await pm.register({ action: 'expired intention should vanish on prune', trigger: { taskTypeEquals: 'a' }, expiresAt: new Date(Date.now() - 1000).toISOString() });
    // register() prunes eagerly, so the explicit sweep has nothing left to remove.
    expect(await pm.prune()).toBe(0);
    await pm.register({ action: 'first intention about alpha deployments', trigger: { taskTypeEquals: 'a' }, priority: 0.3 });
    await pm.register({ action: 'second intention about beta deployments', trigger: { taskTypeEquals: 'b' }, priority: 0.2 });
    await pm.register({ action: 'third intention about gamma deployments', trigger: { taskTypeEquals: 'c' }, priority: 0.8 });
    await pm.prune();
    expect((await store.list()).length).toBeLessThanOrEqual(2);
  });
});

describe('usage analytics', () => {
  const entries = [
    makeEntry({ name: 'star-skill', taskType: 'deploy', retrievals: 10, applications: 8, successes: 8, failures: 0 }),
    makeEntry({ name: 'flaky-skill', taskType: 'deploy', retrievals: 10, applications: 5, successes: 1, failures: 4, trigger: 'when deploying services to staging' }),
    makeEntry({ name: 'neglected-skill', taskType: 'deploy', retrievals: 0, applications: 0 }),
  ];

  it('ranks insights by value with apply rates', () => {
    const insights = skillInsights(entries);
    expect(insights[0].name).toBe('star-skill');
    expect(insights[0].applyRate).toBeCloseTo(0.8, 3);
    expect(insights[0].value).toBeGreaterThan(0);
    expect(insights.find((i) => i.name === 'neglected-skill')!.value).toBe(0);
  });

  it('builds an effectiveness matrix', () => {
    const cells = effectivenessMatrix(entries);
    expect(cells).toHaveLength(2);
    expect(cells[0].successRate).toBeCloseTo(1, 3);
  });

  it('finds co-retrieval pairs above the threshold', () => {
    const edges = coRetrievalPatterns(
      [
        ['a', 'b', 'c'],
        ['a', 'b'],
        ['a', 'b'],
        ['c', 'd'],
      ],
      2,
    );
    expect(edges).toHaveLength(1);
    expect(edges[0]).toMatchObject({ a: 'a', b: 'b', count: 3 });
  });

  it('detects trigger conflicts between same-scope skills', () => {
    const a = makeEntry({ name: 'skill-alpha', trigger: 'deploy service to staging with canary', applications: 6, successes: 1, failures: 5 });
    const b = makeEntry({ name: 'skill-beta', trigger: 'deploy service to staging with canary checks', applications: 6, successes: 6, failures: 0 });
    const conflicts = triggerConflicts([a, b], 0.6);
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0].overlap).toBeGreaterThan(0.6);
    expect(conflicts[0].severity).toBe('high');
  });

  it('emits recommendations for neglected, starred and conflicting skills plus gaps', () => {
    const recs = recommend(entries, { retrievalEpoch: 20, taskTypesSeen: ['deploy', 'db-migrate'] });
    const kinds = recs.map((r) => r.kind);
    expect(kinds).toContain('prune-neglected');
    expect(kinds).toContain('promote-star');
    expect(kinds).toContain('generate-for-gap');
    expect(recs.find((r) => r.kind === 'generate-for-gap')!.detail).toContain('db-migrate');
    expect(recs.every((r) => r.priority > 0 && r.priority <= 1)).toBe(true);
  });
});
