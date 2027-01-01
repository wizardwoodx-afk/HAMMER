/** Tests for core domain types: Zod schemas, reward aggregation, GRPO advantages, benchmark gates. */
import { describe, expect, it } from 'vitest';
import { makeSkill, decayUtility, updateUtility, SkillSchema } from '../../src/core/types/skill.js';
import { sha256Short } from '../../src/core/utils/crypto.js';
import { makeEpisode, sumUsage, EpisodeSchema } from '../../src/core/types/episode.js';
import { aggregateReward } from '../../src/core/types/reward.js';
import { computeAdvantages, makeRolloutGroup, PolicyVersionSchema } from '../../src/core/types/policy.js';
import { summarizeBenchmark, wilsonLowerBound, BenchmarkSchema } from '../../src/core/types/benchmark.js';
import { makeTrajectory, stepSignatureSimilarity } from '../../src/core/types/trajectory.js';
import { makeApproval, ApprovalSchema } from '../../src/core/types/audit.js';
import { computeSalience, ReflectionRecordSchema } from '../../src/core/types/experience.js';
import { canTransition, transitionJob } from '../../src/core/types/distillation.js';
import { HarnessVariantSchema } from '../../src/core/types/harness.js';
import { PatchSchema } from '../../src/core/types/patch.js';
import { ValidationError } from '../../src/core/errors/index.js';
import { parseAs } from '../../src/core/utils/json.js';

describe('skills', () => {
  const skill = makeSkill({
    name: 'retry-on-429',
    description: 'Retry with backoff on rate limits',
    kind: 'heuristic',
    body: 'When a tool returns 429, retry after delay.',
    contentHash: sha256Short('retry-on-429'),
  });

  it('builds valid skills with ULIDs', () => {
    expect(SkillSchema.safeParse(skill).success).toBe(true);
    expect(skill.status).toBe('candidate');
    expect(skill.version).toBe(1);
  });

  it('rejects bad utility and names', () => {
    expect(SkillSchema.safeParse({ ...skill, utility: 5 }).success).toBe(false);
    expect(SkillSchema.safeParse({ ...skill, name: '' }).success).toBe(false);
  });

  it('decays utility with half-life and clamps EMA updates', () => {
    expect(decayUtility(1, 0, 100)).toBe(1);
    expect(decayUtility(1, 100, 100)).toBeCloseTo(0.5);
    expect(updateUtility(0.5, 1)).toBeCloseTo(0.6);
    expect(updateUtility(0.5, 5)).toBe(updateUtility(0.5, 1)); // score clamped to [0,1]
  });
});

describe('episodes', () => {
  const ep = makeEpisode({ id: 'e1', traceId: 't1', taskId: 'task-1', layer: 2, startedAt: 100 });

  it('creates finalized-shaped episodes and validates steps', () => {
    expect(EpisodeSchema.safeParse(ep).success).toBe(true);
    const withStep = {
      ...ep,
      outcome: 'success' as const,
      finishedAt: 200,
      steps: [{
        id: 's1', index: 0, modelId: 'primary', skillIds: [], toolCalls: [],
        prompt: 'p', response: 'r',
        usage: { inputTokens: 10, outputTokens: 5, cacheReadTokens: 0 },
        startedAt: 100, finishedAt: 150,
      }],
    };
    expect(EpisodeSchema.safeParse(withStep).success).toBe(true);
    expect(sumUsage(withStep.steps)).toEqual({ inputTokens: 10, outputTokens: 5 });
  });

  it('rejects invalid layers', () => {
    expect(EpisodeSchema.safeParse({ ...ep, layer: 5 }).success).toBe(false);
  });
});

describe('reward aggregation (SAGE Eq.1)', () => {
  it('computes weighted components and discounted step rewards', () => {
    const r = aggregateReward({
      episodeId: 'e1', success: 1, skillUse: 0.5, verifier: 0.8,
      stepCount: 4, maxSteps: 8,
      weights: { success: 0.6, skill: 0.15, verifier: 0.25, lengthPenalty: 0.01 },
      gamma: 0.99, now: 1,
    });
    expect(r.total).toBeCloseTo(0.6 + 0.075 + 0.2 - 0.01 * Math.max(0, (4 / 8 - 0.5) * 2));
    expect(r.components).toHaveLength(4);
    expect(r.stepRewards).toHaveLength(4);
    expect(r.stepRewards[3]!.value).toBeCloseTo(r.total); // terminal step undiscounted
    expect(r.sanity.nanFree).toBe(true);
    expect(r.sanity.inRange).toBe(true);
  });

  it('flags NaN as insane', () => {
    const r = aggregateReward({
      episodeId: 'e', success: NaN, skillUse: 0, verifier: 0, stepCount: 1, maxSteps: 1,
      weights: { success: 1, skill: 0, verifier: 0, lengthPenalty: 0 }, gamma: 1, now: 1,
    });
    expect(r.sanity.nanFree).toBe(false);
  });

  it('length penalty kicks in past half budget', () => {
    const r = aggregateReward({
      episodeId: 'e', success: 0, skillUse: 0, verifier: 0, stepCount: 8, maxSteps: 8,
      weights: { success: 1, skill: 0, verifier: 0, lengthPenalty: 1 }, gamma: 1, now: 1,
    });
    const penalty = r.components.find((c) => c.name === 'length-penalty')!;
    expect(penalty.raw).toBeCloseTo(1);
    expect(penalty.contribution).toBeLessThan(0);
  });
});

