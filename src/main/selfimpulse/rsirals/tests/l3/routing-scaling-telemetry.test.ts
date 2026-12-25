// Routing, scaling, escalation and telemetry tests (pure logic, no model I/O).

import { describe, it, expect } from 'vitest';
import { routeMessage, planRound, balanceTargets, messagePriority } from '../../src/l3/teams/routing.js';
import { recommendTeam, recommendBudget, recommendTopology, scaleBudgetForSize, assertViableAllowance, recommendTeamSize } from '../../src/l3/teams/team-scaling.js';
import { decideEscalation, applyEscalation, escalationLadder, DEFAULT_ESCALATION_CONFIG } from '../../src/l3/teams/escalation.js';
import { createTeamTelemetry, teamTokenEfficiency, roundDistribution } from '../../src/l3/teams/team-telemetry.js';
import { aggregateVotes, normalizeAnswerText, extractFinalAnswer, consensusOrAbstain, selfConsistency } from '../../src/l3/teams/self-consistency.js';
import { WorkflowInstaller, DEFAULT_INSTALLER_OPTIONS } from '../../src/l3/teams/workflow-installer.js';
import { RoleRegistry, validateRoleSpec, resolveCanMessage } from '../../src/l3/teams/role-registry.js';
import { buildRoleGraph } from '../../src/l3/teams/role-graph.js';
import { makeBus } from './helpers.js';
import type { TeamRolloutResult, WorkflowGenome } from '../../src/l3/types.js';

const roles = [
  { name: 'planner', systemPrompt: 'p', maxOutputTokens: 128, canMessage: '*' as const },
  { name: 'worker_a', systemPrompt: 'w', maxOutputTokens: 128, canMessage: '*' as const },
  { name: 'worker_b', systemPrompt: 'w', maxOutputTokens: 128, canMessage: '*' as const },
];
const edges = [
  { from: 'planner', to: 'worker_a' },
  { from: 'planner', to: 'worker_b' },
  { from: 'worker_a', to: 'worker_b' },
];
const topo = { kind: 'custom' as const, roles, edges, answerRoles: ['worker_b'] };
const graph = buildRoleGraph(topo);

describe('routing', () => {
  it('downstream policy targets graph neighbors', () => {
    const d = routeMessage(graph, topo, 'planner', 'draft', { policy: 'downstream' });
    expect([...d.recipients].sort()).toEqual(['worker_a', 'worker_b']);
  });

  it('broadcast skips saturated roles', () => {
    const d = routeMessage(graph, topo, 'planner', 'draft', { policy: 'broadcast', saturated: ['worker_a'] });
    expect(d.recipients).toEqual(['worker_b']);
    expect([...(d.skippedBecause ?? [])].sort()).toEqual(['planner', 'worker_a']);
  });

  it('round-robin cycles deterministically', () => {
    const r0 = routeMessage(graph, topo, 'planner', 'draft', { policy: 'round-robin', cursor: 0 });
    const r1 = routeMessage(graph, topo, 'planner', 'draft', { policy: 'round-robin', cursor: 1 });
    expect(r0.recipients).toEqual(['worker_a']);
    expect(r1.recipients).toEqual(['worker_b']);
  });

  it('capability policy falls back when no role matches', () => {
    const hit = routeMessage(graph, topo, 'planner', 'draft', {
      policy: 'capability', requiredCapability: 'math', capabilities: { worker_a: ['math'] },
    });
    expect(hit.recipients).toEqual(['worker_a']);
    const miss = routeMessage(graph, topo, 'planner', 'draft', {
      policy: 'capability', requiredCapability: 'quantum', capabilities: { worker_a: ['math'] },
    });
    expect([...miss.recipients].sort()).toEqual(['worker_a', 'worker_b']); // downstream fallback
  });

  it('supervisor policy routes to the named supervisor', () => {
    const d = routeMessage(graph, topo, 'worker_a', 'critique', { policy: 'supervisor', supervisor: 'planner' });
    expect(d.recipients).toEqual(['planner']);
  });

  it('planRound covers all actors with targets', () => {
    const plan = planRound(graph, topo, { policy: 'downstream' });
    expect(plan.map((p) => p.from).sort()).toEqual(['planner', 'worker_a']);
  });

  it('balanceTargets orders by headroom and messagePriority ranks answers first', () => {
    const ordered = balanceTargets(['a', 'b'], { a: 900, b: 100 }, 1000);
    expect(ordered[0]).toBe('b');
    expect(messagePriority('answer')).toBeLessThan(messagePriority('critique'));
  });
});

