/**
 * Tests for the growth wave: rate limiter, retry policy, context packing,
 * scripted model, RLOO baselines, turn credit assignment, verifier cache,
 * shaping ablation, minibatch sampler, export quality gates, staleness policy,
 * Elo difficulty, prerequisite graph, progress analytics.
 */
import { describe, expect, it } from 'vitest';
import { RateLimiter, DEFAULT_RATE_LIMITER_CONFIG } from '../../src/l2/rollouts/rate-limiter.js';
import { isRetryableError, backoffDelay, runWithRetry, retryOrThrow } from '../../src/l2/rollouts/retry-policy.js';
import { packTurns, windowTurns, estimateTurnTokens } from '../../src/l2/rollouts/context-window-manager.js';
import { ScriptedModelClient, ScriptedToolExecutor } from '../../src/l2/rollouts/fake-model-client.js';
import { buildCampaignReport, compareReports } from '../../src/l2/rollouts/campaign-report.js';
import { rlooAdvantages, maxSubtractAdvantages, medianAdvantages, estimateBaseline, compareBaselines } from '../../src/l2/advantage/rloo-baselines.js';
import { discountedTurnAdvantages, expandTurnCreditToTokens, leaveOneOutTurnAdvantages } from '../../src/l2/advantage/credit-assignment.js';
import { VerifierCache, verifierCacheKey } from '../../src/l2/rewards/verifier-cache.js';
import { recomputeTotal, runAblationStudy, termRewardCorrelation } from '../../src/l2/rewards/shaping-ablation.js';
import { planEpoch, EpochBatchIterator, lcgShuffle } from '../../src/l2/trainer/minibatch-sampler.js';
import { applyExportGates, registerChosenHashes, trajectoryContentHash } from '../../src/l2/trainer/export/quality-gates.js';
import { applyStaleness, evictStale, replayRatioAt, splitBatchBudget, stalenessFactor } from '../../src/l2/replay/staleness-policy.js';
import { EloDifficultyTracker, expectedSuccess } from '../../src/l2/curriculum/elo-difficulty.js';
import { PrerequisiteGraph } from '../../src/l2/curriculum/prerequisite-graph.js';
import { buildTrajectories, frontierSnapshot, detectPlateaus, improvementRanking, bandMigration } from '../../src/l2/curriculum/progress-analytics.js';

const turn = (role: 'user' | 'assistant' | 'tool' | 'system', content: string, tokenCount = Math.ceil(content.length / 4)) => ({ role, content, tokenCount });
const traj = (id: string, over: Record<string, unknown> = {}) => ({
  trajectoryId: id, requestId: 'r', taskId: 't', candidateIndex: 0, status: 'completed',
  turns: [turn('user', 'q'), turn('assistant', `answer-${id}`)],
  finalAnswer: `answer-${id}`, skillsUsed: [], promptTokens: 2, completionTokens: 3,
  totalTokens: 5, wallClockMs: 1, finishedAt: 0, ...over,
} as Parameters<typeof buildCampaignReport>[0]['groups'][number]['candidates'][number]);

