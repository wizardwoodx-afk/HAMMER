/**
 * Agent event-streaming spec: agent + controller events flow over the core
 * EventBus in the shapes declared by AgentEventMap (Electron IPC contract).
 */
import { describe, expect, it } from 'vitest';
import { makeAgentWorld } from './helpers.js';
import {
  RecursiveImprovementController,
  defaultL1Runner,
  type AgentEventMap,
} from '../../src/agent/index.js';

describe('agent event streaming', () => {
  it('agent.task.completed payloads match the AgentEventMap contract', async () => {
    const { agent } = await makeAgentWorld({
      scripts: [{ match: 'contract task', text: 'contract answer' }],
    });
    await agent.start();
    const payloads: AgentEventMap['agent.task.completed'][] = [];
    agent.bus.subscribe('agent.task.completed', (e) => {
      const env = e as { payload: AgentEventMap['agent.task.completed'] };
      payloads.push(env.payload);
    });
    const result = await agent.runTask({ taskType: 'spec', input: 'contract task', taskId: 'c1' });
    expect(payloads).toHaveLength(1);
    expect(payloads[0]).toMatchObject({
      taskId: 'c1',
      episodeId: result.episodeId,
      outcome: 'success',
    });
    expect(typeof payloads[0]!.durationMs).toBe('number');
    expect(payloads[0]!.l1).toHaveProperty('skillsCreated');
    await agent.shutdown();
  });

  it('improvement cycle events carry gate verdicts to subscribers', async () => {
    const { agent, bus } = await makeAgentWorld();
    await agent.start();
    const events: Array<{ accepted: boolean; gate?: { verdict: string } }> = [];
    bus.subscribe('agent.improvement.completed', (e) => {
      events.push((e as { payload: { accepted: boolean; gate?: { verdict: string } } }).payload);
    });
    const controller = new RecursiveImprovementController({
      agent,
      gate: agent.gate,
      bus,
      runners: { l1: defaultL1Runner({ agent, gate: agent.gate }) },
    });
    await controller.runCycle('l1');
    expect(events).toHaveLength(1);
    expect(events[0]!.gate?.verdict).toBeTruthy();
    await agent.shutdown();
  });

  it('bus stats remain consistent after a burst of tasks (no dropped events)', async () => {
    const { agent, bus } = await makeAgentWorld({
      scripts: [{ match: 'burst', text: 'burst answer' }],
    });
    await agent.start();
    let completed = 0;
    bus.subscribe('agent.task.completed', () => { completed++; });
    for (let i = 0; i < 3; i++) {
      await agent.runTask({ taskType: 'spec', input: `burst ${i}` });
    }
    expect(completed).toBe(3);
    const stats = bus.stats();
    expect(stats.dropped).toBe(0);
    expect(stats.deadLetters).toBe(0);
    await agent.shutdown();
  });
});