describe('team scaling', () => {
  it('recommends topology by task shape', () => {
    expect(recommendTopology({ needsDebate: true, tokenAllowancePerTask: 20_000 })).toBe('debate');
    expect(recommendTopology({ difficulty: 'hard', expectedSteps: 5, tokenAllowancePerTask: 20_000 })).toBe('hierarchical');
    expect(recommendTopology({ expectedSteps: 3, tokenAllowancePerTask: 20_000 })).toBe('chain');
    expect(recommendTopology({ tokenAllowancePerTask: 20_000 })).toBe('star');
  });

  it('sizes teams and budgets coherently', () => {
    expect(recommendTeamSize('hard')).toBe(4);
    expect(recommendTeamSize('easy')).toBe(2);
    const b = recommendBudget(4, 6000);
    expect(b.maxTokens).toBe(6000);
    expect(b.maxMessages).toBeGreaterThan(4);
    expect(b.maxRounds).toBeGreaterThanOrEqual(2);
    const rec = recommendTeam({ difficulty: 'medium', tokenAllowancePerTask: 8000 });
    expect(rec.teamSize).toBeGreaterThanOrEqual(3);
    expect(rec.rationale).toContain('topology=');
  });

  it('scales budgets sublinearly and rejects tiny allowances', () => {
    const b = { maxMessages: 10, maxRounds: 4, maxTokens: 4000 };
    const scaled = scaleBudgetForSize(b, 8, 4);
    expect(scaled.maxTokens).toBeGreaterThan(b.maxTokens);
    expect(scaled.maxTokens).toBeLessThan(b.maxTokens * 3);
    expect(() => assertViableAllowance(100)).toThrow(/too small/);
  });
});

function fakeRollout(overrides: Partial<TeamRolloutResult> = {}): TeamRolloutResult {
  return {
    taskId: 't1',
    teamId: 'team1',
    workflowId: 'wf1',
    messages: [
      { id: 'm1', from: 'planner', to: 'executor', kind: 'plan', content: 'plan text', round: 1, tokens: 40, at: 1 },
      { id: 'm2', from: 'executor', to: 'critic', kind: 'draft', content: 'draft text', round: 1, tokens: 60, at: 2 },
      { id: 'm3', from: 'critic', to: 'bus', kind: 'answer', content: 'answer text', round: 2, tokens: 30, at: 3 },
    ],
    answer: 'answer text',
    outcome: { success: true, score: 0.8 },
    tokensSpent: 130,
    durationMs: 10,
    ...overrides,
  };
}

