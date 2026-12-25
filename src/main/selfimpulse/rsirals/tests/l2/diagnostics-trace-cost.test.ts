/**
 * Tests for loss diagnostics, tool-trace recording, and cost shaping
 * (hand-computed expectations).
 */
import { describe, expect, it } from 'vitest';
import { LossDiagnosticsMonitor, DEFAULT_LOSS_DIAGNOSTICS_CONFIG } from '../../src/l2/trainer/loss-diagnostics.js';
import { ToolTraceRecorder, redactArguments, DEFAULT_TOOL_TRACE_CONFIG } from '../../src/l2/rollouts/tool-trace-recorder.js';
import { trajectoryCost, efficiencySignal, overBudgetPenalty, groupCostReport } from '../../src/l2/rewards/cost-shaping.js';
import type { PPOStepStats } from '../../src/l2/types.js';

const step = (over: Partial<PPOStepStats> = {}): PPOStepStats => ({
  trajectoryId: 't', ratioMean: 1, ratioMax: 1.1, clippedFraction: 0.1, policyLoss: 0.05,
  valueLoss: 0.1, entropyBonus: 0.5, totalLoss: 0.1, approximateKl: 0.01, clipped: false, ...over,
});
const traj = (id: string, promptTokens: number, completionTokens: number, status: 'completed' | 'timeout' = 'completed') => ({
  trajectoryId: id, requestId: 'r', taskId: 't', candidateIndex: 0, status,
  turns: [], finalAnswer: 'a', skillsUsed: [], promptTokens, completionTokens,
  totalTokens: promptTokens + completionTokens, wallClockMs: 1, finishedAt: 0,
});

describe('loss diagnostics', () => {
  it('reports no findings on a stable window', () => {
    const monitor = new LossDiagnosticsMonitor();
    monitor.record([step(), step(), step()]);
    const report = monitor.report();
    expect(report.stepsAnalyzed).toBe(3);
    expect(report.findings).toEqual([]);
    expect(report.recommendedAction).toBe('none');
    expect(report.means.approximateKl).toBeCloseTo(0.01);
  });

  it('flags KL spikes via z-score and recommends halving LR on a streak', () => {
    const monitor = new LossDiagnosticsMonitor({ klSpikeZ: 1.3, spikeStreakForLrCut: 2 });
    monitor.record([
      step(), step(), step(), step(), step(), step(), step(), step(),
      step({ approximateKl: 6.0 }), step({ approximateKl: 6.5 }),
    ]);
    const report = monitor.report();
    expect(report.findings.filter((f) => f.kind === 'kl-spike').length).toBeGreaterThanOrEqual(2);
    expect(report.recommendedAction).toBe('halve-lr');
    expect(monitor.recentKlSpikeStreak).toBeGreaterThanOrEqual(2);
  });

  it('flags clipped fraction and entropy collapse with distinct actions', () => {
    const monitor = new LossDiagnosticsMonitor();
    monitor.record([step({ clippedFraction: 0.6 })]);
    expect(monitor.report().recommendedAction).toBe('shrink-clip');
    const m2 = new LossDiagnosticsMonitor();
    m2.record([step({ entropyBonus: 0.0001 })]);
    expect(m2.report().recommendedAction).toBe('increase-entropy-bonus');
  });

  it('rejects non-finite stats and misconfigured alpha', () => {
    const monitor = new LossDiagnosticsMonitor();
    expect(() => monitor.record([step({ totalLoss: Number.NaN })])).toThrow(/non-finite/);
    expect(() => new LossDiagnosticsMonitor({ ewmaAlpha: 0 })).toThrow(/ewmaAlpha/);
    expect(() => new LossDiagnosticsMonitor(DEFAULT_LOSS_DIAGNOSTICS_CONFIG)).not.toThrow();
    const empty = new LossDiagnosticsMonitor().report();
    expect(empty.recommendedAction).toBe('none');
  });
});