describe('rate limiter', () => {
  it('admits immediately when buckets are full and debits capacity', async () => {
    const limiter = new RateLimiter({ requestsPerMinute: 60, tokensPerMinute: 6_000, maxWaitMs: 100 });
    await expect(limiter.acquire(10)).resolves.toBeUndefined();
    const snap = limiter.snapshot();
    expect(snap.requestTokens).toBeLessThan(snap.requestCapacity as number);
    expect(snap.tokenUnits).toBeLessThan(snap.tokenCapacity as number);
  });

  it('refuses zero-config construction and throws after maxWait on an empty bucket', async () => {
    expect(() => new RateLimiter(DEFAULT_RATE_LIMITER_CONFIG)).toThrow(/positive/);
    const limiter = new RateLimiter({ requestsPerMinute: 60, tokensPerMinute: 60, burstSeconds: 60, maxWaitMs: 30 });
    await expect(limiter.acquire(10_000_000)).rejects.toThrow(/waited|aborted/);
  });

  it('abort stays responsive when the required wait overflows setTimeout', async () => {
    const limiter = new RateLimiter({ tokensPerMinute: 1, maxWaitMs: 400 });
    await limiter.acquire(1); // drain the single burst token
    const controller = new AbortController();
    const started = Date.now();
    const p = limiter.acquire(10_000_000, controller.signal);
    setTimeout(() => controller.abort(), 20);
    await expect(p).rejects.toThrow(/aborted/);
    // Without the clamp the abort listener is dropped by an overflowing timer.
    expect(Date.now() - started).toBeLessThan(300);
  });

  it('tryAcquire is non-blocking and debits', () => {
    const limiter = new RateLimiter({ requestsPerMinute: 6, tokensPerMinute: 0, burstSeconds: 10 });
    expect(limiter.tryAcquire(5)).toBe(true);
    expect(limiter.tryAcquire(10_000)).toBe(false);
  });
});

describe('retry policy', () => {
  it('classifies transient errors', () => {
    expect(isRetryableError(new Error('HTTP 429 too many requests'))).toBe(true);
    expect(isRetryableError(new Error('ECONNRESET'))).toBe(true);
    expect(isRetryableError(new Error('invalid schema'))).toBe(false);
  });

  it('jittered backoff stays in [0, cap]', () => {
    const cfg = { baseDelayMs: 100, maxDelayMs: 500, rng: () => 0.999 };
    expect(backoffDelay(cfg, 1)).toBe(99); // 100 * 0.999 floor
    expect(backoffDelay(cfg, 5)).toBe(499); // capped at 500 * 0.999
  });

  it('retries transient failures then succeeds', async () => {
    let calls = 0;
    const out = await runWithRetry(async () => {
      calls += 1;
      if (calls < 3) throw new Error('503 service unavailable');
      return 'ok';
    }, { maxAttempts: 4, baseDelayMs: 1, rng: () => 0 });
    expect(out.value).toBe('ok');
    expect(out.attempts).toBe(3);
    expect(out.delaysMs).toEqual([0, 0]);
  });

  it('returns structured failure on permanent errors', async () => {
    const out = await runWithRetry(async () => { throw new Error('bad request'); }, { maxAttempts: 2, baseDelayMs: 1 });
    expect(out.value).toBeUndefined();
    expect(out.attempts).toBe(1); // non-retryable → immediate stop
  });

  it('retryOrThrow returns a successful undefined result instead of a failure', async () => {
    await expect(retryOrThrow(async () => undefined)).resolves.toBeUndefined();
    await expect(retryOrThrow(async () => { throw new Error('nope'); }, { maxAttempts: 1 })).rejects.toThrow('nope');
  });
});

describe('context window packing', () => {
  it('passes through when it fits verbatim', () => {
    const turns = [turn('system', 'sys'), turn('user', 'hello world')];
    const plan = packTurns(turns, { maxContextTokens: 1_000, completionHeadroomTokens: 10 });
    expect(plan.fitVerbatim).toBe(true);
    expect(plan.elidedTurns).toBe(0);
  });

  it('keeps system + protected tail and elides the middle', () => {
    const turns = [turn('system', 'S'), ...Array.from({ length: 20 }, (_, i) => turn('user', `middle-${i} padding padding padding`)), turn('user', 'final question')];
    const plan = packTurns(turns, { maxContextTokens: 120, completionHeadroomTokens: 10, protectedTailTurns: 2 });
    expect(plan.fitVerbatim).toBe(false);
    expect(plan.elidedTurns).toBeGreaterThan(0);
    expect(plan.packedTurns[0].role).toBe('system');
    expect(plan.packedTurns.at(-1)?.content).toBe('final question');
    expect(plan.packedTurns.some((t) => t.content.includes('elided'))).toBe(true);
  });

  it('windowTurns keeps only the tail', () => {
    const turns = [turn('system', 'S'), ...Array.from({ length: 6 }, (_, i) => turn('user', `u${i}`))];
    const plan = windowTurns(turns, 2);
    expect(plan.packedTurns).toHaveLength(3);
    expect(plan.packedTurns.at(-1)?.content).toBe('u5');
  });

  it('estimateTurnTokens honors explicit counts and adds framing', () => {
    expect(estimateTurnTokens({ role: 'user', content: 'x', tokenCount: 42 })).toBe(42);
    expect(estimateTurnTokens({ role: 'user', content: 'abcd', tokenCount: 0 })).toBe(4); // ceil(4/4) + 3 framing
  });
});

