/**
 * Rollout/curriculum utility verification: GRPO group sampling configs +
 * integrity checks, partial-trajectory salvage, best-of-N selection policies,
 * near-duplicate replay filtering, hindsight relabeling (arXiv:1707.01495),
 * frontier learning-progress tracking (arXiv:2607.13104), ensemble reward
 * aggregation, and the constraint verifier.
 */
import { describe, expect, it } from 'vitest';
import {
  candidateSamplingConfigs,
  validateGroup,
  groupSignalDiagnostics,
  assembleGroups,
  DEFAULT_GROUP_SAMPLER_CONFIG,
} from '../../src/l2/rollouts/group-sampler.js';
import {
  salvageTrajectory,
  salvageGroup,
  stripDanglingToolTurns,
  extractBestIntermediateAnswer,
  isSalvageable,
} from '../../src/l2/rollouts/salvage.js';
import { selectWinner, selectDiverseWinners, bestPerTask } from '../../src/l2/rollouts/candidate-selector.js';
import { NearDuplicateFilter, jaccardSimilarity, shingleSet } from '../../src/l2/replay/near-dup.js';
import { relabelFailures, extractAchievedContent, mergeIntoPool } from '../../src/l2/curriculum/hindsight-relabel.js';
import { FrontierTracker } from '../../src/l2/curriculum/frontier-tracker.js';
import { aggregateWithGating, aggregateOutcomes, normalizeWeights, detectEnsembleAnomalies, weightMapFromConfigs } from '../../src/l2/rewards/ensemble-aggregator.js';
import { VerifierRegistry } from '../../src/l2/rewards/verifier-registry.js';
import { VerifierRunner } from '../../src/l2/rewards/verifier-runner.js';
import { computeTrajectoryMetrics, aggregateMetrics } from '../../src/l2/rollouts/trajectory-metrics.js';
import { validateToolCalls, validateAgainstToolSchema, preflightToolCall } from '../../src/l2/rollouts/tool-call-validation.js';
import { compositionReport, balanceByDomain, satisfiesMinDomains } from '../../src/l2/replay/composition-sampler.js';
import type { RolloutTask, RolloutToolCall, RolloutTrajectory, RolloutTurn, VerifierOutcome, ReplayEntry } from '../../src/l2/types.js';

function toolCall(id: string): RolloutToolCall {
  return { id, name: 'run', argumentsJson: '{"x":1}' };
}

function traj(id: string, over: Partial<RolloutTrajectory> = {}): RolloutTrajectory {
  return {
    trajectoryId: id, requestId: 'r', taskId: 'k', candidateIndex: 0, status: 'completed',
    turns: [{ role: 'user', content: 'solve', tokenCount: 2 }, { role: 'assistant', content: `answer-${id}`, tokenCount: 3 }],
    finalAnswer: `answer-${id}`, skillsUsed: [], promptTokens: 2, completionTokens: 3,
    totalTokens: 5, wallClockMs: 1, finishedAt: 0, ...over,
  };
}

function task(id: string, difficulty: number): RolloutTask {
  return { id, prompt: `do ${id}`, domain: 'coding', difficulty, verifierId: 'v', metadata: {} };
}