describe('tool trace recorder', () => {
  it('redacts sensitive keys recursively', () => {
    const out = redactArguments({ user: 'u', password: 'p', nested: { apiKey: 'k', note: 'n' } }, DEFAULT_TOOL_TRACE_CONFIG);
    expect(out).toEqual({ user: 'u', password: '[REDACTED]', nested: { apiKey: '[REDACTED]', note: 'n' } });
  });

  it('truncates oversized strings', () => {
    const out = redactArguments({ blob: 'x'.repeat(10) }, { ...DEFAULT_TOOL_TRACE_CONFIG, maxPlainArgChars: 5 });
    expect(out).toEqual({ blob: '[TRUNCATED 10 chars]' });
  });

  it('records calls, aggregates latency and error rates', () => {
    const recorder = new ToolTraceRecorder();
    const call = { id: 'c1', name: 'run', argumentsJson: '{"cmd":"ls","password":"hunter2"}' };
    const r1 = recorder.recordCall('traj1', call, { content: 'ok', isError: false }, 10, 1_000);
    recorder.recordCall('traj1', call, { content: 'error: boom', isError: true }, 30, 1_100);
    expect(r1.arguments).toEqual({ cmd: 'ls', password: '[REDACTED]' });
    expect(r1.argsHash).toMatch(/^[0-9a-f]{64}$/);
    const agg = recorder.aggregate(['traj1']);
    expect(agg[0].calls).toBe(2);
    expect(agg[0].errorRate).toBe(0.5);
    expect(agg[0].meanLatencyMs).toBe(20);
    expect(agg[0].p95LatencyMs).toBe(30);
    expect(recorder.exportJsonl().split('\n')).toHaveLength(2);
  });

  it('backfills from turns and enforces the ring buffer', () => {
    const recorder = new ToolTraceRecorder({ ...DEFAULT_TOOL_TRACE_CONFIG, maxPerTrajectory: 1 });
    recorder.recordFromTurns('t2', [
      { role: 'assistant', content: '', tokenCount: 1, toolCalls: [{ id: 'a', name: 'run', argumentsJson: '{}' }] },
      { role: 'tool', content: 'error: x', tokenCount: 1 },
    ]);
    expect(recorder.traceOf('t2')).toHaveLength(1); // ring of 1
    expect(recorder.size).toBe(1);
    recorder.clear();
    expect(recorder.size).toBe(0);
  });
});

describe('cost shaping', () => {
  const cfg = { promptPricePer1k: 1, completionPricePer1k: 2 };

  it('cost is the weighted token sum', () => {
    expect(trajectoryCost(traj('a', 1000, 500), cfg)).toBeCloseTo(1 + 1); // 1k prompt + 0.5k completion × 2
  });

  it('efficiency bonus rewards leaner-than-median successful candidates', () => {
    const group = {
      taskId: 't', requestId: 'r',
      candidates: [traj('a', 100, 900), traj('b', 100, 2900), traj('c', 100, 2900, 'timeout')],
    };
    // Successful median tokens = 2000 (a=1000, b=3000 → median 2000).
    const lean = efficiencySignal(group.candidates[0], group, { ...cfg, minSpreadTokens: 10, maxEfficiencyBonus: 0.5 });
    expect(lean.tokenDelta).toBe(-1000);
    expect(lean.efficiencyBonus).toBeCloseTo(0.5); // 1000/2000 relative leanness, clamped at 0.5
    const fat = efficiencySignal(group.candidates[1], group, { ...cfg, minSpreadTokens: 10, maxEfficiencyBonus: 0.5 });
    expect(fat.efficiencyBonus).toBeCloseTo(-0.5);
  });

  it('zero bonus when the token spread is degenerate', () => {
    const group = { taskId: 't', requestId: 'r', candidates: [traj('a', 100, 900), traj('b', 100, 905)] };
    expect(efficiencySignal(group.candidates[0], group, { minSpreadTokens: 16 }).efficiencyBonus).toBe(0);
  });

  it('over-budget penalty hits only the excess, clamped at −1', () => {
    expect(overBudgetPenalty(traj('a', 0, 1200), 1000, { overBudgetPenaltyPer1k: 0.5 })).toBeCloseTo(-0.1);
    expect(overBudgetPenalty(traj('a', 0, 10_000_000), 1000, { overBudgetPenaltyPer1k: 0.5 })).toBe(-1);
    expect(overBudgetPenalty(traj('a', 0, 900), 1000)).toBe(0);
    expect(() => overBudgetPenalty(traj('a', 0, 1), 0)).toThrow(/positive/);
  });

  it('group cost report computes cost per success', () => {
    const group = {
      taskId: 't', requestId: 'r',
      candidates: [traj('a', 1000, 0), traj('b', 2000, 0, 'timeout')],
    };
    const report = groupCostReport(group, cfg);
    expect(report.meanTokens).toBe(1500);
    expect(report.medianTokens).toBe(1500);
    expect(report.tokenSpread).toBe(1000);
    expect(report.costPerSuccess).toBeCloseTo(1); // only 'a' succeeded, cost 1
  });
});

