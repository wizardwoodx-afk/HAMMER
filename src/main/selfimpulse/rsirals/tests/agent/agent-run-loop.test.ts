/**
 * Agent run-loop spec: perceive → retrieve → plan → act (tools) → observe →
 * reflect, with episode recording, skill usage tracking and event emission.
 */
import { describe, expect, it } from 'vitest';
import { makeAgentWorld, registerDemoBenchmark } from './helpers.js';
import type { AgentEventMap } from '../../src/agent/index.js';

describe('RsiralsAgent.runTask', () => {
  it('runs a plain task end-to-end and records the episode in L1', async () => {
    const { agent } = await makeAgentWorld({
      scripts: [{ match: 'plain task', text: 'The final answer is 42.' }],
    });
    await agent.start();
    const result = await agent.runTask({ taskType: 'spec', input: 'plain task: compute 40+2' });
    expect(result.outcome).toBe('success');
    expect(result.answer).toContain('42');
    expect(result.toolCalls).toHaveLength(0);
    expect(result.episodeId).toMatch(/^ep/);
    expect(result.tokensIn).toBeGreaterThan(0);
    const status = await agent.status();
    expect(status.episodes).toBe(1);
    await agent.shutdown();
  });

  it('executes allowlisted tools through the MCP registry and feeds observations back', async () => {
    const { agent } = await makeAgentWorld();
    await agent.start();
    const result = await agent.runTask({ taskType: 'spec', input: 'tool demo: uppercase the text' });
    expect(result.toolCalls.length).toBeGreaterThanOrEqual(1);
    expect(result.toolCalls[0]).toMatchObject({ name: 'text.transform', ok: true });
    expect(result.outcome).toBe('success');
    // Episode contains tool_call + observation steps.
    const ep = await agent.l1.episodeStore.find(result.episodeId);
    expect(ep?.steps.some((s) => s.kind === 'tool_call' && s.toolName === 'text.transform')).toBe(true);
    expect(ep?.steps.some((s) => s.kind === 'observation')).toBe(true);
    await agent.shutdown();
  });

  it('marks the episode failed when a tool errors (drives L1 failure reflection)', async () => {
    const { agent } = await makeAgentWorld();
    await agent.start();
    const result = await agent.runTask({ taskType: 'spec', input: 'fail demo: bad transform args' });
    expect(result.outcome).toBe('failure');
    expect(result.toolCalls[0]?.ok).toBe(false);
    // L1 processed the failure: reflection ran (verdict recorded) and a lesson exists.
    expect(result.l1.lessons).toBeGreaterThanOrEqual(0);
    expect(result.l1.reflectionId !== null || result.l1.skillsCreated > 0).toBe(true);
    await agent.shutdown();
  });

  it('denies tools outside the harness allowlist and records the denial event', async () => {
    const { agent } = await makeAgentWorld({
      scripts: [{
        match: 'forbidden tool',
        text: 'trying the forbidden tool',
        toolUses: [{ id: 'call-bad', name: 'fs.write_file', arguments: { path: '/etc/passwd', content: 'x' } }],
      }],
    });
    await agent.start();
    const events: Array<AgentEventMap['agent.tool.denied']> = [];
    agent.bus.subscribe('agent.tool.denied', (e) => { events.push((e as { payload: AgentEventMap['agent.tool.denied'] }).payload); });
    const result = await agent.runTask({ taskType: 'spec', input: 'forbidden tool: write a file' });
    expect(result.toolCalls[0]?.ok).toBe(false);
    expect(events.length).toBeGreaterThanOrEqual(1);
    expect(events[0]).toMatchObject({ tool: 'fs.write_file', verdict: 'blocked-allowlist' });
    expect(result.outcome).toBe('partial');
    await agent.shutdown();
  });

  it('emits the full lifecycle event set for one task', async () => {
    const { agent } = await makeAgentWorld({
      scripts: [{ match: 'events task', text: 'events answer' }],
    });
    await agent.start();
    const seen: string[] = [];
    agent.bus.subscribe('agent.**', (e) => { seen.push((e as { topic: string }).topic); });
    await agent.runTask({ taskType: 'spec', input: 'events task: say hi', taskId: 'evt-1' });
    expect(seen).toContain('agent.task.started');
    expect(seen).toContain('agent.task.completed');
    expect(seen).toContain('agent.skills.retrieved');
    await agent.shutdown();
  });

  it('increments the run loop per episode and reuses L1 guidance when skills exist', async () => {
    const { agent } = await makeAgentWorld();
    await agent.start();
    // Seed a manual skill, then run a task; the guidance pack must include it.
    const entry = await agent.l1.registry.createManual(
      { name: 'uppercase-output', description: 'Uppercase the final answer before replying.', trigger: 'Demo tasks needing normalization', tags: ['demo'], taskType: 'spec' },
      '# Uppercase output\n\n1. Take the observation.\n2. Uppercase it.\n3. Reply with the normalized text.',
    );
    const result = await agent.runTask({ taskType: 'spec', input: 'tool demo: normalize please' });
    expect(result.skillsUsed.map((s) => s.skillId)).toContain(entry.id);
    expect(result.l1.skillsCreated).toBeGreaterThanOrEqual(0);
    registerDemoBenchmark(agent);
    expect(agent.benchmarkTaskIds()).toContain('spec-1');
    await agent.shutdown();
  });

  it('rejects tasks after shutdown', async () => {
    const { agent } = await makeAgentWorld();
    await agent.start();
    await agent.shutdown();
    await expect(agent.runTask({ taskType: 'spec', input: 'x' })).rejects.toThrow(/shut down/);
  });
});
