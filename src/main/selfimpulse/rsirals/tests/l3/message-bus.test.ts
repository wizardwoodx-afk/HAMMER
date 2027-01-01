// Spec: message bus routing + budgets.

import { describe, expect, it } from 'vitest';
import { MessageBus } from '../../src/l3/teams/message-bus.js';
import { buildChainTopology, buildDebateTopology } from '../../src/l3/teams/topology.js';
import { BudgetExceededError } from '../../src/l3/errors.js';

const BUDGET = { maxMessages: 10, maxRounds: 3, maxTokens: 500 };

describe('MessageBus', () => {
  it('respects canMessage from topology edges and role specs', () => {
    const bus = new MessageBus(buildChainTopology(), BUDGET);
    expect(bus.canSend('planner', 'executor')).toBe(true);
    expect(bus.canSend('planner', 'synthesizer')).toBe(false);
    expect(bus.canSend('executor', 'critic')).toBe(true);
  });

  it('records messages and accumulates tokens', () => {
    const bus = new MessageBus(buildChainTopology(), BUDGET);
    const m = bus.record('planner', 'executor', 'here is the plan'.repeat(4), 'plan', 1);
    expect(m.round).toBe(1);
    expect(bus.state().messagesSent).toBe(1);
    expect(bus.state().tokensSpent).toBeGreaterThan(0);
  });

  it('throws BudgetExceededError past maxMessages', () => {
    const bus = new MessageBus(buildChainTopology(), { maxMessages: 2, maxRounds: 5, maxTokens: 1000 });
    bus.record('planner', 'executor', 'a', 'task', 1);
    bus.record('executor', 'critic', 'b', 'draft', 1);
    expect(() => bus.record('critic', 'synthesizer', 'c', 'critique', 1)).toThrow(BudgetExceededError);
  });

  it('throws BudgetExceededError past maxRounds', () => {
    const bus = new MessageBus(buildChainTopology(), { maxMessages: 10, maxRounds: 1, maxTokens: 1000 });
    expect(() => bus.record('planner', 'executor', 'a', 'task', 2)).toThrow(BudgetExceededError);
  });

  it('throws BudgetExceededError past maxTokens', () => {
    const bus = new MessageBus(buildChainTopology(), { maxMessages: 10, maxRounds: 5, maxTokens: 10 });
    expect(() => bus.record('planner', 'executor', 'a very long message that exceeds the tiny token cap for sure', 'task', 1))
      .toThrow(BudgetExceededError);
  });

  it('historyFor assembles role-specific conversation', () => {
    const bus = new MessageBus(buildChainTopology(), BUDGET);
    bus.record('planner', 'executor', 'plan for you', 'plan', 1);
    bus.record('executor', 'critic', 'draft done', 'draft', 1);
    const hist = bus.historyFor('executor');
    expect(hist).toContain('plan for you');
    expect(hist).not.toContain('draft done'); // addressed to critic, not executor
  });

  it('finalAnswer returns the last answer-role message', () => {
    const bus = new MessageBus(buildChainTopology(), BUDGET);
    bus.record('executor', 'critic', 'draft', 'draft', 1);
    bus.record('critic', 'synthesizer', 'fix applied', 'critique', 1);
    bus.record('synthesizer', 'bus', 'FINAL: 42', 'answer', 2);
    expect(bus.finalAnswer(['synthesizer'])).toBe('FINAL: 42');
  });

  it('messagesBetween returns bidirectional round traffic', () => {
    const bus = new MessageBus(buildChainTopology(), BUDGET);
    bus.record('planner', 'executor', 'go', 'task', 1);
    expect(bus.messagesBetween('planner', 'executor', 1)).toHaveLength(1);
    expect(bus.messagesBetween('planner', 'executor', 2)).toHaveLength(0);
  });

  it('setTopology swaps routing at runtime', () => {
    const bus = new MessageBus(buildChainTopology(), BUDGET);
    bus.setTopology(buildDebateTopology());
    expect(bus.canSend('debater_a', 'judge')).toBe(true);
  });
});
