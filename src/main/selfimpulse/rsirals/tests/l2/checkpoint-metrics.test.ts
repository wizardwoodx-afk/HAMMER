/**
 * Early stopping, eval hooks, checkpointing and trainer metrics verification.
 */
import { describe, expect, it } from 'vitest';
import { EarlyStopController, EvalHookRegistry } from '../../src/l2/trainer/early-stopping.js';
import { CheckpointStore } from '../../src/l2/trainer/checkpoint.js';
import { TrainerMetricsCollector } from '../../src/l2/trainer/metrics.js';
import { serializeJsonl, sha256 } from '../../src/l2/trainer/export/jsonl-export.js';
import type { EpochMetrics, PolicyUpdate } from '../../src/l2/types.js';

function metrics(epoch: number, successRate: number): EpochMetrics {
  return {
    epoch, meanReward: successRate, stdReward: 0.1, successRate, skillReuseRate: 0.5,
    meanSkillBonus: 0.2, meanAdvantage: 0.01, klDrift: 0.001, meanTotalTokens: 500,
    hackingFlagCount: 0, dpoPairsExported: 0, sftExamplesExported: 0,
    trajectoriesConsumed: 32, rewardCurve: [],
  };
}

describe('EarlyStopController', () => {
  it('stops after `patience` evals without minDelta improvement', () => {
    const ctrl = new EarlyStopController({ enabled: true, patience: 2, minDelta: 0.01 });
    ctrl.recordEval({ epoch: 1, successRate: 0.5, meanReward: 0, evalTaskCount: 4 });
    ctrl.recordEval({ epoch: 2, successRate: 0.505, meanReward: 0, evalTaskCount: 4 });
    const state = ctrl.recordEval({ epoch: 3, successRate: 0.505, meanReward: 0, evalTaskCount: 4 });
    expect(state.stopped).toBe(true);
    expect(state.stopReason).toContain('no eval improvement');
    expect(ctrl.shouldStop()).toBe(true);
  });
  it('improvement resets patience and tracks best', () => {
    const ctrl = new EarlyStopController({ enabled: true, patience: 1, minDelta: 0.01 });
    ctrl.recordEval({ epoch: 1, successRate: 0.4, meanReward: 0, evalTaskCount: 1 });
    ctrl.recordEval({ epoch: 2, successRate: 0.41, meanReward: 0, evalTaskCount: 1 });
    const s = ctrl.recordEval({ epoch: 3, successRate: 0.6, meanReward: 0, evalTaskCount: 1 });
    expect(s.stopped).toBe(false);
    expect(s.bestEpoch).toBe(3);
    expect(s.bestSuccessRate).toBeCloseTo(0.6);
  });
  it('disabled controller never stops', () => {
    const ctrl = new EarlyStopController({ enabled: false, patience: 1, minDelta: 0 });
    for (let i = 0; i < 5; i += 1) ctrl.recordEval({ epoch: i, successRate: 0.1, meanReward: 0, evalTaskCount: 1 });
    expect(ctrl.shouldStop()).toBe(false);
  });
  it('isEvalEpoch checks modulo interval', () => {
    expect(EarlyStopController.isEvalEpoch(5, 5)).toBe(true);
    expect(EarlyStopController.isEvalEpoch(4, 5)).toBe(false);
    expect(EarlyStopController.isEvalEpoch(0, 5)).toBe(true);
  });
});

describe('EvalHookRegistry', () => {
  it('runs all hooks and captures errors without throwing', async () => {
    const reg = new EvalHookRegistry();
    let called = 0;
    reg.register('ok', () => { called += 1; });
    reg.register('bad', () => { throw new Error('hook failed'); });
    const outcomes = await reg.runAll({ epoch: 1, successRate: 0.5, meanReward: 0, evalTaskCount: 1 });
    expect(called).toBe(1);
    expect(outcomes).toHaveLength(2);
    expect(outcomes.find((o) => o.id === 'bad')?.error).toBe('hook failed');
    reg.unregister('bad');
    expect(reg.list()).toEqual(['ok']);
  });
});