describe('escalation', () => {
  const ctxBase = {
    task: { id: 't1', description: 'task' },
    currentTopology: 'chain' as const,
    currentTeamSize: 3,
    currentBudget: { maxMessages: 10, maxRounds: 4, maxTokens: 4000 },
    tokenAllowanceRemaining: 100_000,
  };

  it('gives up after max attempts', () => {
    const d = decideEscalation({
      ...ctxBase,
      attempt: DEFAULT_ESCALATION_CONFIG.maxAttempts,
      rollout: fakeRollout(),
    });
    expect(d.action).toBe('give-up');
  });

  it('expands budget on token truncation', () => {
    const d = decideEscalation({
      ...ctxBase,
      attempt: 1,
      rollout: fakeRollout({ truncatedReason: 'tokens' }),
    });
    expect(d.action).toBe('expand-budget');
    expect(d.nextBudget!.maxTokens).toBeGreaterThan(ctxBase.currentBudget.maxTokens);
  });

  it('switches to debate on message truncation under chain', () => {
    const d = decideEscalation({
      ...ctxBase,
      attempt: 1,
      rollout: fakeRollout({ truncatedReason: 'messages' }),
    });
    expect(d.action).toBe('switch-topology');
    expect(d.nextTopology).toBe('debate');
  });

  it('retries transient first failures and escalates repeated ones', () => {
    const retry = decideEscalation({ ...ctxBase, attempt: 1, rollout: fakeRollout({ outcome: { success: false, score: 0.3 } }) });
    expect(retry.action).toBe('retry');
    const escalate = decideEscalation({ ...ctxBase, attempt: 2, rollout: fakeRollout({ outcome: { success: false, score: 0.3 } }) });
    expect(escalate.action).toBe('switch-topology');
  });

  it('applies decisions and ladders deterministically', () => {
    const next = applyEscalation({ action: 'switch-topology', reason: 'x', nextTopology: 'debate', nextTeamSize: 5 }, { topology: 'chain', teamSize: 3, budget: ctxBase.currentBudget });
    expect(next.topology).toBe('debate');
    expect(next.teamSize).toBe(5);
    const ladder = escalationLadder({ ...ctxBase, rollout: fakeRollout({ outcome: { success: false, score: 0.1 } }) });
    expect(ladder[0]!.attempt).toBe(1);
    expect(ladder.at(-1)!.action).toBe('give-up');
  });
});

describe('team telemetry', () => {
  it('aggregates per-role usage and finds hotspots', () => {
    const t = createTeamTelemetry();
    t.record(fakeRollout());
    t.record(fakeRollout({ taskId: 't2', messages: fakeRollout().messages }));
    const rep = t.report();
    expect(rep.rollouts).toBe(2);
    expect(rep.totalTokens).toBe(260);
    expect(rep.meanTokensPerTask).toBe(130);
    expect(rep.roles.length).toBe(3);
    const hot = t.hotspots(0.3);
    expect(hot).toContain('executor'); // 60/130 share
  });

  it('computes efficiency and round distribution', () => {
    const rs = [fakeRollout(), fakeRollout()];
    expect(teamTokenEfficiency(rs)).toBeCloseTo((0.8 * 1000) / 130, 5);
    const dist = roundDistribution(fakeRollout().messages);
    expect(dist[1]).toBe(2);
    expect(dist[2]).toBe(1);
  });
});

describe('self-consistency voting', () => {
  it('normalizes answers for exact voting', () => {
    expect(normalizeAnswerText('  The Answer!  ')).toBe('the answer');
    const agg = aggregateVotes([
      { role: 'a', answer: '42' },
      { role: 'b', answer: '42.' },
      { role: 'c', answer: '17' },
    ]);
    expect(agg.answer).toBe('42');
    expect(agg.votes).toBe(2);
    expect(agg.share).toBeCloseTo(2 / 3);
    expect(agg.tie).toBe(false);
  });

  it('detects ties and abstains under threshold', () => {
    const agg = aggregateVotes([{ role: 'a', answer: 'x' }, { role: 'b', answer: 'y' }]);
    expect(agg.tie).toBe(true);
    expect(consensusOrAbstain([{ role: 'a', answer: 'x' }, { role: 'b', answer: 'y' }], 0.75)).toBeNull();
    const ok = consensusOrAbstain([{ role: 'a', answer: 'x' }, { role: 'b', answer: 'x' }], 0.75);
    expect(ok?.answer).toBe('x');
  });

  it('weighted voting respects score weights', () => {
    const agg = selfConsistency([
      { answer: 'a1', score: 0.9 },
      { answer: 'a2', score: 0.1 },
      { answer: 'a2', score: 0.1 },
    ], 'weighted-vote');
    expect(agg.answer).toBe('a1');
  });

  it('extracts final answers from structured output', () => {
    expect(extractFinalAnswer('reasoning...\nANSWER: 42')).toBe('42');
    expect(extractFinalAnswer('line one\nline two')).toBe('line two');
  });
});