describe('group sampler', () => {
  it('builds G configs with jittered temperature and seeded offsets', () => {
    const cfgs = candidateSamplingConfigs(
      { temperature: 0.8, topP: 0.95, maxTokensPerTurn: 100, timeoutMs: 1000, seed: 100 },
      4,
      () => 0.75,
    );
    expect(cfgs).toHaveLength(4);
    for (const [i, c] of cfgs.entries()) {
      expect(c.temperature).toBeCloseTo(0.8 + 0.1 * (2 * 0.75 - 1), 12); // symmetric jitter
      expect(c.seed).toBe(100 + i); // stride 1
    }
  });

  it('rejects groupSize < 2', () => {
    expect(() => candidateSamplingConfigs({ temperature: 1, topP: 1, maxTokensPerTurn: 10, timeoutMs: 1 }, 1, Math.random)).toThrow(/≥ 2/);
  });

  it('validateGroup catches size, task-span, duplicate-id, and index errors', () => {
    const g = { taskId: 'k', requestId: 'r', candidates: [traj('a'), traj('b')] };
    expect(() => validateGroup(g, 3)).toThrow(/expected 3/);
    expect(() => validateGroup({ ...g, candidates: [traj('a', { taskId: 'other' }), traj('b')] }, 2)).toThrow(/span tasks/);
    expect(() => validateGroup({ ...g, candidates: [traj('a'), traj('a')] }, 2)).toThrow(/duplicate trajectoryId/);
    expect(() => validateGroup({ ...g, candidates: [traj('a', { candidateIndex: 5 }), traj('b')] }, 2)).toThrow(/candidateIndex/);
    expect(() => validateGroup(g, 2)).not.toThrow();
  });

  it('groupSignalDiagnostics skips zero-variance groups', () => {
    const rewards = new Map([['a', 1], ['b', 1]]);
    const d = groupSignalDiagnostics([traj('a'), traj('b')], rewards, DEFAULT_GROUP_SAMPLER_CONFIG);
    expect(d.skip).toBe(true);
    expect(d.reason).toMatch(/zero reward variance/);
    const d2 = groupSignalDiagnostics([traj('a'), traj('b')], new Map([['a', 1], ['b', 0]]), DEFAULT_GROUP_SAMPLER_CONFIG);
    expect(d2.skip).toBe(false);
    expect(d2.rewardSpread).toBeCloseTo(Math.sqrt(0.25), 12);
  });

  it('assembleGroups regroups candidates by task in index order', () => {
    const tasks = [task('k', 0.5), task('j', 0.5)];
    const candidates = [
      traj('j2', { taskId: 'j', candidateIndex: 1 }),
      traj('k1', { candidateIndex: 1 }),
      traj('k0', { candidateIndex: 0 }),
      traj('j1', { taskId: 'j', candidateIndex: 0 }),
      traj('k-extra', { candidateIndex: 2 }),
    ];
    const groups = assembleGroups('req', tasks, candidates, 2);
    expect(groups).toHaveLength(2);
    const kGroup = groups.find((g) => g.taskId === 'k');
    expect(kGroup?.candidates.map((c) => c.trajectoryId)).toEqual(['k0', 'k1']); // truncated to G, index order
  });
});

describe('salvage', () => {
  it('extracts the last non-surrender intermediate answer', () => {
    const turns: RolloutTurn[] = [
      { role: 'user', content: 'go', tokenCount: 1 },
      { role: 'assistant', content: 'step 1: parse input', tokenCount: 5 },
      { role: 'assistant', content: 'I cannot continue.', tokenCount: 4 },
    ];
    expect(extractBestIntermediateAnswer(turns)).toBe('step 1: parse input');
  });

  it('strips dangling tool-call blocks but keeps reasoning text', () => {
    const turns: RolloutTurn[] = [
      { role: 'assistant', content: 'calling tool', toolCalls: [toolCall('t1')], tokenCount: 2 },
    ];
    const kept = stripDanglingToolTurns(turns);
    expect(kept[0].toolCalls).toBeUndefined();
    expect(kept[0].content).toBe('calling tool');
  });

  it('salvages timeout trajectories into status salvaged', () => {
    const report = salvageTrajectory(traj('t1', { status: 'timeout', turns: traj('t1').turns }), { maxTurns: 8, minAssistantTurns: 1, stripDanglingToolTurns: true });
    expect(report.salvaged).toBe(true);
    expect(report.trajectory.status).toBe('salvaged');
    expect(report.trajectory.finalAnswer).toBe('answer-t1');
    expect(report.trajectory.errorMessage).toMatch(/salvaged from timeout/);
  });

  it('refuses salvage without substance and keeps completed trajectories', () => {
    const empty = traj('e', { status: 'timeout', turns: [{ role: 'user', content: 'x', tokenCount: 1 }] });
    expect(salvageTrajectory(empty).salvaged).toBe(false);
    expect(isSalvageable('completed')).toBe(false);
    expect(salvageTrajectory(traj('done')).salvaged).toBe(false);
  });

  it('salvageGroup keeps the group intact and counts outcomes', () => {
    const result = salvageGroup([
      traj('a', { status: 'aborted' }),
      traj('b', { status: 'timeout', turns: [{ role: 'user', content: 'x', tokenCount: 1 }] }),
      traj('c'),
    ]);
    expect(result.salvagedCount).toBe(1);
    expect(result.skipped).toBe(1);
    expect(result.trajectories).toHaveLength(3);
    expect(result.trajectories[0].status).toBe('salvaged');
    expect(result.trajectories[1].status).toBe('timeout');
    expect(result.trajectories[2].status).toBe('completed');
  });
});

