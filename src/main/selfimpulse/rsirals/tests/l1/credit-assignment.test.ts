/**
 * Tests for the CreditAssigner: heuristic credit, model-based credit,
 * aggregation helpers and graceful degradation.
 */
import { describe, it, expect } from 'vitest';
import {
  CreditAssigner,
  creditByKind,
  worstSteps,
  creditEnvelope,
} from '../../src/l1/reflection/credit-assignment.js';
import { makeEpisode, FakeModelClient } from './fakes.js';

describe('CreditAssigner — heuristic mode', () => {
  const assigner = new CreditAssigner(null);

  it('blames error steps and credits the answer on success', async () => {
    const ep = makeEpisode({
      outcome: 'success',
      tools: [{ name: 'http', error: 'timeout' }, { name: 'http' }],
    });
    const result = await assigner.assign(ep);
    const errorCredit = result.credits.find((c) => ep.steps[c.stepIndex].verdict === 'error');
    expect(errorCredit!.credit).toBeLessThan(-0.3);
    expect(result.blameSet).toContain(errorCredit!.stepIndex);
    const answer = result.credits.find((c) => ep.steps[c.stepIndex].kind === 'answer');
    expect(answer!.credit).toBeGreaterThanOrEqual(0.5);
    expect(result.creditSet).toContain(answer!.stepIndex);
    expect(result.credits.every((c) => c.method === 'heuristic')).toBe(true);
  });

  it('credits a successful retry after an error', async () => {
    const ep = makeEpisode({
      outcome: 'success',
      tools: [{ name: 'http', error: 'timeout' }, { name: 'http' }],
    });
    const result = await assigner.assign(ep);
    // the tool_call step right after the error is the retry
    const retry = result.credits.find(
      (c) => ep.steps[c.stepIndex].toolName === 'http' && ep.steps[c.stepIndex].verdict === 'ok',
    );
    expect(retry!.rationale).toContain('retry');
    expect(retry!.credit).toBeGreaterThan(0.15);
  });

  it('penalizes the answer on failure', async () => {
    const ep = makeEpisode({ outcome: 'failure', tools: [{ name: 'read' }] });
    const result = await assigner.assign(ep);
    const answer = result.credits.find((c) => ep.steps[c.stepIndex].kind === 'answer')!;
    expect(answer.credit).toBeLessThan(0);
  });

  it('is deterministic across runs', async () => {
    const ep = makeEpisode({ tools: [{ name: 'a' }] });
    const r1 = await assigner.assign(ep);
    const r2 = await assigner.assign(ep);
    expect(r1.credits).toEqual(r2.credits);
  });
});

describe('CreditAssigner — model mode', () => {
  it('uses model credits indexed by step', async () => {
    const ep = makeEpisode({ tools: [{ name: 'a' }, { name: 'b' }] });
    const model = new FakeModelClient();
    model.replyWithText = JSON.stringify({
      credits: ep.steps.map((s, i) => ({
        stepIndex: s.index,
        credit: i === ep.steps.length - 1 ? 0.9 : 0.1,
        rationale: `step ${s.index}`,
      })),
    });
    const assigner = new CreditAssigner(model as never, { useModel: true });
    const result = await assigner.assign(ep);
    expect(result.credits.every((c) => c.method === 'model')).toBe(true);
    expect(result.credits[result.credits.length - 1].credit).toBe(0.9);
    expect(model.callCount).toBe(1);
  });

  it('defaults unrated steps to neutral credit', async () => {
    const ep = makeEpisode({ tools: [{ name: 'a' }] });
    const model = new FakeModelClient();
    model.replyWithText = JSON.stringify({ credits: [] });
    const assigner = new CreditAssigner(model as never);
    const result = await assigner.assign(ep);
    expect(result.credits.every((c) => c.credit === 0)).toBe(true);
    expect(result.credits[0].rationale).toContain('unrated');
  });

  it('falls back to heuristics when the model fails', async () => {
    const model = new FakeModelClient();
    model.failNext = 99;
    const assigner = new CreditAssigner(model as never);
    const ep = makeEpisode({ outcome: 'success', tools: [{ name: 'a' }] });
    const result = await assigner.assign(ep);
    expect(result.credits.every((c) => c.method === 'heuristic')).toBe(true);
  });
});

describe('credit helpers', () => {
  it('creditByKind averages credit per step kind', async () => {
    const assigner = new CreditAssigner(null);
    const ep = makeEpisode({ outcome: 'success', tools: [{ name: 'a' }] });
    const result = await assigner.assign(ep);
    const byKind = creditByKind(ep, result);
    expect(Object.keys(byKind)).toContain('thought');
    expect(byKind.answer).toBeGreaterThan(0);
  });

  it('worstSteps ranks lowest credit first', async () => {
    const assigner = new CreditAssigner(null);
    const ep = makeEpisode({ outcome: 'failure', tools: [{ name: 'a', error: 'x' }] });
    const result = await assigner.assign(ep);
    const worst = worstSteps(result, 2);
    expect(worst).toHaveLength(2);
    expect(worst[0].credit).toBeLessThanOrEqual(worst[1].credit);
    expect(worst[0].credit).toBeLessThan(0);
  });

  it('creditEnvelope wraps a result for persistence', async () => {
    const assigner = new CreditAssigner(null);
    const result = await assigner.assign(makeEpisode({}));
    const env = creditEnvelope(result.episodeId, result);
    expect(env.episodeId).toBe(result.episodeId);
    expect(env.createdAt).toBeTruthy();
  });
});