describe('workflow installer', () => {
  const genome: WorkflowGenome = {
    id: 'wf_test',
    topology: 'chain',
    roles: roles.map((r) => ({ ...r })),
    edges,
    answerRoles: ['worker_b'],
    templates: roles.map((r) => ({ id: `t_${r.name}`, role: r.name, template: `Task: {task}\nHistory: {history}\nAs {role}, proceed with the assigned duty now.`, source: 'seed' as const })),
    lineage: [],
    generation: 0,
  };

  it('plans installs for lint-passing genomes', () => {
    const installer = new WorkflowInstaller(makeBus());
    const report = installer.plan(genome);
    expect(report.installed).toBe(true);
    expect(report.stats.roles).toBe(3);
    expect(report.stats.depth).toBe(2);
  });

  it('rejects oversized or broken genomes', () => {
    const installer = new WorkflowInstaller(makeBus());
    const big = { ...genome, roles: Array.from({ length: DEFAULT_INSTALLER_OPTIONS.maxRoles + 1 }, (_, i) => ({ ...roles[0]!, name: `r${i}` })) };
    expect(installer.plan(big).installed).toBe(false);
    const broken = { ...genome, roles: [...genome.roles, { name: 'x', systemPrompt: 'x', maxOutputTokens: 10, canMessage: '*' as const }], edges: [...edges, { from: 'worker_b', to: 'ghost' }] };
    expect(installer.plan(broken).installed).toBe(false);
  });

  it('computes diffs against an incumbent topology', () => {
    const installer = new WorkflowInstaller(makeBus());
    const report = installer.plan(genome, { kind: 'star', roles, edges: [{ from: 'planner', to: 'worker_a' }], answerRoles: ['worker_a'] });
    expect(report.diff.join('\n')).toContain('topology: star → chain');
    expect(report.diff.join('\n')).toContain('edges added');
  });

  it('converts genomes to topologies', () => {
    const t = WorkflowInstaller.toTopology(genome);
    expect(t.kind).toBe('chain');
    expect(t.templates!.length).toBe(3);
  });
});

describe('role registry', () => {
  it('provides canonical teams and validates specs', () => {
    const reg = new RoleRegistry();
    expect(reg.names()).toContain('planner');
    const core = reg.coreTeam();
    expect(core.map((r) => r.name)).toEqual(['planner', 'executor', 'critic', 'synthesizer']);
    const debate = reg.debateTeam();
    expect(debate.map((r) => r.name)).toEqual(['debater_a', 'debater_b', 'judge']);
    const hier = reg.hierarchicalTeam(2);
    expect(hier).toHaveLength(4);
    expect(() => validateRoleSpec({ name: 'x', systemPrompt: 'short', maxOutputTokens: 100, canMessage: '*' })).toThrow(/too short/);
    expect(() => validateRoleSpec({ name: 'x', systemPrompt: 'long enough prompt', maxOutputTokens: -1, canMessage: '*' })).toThrow(/maxOutputTokens/);
  });

  it('supports custom registration and canMessage resolution', () => {
    const reg = new RoleRegistry();
    reg.register({
      name: 'auditor',
      description: 'audits outputs',
      spec: { systemPrompt: 'Audit every output against policy.', maxOutputTokens: 256, temperature: 0.1, canMessage: ['synthesizer'] },
      tags: ['audit'],
    });
    expect(reg.searchByTag('audit')).toHaveLength(1);
    const spec = reg.instantiate('auditor', 'auditor_2', { temperature: 0.5 });
    expect(spec.temperature).toBe(0.5);
    expect(spec.name).toBe('auditor_2');
    expect(resolveCanMessage(spec, ['auditor_2', 'synthesizer', 'ghost'])).toEqual(['synthesizer']);
    expect(() => reg.register({ name: 'auditor', description: 'dup', spec: reg.get('auditor')!.spec, tags: [] })).toThrow(/already/);
  });
});