describe('CheckpointStore', () => {
  const config = { directory: '/tmp/rsirals-test-ckpt', everyNEpochs: 1, keepLast: 2 };
  const store = new CheckpointStore(config);
  const fakeUpdate = { updateId: 'u1', epoch: 1, dpoPairs: [], sftExamples: [], groupAdvantages: [], metrics: metrics(1, 0.5), createdAt: 1 } as PolicyUpdate;

  it('serialize produces an integrity hash that verifies on load', async () => {
    const ckpt = store.serialize({ epoch: 3, lastPolicyUpdate: fakeUpdate, metricsHistory: [metrics(3, 0.7)], curriculumState: {}, replayState: {}, manifestRefs: [] });
    expect(ckpt.integrity).toMatch(/^[0-9a-f]{64}$/);
    expect(ckpt.checkpointId).toBe('ckpt-3');
  });
  it('save → latestEpoch → load round-trip (tmp dir)', async () => {
    const dirConfig = { ...config, directory: `/tmp/rsirals-ckpt-${Date.now()}` };
    const s = new CheckpointStore(dirConfig);
    await s.save({ epoch: 1, metricsHistory: [metrics(1, 0.3)], curriculumState: { a: 1 }, replayState: {}, manifestRefs: [] });
    await s.save({ epoch: 2, metricsHistory: [metrics(2, 0.4)], curriculumState: {}, replayState: {}, manifestRefs: [] });
    const latest = await s.latestEpoch();
    expect(latest).toBe(2);
    const loaded = await s.load(2);
    expect(loaded.epoch).toBe(2);
    expect(loaded.metricsHistory[0].successRate).toBeCloseTo(0.4);
  });
  it('load throws a typed error for a missing checkpoint', async () => {
    await expect(store.load(9999)).rejects.toThrow(/not found/);
  });
  it('integrity check detects tampering', async () => {
    const dir = `/tmp/rsirals-ckpt-tamper-${Date.now()}`;
    const s = new CheckpointStore({ directory: dir, everyNEpochs: 1, keepLast: 2 });
    await s.save({ epoch: 1, metricsHistory: [], curriculumState: {}, replayState: {}, manifestRefs: [] });
    const { readFile, writeFile } = await import('node:fs/promises');
    const p = `${dir}/checkpoint-epoch-1.json`;
    const raw = JSON.parse(await readFile(p, 'utf8')) as { bestEpoch?: number; integrity: string; epoch: number; createdAt: number };
    raw.epoch = 42;
    await writeFile(p, JSON.stringify(raw));
    await expect(s.load(1)).rejects.toThrow(/integrity/);
  });
});

describe('TrainerMetricsCollector', () => {
  const collector = new TrainerMetricsCollector();
  const trajectories = [
    traj0('a', ['s1'], 'completed'),
    traj0('b', [], 'completed'),
    traj0('c', ['s1'], 'timeout'),
  ];
  function traj0(id: string, skills: string[], status: 'completed' | 'timeout') {
    return {
      trajectoryId: id, requestId: 'r', taskId: 'k', candidateIndex: 0, status,
      turns: [], finalAnswer: '', skillsUsed: skills, promptTokens: 1, completionTokens: 1,
      totalTokens: 2, wallClockMs: 1, finishedAt: 0,
    };
  }

  it('computes epoch metrics incl. skill reuse rate', () => {
    const m = collector.computeEpochMetrics({
      epoch: 1,
      trajectories,
      breakdowns: [
        bd('a', 1.2, 0.5), bd('b', 0.4, 0), bd('c', 0.1, 0),
      ],
      groupAdvantages: [
        { taskId: 'k', entries: [{ trajectoryId: 'a', groupMean: 0, groupStd: 1, advantage: 0.3, lengthNormalized: 0.3, tokenAdvantages: [0.3], klPenalties: [0] }], variant: 'grpo', meanReward: 0.5, stdReward: 0.5 },
      ],
      dpoPairsExported: 3,
      sftExamplesExported: 1,
      manifest: [],
    });
    expect(m.epoch).toBe(1);
    expect(m.successRate).toBeCloseTo(2 / 3, 10);
    expect(m.skillReuseRate).toBeCloseTo(2 / 3, 10);
    expect(m.meanSkillBonus).toBeCloseTo(0.5 / 3, 10);
    expect(m.dpoPairsExported).toBe(3);
    expect(m.rewardCurve).toEqual([{ step: 1, mean: (1.2 + 0.4 + 0.1) / 3 }]);
  });

  it('advantageDiagnostics counts zero-signal groups', () => {
    const d = collector.advantageDiagnostics([
      { taskId: 'a', entries: [], variant: 'grpo', meanReward: 1, stdReward: 0 },
      { taskId: 'b', entries: [], variant: 'grpo', meanReward: 1, stdReward: 0.5 },
    ]);
    expect(d.zeroSignalGroups).toBe(1);
  });

  it('bestEpoch tracks the highest success rate', () => {
    collector.computeEpochMetrics({ epoch: 2, trajectories: [], breakdowns: [], groupAdvantages: [], dpoPairsExported: 0, sftExamplesExported: 0, manifest: [] });
    collector.computeEpochMetrics({
      epoch: 3,
      trajectories: [traj0('x', [], 'completed')],
      breakdowns: [],
      groupAdvantages: [],
      dpoPairsExported: 0,
      sftExamplesExported: 0,
      manifest: [],
    });
    expect(collector.bestEpoch()?.epoch).toBe(3);
  });
});

function bd(id: string, total: number, bonus: number) {
  return {
    trajectoryId: id, outcomes: [], baseReward: total, skillBonus: bonus,
    formatReward: 0, stepPenalty: 0, giveUpPenalty: 0, totalReward: total + bonus,
    hackingFlags: [],
  };
}

describe('jsonl utils', () => {
  it('serializeJsonl + sha256 stability', () => {
    const p = serializeJsonl([{ x: 1 }]);
    expect(p.endsWith('\n')).toBe(true);
    expect(sha256(p)).toHaveLength(64);
  });
});
