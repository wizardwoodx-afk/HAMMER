/**
 * TrainingLoop end-to-end verification with stubbed model/skills/verifiers:
 * epochs produce PolicyUpdates with DPO/SFT artifacts, metrics, checkpointing,
 * early stopping, KL flagging, and curriculum-driven task selection.
 */
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TrainingLoop } from '../../src/l2/trainer/training-loop.js';
import { VerifierRegistry } from '../../src/l2/rewards/verifier-registry.js';
import { EventBus, type RLModelClient, type RLSkillLibraryPort, type RolloutTask, type TrainingLoopConfigInput, type RolloutTurn } from '../../src/l2/index.js';

const TASKS: RolloutTask[] = [
  { id: 't-add', prompt: 'compute 2+2', domain: 'math', difficulty: 0.4, verifierId: 'v-num', metadata: {}, reference: { answer: '4' } },
  { id: 't-mul', prompt: 'compute 3*3', domain: 'math', difficulty: 0.6, verifierId: 'v-num', metadata: {}, reference: { answer: '9' } },
];

/** Deterministic model: answers the task exactly; low temp → exact match. */
function stubModel(): RLModelClient {
  return {
    async complete(turns: readonly RolloutTurn[], opts) {
      const user = [...turns].reverse().find((t) => t.role === 'user');
      const answer = user?.content.includes('2+2') ? 'The answer is 4.' : 'The answer is 9.';
      const noisy = opts.temperature > 0.5 && (opts.seed ?? 0) % 2 === 1;
      return {
        content: noisy ? 'I cannot solve this task.' : answer,
        promptTokens: 12,
        completionTokens: 8,
        logprobs: noisy ? [-0.9, -0.9] : [-0.01, -0.01],
      };
    },
    async scoreLogprobs(turns: readonly RolloutTurn[]) {
      return turns.flatMap((t) => new Array(2).fill(t.role === 'assistant' ? -0.01 : -0.02));
    },
  };
}

function stubSkills(): RLSkillLibraryPort {
  return {
    retrieve: async () => [],
    getSkill: async () => undefined,
    recordUsage: async () => undefined,
  };
}

function registryFor(): VerifierRegistry {
  const registry = new VerifierRegistry();
  registry.register({
    id: 'v-num',
    kind: 'task-success',
    options: { mustInclude: [], mustNotInclude: [], numericTolerance: 1e-6 },
    weight: 1,
    gating: true,
    enabled: true,
  });
  registry.register({
    id: 'v-format',
    kind: 'trajectory-format',
    options: { minTurns: 1, maxTurns: 16, requireValidToolJson: true, requireSaneAlternation: true, requireFinalAnswer: true, requireToolUse: false },
    weight: 0.5,
    gating: false,
    enabled: true,
  });
  return registry;
}

function config(dir: string, over: Partial<TrainingLoopConfigInput> = {}): TrainingLoopConfigInput {
  return {
    maxEpochs: 3,
    groupSize: 4,
    rolloutsPerEpoch: 2,
    evalEveryNEpochs: 1,
    evalTaskIds: ['t-add'],
    advantage: { variant: 'grpo-std-norm', stdEpsilon: 1e-6, discountGamma: 0.99, lengthNormExponent: 0, klCoefficient: 0, klEpsilon: 1e-6 },
    ppoClipEpsilon: 0.2,
    valueLossCoefficient: 0.5,
    entropyBonusCoefficient: 0.01,
    targetKl: 0.05,
    earlyStop: { enabled: false, patience: 3, minDelta: 0.01 },
    export: { directory: join(dir, 'exports'), sftMinReward: 0.8, dpoMinGap: 0.3, rejectionSamplingRounds: 2, maxPairsPerEpoch: 16 },
    checkpoint: { directory: join(dir, 'ckpt'), everyNEpochs: 1, keepLast: 2 },
    ...over,
  };
}

function ctx(dir: string) {
  return {
    model: stubModel(),
    skills: stubSkills(),
    events: new EventBus(),
    rng: () => () => 0.5,
  };
}

