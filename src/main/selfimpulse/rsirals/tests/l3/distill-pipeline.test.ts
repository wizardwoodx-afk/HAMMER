// Spec: acceptance gate + distillation pipeline loop + job runner.

import { describe, expect, it } from 'vitest';
import { AcceptanceGate } from '../../src/l3/distill/acceptance-gate.js';
import { DistillationPipeline } from '../../src/l3/distill/pipeline.js';
import { DistillJobRunner } from '../../src/l3/distill/job-runner.js';
import { FakeModelClient, makeBus, makeTask, makeTrajectory, makeStep, makeOutcome, FakeRolloutEngine } from './helpers.js';
import { mkdtempSync, rmSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Trajectory, Task } from '../../src/l3/base.js';

describe('AcceptanceGate', () => {
  it('rejects regressions and accepts genuine improvements', () => {
    const gate = new AcceptanceGate({ minImprovement: 0.05 });
    gate.setBaseline([0.6, 0.6, 0.6]);
    const reg = gate.evaluate([0.5, 0.5]);
    expect(reg.accepted).toBe(false);
    expect(reg.reason).toContain('regression');
    const better = gate.evaluate([0.7, 0.7]);
    expect(better.accepted).toBe(true);
    expect(better.delta).toBeCloseTo(0.1);
  });

  it('promoting moves the baseline forward', () => {
    const gate = new AcceptanceGate({ minImprovement: 0.05 });
    gate.setBaseline([0.5]);
    gate.promote([0.8]);
    expect(gate.currentBaseline).toBeCloseTo(0.8);
    const now = gate.evaluate([0.8]);
    expect(now.accepted).toBe(false); // no improvement over new baseline
  });

  it('rejects empty candidate evaluations', () => {
    const gate = new AcceptanceGate({ minImprovement: 0.01 });
    gate.setBaseline([0.5]);
    expect(gate.evaluate([]).accepted).toBe(false);
  });

  it('honors minEvalTasks', () => {
    const gate = new AcceptanceGate({ minImprovement: 0, minEvalTasks: 5 });
    gate.setBaseline([0.5]);
    expect(gate.evaluate([0.9, 0.9]).accepted).toBe(false);
    expect(gate.evaluate([0.9, 0.9, 0.9, 0.9, 0.9]).accepted).toBe(true);
  });

  it('applies the stddev multiplier to the threshold', () => {
    const gate = new AcceptanceGate({ minImprovement: 0, stdDevMultiplier: 10 });
    gate.setBaseline([0.5, 0.5, 0.5, 0.5]);
    const marginal = gate.evaluate([0.52, 0.48]); // high variance → large threshold
    expect(marginal.accepted).toBe(false);
  });

  it('rollback keeps the previous champion baseline', () => {
    const gate = new AcceptanceGate({ minImprovement: 0.05 });
    gate.setBaseline([0.6]);
    gate.rollback();
    expect(gate.currentBaseline).toBeCloseTo(0.6);
  });
});

function qualityTrajectories(tasks: readonly Task[], quality: number): (tasks: readonly Task[]) => Trajectory[] {
  return (ts) => ts.map((t, i) => makeTrajectory({
    id: `q${quality}_t${t.id}_${i}`,
    taskId: t.id,
    steps: [makeStep(0, { thought: 'systematic reasoning that generalizes well' }), makeStep(1, { action: 'verify-result' })],
    outcome: makeOutcome({ success: quality > 0.5, score: quality, qualityScore: quality, verifierPass: quality > 0.5 }),
  }));
}

