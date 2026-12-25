// Spec: SubAgentTeam rollouts — scripted model, trace recording, budgets.

import { describe, expect, it } from 'vitest';
import { SubAgentTeam, defaultJudge } from '../../src/l3/teams/sub-agent-team.js';
import { buildChainTopology, buildDebateTopology } from '../../src/l3/teams/topology.js';
import { FakeModelClient, makeBus, makeTask } from './helpers.js';
import { MemoryEpisodeStore } from '../../src/l3/teams/rollout-recorder.js';

const BUDGET = { maxMessages: 32, maxRounds: 1, maxTokens: 5000 };

function makeTeam(model: FakeModelClient, budget = BUDGET, episodes?: MemoryEpisodeStore) {
  return new SubAgentTeam(buildChainTopology(), model, makeBus(), { budget }, defaultJudge, episodes);
}

describe('SubAgentTeam', () => {
  it('runs a scripted rollout and records the full message trace', async () => {
    const model = new FakeModelClient([
      'Step 1: plan the sum of primes. Step 2: enumerate. Plan ready.',
      'Executing: 2+3+5+7+11+13+17+19+23+29 = 129',
      'Critique: arithmetic verified, all primes included.',
      'FINAL: the sum of the first ten prime numbers is 129',
    ]);
    const store = new MemoryEpisodeStore();
    const team = makeTeam(model, BUDGET, store);
    const task = makeTask({ expected: 'sum of the first ten prime numbers is 129' });
    const result = await team.run({ taskId: task.id, taskDescription: task.description, expected: task.expected });

    expect(result.messages.length).toBeGreaterThanOrEqual(4);
    expect(result.answer).toContain('129');
    expect(result.outcome.success).toBe(true);
    expect(result.outcome.score).toBeGreaterThan(0.5);
    expect(result.tokensSpent).toBe(result.messages.reduce((a, m) => a + m.tokens, 0));
    expect(result.durationMs).toBeGreaterThanOrEqual(0);
    expect(await store.query({})).toHaveLength(1);
  });

  it('emits rollout start/end events with token accounting', async () => {
    const bus = makeBus();
    const events: string[] = [];
    bus.on('l3/team.rollout.start', () => events.push('start'));
    bus.on('l3/team.rollout.end', (p) => events.push(`end:${p.tokens}`));
    const team = new SubAgentTeam(buildChainTopology(), new FakeModelClient(), bus, { budget: BUDGET });
    await team.run({ taskId: 't1', taskDescription: 'anything' });
    expect(events[0]).toBe('start');
    expect(events[1]).toMatch(/^end:\d+$/);
  });

  it('truncates when the message budget binds', async () => {
    const model = new FakeModelClient(); // infinite scripted fallback
    const team = makeTeam(model, { maxMessages: 3, maxRounds: 4, maxTokens: 99999 });
    const result = await team.run({ taskId: 't1', taskDescription: 'x' });
    expect(result.messages.length).toBeLessThanOrEqual(3);
    expect(['messages', 'rounds']).toContain(result.truncatedReason);
  });

  it('honors per-role prompt templates from the topology', async () => {
    const model = new FakeModelClient();
    const topology = buildChainTopology();
    const team = new SubAgentTeam(
      { ...topology, templates: [{ id: 't1', role: 'planner', template: 'CUSTOM-{task}-TEMPLATE' }] },
      model, makeBus(), { budget: BUDGET },
    );
    await team.run({ taskId: 't1', taskDescription: 'hello' });
    expect(model.calls[0].messages[0].content).toContain('CUSTOM-hello-TEMPLATE');
  });

  it('runs the debate topology end-to-end', async () => {
    const model = new FakeModelClient();
    const team = new SubAgentTeam(buildDebateTopology(), model, makeBus(), { budget: BUDGET });
    const result = await team.run({ taskId: 't1', taskDescription: 'is 129 prime?' });
    expect(result.workflowId).toBe('debate');
    expect(result.messages.some((m) => m.from === 'judge')).toBe(true);
  });

  it('aborts cleanly when the signal is pre-cancelled', async () => {
    const team = makeTeam(new FakeModelClient());
    const controller = new AbortController();
    controller.abort();
    await expect(team.run({ taskId: 't1', taskDescription: 'x' }, controller.signal)).rejects.toThrow();
  });

  it('defaultJudge scores keyword overlap against expected answers', () => {
    const v = defaultJudge(
      { taskId: 't', taskDescription: 'x', expected: 'the quick brown fox jumps' },
      'A QUICK brown FOX jumped around',
      [],
    );
    expect(v.success).toBe(true);
    expect(v.score).toBeGreaterThan(0.5);
    const miss = defaultJudge({ taskId: 't', taskDescription: 'x', expected: 'quantum entanglement principle' }, 'nothing relevant', []);
    expect(miss.success).toBe(false);
  });
});