describe('GRPO advantages', () => {
  it('group-normalizes rewards; zero-variance groups get zeros', () => {
    const adv = computeAdvantages([1, 2, 3]);
    const mean = (1 + 2 + 3) / 3;
    expect(adv[0]).toBeCloseTo((1 - mean) / Math.sqrt(2 / 3));
    expect(computeAdvantages([5, 5, 5])).toEqual([0, 0, 0]);
    expect(computeAdvantages([])).toEqual([]);
  });

  it('rollout groups validate with aligned arrays', () => {
    const ep = makeEpisode({ id: 'e1', traceId: 't', taskId: 'k', layer: 2, startedAt: 0 });
    const g = makeRolloutGroup({
      id: 'g1', taskId: 'k', policyVersionId: 'p1',
      episodes: [ep], rewardsByEpisode: new Map(), // missing -> 0
      rolloutConfig: { temperature: 1, maxSteps: 10, groupSize: 1 },
      createdAt: 0,
    });
    expect(g.rewards).toEqual([0]);
    expect(g.advantages).toEqual([0]);
    expect(PolicyVersionSchema.safeParse({
      id: 'p1', version: 1, status: 'champion', modelId: 'primary', checkpointRef: 'ckpt://1',
      trainStats: { episodes: 10, meanReturn: 0.5, kl: 0.01, loss: 0.3, startedAt: 0, finishedAt: 10 },
      createdAt: 0,
    }).success).toBe(true);
  });
});

describe('benchmark gates', () => {
  const outcomes = Array.from({ length: 20 }, (_, i) => ({
    taskId: `t${i}`, episodeId: `e${i}`, success: i < 18, score: i < 18 ? 0.9 : 0.1, durationMs: 100,
  }));

  it('Wilson lower bound is conservative and monotone in successes', () => {
    expect(wilsonLowerBound(0, 20)).toBe(0);
    expect(wilsonLowerBound(20, 20)).toBeLessThan(1);
    expect(wilsonLowerBound(18, 20)).toBeGreaterThan(wilsonLowerBound(17, 20));
  });

  it('gates pass at required rate and record a reason on failure', () => {
    const pass = summarizeBenchmark({
      id: 'r1', benchmarkId: 'b', variantId: 'v', policyVersionId: 'p',
      outcomes, requiredPassRate: 0.9, confidenceLevel: 0.95, createdAt: 0,
    });
    expect(pass.gate.passed).toBe(true);
    expect(pass.stats.passRate).toBeCloseTo(0.9);
    const fail = summarizeBenchmark({
      id: 'r2', benchmarkId: 'b', variantId: 'v', policyVersionId: 'p',
      outcomes, requiredPassRate: 0.95, confidenceLevel: 0.95, createdAt: 0,
    });
    expect(fail.gate.passed).toBe(false);
    expect(fail.gate.reason).toContain('below required');
  });

  it('benchmarks require tasks', () => {
    expect(BenchmarkSchema.safeParse({ id: 'b', name: 'B', tasks: [] }).success).toBe(false);
    expect(BenchmarkSchema.safeParse({ id: 'b', name: 'B', tasks: [{ taskId: 't', verifierId: 'v' }] }).success).toBe(true);
  });
});

describe('trajectory', () => {
  it('dedup similarity via step signatures', () => {
    const mk = (modelId: string, tool: string) => {
      const ep = makeEpisode({ id: 'x', traceId: 't', taskId: 'k', layer: 2, startedAt: 0 });
      ep.steps = [{
        id: 's', index: 0, modelId, skillIds: [], toolCalls: [],
        prompt: '', response: '', usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0 }, startedAt: 0, finishedAt: 0,
      }];
      void tool;
      return makeTrajectory({ id: 'x', episode: ep, contentHash: 'a'.repeat(16), success: true, verifierScore: 1, shapedScore: 1, sizeBytes: 10, createdAt: 0 });
    };
    expect(stepSignatureSimilarity(mk('m', ''), mk('m', ''))).toBe(1);
    expect(stepSignatureSimilarity(mk('m', ''), mk('n', ''))).toBe(0);
  });
});