describe('TrainingLoop end-to-end', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'rsirals-l2-'));
  });

  it('runs epochs producing full PolicyUpdate artifacts and metrics', async () => {
    const loop = new TrainingLoop({ ctx: ctx(dir), registry: registryFor(), tasks: TASKS, config: config(dir) });
    const summary = await loop.run();
    expect(summary.epochsCompleted).toBe(3);
    expect(summary.finalMetrics).toBeDefined();
    expect(summary.finalMetrics?.trajectoriesConsumed).toBe(8); // 2 tasks × group 4
    // Half the candidates (even seeds) succeed at temp 0.8: mixed rewards.
    expect(summary.finalMetrics?.stdReward).toBeGreaterThan(0);
  });

  it('exports DPO pairs and SFT winners as JSONL with manifest entries', async () => {
    const loop = new TrainingLoop({ ctx: ctx(dir), registry: registryFor(), tasks: TASKS, config: config(dir) });
    const result = await loop.runEpoch();
    expect(result.policyUpdate.dpoPairs.length).toBeGreaterThan(0);
    expect(result.policyUpdate.sftExamples.length).toBeGreaterThan(0);
    const kinds = result.manifest.map((m) => m.kind);
    expect(kinds).toContain('dpo-jsonl');
    expect(kinds).toContain('sft-jsonl');
    for (const m of result.manifest) {
      expect(m.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(m.records).toBeGreaterThan(0);
    }
  });

  it('flags KL blow-up when reference logprobs diverge wildly', async () => {
    const badModel: RLModelClient = {
      async complete() {
        return { content: 'x', promptTokens: 1, completionTokens: 1, logprobs: [-15, -15] };
      },
      async scoreLogprobs() {
        return [-0.001, -0.001];
      },
    };
    const loop = new TrainingLoop({
      ctx: { model: badModel, skills: stubSkills(), events: new EventBus(), rng: () => () => 0.5 },
      registry: registryFor(),
      tasks: TASKS,
      config: config(dir),
    });
    const result = await loop.runEpoch();
    expect(result.klFlagged).toBe(true);
  });

  it('early stopping halts when eval success rate plateaus', async () => {
    const loop = new TrainingLoop({
      ctx: ctx(dir),
      registry: registryFor(),
      tasks: TASKS,
      config: config(dir, { earlyStop: { enabled: true, patience: 1, minDelta: 0.5 }, evalEveryNEpochs: 1, maxEpochs: 10 }),
      evalRunner: async () => 0.5, // constant eval → no improvement
    });
    const summary = await loop.run();
    expect(summary.stoppedEarly).toBe(true);
    expect(summary.stopReason).toContain('no eval improvement');
    expect(summary.epochsCompleted).toBeLessThan(10);
  });

  it('eval hooks run at eval epochs', async () => {
    const loop = new TrainingLoop({ ctx: ctx(dir), registry: registryFor(), tasks: TASKS, config: config(dir) });
    const spy = vi.fn();
    loop.evalHooks.register('spy', spy);
    await loop.runEpoch();
    expect(spy).toHaveBeenCalled();
  });

  it('checkpointing saves and enables resume', async () => {
    const loop = new TrainingLoop({ ctx: ctx(dir), registry: registryFor(), tasks: TASKS, config: config(dir) });
    await loop.run();
    expect(loop.currentEpoch()).toBe(3);
    const resumed = new TrainingLoop({ ctx: ctx(dir), registry: registryFor(), tasks: TASKS, config: config(dir) });
    const summary = await resumed.resume();
    expect(summary.epochsCompleted).toBeGreaterThan(0);
  });

  it('invalid config throws a typed error', () => {
    expect(() => new TrainingLoop({
      ctx: ctx(dir),
      registry: registryFor(),
      tasks: TASKS,
      config: config(dir, { groupSize: 1 }),
    })).toThrow(/invalid training config/);
  });

  it('curriculum scheduler drives task selection across epochs', async () => {
    const { CurriculumScheduler } = await import('../../src/l2/curriculum/scheduler.js');
    const curriculum = new CurriculumScheduler({});
    const loop = new TrainingLoop({
      ctx: ctx(dir),
      registry: registryFor(),
      tasks: TASKS,
      config: config(dir, { rolloutsPerEpoch: 1 }),
      curriculum,
    });
    const result = await loop.runEpoch();
    // 1 rollout with groupSize 4 → exactly 4 candidates of one task.
    const ids = new Set(result.rollouts.groups.flatMap((g) => g.candidates.map((c) => c.taskId)));
    expect(ids.size).toBe(1);
  });
});