describe('scripted model + executor', () => {
  it('routes by trigger and reports final answers', async () => {
    const client = new ScriptedModelClient({
      behaviors: [
        { trigger: 'solve', content: 'using tool', toolCalls: [{ id: 'c1', name: 'run', argumentsJson: '{"x":1}' }] },
        { trigger: 'RESULT', content: 'final: 42', final: true, logprob: -0.5, completionTokens: 3 },
      ],
    });
    const first = await client.complete([turn('user', 'please solve x')], { temperature: 0, topP: 1, maxTokens: 10 });
    expect(first.toolCalls).toHaveLength(1);
    const second = await client.complete([turn('user', 'RESULT: ok')], { temperature: 0, topP: 1, maxTokens: 10 });
    expect(second.content).toBe('final: 42');
    expect(second.logprobs).toEqual([-0.5, -0.5, -0.5]);
  });

  it('simulates transient failures via failFirstN', async () => {
    const client = new ScriptedModelClient({
      behaviors: [{ trigger: /q/, content: 'a', failFirstN: 1 }],
    });
    await expect(client.complete([turn('user', 'q')], { temperature: 0, topP: 1, maxTokens: 10 })).rejects.toThrow(/429/);
    await expect(client.complete([turn('user', 'q')], { temperature: 0, topP: 1, maxTokens: 10 })).resolves.toBeDefined();
  });

  it('executor serves canned results and records calls', async () => {
    const executor = new ScriptedToolExecutor([{ tool: 'run', content: 'RESULT 7' }]);
    const out = await executor.execute({ id: 'c', name: 'run', argumentsJson: '{}' });
    expect(out).toEqual({ content: 'RESULT 7', isError: false });
    expect(executor.calls).toHaveLength(1);
    const unknown = await executor.execute({ id: 'd', name: 'missing', argumentsJson: '{}' });
    expect(unknown.isError).toBe(true);
  });
});

describe('campaign report', () => {
  it('computes per-task rates and chain transfer yield', () => {
    const mk = (id: string, taskId: string, status: string, chainId?: string, pos?: 1 | 2) =>
      traj(id, { taskId, status, chainId, chainPosition: pos });
    const result = {
      requestId: 'r1',
      groups: [{ taskId: 'a', requestId: 'r1', candidates: [mk('1', 'a', 'completed'), mk('2', 'a', 'timeout')] }],
      chains: [[
        { taskId: 'q1', requestId: 'r1', chainId: 'ch', candidates: [mk('3', 'q1', 'completed', 'ch', 1)] },
        { taskId: 'q2', requestId: 'r1', chainId: 'ch', candidates: [mk('4', 'q2', 'completed', 'ch', 2)] },
      ]],
      accounting: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
      aborted: false,
      stats: { trajectoriesRequested: 4, trajectoriesCompleted: 3, trajectoriesSalvaged: 0, trajectoriesFailed: 1, timeouts: 1, wallClockMs: 9 },
    } as Parameters<typeof buildCampaignReport>[0];
    const report = buildCampaignReport(result);
    expect(report.statusCounts.completed).toBe(3);
    expect(report.perTask.find((t) => t.taskId === 'a')?.successRate).toBe(0.5);
    expect(report.perChain[0].bothSuccesses).toBe(1);
    expect(report.perChain[0].transferYield).toBe(1);
    expect(report.digest).toMatch(/campaign r1/);
    const cmp = compareReports(report, { ...report });
    expect(cmp.improved).toBe(false);
  });
});