describe('audit + approval', () => {
  it('approvals carry expiry and validate', () => {
    const a = makeApproval({ id: 'a1', traceId: 't', subject: { kind: 'tool-call', refId: 'c1', summary: 'rm -rf', risk: 'critical' }, reason: 'destructive', now: 100, timeoutMs: 50 });
    expect(ApprovalSchema.safeParse(a).success).toBe(true);
    expect(a.expiresAt).toBe(150);
    expect(a.status).toBe('pending');
  });
});

describe('experience + reflection', () => {
  it('salience decays with age', () => {
    const rec = {
      id: 'x', traceId: 't', kind: 'episode' as const, refId: 'e', gist: 'g',
      importance: 1, tags: [], retentionFloor: 0.1, createdAt: 0,
    };
    expect(computeSalience(rec, 0)).toBe(1);
    expect(computeSalience(rec, 10 ** 12)).toBeLessThan(0.5);
  });

  it('reflections validate failure modes and proposals', () => {
    expect(ReflectionRecordSchema.safeParse({
      id: 'r', traceId: 't', episodeId: 'e',
      positives: [], negatives: [{ stepIndex: 0, note: 'used wrong tool', failureMode: 'wrong-tool' }],
      rootCause: 'tool selection',
      proposal: { kind: 'skill', draft: 'prefer file-read before edit', expectedImpact: 0.4 },
      modelId: 'primary', episodeReturn: 0.2, createdAt: 0,
    }).success).toBe(true);
    expect(ReflectionRecordSchema.safeParse({
      id: 'r', traceId: 't', episodeId: 'e', rootCause: 'x',
      proposal: { kind: 'skill', draft: 'd', expectedImpact: 2 },
      modelId: 'm', episodeReturn: 0, createdAt: 0,
    }).success).toBe(false);
  });
});

describe('distillation job transitions', () => {
  const base = {
    id: 'j', traceId: 't', status: 'queued' as const, teacherModelId: 'primary', studentModelId: 'student',
    trajectoryIds: [], progress: 0, consumed: 0, estimatedTokens: 0, spentTokens: 0, cancelRequested: false, createdAt: 0,
  };

  it('enforces the state machine', () => {
    const running = transitionJob(base as never, 'running', 10);
    expect(running.startedAt).toBe(10);
    const done = transitionJob(running, 'succeeded', 20);
    expect(done.finishedAt).toBe(20);
    expect(() => transitionJob(done, 'running', 30)).toThrow(/invalid distillation job transition/);
    expect(canTransition('failed', 'queued')).toBeNull();
    expect(canTransition('succeeded', 'failed')).not.toBeNull();
  });
});

describe('harness variants + patches', () => {
  it('variants validate harness snapshots and mutations', () => {
    expect(HarnessVariantSchema.safeParse({
      id: 'v1', name: 'baseline', status: 'proposed', parentId: 'root', generation: 0,
      harness: {
        systemTemplate: 'You are RSIRALS.',
        toolset: ['file-read'],
        sampling: { temperature: 0.7, topP: 1, maxTokens: 4096 },
        retrieval: { topK: 5, threshold: 0.5 },
        maxSteps: 20,
      },
      createdAt: 0,
    }).success).toBe(true);
    expect(HarnessVariantSchema.safeParse({
      id: 'v', name: 'v', status: 'proposed', parentId: 'root', generation: 0,
      harness: { systemTemplate: 'x', toolset: [], sampling: { temperature: 3 }, retrieval: { topK: 1, threshold: 0.5 }, maxSteps: 1 },
      createdAt: 0,
    }).success).toBe(false);
  });

  it('patches validate diff shape and hashes', () => {
    expect(PatchSchema.safeParse({
      id: 'p1', traceId: 't', status: 'proposed', filePath: 'src/a.ts',
      diff: '@@ -1,1 +1,1 @@\n-a\n+b', expectedContentHash: '0'.repeat(16), checks: [], risk: 'low', createdAt: 0,
    }).success).toBe(true);
    expect(PatchSchema.safeParse({
      id: 'p2', traceId: 't', status: 'proposed', filePath: 'x', diff: 'd',
      expectedContentHash: 'short', createdAt: 0,
    }).success).toBe(false);
  });
});

describe('schema error surfacing', () => {
  it('parseAs throws ValidationError with issue paths', () => {
    expect(() => parseAs({ utility: 9 }, SkillSchema)).toThrow(ValidationError);
    try {
      parseAs({ utility: 9 }, SkillSchema);
    } catch (e) {
      expect((e as ValidationError).message).toContain('utility');
    }
  });
});
