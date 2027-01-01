/**
 * Tests for episode token accounting: cost reports, aggregates, budget checks
 * and the incremental token budget tracker.
 */
import { describe, it, expect } from 'vitest';
import {
  episodeCostReport,
  aggregateCostStats,
  checkEpisodeBudget,
  TokenBudgetTracker,
  stepTokenOverhead,
} from '../../src/l1/episodes/token-budget.js';
import { makeEpisode } from './fakes.js';

describe('episodeCostReport', () => {
  it('counts tool calls, errors and builds a tool histogram', () => {
    const ep = makeEpisode({
      taskType: 'deploy',
      tools: [{ name: 'shell' }, { name: 'shell' }, { name: 'git', error: 'merge conflict' }],
      outcome: 'failure',
    });
    const report = episodeCostReport(ep);
    expect(report.episodeId).toBe(ep.id);
    expect(report.taskType).toBe('deploy');
    expect(report.toolCalls).toBe(3);
    expect(report.erroredSteps).toBe(2); // call + observation
    expect(report.toolHistogram[0]).toEqual({ tool: 'shell', count: 2 });
    expect(report.outcome).toBe('failure');
  });

  it('computes USD cost with cached-input discount', () => {
    const ep = makeEpisode({});
    const report = episodeCostReport(ep, {
      inputCostPerK: 3,
      outputCostPerK: 15,
      cachedInputCostPerK: 0.3,
      cachedInputFraction: 0.5,
    });
    // tokensIn=50 (thought step only), tokensOut=50 (30+20), half cached
    const expected = (25 / 1000) * 3 + (25 / 1000) * 0.3 + (50 / 1000) * 15;
    expect(report.costUsd).toBeCloseTo(expected, 4);
    expect(report.costUsd).toBeGreaterThan(0);
  });

  it('flags single-step latency domination', () => {
    const ep = makeEpisode({ tools: [{ name: 'slow-tool' }] });
    const report = episodeCostReport(ep);
    expect(report.slowestStepShare).toBeGreaterThanOrEqual(0);
    expect(report.slowestStepShare).toBeLessThanOrEqual(1);
  });
});

describe('aggregateCostStats', () => {
  it('aggregates tokens, cost and percentiles across episodes', () => {
    const episodes = [makeEpisode({}), makeEpisode({}), makeEpisode({ outcome: 'failure' })];
    const stats = aggregateCostStats(episodes, { inputCostPerK: 1, outputCostPerK: 2 });
    expect(stats.episodes).toBe(3);
    expect(stats.tokensIn).toBe(150);
    expect(stats.tokensOut).toBe(150);
    expect(stats.meanTokensPerEpisode).toBe(100);
    expect(stats.totalCostUsd).toBeCloseTo(stats.meanCostUsd * 3, 6);
    expect(stats.p50Tokens).toBeGreaterThan(0);
    expect(stats.p95Tokens).toBeGreaterThanOrEqual(stats.p50Tokens);
    expect(stats.estimationDivergence).toBeGreaterThan(0);
  });

  it('handles the empty batch', () => {
    const stats = aggregateCostStats([]);
    expect(stats.episodes).toBe(0);
    expect(stats.p50Tokens).toBe(0);
    expect(stats.meanCostUsd).toBe(0);
  });
});

describe('checkEpisodeBudget', () => {
  it('passes within budget and reports usage', () => {
    const ep = makeEpisode({});
    const v = checkEpisodeBudget(ep, { maxTokensPerEpisode: 100_000, maxSteps: 50 });
    expect(v.withinBudget).toBe(true);
    expect(v.violations).toEqual([]);
    expect(v.usage.steps).toBeGreaterThan(0);
  });

  it('reports each violation category', () => {
    const ep = makeEpisode({});
    const v = checkEpisodeBudget(
      { ...ep, durationMs: 500_000 },
      { maxTokensPerEpisode: 10, maxDurationMs: 100, maxSteps: 1, maxCostUsd: 0.000001 },
      5,
    );
    expect(v.withinBudget).toBe(false);
    expect(v.violations.some((x) => x.startsWith('tokens'))).toBe(true);
    expect(v.violations.some((x) => x.startsWith('durationMs'))).toBe(true);
    expect(v.violations.some((x) => x.startsWith('steps'))).toBe(true);
    expect(v.violations.some((x) => x.startsWith('costUsd'))).toBe(true);
  });
});

describe('TokenBudgetTracker', () => {
  it('tracks spend, remaining and exhaustion', () => {
    const t = new TokenBudgetTracker(100);
    expect(t.remaining).toBe(100);
    expect(t.spend(60)).toBe(40);
    t.spend(50); // overshoot
    expect(t.remaining).toBe(0);
    expect(t.exhausted).toBe(true);
    expect(t.utilization).toBe(1);
    t.reset();
    expect(t.spent).toBe(0);
    expect(t.exhausted).toBe(false);
  });

  it('ignores negative spends and zero budgets', () => {
    const t = new TokenBudgetTracker(0);
    expect(t.spend(-5)).toBe(0);
    expect(t.utilization).toBe(1);
    const u = new TokenBudgetTracker(10);
    u.spend(1);
    expect(u.utilization).toBeCloseTo(0.1, 5);
  });
});

describe('stepTokenOverhead', () => {
  it('sums content, input and output estimates', () => {
    const step = makeEpisode({}).steps[0];
    const overhead = stepTokenOverhead({ content: step.content, toolInput: undefined, toolOutput: undefined });
    expect(overhead).toBeGreaterThan(0);
    const withIo = stepTokenOverhead({ content: step.content, toolInput: '{}', toolOutput: '{"ok":true}' });
    expect(withIo).toBeGreaterThan(overhead);
  });
});