import { UpdateLedger, updateContentHash } from '../../src/l2/trainer/update-ledger.js';
import { coverageReport, applyCoverageCorrections, validateCoverageConfig, DEFAULT_DOMAIN_COVERAGE_CONFIG } from '../../src/l2/curriculum/domain-coverage.js';
import type { PolicyUpdate } from '../../src/l2/types.js';

const update = (id: string, epoch: number, meanReward = 0.5): PolicyUpdate => ({
  updateId: id, epoch, dpoPairs: [], sftExamples: [], groupAdvantages: [],
  metrics: {
    epoch, meanReward, stdReward: 0, successRate: meanReward, skillReuseRate: 0, meanSkillBonus: 0,
    meanAdvantage: 0, klDrift: 0.01, meanTotalTokens: 100, hackingFlagCount: 0,
    dpoPairsExported: 0, sftExamplesExported: 0, trajectoriesConsumed: 0, rewardCurve: [],
  },
  createdAt: epoch,
});

describe('update ledger', () => {
  it('appends idempotently, rejects duplicate content, tracks the tip', () => {
    const ledger = new UpdateLedger();
    ledger.append(update('u1', 1), undefined, 100);
    expect(() => ledger.append(update('u1', 1), undefined, 200)).toThrow(/already recorded/);
    expect(() => ledger.append(update('u2', 2), 'u1', 300)).not.toThrow(); // different metrics → different hash
    expect(ledger.activeTip()?.updateId).toBe('u2');
    ledger.supersede('u1', 'u2');
    expect(ledger.activeEntries().map((e) => e.updateId)).toEqual(['u2']);
    expect(ledger.lineage('u2').map((e) => e.updateId)).toEqual(['u1', 'u2']);
    expect(updateContentHash(update('x', 1))).toBe(updateContentHash(update('x', 1)));
  });

  it('rollback cascades to descendants and survives JSONL round-trip', () => {
    const ledger = new UpdateLedger();
    ledger.append(update('a', 1));
    ledger.append(update('b', 2), 'a');
    ledger.append(update('c', 3), 'b');
    expect(ledger.rollback('b')).toBe(2); // b and c (a is an ancestor, unaffected)
    expect(ledger.activeTip()?.updateId).toBe('a');
    const restored = UpdateLedger.fromJsonl(ledger.exportJsonl());
    expect(restored.size).toBe(3);
    expect(restored.activeTip()?.updateId).toBe('a');
    expect(() => ledger.rollback('zzz')).toThrow(/unknown update/);
  });
});

describe('domain coverage', () => {
  it('flags under-covered domains and proposes clamped corrections', () => {
    const report = coverageReport(
      [{ domain: 'a', sampled: 80 }, { domain: 'b', sampled: 20 }],
      { targetShares: { a: 0.5, b: 0.5 }, underCoveredTolerance: 0.05, correctionGain: 1, maxWeight: 2 },
    );
    const rowB = report.rows.find((r) => r.domain === 'b');
    expect(rowB?.observedShare).toBe(0.2);
    expect(rowB?.underCovered).toBe(true);
    expect(rowB?.weightCorrection).toBeCloseTo(1.6); // 1 + gain·(dev/target) = 1 + 0.6
    expect(report.underCoveredDomains).toEqual(['b']);
    expect(report.tvDistance).toBeCloseTo(0.3);
    const corrected = applyCoverageCorrections({ a: 1, b: 1 }, report);
    expect(corrected.b / corrected.a).toBeCloseTo(1.6);
    expect(corrected.a + corrected.b).toBeCloseTo(1);
  });

  it('assigns uniform residual shares to untargeted domains and validates config', () => {
    const report = coverageReport(
      [{ domain: 'x', sampled: 10 }, { domain: 'y', sampled: 10 }],
      { ...DEFAULT_DOMAIN_COVERAGE_CONFIG, targetShares: { x: 0.5 } },
    );
    const rowY = report.rows.find((r) => r.domain === 'y');
    expect(rowY?.targetShare).toBeCloseTo(0.5);
    expect(validateCoverageConfig({ ...DEFAULT_DOMAIN_COVERAGE_CONFIG, targetShares: { a: 0.6, b: 0.4 } })).toBeUndefined();
    expect(() => validateCoverageConfig({ ...DEFAULT_DOMAIN_COVERAGE_CONFIG, targetShares: { a: 1.5 } })).toThrow(/targetShares/);
    expect(() => validateCoverageConfig({ ...DEFAULT_DOMAIN_COVERAGE_CONFIG, targetShares: { a: 0.6, b: 0.6 } })).toThrow(/targetShares/);
  });
});
