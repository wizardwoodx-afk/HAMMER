/**
 * Explainability spec: provenance traces for skill use, reward decisions and
 * variant acceptance cite episodes, versions, gates and approvals.
 */
import { describe, expect, it } from 'vitest';
import { makeAgentWorld, stubBenchmarkExecutor, registerDemoBenchmark } from './helpers.js';
import { ExplainabilityEngine } from '../../src/agent/explain.js';

describe('ExplainabilityEngine', () => {
  it('explains a skill with version + episode + usage provenance', async () => {
    const { agent } = await makeAgentWorld();
    await agent.start();
    const result = await agent.runTask({ taskType: 'spec', input: 'fail demo: bad transform args' });
    const skills = await agent.l1.registry.list();
    const skill = skills[0]!;
    const engine = new ExplainabilityEngine({ l1: agent.l1, auditLog: agent.auditLog });
    const report = await engine.explainSkill(skill.id);
    expect(report.decisionKind).toBe('skill-used');
    expect(report.summary).toContain('validate-tool-arguments');
    const kinds = report.chain.map((s) => s.kind);
    expect(kinds).toContain('skill-version');
    expect(kinds).toContain('usage');
    expect(report.citations.length).toBe(report.chain.length);
    void result;
    await agent.shutdown();
  });

  it('explains a reward decision with per-step verdicts', async () => {
    const { agent } = await makeAgentWorld();
    await agent.start();
    const result = await agent.runTask({ taskType: 'spec', input: 'fail demo: bad transform args' });
    const engine = new ExplainabilityEngine({ l1: agent.l1, auditLog: agent.auditLog });
    const report = await engine.explainReward(result.episodeId);
    expect(report.decisionKind).toBe('reward-given');
    expect(report.chain.some((s) => s.kind === 'episode')).toBe(true);
    expect(report.chain.some((s) => s.kind === 'verifier' && s.detail.includes('error'))).toBe(true);
    await agent.shutdown();
  });

  it('explains a variant with lineage depth (root variant)', async () => {
    const { agent } = await makeAgentWorld();
    await agent.start();
    registerDemoBenchmark(agent);
    agent.setBenchmarkExecutor(stubBenchmarkExecutor(agent));
    const evolution = agent.evolution!;
    const root = await evolution.archive.champion();
    expect(root).not.toBeNull();
    const engine = new ExplainabilityEngine({ l1: agent.l1, auditLog: agent.auditLog, archive: evolution.archive });
    const report = await engine.explainVariant(root!.id);
    expect(report.decisionKind).toBe('variant-accepted');
    expect(report.chain.some((s) => s.kind === 'variant')).toBe(true);
    expect(report.summary).toContain('lineage depth');
    // Unknown ids produce honest not-found reports.
    const missing = await engine.explainSkill('skill-does-not-exist');
    expect(missing.summary).toContain('not found');
    await agent.shutdown();
  });

  it('explainLatestEpisode dispatches to the most recent episode', async () => {
    const { agent } = await makeAgentWorld();
    await agent.start();
    const result = await agent.runTask({ taskType: 'spec', input: 'fail demo: bad transform args' });
    const engine = new ExplainabilityEngine({ l1: agent.l1, auditLog: agent.auditLog });
    const { explainLatestEpisode } = await import('../../src/agent/explain.js');
    const report = await explainLatestEpisode(engine);
    expect(report?.subjectId).toBe(result.episodeId);
    await agent.shutdown();
  });
});
