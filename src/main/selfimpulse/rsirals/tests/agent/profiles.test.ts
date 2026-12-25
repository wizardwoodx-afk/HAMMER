/**
 * Profile spec: presets validate, apply seeds skills + benchmarks into the
 * agent, and per-profile policies cannot weaken the deny baseline.
 */
import { describe, expect, it } from 'vitest';
import { makeAgentWorld } from './helpers.js';
import {
  getProfile,
  listProfiles,
  validateHarness,
  researchAgentProfile,
  codingAgentProfile,
  opsAgentPolicy,
  agentPolicyDocument,
} from '../../src/agent/index.js';
import { applyProfile } from '../../src/cli/bootstrap.js';

describe('agent profiles', () => {
  it('exposes exactly the three reviewed presets', () => {
    const list = listProfiles();
    expect(list.map((p) => p.id).sort()).toEqual(['coding-agent', 'ops-agent', 'research-agent']);
    for (const p of list) expect(p.description.length).toBeGreaterThan(10);
  });

  it('getProfile fails closed for unknown ids', () => {
    expect(() => getProfile('nope')).toThrow(/unknown agent profile/);
  });

  it('every profile harness validates and covers the canonical stages', () => {
    for (const factory of [researchAgentProfile, codingAgentProfile, () => getProfile('ops-agent')]) {
      const profile = factory();
      const h = validateHarness(profile.harness);
      expect(h.workflow.map((n) => n.kind)).toContain('reflect');
      expect(profile.harness.systemPrompt).toContain('{guidance}');
    }
  });

  it('profiles ship skill seeds + benchmark seeds + L2 tasks', () => {
    for (const id of ['research-agent', 'coding-agent', 'ops-agent'] as const) {
      const p = getProfile(id);
      expect(p.skillSeeds.length).toBeGreaterThan(0);
      expect(p.benchmarks.length).toBeGreaterThan(0);
      expect(p.l2Tasks.length).toBeGreaterThan(0);
      for (const seed of p.skillSeeds) {
        expect(seed.body.length).toBeGreaterThan(20);
        expect(seed.trigger.length).toBeGreaterThan(5);
      }
    }
  });

  it('applyProfile seeds the L1 library and registers benchmark suites', async () => {
    const { agent } = await makeAgentWorld();
    await agent.start();
    const profile = codingAgentProfile();
    await applyProfile(agent, profile);
    expect(await agent.l1.registry.count()).toBe(profile.skillSeeds.length);
    expect(agent.benchmarkTaskIds()).toContain('swe-1');
    // Idempotent: re-applying does not duplicate skills.
    await applyProfile(agent, profile);
    expect(await agent.l1.registry.count()).toBe(profile.skillSeeds.length);
    await agent.shutdown();
  });

  it('profile policies keep the baseline deny rule for policy self-edits', () => {
    const ops = opsAgentPolicy();
    expect(ops.rules.some((r) => r.effect === 'deny' && r.scope.kinds?.includes('policy-update'))).toBe(true);
    // Baseline is composed in (agent rules survive composition).
    const base = agentPolicyDocument();
    expect(ops.rules.length).toBeGreaterThan(base.rules.length);
  });
});