describe('rloo baselines (hand-computed)', () => {
  it('RLOO: rewards [1,2,3] → [1−2.5, 2−2, 3−1.5]', () => {
    expect(rlooAdvantages([1, 2, 3])).toEqual([-1.5, 0, 1.5]);
  });
  it('max-subtract: [1,2,3] → [-2,-1,0]', () => {
    expect(maxSubtractAdvantages([1, 2, 3])).toEqual([-2, -1, 0]);
  });
  it('median: [1,2,9] → [-1,0,7]', () => {
    expect(medianAdvantages([1, 2, 9])).toEqual([-1, 0, 7]);
  });
  it('baseline estimate recomposes rewards', () => {
    const est = estimateBaseline('rloo', [4, 1, 1]);
    est.advantages.forEach((a, i) => expect(a + est.baselines[i]).toBeCloseTo([4, 1, 1][i]));
    expect(est.variance).toBeGreaterThan(0);
    expect(compareBaselines([1, 1, 1]).recommended).toBeDefined();
  });
});

describe('turn credit assignment', () => {
  it('discounted broadcast with terminalFullCredit scales γ^(T-1-t)', () => {
    const out = discountedTurnAdvantages(1, 3, { gamma: 0.5 });
    expect(out).toEqual([0.25, 0.5, 1]);
  });
  it('normalized variant sums to the sequence advantage', () => {
    const out = discountedTurnAdvantages(2, 4, { gamma: 0.9, terminalFullCredit: false });
    const sum = out.reduce((a, b) => a + b, 0);
    expect(sum).toBeCloseTo(2, 10);
  });
  it('token expansion gives zero credit to non-assistant tokens', () => {
    const turns = [turn('user', 'q', 2), turn('assistant', 'a', 3), turn('tool', 'r', 1)];
    const credits = expandTurnCreditToTokens(turns, [0.7]);
    expect(credits).toEqual([0, 0, 0.7, 0.7, 0.7, 0]);
  });
  it('LOO turn advantages stay within the discounted envelope', () => {
    const t = traj('x', {
      turns: [turn('user', 'q'), turn('assistant', 'a1', 4), turn('assistant', 'a2', 4)],
    });
    const { turnAdvantages, proxies } = leaveOneOutTurnAdvantages(t, 1, { gamma: 1 });
    expect(turnAdvantages).toHaveLength(2);
    expect(proxies).toHaveLength(2);
    turnAdvantages.forEach((a) => expect(Math.abs(a)).toBeLessThanOrEqual(1 + 1e-9));
  });
});

describe('verifier cache', () => {
  it('memoizes by canonical key and tracks stats', () => {
    const cache = new VerifierCache();
    const t = traj('v1');
    const key = verifierCacheKey('ut', { x: 2 }, t);
    const keyReordered = verifierCacheKey('ut', { x: 2 }, traj('v1'));
    expect(key).toBe(keyReordered);
    cache.set(key, { verifierId: 'ut', kind: 'unit-test', passed: true, score: 1, reason: 'ok', durationMs: 1 });
    expect(cache.get(key)?.passed).toBe(true);
    expect(cache.hitRatio()).toBe(1);
    expect(cache.stats().misses).toBe(0);
    cache.get('missing');
    expect(cache.stats().misses).toBe(1);
  });

  it('respects TTL expiry', () => {
    const cache = new VerifierCache({ ttlMs: 10, maxEntries: 10 });
    const key = verifierCacheKey('sch', {}, traj('v2'));
    cache.set(key, { verifierId: 'sch', kind: 'schema', passed: false, score: 0, reason: 'x', durationMs: 1 }, 1_000);
    expect(cache.get(key, 1_011)).toBeUndefined();
    expect(cache.stats().evictions).toBe(1);
  });
});