describe('candidate selection', () => {
  const c1 = { trajectory: traj('a', { totalTokens: 100 }), reward: 1 };
  const c2 = { trajectory: traj('b', { totalTokens: 300 }), reward: 1 };
  const c3 = { trajectory: traj('c', { totalTokens: 100 }), reward: 0.5 };

  it('max-reward breaks ties by token efficiency', () => {
    expect(selectWinner([c1, c2, c3])?.trajectory.trajectoryId).toBe('a');
  });

  it('reward-per-token changes the winner', () => {
    const winner = selectWinner([c1, c2, c3], { policy: 'reward-per-token', tokensPerKilo: 100, maxWinners: 1 });
    expect(winner?.trajectory.trajectoryId).toBe('a');
  });

  it('diverse multi-winner selection skips duplicate transcripts', () => {
    // Same transcript content as 'b' (fingerprint duplicate) with a higher reward.
    const dupOfB = {
      trajectory: traj('b2', {
        totalTokens: 50,
        turns: [{ role: 'user', content: 'solve', tokenCount: 2 }, { role: 'assistant', content: 'answer-b', tokenCount: 3 }],
        finalAnswer: 'answer-b',
      }),
      reward: 2,
    };
    const winners = selectDiverseWinners([dupOfB, c2, c1, c3], { policy: 'max-reward', tokensPerKilo: 1000, maxWinners: 3 });
    expect(winners.map((w) => w.trajectory.trajectoryId)).toEqual(['b2', 'a', 'c']); // 'b' skipped as fingerprint duplicate
  });

  it('bestPerTask picks one winner per task', () => {
    const perTask = bestPerTask([
      { trajectory: traj('x1', { taskId: 'x' }), reward: 0.2 },
      { trajectory: traj('x2', { taskId: 'x' }), reward: 0.9 },
      { trajectory: traj('y1', { taskId: 'y' }), reward: 0.7 },
    ]);
    expect(perTask.get('x')?.trajectory.trajectoryId).toBe('x2');
    expect(perTask.get('y')?.trajectory.trajectoryId).toBe('y1');
  });
});

describe('near-duplicate filter', () => {
  const cfg = { shingleSize: 3, threshold: 0.7, maxTokens: 500 };

  it('Jaccard math on hand-computed sets', () => {
    const a = new Set(['x', 'y', 'z']);
    const b = new Set(['x', 'y', 'w']);
    expect(jaccardSimilarity(a, b)).toBeCloseTo(2 / 4, 12);
    expect(jaccardSimilarity(a, a)).toBe(1);
    expect(jaccardSimilarity(new Set(), new Set())).toBe(0);
  });

  it('shingles the transcript deterministically', () => {
    const s = shingleSet('the quick brown fox jumps', cfg);
    expect(s.has('the quick brown')).toBe(true);
    expect(s.has('quick brown fox')).toBe(true);
    expect(s.size).toBe(3);
  });

  it('admits first occurrence, rejects near-duplicates, passes distinct texts', () => {
    const f = new NearDuplicateFilter(cfg);
    const base = 'alpha beta gamma delta epsilon zeta eta theta';
    expect(f.testAndAdmit(base)).toBe(true);
    const dup = base.replace('theta', 'iota'); // one-token change ≈ high overlap
    expect(f.testAndAdmit(dup)).toBe(false);
    expect(f.testAndAdmit('completely different words appear here now')).toBe(true);
    expect(f.clusterCount()).toBe(2);
  });
});

