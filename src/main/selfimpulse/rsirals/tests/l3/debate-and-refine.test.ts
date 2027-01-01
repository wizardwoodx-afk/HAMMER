// Debate protocol + self-refine loop tests with scripted model responses.

import { describe, it, expect } from 'vitest';
import { DebateRunner, LlmDebateJudge, lexicalConsensus } from '../../src/l3/teams/debate-protocol.js';
import { SelfRefineLoop, extractCritiqueScore, bestIteration } from '../../src/l3/teams/self-refine-loop.js';
import { FakeModelClient, makeTask, makeBus } from './helpers.js';

describe('debate protocol', () => {
  const roles = [
    { name: 'debater_a', stance: 'pro' as const, systemPrompt: 'argue pro', maxOutputTokens: 128 },
    { name: 'debater_b', stance: 'con' as const, systemPrompt: 'argue con', maxOutputTokens: 128 },
  ];
  const budget = { maxMessages: 64, maxRounds: 6, maxTokens: 20_000 };

  it('rejects degenerate configurations', () => {
    const model = new FakeModelClient();
    expect(() => new DebateRunner(model, makeBus(), [roles[0]!], { rounds: 2, maxTokensPerMessage: 64, consensusThreshold: 0.9 }, new LlmDebateJudge(model), budget)).toThrow(/two speakers/);
    expect(() => new DebateRunner(model, makeBus(), [
      { ...roles[0]!, stance: 'pro' },
      { ...roles[1]!, stance: 'pro' },
    ], { rounds: 2, maxTokensPerMessage: 64, consensusThreshold: 0.9 }, new LlmDebateJudge(model), budget)).toThrow(/distinct stances/);
  });

  it('runs scripted rounds and produces a verdict', async () => {
    const model = new FakeModelClient([
      'Option A is cheaper and faster.',
      'Option A lacks durability for scale.',
      'Rebutting: total cost of ownership still favors A.',
      'Rebutting: durability risk is overstated.',
    ]);
    const judge = new LlmDebateJudge(model);
    const runner = new DebateRunner(model, makeBus(), roles, {
      rounds: 2,
      maxTokensPerMessage: 128,
      consensusThreshold: 0.95, // never early-stop
      template: 'Task: {task}\nHistory: {history}\nRole: {role} (round {round})',
    }, judge, budget);
    const result = await runner.run(makeTask({ id: 't1', description: 'Choose A or B' }));
    expect(result.turns).toHaveLength(4);
    expect(result.turns[0]!.round).toBe(1);
    expect(result.judgeVerdict).toContain('Final synthesized answer');
    expect(result.tokensSpent).toBeGreaterThan(0);
    expect(result.stoppedEarly).toBe(false);
    // model received template-rendered prompts
    expect(model.calls[0]!.messages[0]!.content).toContain('Choose A or B');
    expect(model.calls[0]!.messages[0]!.content).toContain('round 1');
  });

  it('stops early on high consensus', async () => {
    const model = new FakeModelClient([
      'Alpha beats beta on speed and cost.',
      'Alpha beats beta on speed and cost.',
    ]);
    const runner = new DebateRunner(model, makeBus(), roles, {
      rounds: 4,
      maxTokensPerMessage: 128,
      consensusThreshold: 0.01, // immediate agreement (identical replies)
    }, new LlmDebateJudge(model), budget);
    const result = await runner.run(makeTask());
    expect(result.stoppedEarly).toBe(true);
    expect(result.turns).toHaveLength(2);
  });

  it('lexicalConsensus scores identical text high, disjoint text low', () => {
    const t = (role: string, content: string) => ({ round: 1, role, stance: 'pro' as const, content, tokens: 10 });
    expect(lexicalConsensus([t('a', 'alpha beta gamma delta'), t('b', 'alpha beta gamma delta')])).toBe(1);
    expect(lexicalConsensus([t('a', 'alpha beta gamma'), t('b', 'delta epsilon zeta')])).toBeLessThan(0.1);
    expect(lexicalConsensus([t('a', 'only one turn')])).toBe(0);
  });
});

describe('self-refine loop', () => {
  it('extracts explicit scores and falls back to heuristic', () => {
    expect(extractCritiqueScore('good work. SCORE: 0.85')).toBeCloseTo(0.85);
    expect(extractCritiqueScore('no explicit score here')).toBeCloseTo(0.9);
    // bullet-point heuristic: more issues → lower score
    const manyIssues = extractCritiqueScore('- issue one\n- issue two\n- issue three\n- issue four\n- issue five');
    expect(manyIssues).toBeLessThan(0.5);
  });

  it('refines iteratively and stops on score target', async () => {
    const model = new FakeModelClient([
      'initial draft text',
      'minor issue. SCORE: 0.97', // critique above target
      'revised draft one',
    ]);
    const loop = new SelfRefineLoop(model, { maxIterations: 4, tokenCap: 10_000, scoreTarget: 0.95 });
    const result = await loop.run(makeTask({ description: 'Write a haiku' }));
    expect(result.stoppedReason).toBe('score-target');
    expect(result.iterations.length).toBe(1);
    expect(result.finalDraft).toContain('revised draft');
    expect(result.tokensSpent).toBeGreaterThan(0);
  });

  it('stops on plateau when scores stop improving', async () => {
    const model = new FakeModelClient([
      'draft v1',
      'SCORE: 0.60',
      'draft v2',
      'SCORE: 0.61',
      'draft v3',
      'SCORE: 0.615',
    ]);
    const loop = new SelfRefineLoop(model, { maxIterations: 5, tokenCap: 50_000, plateauEpsilon: 0.05, scoreTarget: undefined });
    const result = await loop.run(makeTask());
    expect(result.stoppedReason).toBe('plateau');
    expect(result.iterations.length).toBeGreaterThanOrEqual(2);
  });

  it('stops on token cap and reports best iteration', async () => {
    const long = 'x'.repeat(10_000);
    const model = new FakeModelClient([
      'draft', 'SCORE: 0.4', long, 'SCORE: 0.5', long, 'SCORE: 0.6',
    ]);
    const loop = new SelfRefineLoop(model, { maxIterations: 10, tokenCap: 3000, scoreTarget: undefined });
    const result = await loop.run(makeTask());
    expect(result.stoppedReason).toBe('token-cap');
    const best = bestIteration(result.iterations);
    expect(best).toBeDefined();
    expect(best!.score).toBeGreaterThan(0);
  });
});
