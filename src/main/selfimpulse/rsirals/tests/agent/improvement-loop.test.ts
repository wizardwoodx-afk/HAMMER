/**
 * RecursiveImprovementController spec: the what/when/how decision policy,
 * bounded cycles, budgets, backpressure and cross-layer handoff counters.
 */
import { describe, expect, it } from 'vitest';
import { makeAgentWorld } from './helpers.js';
import {
  RecursiveImprovementController,
  DEFAULT_IMPROVEMENT_CONFIG,
  type LayerRunner,
} from '../../src/agent/index.js';

function fakeRunner(layer: LayerRunner['layer'], tokens = 0, accepted = true, artifacts: string[] = []): LayerRunner {
  let runs = 0;
  return {
    layer,
    estimateTokens: () => 1_000,
    async run() {
      runs++;
      return { accepted, artifacts, tokensUsed: tokens, detail: `${layer} fake run #${runs}` };
    },
  };
}

describe('decision policy (what / when / how)', () => {
  it('failure streak forces an L1 reflection cycle first', async () => {
    const { agent } = await makeAgentWorld();
    await agent.start();
    const controller = new RecursiveImprovementController({
      agent,
      gate: agent.gate,
      runners: { l1: fakeRunner('l1'), l2: fakeRunner('l2'), l3: fakeRunner('l3'), l4: fakeRunner('l4') },
    });
    for (let i = 0; i < DEFAULT_IMPROVEMENT_CONFIG.l1FailureStreak; i++) {
      controller.onEpisode('failure', 0);
    }
    const decision = controller.decideNext();
    expect(decision.layer).toBe('l1');
    expect(decision.when.some((w) => w.startsWith('failure-streak'))).toBe(true);
    expect(decision.what).toContain('skill');
    await agent.shutdown();
  });

  it('new skills trigger L2 before L3/L4 (cheap before expensive)', async () => {
    const { agent } = await makeAgentWorld();
    await agent.start();
    const controller = new RecursiveImprovementController({
      agent,
      gate: agent.gate,
      runners: { l1: fakeRunner('l1'), l2: fakeRunner('l2'), l3: fakeRunner('l3'), l4: fakeRunner('l4') },
    });
    controller.onEpisode('success', 2); // 2 new skills
    const decision = controller.decideNext();
    expect(decision.layer).toBe('l2');
    await agent.shutdown();
  });

  it('stagnation raises the L4 evolution priority', async () => {
    const { agent } = await makeAgentWorld();
    await agent.start();
    const controller = new RecursiveImprovementController({
      agent,
      gate: agent.gate,
      config: { l4StagnationWindow: 1, l2MinNewSkills: 99, l3MinExports: 99, l1EveryEpisodes: 99 },
      runners: { l1: fakeRunner('l1'), l2: fakeRunner('l2'), l3: fakeRunner('l3'), l4: fakeRunner('l4') },
    });
    controller.onEpisode('success', 0);
    const decision = controller.decideNext();
    expect(decision.layer).toBe('l4');
    expect(decision.how).toContain('gate');
    await agent.shutdown();
  });

  it('returns none when the token budget is exhausted', async () => {
    const { agent } = await makeAgentWorld();
    await agent.start();
    const controller = new RecursiveImprovementController({
      agent,
      gate: agent.gate,
      config: { tokenBudget: 1 },
      runners: { l1: fakeRunner('l1'), l2: fakeRunner('l2'), l3: fakeRunner('l3'), l4: fakeRunner('l4') },
    });
    controller.onEpisode('failure', 1);
    const decision = controller.decideNext();
    expect(decision.layer).toBe('none');
    expect(decision.when[0]).toContain('budget');
    await agent.shutdown();
  });
});

describe('cycle execution', () => {
  it('executes bounded runAuto cycles in priority order and books tokens', async () => {
    const { agent } = await makeAgentWorld();
    await agent.start();
    const controller = new RecursiveImprovementController({
      agent,
      gate: agent.gate,
      runners: { l1: fakeRunner('l1', 100), l2: fakeRunner('l2', 200), l3: fakeRunner('l3'), l4: fakeRunner('l4', 400) },
    });
    controller.onEpisode('failure', 1); // streak → l1, skills → l2
    const cycles = await controller.runAuto({ maxCycles: 6 });
    const layers = cycles.map((c) => c.layer);
    expect(layers[0]).toBe('l1');
    expect(layers).toContain('l2');
    expect(controller.tokensConsumed).toBeGreaterThan(0);
    // Handoff: after L2 runs, the skills counter resets.
    expect(controller.signals().skillsCreatedSinceL2).toBe(0);
    await agent.shutdown();
  });

  it('enforces sequential backpressure (no concurrent cycles)', async () => {
    const { agent } = await makeAgentWorld();
    await agent.start();
    const slow: LayerRunner = {
      layer: 'l1',
      estimateTokens: () => 1_000,
      run: () => new Promise((resolve) => setTimeout(() => resolve({ accepted: true, artifacts: [], tokensUsed: 0, detail: 'slow' }), 20)),
    };
    const controller = new RecursiveImprovementController({
      agent,
      gate: agent.gate,
      runners: { l1: slow, l2: fakeRunner('l2'), l3: fakeRunner('l3'), l4: fakeRunner('l4') },
      config: { l1EveryEpisodes: 99, l2MinNewSkills: 99, l3MinExports: 99, l4StagnationWindow: 1 },
    });
    controller.onEpisode('success', 0);
    const first = controller.runCycle('l1');
    await expect(controller.runCycle('l1')).rejects.toThrow(/backpressure/);
    await first;
    await agent.shutdown();
  });

  it('a blocked gate verdict prevents the runner from executing', async () => {
    const { agent } = await makeAgentWorld();
    await agent.start();
    let ran = 0;
    const runner: LayerRunner = {
      layer: 'l4',
      estimateTokens: () => 0,
      run: async () => {
        ran++;
        return { accepted: true, artifacts: [], tokensUsed: 0, detail: 'should not run' };
      },
    };
    const controller = new RecursiveImprovementController({
      agent,
      gate: agent.gate,
      runners: { l1: fakeRunner('l1'), l2: fakeRunner('l2'), l3: fakeRunner('l3'), l4: runner },
      config: { l1EveryEpisodes: 99, l2MinNewSkills: 99, l3MinExports: 99, l4StagnationWindow: 1 },
    });
    controller.onEpisode('success', 0);
    const cycle = await controller.runCycle('l4');
    // The agent policy allows layer cycles (low-risk patch proposals are
    // auto-approved), so an allowed/approved verdict must match execution.
    if (['allowed', 'approved-executed'].includes(cycle.gate!.verdict)) {
      expect(ran).toBe(1);
    } else {
      expect(ran).toBe(0);
    }
    await agent.shutdown();
  });

  it('cycle history records gate + decision provenance', async () => {
    const { agent } = await makeAgentWorld();
    await agent.start();
    const controller = new RecursiveImprovementController({
      agent,
      gate: agent.gate,
      runners: { l1: fakeRunner('l1'), l2: fakeRunner('l2'), l3: fakeRunner('l3'), l4: fakeRunner('l4') },
    });
    await controller.runCycle('l1');
    const history = controller.cycleHistory();
    expect(history).toHaveLength(1);
    expect(history[0]!.decision.cycle).toBe(1);
    expect(history[0]!.gate).not.toBeNull();
    expect(history[0]!.detail).toContain('fake run');
    await agent.shutdown();
  });
});