describe('hindsight relabeling', () => {
  const config = { maxPerTrajectory: 2, verifierId: 'v-h', difficultyPrior: 0.3, domain: 'hindsight' };

  it('relabels failures with achieved content, skips successes', () => {
    const failed = traj('f1', { finalAnswer: 'I cannot solve this.' });
    const entries = [
      { trajectory: failed, task: task('orig', 0.9), succeeded: false },
      { trajectory: traj('s1'), task: task('easy', 0.2), succeeded: true },
    ];
    const out = relabelFailures(entries, config);
    expect(out).toHaveLength(1);
    expect(out[0].sourceTrajectoryId).toBe('f1');
    expect(out[0].relabeledTask.id).toBe('hindsight-f1');
    expect(out[0].relabeledTask.metadata['hindsightOf']).toBe('orig');
    expect(out[0].relabeledTask.difficulty).toBe(0.3);
    expect(out[0].relabeledTask.prompt).toMatch(/Original goal/);
  });

  it('falls back to surrender-only content absence', () => {
    const surrenderOnly = traj('s2', { finalAnswer: 'I cannot.', turns: [{ role: 'assistant', content: 'I cannot solve this task.', tokenCount: 5 }] });
    expect(extractAchievedContent(surrenderOnly)).toBeUndefined();
  });

  it('mergeIntoPool adds unseen relabeled tasks only', () => {
    const pool = [task('orig', 0.9)];
    const out = relabelFailures([{ trajectory: traj('f9', { finalAnswer: 'computed 42' }), task: task('orig', 0.9), succeeded: false }], config);
    const merged = mergeIntoPool(pool, out);
    expect(merged).toHaveLength(2);
    const mergedAgain = mergeIntoPool(merged, out);
    expect(mergedAgain).toHaveLength(2);
  });
});

describe('frontier tracker', () => {
  it('computes absolute learning progress per window', () => {
    const tracker = new FrontierTracker({ windowAttempts: 2, lpEmaAlpha: 1.0, stagnantFloor: 0.02 });
    tracker.registerTask(task('t', 0.2), 0.2);
    tracker.observe('t', true, 0.4);
    const closed = tracker.observe('t', true, 0.6);
    expect(closed.windowClosed).toBe(true);
    expect(tracker.lpOf('t')).toBeCloseTo(0.4, 12); // |0.6 − 0.2| with α=1
    expect(tracker.stagnantTasks()).toEqual([]);
  });

  it('mastered stagnant tasks fall below the floor', () => {
    const tracker = new FrontierTracker({ windowAttempts: 2, lpEmaAlpha: 1.0, stagnantFloor: 0.02 });
    tracker.registerTask(task('done', 0.9), 1.0);
    tracker.observe('done', true, 1.0);
    tracker.observe('done', true, 1.0);
    expect(tracker.lpOf('done')).toBeCloseTo(0, 12);
    expect(tracker.stagnantTasks()).toEqual(['done']);
    const weights = tracker.lpWeights([task('done', 0.9)]);
    expect(weights.get('done')).toBeCloseTo(0.02, 12); // floor keeps a small share
  });

  it('state round-trips', () => {
    const t1 = new FrontierTracker({ windowAttempts: 3, lpEmaAlpha: 0.5, stagnantFloor: 0.02 });
    t1.registerTask(task('t', 0.5), 0.5);
    t1.observe('t', true, 0.7);
    const restored = new FrontierTracker({ windowAttempts: 3, lpEmaAlpha: 0.5, stagnantFloor: 0.02 });
    restored.importState(t1.exportState() as { records: never[] });
    expect(restored.lpOf('t')).toBe(t1.lpOf('t'));
  });
});