describe('shaping ablation', () => {
  const breakdown = (id: string, over: Record<string, number> = {}) => ({
    trajectoryId: id, outcomes: [], baseReward: 1, skillBonus: 0.5, formatReward: 0.2,
    stepPenalty: -0.1, giveUpPenalty: 0, totalReward: 1.6, hackingFlags: [], ...over,
  } as Parameters<typeof recomputeTotal>[0]);

  it('recomputes totals with terms disabled', () => {
    expect(recomputeTotal(breakdown('a'), [])).toBeCloseTo(1.6);
    expect(recomputeTotal(breakdown('a'), ['skillBonus'])).toBeCloseTo(1.1);
    expect(recomputeTotal(breakdown('a'), ['skillBonus', 'formatReward'])).toBeCloseTo(0.9);
  });

  it('ablation grid reports variance delta and dominant term', () => {
    const study = runAblationStudy([breakdown('a'), breakdown('b', { skillBonus: 0 })]);
    expect(study.results).toHaveLength(6);
    expect(study.results[0].label).toBe('full');
    expect(study.dominantTerm).toBe('skillBonus');
    expect(study.varianceDelta).toBeGreaterThan(0);
  });

  it('correlation of a constant term is 0', () => {
    expect(termRewardCorrelation([breakdown('a'), breakdown('b')], 'giveUpPenalty')).toBe(0);
  });
});

describe('minibatch sampler', () => {
  const group = (id: string, domain: string, n = 2) => ({ taskId: id, domain, items: Array.from({ length: n }, (_, i) => `${id}-${i}`) });

  it('chunks groups, drops the remainder, keeps groups intact', () => {
    const groups = [group('a', 'd1'), group('b', 'd1'), group('c', 'd2'), group('d', 'd2'), group('e', 'd3')];
    const plan = planEpoch(groups, { groupsPerBatch: 2, dropLast: true, stratifyByDomain: false, seed: 1 });
    expect(plan.batches).toHaveLength(2);
    expect(plan.droppedGroups).toBe(1);
    for (const b of plan.batches) {
      expect(b.groups).toHaveLength(2);
      const ids = b.groups.map((g) => g.taskId);
      expect(new Set(ids).size).toBe(2);
    }
  });

  it('dropLast=false keeps the partial batch', () => {
    const plan = planEpoch([group('a', 'd1'), group('b', 'd2'), group('c', 'd3')], { groupsPerBatch: 2, dropLast: false });
    expect(plan.batches).toHaveLength(2);
    expect(plan.batches[1].groups).toHaveLength(1);
  });

  it('stratification interleaves domains', () => {
    const groups = [group('a', 'd1'), group('b', 'd1'), group('c', 'd2')];
    const plan = planEpoch(groups, { groupsPerBatch: 2, dropLast: false, stratifyByDomain: true, seed: 3 });
    const firstTwoDomains = plan.batches[0].groups.map((g) => g.domain);
    expect(new Set(firstTwoDomains).size).toBe(2);
  });

  it('iterator reshuffles deterministically per epoch', () => {
    const groups = [group('a', 'd1'), group('b', 'd2'), group('c', 'd3'), group('d', 'd1')];
    const it1 = new EpochBatchIterator(groups, { groupsPerBatch: 2, seed: 7, stratifyByDomain: false });
    const it2 = new EpochBatchIterator(groups, { groupsPerBatch: 2, seed: 7, stratifyByDomain: false });
    const e1 = it1.next();
    const e2 = it2.next();
    expect(e1.batches.map((b) => b.groups.map((g) => g.taskId).join(','))).toEqual(e2.batches.map((b) => b.groups.map((g) => g.taskId).join(',')));
    expect(it1.currentEpoch).toBe(1);
    expect(lcgShuffle([1, 2, 3], 7)).toEqual(lcgShuffle([1, 2, 3], 7));
  });
});