describe('DistillationPipeline', () => {
  function makePipeline(outputDir: string, qualitySeq: number[]) {
    const tasks = [makeTask({ id: 'task_1', description: 'solve primes' }), makeTask({ id: 'task_2', description: 'sort list' })];
    let call = 0;
    const rollouts = new FakeRolloutEngine((ts, options) => {
      const q = qualitySeq[Math.min(call, qualitySeq.length - 1)];
      call++;
      return qualityTrajectories(tasks, q)(ts);
    });
    const pipeline = new DistillationPipeline(new FakeModelClient(), rollouts, undefined, makeBus(), {
      outputDir,
      job: { minImprovement: 0.02, maxRetriesPerStage: 1, sftMinCount: 1, dpoMinCount: 0 },
    });
    return { pipeline, tasks, rollouts };
  }

  it('accepts an improved iteration and writes checksummed artifacts', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'l3pipe-'));
    const { pipeline, tasks } = makePipeline(dir, [0.5, 0.8]);
    const baseline = await pipeline.seedBaseline(tasks);
    expect(baseline).toBeCloseTo(0.5);

    const result = await pipeline.iterate(tasks);
    expect(result.acceptance.accepted).toBe(true);
    expect(result.curation.stats.passedFilters).toBeGreaterThan(0);
    expect(result.sft.length).toBeGreaterThan(0);
    expect(result.guidance.length).toBeGreaterThan(0);
    const kinds = result.artifacts.map((a) => a.kind);
    expect(kinds).toContain('sft');
    expect(kinds).toContain('guidance');
    for (const a of result.artifacts) expect(existsSync(a.artifact)).toBe(true);
    rmSync(dir, { recursive: true, force: true });
  });

  it('rejects a regressing iteration (acceptance gate)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'l3pipe-'));
    const { pipeline, tasks } = makePipeline(dir, [0.5, 0.8, 0.3]);
    await pipeline.seedBaseline(tasks);
    await pipeline.iterate(tasks); // accepted → baseline 0.8
    const regressed = await pipeline.iterate(tasks); // quality 0.3
    expect(regressed.acceptance.accepted).toBe(false);
    expect(regressed.acceptance.delta).toBeLessThan(0.02);
    expect(regressed.acceptance.reason).toContain('threshold');
    rmSync(dir, { recursive: true, force: true });
  });

  it('emits stage + acceptance events through the bus', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'l3pipe-'));
    const bus = makeBus();
    const stages: string[] = [];
    bus.on('l3/distill.stage', (p) => stages.push(`${p.stage}:${p.status}`));
    bus.on('l3/distill.accept', () => stages.push('accept'));
    const tasks = [makeTask({ id: 'task_1', description: 'x' })];
    const rollouts = new FakeRolloutEngine((ts) => qualityTrajectories(tasks, 0.8)(ts));
    const pipeline = new DistillationPipeline(new FakeModelClient(), rollouts, undefined, bus, {
      outputDir: dir, job: { minImprovement: 0.02, maxRetriesPerStage: 0, sftMinCount: 1, dpoMinCount: 0 },
    });
    await pipeline.seedBaseline(tasks);
    await pipeline.iterate(tasks);
    expect(stages.some((s) => s.endsWith('collect:ok'))).toBe(true);
    expect(stages).toContain('accept');
    rmSync(dir, { recursive: true, force: true });
  });

  it('retries failed stages and reports failure after retries are exhausted', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'l3pipe-'));
    const tasks = [makeTask({ id: 'task_1', description: 'x' })];
    let fails = 0;
    const rollouts = new FakeRolloutEngine((ts) => {
      fails++;
      if (fails === 2) throw new Error('transient rollout crash'); // first call is seedBaseline
      return qualityTrajectories(tasks, 0.8)(ts);
    });
    const pipeline = new DistillationPipeline(new FakeModelClient(), rollouts, undefined, makeBus(), {
      outputDir: dir, job: { minImprovement: 0.02, maxRetriesPerStage: 2, sftMinCount: 1, dpoMinCount: 0 },
    });
    await pipeline.seedBaseline(tasks);
    const result = await pipeline.iterate(tasks);
    expect(result.sft.length).toBeGreaterThan(0); // recovered on retry
    rmSync(dir, { recursive: true, force: true });
  });

  it('fails the SFT stage when no winners pass the minimum count', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'l3pipe-'));
    const tasks = [makeTask({ id: 'task_1', description: 'x' })];
    const rollouts = new FakeRolloutEngine(() => [
      makeTrajectory({ taskId: 'task_1', steps: [makeStep(0, { thought: '' })], outcome: makeOutcome({ success: false, score: 0.1, qualityScore: 0.1 }) }),
    ]);
    const pipeline = new DistillationPipeline(new FakeModelClient(), rollouts, undefined, makeBus(), {
      outputDir: dir, job: { minImprovement: 0.02, maxRetriesPerStage: 0, sftMinCount: 5, dpoMinCount: 0 },
    });
    await pipeline.seedBaseline(tasks);
    await expect(pipeline.iterate(tasks)).rejects.toThrow();
    rmSync(dir, { recursive: true, force: true });
  });
});

describe('DistillJobRunner', () => {
  it('runs N iterations, verifies artifact checksums, persists state', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'l3job-'));
    const statePath = join(dir, 'state.json');
    const tasks = [makeTask({ id: 'task_1', description: 'x' })];
    let call = 0;
    const rollouts = new FakeRolloutEngine((ts) => {
      const q = call === 0 ? 0.5 : 0.9;
      call++;
      return qualityTrajectories(tasks, q)(ts);
    });
    const pipeline = new DistillationPipeline(new FakeModelClient(), rollouts, undefined, makeBus(), {
      outputDir: dir, job: { minImprovement: 0.02, maxRetriesPerStage: 1, sftMinCount: 1, dpoMinCount: 0 },
    });
    const runner = new DistillJobRunner(pipeline, makeBus(), { statePath, iterations: 2 });
    const state = await runner.runJob(tasks);
    expect(state.status).toBe('completed');
    expect(state.iterations).toBe(2);
    expect(state.stages.some((s) => s.stage === 'seed-baseline' && s.status === 'ok')).toBe(true);
    expect(state.artifacts.length).toBeGreaterThanOrEqual(2);
    expect(state.stages.filter((s) => s.stage.startsWith('verify:')).every((s) => s.status === 'ok')).toBe(true);

    const persisted = JSON.parse(readFileSync(statePath, 'utf8')) as Array<{ jobId: string; status: string }>;
    expect(persisted).toHaveLength(1);
    expect(persisted[0].status).toBe('completed');
    expect(runner.getJob(state.jobId)).toBeDefined();
    rmSync(dir, { recursive: true, force: true });
  });

  it('marks the job failed when a stage cannot recover', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'l3job-'));
    const tasks = [makeTask({ id: 'task_1', description: 'x' })];
    const rollouts = new FakeRolloutEngine(() => { throw new Error('permanent failure'); });
    const pipeline = new DistillationPipeline(new FakeModelClient(), rollouts, undefined, makeBus(), {
      outputDir: dir, job: { minImprovement: 0.02, maxRetriesPerStage: 1, sftMinCount: 1, dpoMinCount: 0 },
    });
    const runner = new DistillJobRunner(pipeline, makeBus(), { iterations: 1 });
    const state = await runner.runJob(tasks);
    expect(state.status).toBe('failed');
    expect(state.error).toContain('permanent failure');
    rmSync(dir, { recursive: true, force: true });
  });
});