describe('ensemble aggregation', () => {
  const outcome = (id: string, passed: boolean, score: number): VerifierOutcome => ({
    verifierId: id, kind: 'task-success', passed, score, reason: '', durationMs: 0,
  });

  it('normalizes weights to sum to 1', () => {
    const w = normalizeWeights([outcome('a', true, 1), outcome('b', true, 1)], new Map([['a', 3], ['b', 1]]));
    expect(w.get('a')).toBeCloseTo(0.75, 12);
    expect(w.get('b')).toBeCloseTo(0.25, 12);
  });

  it('weighted base reward is the normalized score combination', () => {
    const r = aggregateOutcomes([outcome('a', true, 1), outcome('b', false, 0.5)], new Map([['a', 1], ['b', 1]]));
    expect(r.baseReward).toBeCloseTo(0.75, 12);
    expect(r.verdict).toBe(true);
    expect(r.dissent).toEqual(['b']);
  });

  it('gating failure zeroes the reward and reports the culprit', () => {
    const r = aggregateWithGating(
      [outcome('gate', false, 0), outcome('soft', true, 1)],
      new Map([['gate', 1], ['soft', 1]]),
      new Set(['gate']),
    );
    expect(r.gated).toBe(true);
    expect(r.gatingFailure).toBe('gate');
    expect(r.baseReward).toBe(0);
  });

  it('anomaly detection flags zero-weight and out-of-range scores', () => {
    const flags = detectEnsembleAnomalies([outcome('z', true, 1.5)], new Map([['z', 0]]));
    expect(flags.some((f) => f.detectorId === 'verifier-score-out-of-range')).toBe(true);
    expect(flags.some((f) => f.detectorId === 'zero-weight-verifier-ran')).toBe(true);
  });

  it('weightMapFromConfigs validates ranges', () => {
    expect(weightMapFromConfigs([{ id: 'a', weight: 0.5, enabled: true }, { id: 'b', weight: 1, enabled: false }]).get('a')).toBe(0.5);
    expect(weightMapFromConfigs([{ id: 'b', weight: 1, enabled: false }]).has('b')).toBe(false);
    expect(() => weightMapFromConfigs([{ id: 'c', weight: 2, enabled: true }])).toThrow(/weight/);
  });
});

describe('constraint verifier via registry', () => {
  const registry = new VerifierRegistry();
  registry.register({
    id: 'v-con',
    kind: 'constraint',
    options: {
      requiredPatterns: ['\\bstep\\b'],
      forbiddenPatterns: ['password'],
      minLengthChars: 5,
      requireCodeFence: false,
      caseSensitive: false,
    },
    weight: 1,
    gating: false,
    enabled: true,
  });

  it('passes when all constraints hold', async () => {
    const o = await registry.verify('v-con', traj('ok', { finalAnswer: 'Step 1 done: 42' }), { taskId: 'k' });
    expect(o.passed).toBe(true);
    expect(o.score).toBe(1);
  });

  it('gives partial credit when only some constraints fail', async () => {
    const o = await registry.verify('v-con', traj('partial', { finalAnswer: 'step 1 has password leaked' }), { taskId: 'k' });
    expect(o.passed).toBe(false);
    expect(o.score).toBeGreaterThan(0);
    expect(o.score).toBeLessThan(1);
    expect(o.reason).toMatch(/forbidden pattern/);
  });

  it('throws on invalid regex configs', () => {
    expect(() =>
      registry.register({
        id: 'v-bad',
        kind: 'constraint',
        options: { requiredPatterns: ['[unclosed'], forbiddenPatterns: [], minLengthChars: 0, requireCodeFence: false, caseSensitive: false },
        weight: 1,
        gating: false,
        enabled: true,
      }),
    ).not.toThrow(); // registration compiles lazily
    const entry = registry.require('v-bad');
    return entry.verifier.verify(traj('x'), { taskId: 'k' }).then(
      () => {
        throw new Error('expected rejection');
      },
      (err: Error) => expect(err.message).toMatch(/invalid required pattern/),
    );
  });

  it('code-shape constraints evaluate the extracted artifact', async () => {
    registry.register({
      id: 'v-code',
      kind: 'constraint',
      options: { requiredPatterns: [], forbiddenPatterns: [], minLengthChars: 0, requireCodeFence: true, minCodeLines: 2, caseSensitive: false },
      weight: 1,
      gating: false,
      enabled: true,
    });
    const good = await registry.verify(
      'v-code',
      traj('coder', { finalAnswer: 'here:\n```js\nlet a=1;\nlet b=2;\n```' }),
      { taskId: 'k' },
    );
    expect(good.passed).toBe(true);
    const bad = await registry.verify('v-code', traj('nofence', { finalAnswer: 'no code here' }), { taskId: 'k' });
    expect(bad.passed).toBe(false);
    expect(bad.score).toBe(0);
  });
});

