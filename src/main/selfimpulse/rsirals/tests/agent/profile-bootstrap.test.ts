/**
 * Profile bootstrap spec: bundle validation, idempotent seeding, harness swap
 * for untouched default agents, improvement-override reporting, and
 * fail-closed rejection of malformed profiles.
 */
import { describe, expect, it } from 'vitest';
import { makeAgentWorld } from './helpers.js';
import {
  validateProfile,
  bootstrapProfile,
  describeBootstrapReport,
  ProfileBootstrapError,
  getProfile,
  listProfiles,
} from '../../src/agent/index.js';

describe('profile bootstrap', () => {
  it('every shipped profile validates', () => {
    for (const p of listProfiles()) {
      expect(() => validateProfile(getProfile(p.id))).not.toThrow();
    }
  });

  it('rejects malformed bundles (bad workflow, short seeds, dup tasks)', () => {
    const broken = getProfile('coding-agent');
    const bad = {
      ...broken,
      harness: { ...broken.harness, workflow: broken.harness.workflow.map((n) => ({ ...n, id: n.id === 'perceive-1' ? 'act-4' : n.id })) },
      skillSeeds: [{ ...broken.skillSeeds[0]!, body: 'short', name: 'Bad Name', tags: [] }],
    };
    expect(() => validateProfile(bad as typeof broken)).toThrow(ProfileBootstrapError);
    const dup = {
      ...broken,
      l2Tasks: [
        { ...broken.l2Tasks[0]! },
        { ...broken.l2Tasks[0]! },
      ],
    };
    expect(() => validateProfile(dup as typeof broken)).toThrow(/duplicated/);
  });

  it('applies a profile to a fresh agent: harness swap + skills + benchmarks (idempotent)', async () => {
    const { agent } = await makeAgentWorld();
    await agent.start();
    const profile = getProfile('ops-agent');
    const first = await bootstrapProfile(agent, profile);
    expect(first.harnessApplied).toBe(true);
    expect(agent.harness.id).toBe('rsirals-ops');
    expect(first.skillsSeeded).toHaveLength(profile.skillSeeds.length);
    expect(first.benchmarksRegistered).toContain('ops-core');
    expect(agent.benchmarkTaskIds()).toContain('ops-1');

    // Re-running seeds nothing new (idempotent) and keeps the harness.
    const second = await bootstrapProfile(agent, profile);
    expect(second.skillsSeeded).toHaveLength(0);
    expect(second.skillsSkipped).toHaveLength(profile.skillSeeds.length);
    expect(second.harnessApplied).toBe(false);
    expect(describeBootstrapReport(second)).toContain('skills=0 seeded');
    await agent.shutdown();
  });

  it('keeps a profile harness the agent already evolved beyond (no downgrade)', async () => {
    const { agent } = await makeAgentWorld();
    await agent.start();
    const profile = getProfile('research-agent');
    // Agent is running the built-in default (origin 'builtin') → swap happens.
    expect(agent.harness.metadata.origin).toBe('builtin');
    await bootstrapProfile(agent, profile);
    expect(agent.harness.id).toBe('rsirals-research');
    // A second profile application must not silently swap again.
    const report = await bootstrapProfile(agent, getProfile('coding-agent'));
    expect(report.harnessApplied).toBe(false);
    expect(agent.harness.id).toBe('rsirals-research');
    await agent.shutdown();
  });

  it('records improvement overrides for the controller config', async () => {
    const { agent } = await makeAgentWorld();
    await agent.start();
    const report = await bootstrapProfile(agent, getProfile('ops-agent'));
    expect(report.improvementApplied.l1EveryEpisodes).toBe(3);
    expect(report.improvementApplied.l2MinNewSkills).toBe(2);
    await agent.shutdown();
  });
});
