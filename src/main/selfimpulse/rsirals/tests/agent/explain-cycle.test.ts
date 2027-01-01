/**
 * Improvement-cycle explainability spec: cycles carry decision + gate +
 * artifact provenance, and cycle artifacts resolve to skill/variant records.
 */
import { describe, expect, it } from 'vitest';
import { makeAgentWorld, registerDemoBenchmark, stubBenchmarkExecutor } from './helpers.js';
import { ExplainabilityEngine, RecursiveImprovementController, defaultL1Runner } from '../../src/agent/index.js';

describe('ExplainabilityEngine.explainCycle', () => {
  it('explains a cycle with decision, gate and result provenance', async () => {
    const { agent } = await makeAgentWorld();
    await agent.start();
    const controller = new RecursiveImprovementController({
      agent,
      gate: agent.gate,
      runners: { l1: defaultL1Runner({ agent, gate: agent.gate }) },
    });
    const cycle = await controller.runCycle('l1');
    const engine = new ExplainabilityEngine({ l1: agent.l1, auditLog: agent.auditLog });
    const report = await engine.explainCycle(cycle);
    expect(report.summary).toContain('improvement cycle');
    expect(report.summary).toContain(cycle.layer);
    const details = report.chain.map((s) => s.detail).join(' | ');
    expect(details).toContain('what=');
    expect(details).toContain('verdict=');
    expect(details).toContain(`accepted=${cycle.accepted}`);
    expect(report.citations).toHaveLength(report.chain.length);
    await agent.shutdown();
  });

  it('resolves a skill artifact to its skill record in the chain', async () => {
    const { agent } = await makeAgentWorld();
    await agent.start();
    // Create a skill manually, then force an L1 cycle whose fake runner emits it as an artifact.
    const skill = await agent.l1.registry.createManual(
      { name: 'cycle-artifact-skill', description: 'Skill emitted as a cycle artifact.', trigger: 'cycle provenance spec', tags: ['spec'] },
      '# Cycle artifact\n\n1. Do the step. 2. Verify it. 3. Emit the id.',
    );
    const controller = new RecursiveImprovementController({
      agent,
      gate: agent.gate,
      runners: {
        l1: {
          layer: 'l1',
          estimateTokens: () => 0,
          run: async () => ({ accepted: true, artifacts: [skill.id], tokensUsed: 0, detail: 'emitted skill artifact' }),
        },
      },
    });
    const cycle = await controller.runCycle('l1');
    const engine = new ExplainabilityEngine({ l1: agent.l1, auditLog: agent.auditLog });
    const report = await engine.explainCycle(cycle);
    expect(report.chain.some((s) => s.kind === 'skill-version' && s.ref.includes(skill.id))).toBe(true);
    await agent.shutdown();
  });

  it('resolves a variant artifact via the archive and falls back honestly', async () => {
    const { agent } = await makeAgentWorld();
    await agent.start();
    registerDemoBenchmark(agent);
    agent.setBenchmarkExecutor(stubBenchmarkExecutor(agent));
    const root = await agent.evolution!.archive.champion();
    expect(root).not.toBeNull();
    const controller = new RecursiveImprovementController({
      agent,
      gate: agent.gate,
      runners: {
        l4: {
          layer: 'l4',
          estimateTokens: () => 0,
          run: async () => ({ accepted: true, artifacts: [root!.id, 'ghost-artifact'], tokensUsed: 0, detail: 'variant artifact' }),
        },
      },
    });
    const cycle = await controller.runCycle('l4');
    const engine = new ExplainabilityEngine({ l1: agent.l1, auditLog: agent.auditLog, archive: agent.evolution!.archive });
    const report = await engine.explainCycle(cycle);
    expect(report.chain.some((s) => s.kind === 'variant' && s.ref === root!.id)).toBe(true);
    expect(report.chain.some((s) => s.detail.includes('no resolvable record'))).toBe(true);
    await agent.shutdown();
  });
});