describe('VerifierRunner', () => {
  it('shapes groups and reports per-verifier pass rates', async () => {
    const registry = new VerifierRegistry();
    registry.register({
      id: 'v-succ',
      kind: 'task-success',
      options: { exactAnswer: 'answer-x', mustInclude: [], mustNotInclude: [], numericTolerance: 1e-6 },
      weight: 1,
      gating: true,
      enabled: true,
    });
    const runner = new VerifierRunner(registry, { perVerifierTimeoutMs: 1000, perGroupTimeoutMs: 5000, memoize: true });
    const group = { taskId: 'k', requestId: 'r', candidates: [traj('x'), traj('y')] };
    const shaped = await runner.shapeGroup(group, (taskId) => ({ taskId }));
    expect(shaped).toHaveLength(2);
    const report = runner.reportFor(group, shaped);
    expect(report.passRates['v-succ']).toBeCloseTo(0.5, 12); // only 'answer-x' matches
    expect(report.outcomes).toHaveLength(2);
  });
});

describe('trajectory metrics', () => {
  it('computes tool-call and repetition statistics', () => {
    const t = traj('m1', {
      turns: [
        { role: 'user', content: 'go', tokenCount: 1 },
        { role: 'assistant', content: 'call', toolCalls: [toolCall('c1'), { id: 'c2', name: 'run', argumentsJson: '{bad' }], tokenCount: 2 },
        { role: 'tool', content: 'ok result', toolCallId: 'c1', tokenCount: 3 },
        { role: 'assistant', content: 'call', toolCalls: [toolCall('c3')], tokenCount: 2 },
        { role: 'tool', content: 'error: boom', toolCallId: 'c3', tokenCount: 2 },
        { role: 'assistant', content: 'final answer 42', tokenCount: 3 },
      ],
      finalAnswer: 'final answer 42',
      totalTokens: 13,
    });
    const m = computeTrajectoryMetrics(t);
    expect(m.toolCalls).toBe(3);
    expect(m.validToolJsonRate).toBeCloseTo(2 / 3, 12);
    expect(m.toolSuccessRate).toBeCloseTo(0.5, 12);
    expect(m.repetitionRate).toBeCloseTo(1 / 3, 12); // 'call' repeated once among 3 assistant turns
    expect(m.answerChars).toBe(15);
    expect(m.observationRatio).toBeCloseTo(5 / 7, 10); // tool tokens 5 / assistant tokens 7
  });

  it('aggregate flags low-quality candidates', () => {
    const good = computeTrajectoryMetrics(traj('g', { turns: [{ role: 'assistant', content: 'a', tokenCount: 1 }] }));
    const bad = computeTrajectoryMetrics(traj('b', {
      turns: [
        { role: 'assistant', content: 'x', toolCalls: [{ id: 'z', name: 'run', argumentsJson: '{oops' }], tokenCount: 1 },
        { role: 'tool', content: 'error', toolCallId: 'z', tokenCount: 1 },
      ],
    }));
    const agg = aggregateMetrics([good, bad]);
    expect(agg.lowQualityCount).toBe(1);
    expect(agg.meanValidToolJsonRate).toBeCloseTo(0.5, 12);
    expect(aggregateMetrics([]).lowQualityCount).toBe(0);
  });
});

