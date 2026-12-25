/**
 * L1 reflection integration through the agent: failed episodes create skills,
 * skills are retrievable as guidance packs, and usage observations feed SAGE.
 */
import { describe, expect, it } from 'vitest';
import { makeAgentWorld } from './helpers.js';

describe('agent ↔ L1 reflection', () => {
  it('a failed tool episode produces a validated skill in the library', async () => {
    const { agent } = await makeAgentWorld();
    await agent.start();
    const result = await agent.runTask({ taskType: 'spec', input: 'fail demo: bad transform args' });
    const skills = await agent.l1.registry.list();
    expect(skills.length).toBeGreaterThanOrEqual(1);
    const skill = skills[0]!;
    expect(skill.metadata.name).toBe('validate-tool-arguments');
    // SAGE Save policy: validated candidates are stored as draft and promoted
    // to active once evidence accumulates (either state is valid post-save).
    expect(['draft', 'active']).toContain(skill.status);
    expect(skill.versions[0]!.evidenceEpisodes).toContain(result.episodeId);
    await agent.shutdown();
  });

  it('repeated identical episodes merge evidence instead of duplicating skills', async () => {
    const { agent } = await makeAgentWorld();
    await agent.start();
    await agent.runTask({ taskType: 'spec', input: 'fail demo: bad transform args (1)' });
    const afterFirst = await agent.l1.registry.count();
    await agent.runTask({ taskType: 'spec', input: 'fail demo: bad transform args (2)' });
    const afterSecond = await agent.l1.registry.count();
    expect(afterSecond).toBe(afterFirst); // dedupe by candidate extractor
    await agent.shutdown();
  });

  it('prepareGuidance includes the created skill in the pack and prompt prefix', async () => {
    const { agent } = await makeAgentWorld();
    await agent.start();
    await agent.runTask({ taskType: 'spec', input: 'fail demo: bad transform args' });
    const { pack, promptPrefix } = await agent.l1.prepareGuidance('bad transform args', 'spec');
    expect(pack.skills.some((s) => s.name === 'validate-tool-arguments')).toBe(true);
    expect(promptPrefix).toContain('validate-tool-arguments');
    await agent.shutdown();
  });

  it('skill usage observations advance the SAGE usage stats', async () => {
    const { agent } = await makeAgentWorld();
    await agent.start();
    const skill = await agent.l1.registry.createManual(
      { name: 'always-validate', description: 'Validate inputs before any tool invocation.', trigger: 'Any tool use', tags: ['tools'] },
      '# Validate inputs\n\n1. Read the schema. 2. Validate. 3. Call.',
    );
    await agent.l1.recordSkillUsage({ skillId: skill.id, applied: true, success: true, episodeId: 'ep-x' });
    const entry = await agent.l1.registry.get(skill.id);
    expect(entry.usage.retrievals).toBeGreaterThanOrEqual(1);
    expect(entry.usage.successes).toBeGreaterThanOrEqual(1);
    await agent.shutdown();
  });

  it('status() reports episodes + skills + harness version', async () => {
    const { agent } = await makeAgentWorld();
    await agent.start();
    await agent.runTask({ taskType: 'spec', input: 'fail demo: bad transform args' });
    const status = await agent.status();
    expect(status.episodes).toBe(1);
    expect(status.skills).toBeGreaterThanOrEqual(1);
    expect(status.harnessVersion).toBe(1);
    expect(status.evolutionEnabled).toBe(true);
    expect(status.championId).not.toBeNull();
    await agent.shutdown();
  });
});