describe('export quality gates', () => {
  const pair = (id: string, taskId: string, cw = 1, rw = 0, content = 'winner code'): Parameters<typeof applyExportGates>[0][number] => ({
    pairId: id, taskId, prompt: 'p',
    chosen: [{ role: 'assistant' as const, content, tokenCount: 4 }],
    rejected: [{ role: 'assistant' as const, content: 'loser', tokenCount: 4 }],
    chosenReward: cw, rejectedReward: rw, source: 'group-contrast' as const,
  });
  const sft = (id: string, taskId: string, reward = 1): Parameters<typeof applyExportGates>[1][number] => ({
    exampleId: id, taskId, turns: [{ role: 'assistant' as const, content: 'x', tokenCount: 1 }], reward, skillsUsed: [],
  });

  it('blocks eval-task contamination and unordered pairs, warns on small gaps', () => {
    const report = applyExportGates(
      [pair('ok', 't1'), pair('bad-task', 'eval-1'), pair('unordered', 't1', 0.1, 0.9), pair('gap', 't1', 0.5, 0.4)],
      [sft('s-eval', 'eval-1'), sft('s-bad', 't1', Number.NaN)],
      { config: { evalTaskIds: ['eval-1'], minDpoGap: 0.2 } },
    );
    expect(report.acceptedDpoPairs.map((p) => p.pairId)).toEqual(['ok', 'gap']);
    expect(report.acceptedSftExamples.map((e) => e.exampleId)).toEqual([]); // s-bad NaN reward blocked, s-eval contamination blocked
    expect(report.findings.some((f) => f.gate === 'contamination' && f.action === 'block')).toBe(true);
    expect(report.findings.some((f) => f.gate === 'dpo-gap' && f.action === 'warn' && f.subjectId === 'gap')).toBe(true);
    expect(report.clean).toBe(false);
  });

  it('warns on exact duplicates of previous exports', () => {
    const pairs = [pair('p1', 't1'), pair('p2', 't1', 1, 0, 'identical body text here')];
    const hashes = registerChosenHashes([pair('prev', 't1', 1, 0, 'winner code')]);
    const report = applyExportGates(pairs, [], { previousChosenHashes: hashes, config: {} });
    expect(report.findings.some((f) => f.gate === 'near-duplicate' && f.subjectId === 'p1')).toBe(true);
    expect(trajectoryContentHash([{ content: 'winner code' }])).toBe(trajectoryContentHash([{ content: 'winner code' }]));
  });
});

describe('replay staleness policy', () => {
  const entry = (id: string, epoch: number, priority = 1): Parameters<typeof applyStaleness>[0][number] => ({
    entryId: id, trajectory: traj(id), reward: 1, advantage: 0, taskId: 't', epoch,
    insertedAt: 0, priority, staleness: 1,
  });

  it('staleness factor decays exponentially with a floor', () => {
    expect(stalenessFactor(entry('a', 0), 0)).toBe(1);
    expect(stalenessFactor(entry('a', 0), 2, { decayPerEpoch: 0.5 })).toBeCloseTo(0.25);
    expect(stalenessFactor(entry('a', 0), 100, { decayPerEpoch: 0.1 })).toBe(0.01);
  });

  it('blends priority toward decayed value and records staleness', () => {
    const entries = [entry('a', 0, 2)];
    const out = applyStaleness(entries, 1, { decayPerEpoch: 0.5, blendWeight: 0.5 });
    expect(out[0].priority).toBeCloseTo(2 * (0.5 + 0.5 * 0.5));
    expect(out[0].staleness).toBeCloseTo(0.5);
  });

  it('evicts entries beyond maxAgeEpochs', () => {
    const { keep, evicted } = evictStale([entry('old', 0), entry('new', 5)], 5, { maxAgeEpochs: 3 });
    expect(keep.map((e) => e.entryId)).toEqual(['new']);
    expect(evicted.map((e) => e.entryId)).toEqual(['old']);
  });

  it('ratio schedules are correct at endpoints', () => {
    expect(replayRatioAt(0, { schedule: 'linear-decay', initialRatio: 0.5, finalRatio: 0.1, transitionEpochs: 10 })).toBe(0.5);
    expect(replayRatioAt(10, { schedule: 'linear-decay', initialRatio: 0.5, finalRatio: 0.1, transitionEpochs: 10 })).toBeCloseTo(0.1);
    expect(replayRatioAt(7, { schedule: 'constant', initialRatio: 0.3 })).toBe(0.3);
    const split = splitBatchBudget(10, 10, { schedule: 'linear-decay', initialRatio: 0.5, finalRatio: 0.1, transitionEpochs: 10 });
    expect(split.replaySlots).toBe(1);
    expect(split.onPolicySlots).toBe(9);
  });
});

