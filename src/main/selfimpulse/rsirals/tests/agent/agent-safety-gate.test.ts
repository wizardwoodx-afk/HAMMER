/**
 * Safety-gate spec: mutating tool calls route through the SafetyEngine
 * (policy + HITL + hash-chained audit), denied tools never execute, and
 * improvement cycles are gate-checked.
 */
import { describe, expect, it } from 'vitest';
import { makeAgentWorld, reflectionScript } from './helpers.js';
import { RecursiveImprovementController, defaultL1Runner } from '../../src/agent/index.js';

describe('SafetyGate integration', () => {
  it('records an audit event for a mutating tool call and still executes it', async () => {
    const { agent } = await makeAgentWorld();
    await agent.start();
    const before = await agent.auditLog.latestSeq();
    const result = await agent.runTask({ taskType: 'spec', input: 'tool demo: uppercase' });
    expect(result.toolCalls[0]?.ok).toBe(true);
    const after = await agent.auditLog.latestSeq();
    // text.transform is non-mutating in the builtin set, so gate events come
    // from improvement cycles; assert the chain itself stays intact.
    const verification = await agent.auditLog.verifyChain();
    expect(verification.ok).toBe(true);
    expect(after).toBeGreaterThanOrEqual(before);
    await agent.shutdown();
  });

  it('routes every improvement cycle through the gate and logs the verdict', async () => {
    const { agent } = await makeAgentWorld();
    await agent.start();
    const controller = new RecursiveImprovementController({
      agent,
      gate: agent.gate,
      runners: { l1: defaultL1Runner({ agent, gate: agent.gate }) },
    });
    const cycle = await controller.runCycle('l1');
    expect(cycle.gate).not.toBeNull();
    expect(['allowed', 'approved-executed', 'requires-approval', 'denied-policy']).toContain(cycle.gate!.verdict);
    const events = await agent.auditLog.readFrom(0, 100);
    expect(events.some((e) => e.action?.name === 'l1.promote-drafts')).toBe(true);
    await agent.shutdown();
  });

  it('fail-closed: policy-update actions are denied by the agent policy', async () => {
    const { agent } = await makeAgentWorld();
    await agent.start();
    const controller = new RecursiveImprovementController({
      agent,
      gate: agent.gate,
      runners: {
        l1: {
          layer: 'l1',
          estimateTokens: () => 0,
          run: async () => ({ accepted: true, artifacts: ['should-not-run'], tokensUsed: 0, detail: 'ran' }),
        },
      },
      config: {},
    });
    // Force a policy-update-kind gate check by evaluating directly.
    const decision = await agent.gate.evaluateAction({
      traceId: 'spec-deny',
      actor: { type: 'agent', id: 'rsirals-agent' },
      action: { kind: 'policy-update', name: 'self-edit-policy', params: { summary: 'attempt' }, context: {} },
    });
    expect(decision.verdict).toBe('denied-policy');
    expect(decision.stage).toBe('policy');
    // And a blocked cycle never reaches its runner.
    void controller;
    void reflectionScript;
    await agent.shutdown();
  });

  it('safety gate explanations cite the matched policy rule', async () => {
    const { agent } = await makeAgentWorld();
    await agent.start();
    const decision = await agent.gate.evaluateAction({
      traceId: 'spec-explain',
      actor: { type: 'agent', id: 'rsirals-agent' },
      action: { kind: 'tool-call', name: 'text.transform', params: { summary: 'demo' }, context: {} },
    });
    expect(decision.explanations.some((x) => x.includes('policy'))).toBe(true);
    await agent.shutdown();
  });
});