describe('tool-call validation', () => {
  const tools = [
    { name: 'search', inputSchema: { type: 'object', properties: { query: { type: 'string' }, limit: { type: 'number', enum: [1, 5, 10] } }, required: ['query'], additionalProperties: false } },
  ];

  it('accepts schema-conformant calls and parses arguments', () => {
    const report = validateToolCalls([{ id: 'c1', name: 'search', argumentsJson: '{"query":"rsirals","limit":5}' }], tools);
    expect(report.valid).toBe(true);
    expect(report.parsedArguments.get('c1')).toEqual({ query: 'rsirals', limit: 5 });
    expect(report.issues).toEqual([]);
  });

  it('rejects missing required args, bad enums, extra keys, unknown tools', () => {
    const report = validateToolCalls(
      [
        { id: 'c1', name: 'search', argumentsJson: '{"limit":5}' },
        { id: 'c2', name: 'search', argumentsJson: '{"query":"x","limit":7}' },
        { id: 'c3', name: 'search', argumentsJson: '{"query":"x","extra":1}' },
        { id: 'c4', name: 'ghost', argumentsJson: '{}' },
      ],
      tools,
    );
    expect(report.valid).toBe(false);
    const msgs = report.issues.map((i) => i.issue).join(' | ');
    expect(msgs).toMatch(/missing required argument 'query'/);
    expect(msgs).toMatch(/not in enum/);
    expect(msgs).toMatch(/unexpected argument 'extra'/);
    expect(msgs).toMatch(/unknown tool 'ghost'/);
  });

  it('rejects non-JSON arguments with a reject issue', () => {
    const report = validateToolCalls([{ id: 'c1', name: 'search', argumentsJson: '{bad' }], tools);
    expect(report.valid).toBe(false);
    expect(report.issues[0].issue).toMatch(/not valid JSON/);
  });

  it('preflight throws on invalid calls and passes valid ones', () => {
    expect(() => preflightToolCall({ id: 'c1', name: 'search', argumentsJson: '{}' }, tools)).toThrow(/rejected/);
    expect(() => preflightToolCall({ id: 'c2', name: 'search', argumentsJson: '{"query":"ok"}' }, tools)).not.toThrow();
  });

  it('type mismatches are rejected', () => {
    const issues = validateAgainstToolSchema(tools[0], { query: 42 }, 'c9');
    expect(issues[0].issue).toMatch(/'number' ≠ 'string'/);
  });
});

describe('replay composition sampler', () => {
  const entry = (id: string, task: string): ReplayEntry => ({
    entryId: id, trajectory: traj(id, { taskId: task }), reward: 1, advantage: 1, taskId: task, epoch: 1, insertedAt: 0, priority: 1, staleness: 0,
  });

  it('caps per-domain counts and reports the dominant domain', () => {
    const sample = {
      entries: [entry('a1', 'hot'), entry('a2', 'hot'), entry('a3', 'hot'), entry('b1', 'cold'), entry('c1', 'other')],
      importanceWeights: [1, 1, 1, 1, 1],
    };
    const report = compositionReport(sample);
    expect(report.dominantDomain).toBe('hot');
    expect(report.dominantShare).toBeCloseTo(0.6, 12);
    const balanced = balanceByDomain(sample, { perDomainCap: 1, minDomains: 2, shuffle: false });
    expect(balanced.entries).toHaveLength(3); // one per domain
    expect(balanced.domainCounts.get('hot')).toBe(1);
    expect(balanced.dropped).toBe(2);
    expect(satisfiesMinDomains(balanced.domainCounts, { perDomainCap: 1, minDomains: 2, shuffle: false })).toBe(true);
  });

  it('keeps priority order within a domain (no cap → nothing dropped)', () => {
    const sample = {
      entries: [entry('p1', 't'), entry('p2', 't')],
      importanceWeights: [0.9, 0.1],
    };
    const balanced = balanceByDomain(sample, { perDomainCap: 0, minDomains: 1, shuffle: false });
    expect(balanced.entries.map((e) => e.entryId)).toEqual(['p1', 'p2']);
    expect(balanced.weights).toEqual([0.9, 0.1]);
    expect(balanced.dropped).toBe(0);
  });
});