describe('elo difficulty', () => {
  it('expected success is logistic in the rating gap', () => {
    expect(expectedSuccess(1200, 1200, 400)).toBeCloseTo(0.5);
    expect(expectedSuccess(1600, 1200, 400)).toBeCloseTo(1 / 11, 6);
    expect(expectedSuccess(800, 1200, 400)).toBeCloseTo(10 / 11, 6);
  });

  it('repeated failures lower the rating, successes raise it', () => {
    const tracker = new EloDifficultyTracker();
    const afterFail = tracker.recordAttempt('t1', false, 1);
    const afterMoreFails = tracker.recordAttempt('t1', false, 2);
    expect(afterMoreFails.rating).toBeLessThan(afterFail.rating);
    for (let i = 0; i < 6; i += 1) tracker.recordAttempt('t1', true, 3 + i);
    expect(tracker.estimate('t1').rating).toBeGreaterThan(1200);
    expect(tracker.estimate('t1').empiricalSuccessRate).toBeCloseTo(6 / 8);
  });

  it('seeds from hints and ranks ascending by rating', () => {
    const tracker = new EloDifficultyTracker({}, [
      { id: 'easy', difficulty: 0.1 }, { id: 'hard', difficulty: 0.9 },
    ]);
    const ranked = tracker.ranked();
    expect(ranked[0].taskId).toBe('easy');
    expect(ranked[1].taskId).toBe('hard');
    expect(tracker.uncertain(20)).toEqual(['easy', 'hard']); // no attempts → kFactor=24 > 20
  });
});

describe('prerequisite graph', () => {
  it('unlocks only when prerequisites pass with enough attempts', () => {
    const g = new PrerequisiteGraph({ unlockThreshold: 0.6, minAttempts: 2 });
    g.addEdge('b', 'a');
    expect(g.isUnlocked('b')).toBe(false);
    g.recordAttempt('a', true); g.recordAttempt('a', true);
    expect(g.isUnlocked('b')).toBe(true);
    expect(g.frontier()).toEqual(['b']);
    expect(g.stagedOrder()).toEqual([['a'], ['b']]);
  });

  it('detects cycles and refuses staged order', () => {
    const g = new PrerequisiteGraph();
    g.addEdge('a', 'b'); g.addEdge('b', 'a');
    expect(g.findCycle()).toBeDefined();
    expect(() => g.stagedOrder()).toThrow(/cyclic/);
  });

  it('multi-stage chains order correctly', () => {
    const g = new PrerequisiteGraph();
    g.addEdge('c', 'b'); g.addEdge('b', 'a'); g.addEdge('d', 'a');
    expect(g.stagedOrder()).toEqual([['a'], ['b', 'd'], ['c']]);
    expect(g.edgeCount).toBe(3);
  });
});

describe('progress analytics', () => {
  const pt = (epoch: number, taskId: string, domain: string, successRate: number) => ({ epoch, taskId, domain, successRate });

  it('frontier snapshot aggregates distance and in-band fraction', () => {
    const snap = frontierSnapshot([pt(1, 'a', 'd', 0.5), pt(1, 'b', 'd', 0.2)], { frontierTarget: 0.5, bandTolerance: 0.15 });
    expect(snap.frontierDistance).toBeCloseTo(0.15);
    expect(snap.inBandFraction).toBe(0.5);
    expect(snap.tasks).toBe(2);
  });

  it('groups trajectories and ranks improvements', () => {
    const trajs = buildTrajectories([
      pt(1, 'a', 'd', 0.1), pt(2, 'a', 'd', 0.4), pt(3, 'a', 'd', 0.7),
      pt(1, 'b', 'd2', 0.9), pt(3, 'b', 'd2', 0.8),
    ]);
    expect(trajs).toHaveLength(2);
    const ranking = improvementRanking(trajs, 3);
    expect(ranking[0].taskId).toBe('a');
    expect(ranking[0].improvement).toBeCloseTo(0.6);
    expect(ranking[1].taskId).toBe('b');
  });

  it('detects stuck-low domains as plateaus', () => {
    const trajs = buildTrajectories(Array.from({ length: 5 }, (_, i) => pt(i + 1, 'a', 'stuck', 0.1)));
    const plateaus = detectPlateaus(trajs, { frontierTarget: 0.5, plateauEpsilon: 0.02, plateauWindow: 5 });
    expect(plateaus).toHaveLength(1);
    expect(plateaus[0].domain).toBe('stuck');
    expect(plateaus[0].epochsStuck).toBe(5);
  });

  it('band migration counts transitions', () => {
    const trajs = buildTrajectories([pt(1, 'a', 'd', 0.05), pt(2, 'a', 'd', 0.5), pt(1, 'b', 'd', 0.3), pt(2, 'b', 'd', 0.35)]);
    const matrix = bandMigration(trajs, [{ lower: 0, upper: 0.25 }, { lower: 0.25, upper: 0.75 }, { lower: 0.75, upper: 1 }]);
    expect(matrix.find((m) => m.from === 0 && m.to === 1)?.count).toBe(1);
    expect(matrix.find((m) => m.from === 1 && m.to === 1)?.count).toBe(1);
  });
});


import { rewardScaleReport, applyRewardScale, DEFAULT_REWARD_SCALE_CONFIG } from '../../src/l2/advantage/reward-scale.js';

describe('reward scale calibration', () => {
  const bd = (r: number) => ({
    trajectoryId: `t-${r}`, outcomes: [], baseReward: r, skillBonus: 0, formatReward: 0,
    stepPenalty: 0, giveUpPenalty: 0, totalReward: r, hackingFlags: [],
  } as Parameters<typeof rewardScaleReport>[0][number]);

  it('recommends scale = targetStd / observedStd with stability bounds', () => {
    const report = rewardScaleReport([bd(1), bd(3)], { targetStd: 1 });
    expect(report.stdReward).toBeCloseTo(1);
    expect(report.recommendedScale).toBeCloseTo(1);
    expect(report.recommendedOffset).toBeCloseTo(-2);
    const wide = rewardScaleReport([bd(0), bd(10)], { targetStd: 1 });
    expect(wide.recommendedScale).toBeCloseTo(0.2);
    const extreme = rewardScaleReport([bd(0), bd(1000)], { targetStd: 1, maxScale: 10 });
    expect(extreme.recommendedScale).toBeCloseTo(0.1); // 1/maxScale floor
  });

  it('flags degenerate batches (constant rewards) and saturation', () => {
    const report = rewardScaleReport([bd(1), bd(1), bd(1)]);
    expect(report.degenerate).toBe(true);
    expect(report.recommendedScale).toBe(1);
    const sat = rewardScaleReport([bd(2), bd(2), bd(-2), bd(1)], { targetStd: 1 }, 2);
    expect(sat.saturationRate).toBeCloseTo(0.75);
    expect(rewardScaleReport([bd(1)], DEFAULT_REWARD_SCALE_CONFIG).saturationRate).toBe(0);
  });

  it('affine application centers and scales', () => {
    const report = rewardScaleReport([bd(1), bd(3)], { targetStd: 2 });
    const scaled = [1, 3].map((r) => applyRewardScale(r, report));
    const m = (scaled[0] + scaled[1]) / 2;
    const s = Math.abs(scaled[1] - scaled[0]) / 2; // population std of 2 points
    expect(m).toBeCloseTo(0);
    expect(s).toBeCloseTo(2);
    expect(() => applyRewardScale(Number.NaN, report)).toThrow(/non-finite/);
  });
});
