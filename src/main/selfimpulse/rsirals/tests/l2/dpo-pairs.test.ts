/**
 * DPO pair construction verification (arXiv:2305.18290 + GRPO group contrast):
 * pair gating by reward gap, deterministic ordering, deduplication, rejection
 * sampling rounds, and JSONL export schema conformance.
 */
import { describe, expect, it } from 'vitest';
import { buildPairsFromGroup, buildPairsByRejectionSampling, DEFAULT_PAIR_CONFIG } from '../../src/l2/trainer/export/rejection-sampler.js';
import { assembleDpoExport, assembleSftExport, JsonlExportWriter, serializeJsonl, sha256 } from '../../src/l2/trainer/export/jsonl-export.js';
import type { DPOPair, RolloutGroup, RolloutTrajectory, SFTExample } from '../../src/l2/types.js';

function traj(id: string, tokens: number): RolloutTrajectory {
  return {
    trajectoryId: id,
    requestId: 'r',
    taskId: 't1',
    candidateIndex: 0,
    status: 'completed',
    turns: [
      { role: 'user', content: 'prompt', tokenCount: 3 },
      { role: 'assistant', content: `answer-${id}`, tokenCount: tokens },
    ],
    finalAnswer: `answer-${id}`,
    skillsUsed: [],
    promptTokens: 3,
    completionTokens: tokens,
    totalTokens: tokens + 3,
    wallClockMs: 1,
    finishedAt: 0,
  };
}

const group: RolloutGroup = {
  taskId: 't1',
  requestId: 'r',
  candidates: [traj('w', 10), traj('m', 20), traj('l1', 30), traj('l2', 40)],
};

const rewards = new Map([
  ['w', 1.0], ['m', 0.9], ['l1', 0.2], ['l2', 0.1],
]);

describe('buildPairsFromGroup', () => {
  it('pairs above-mean winners with below-mean losers', () => {
    const pairs = buildPairsFromGroup(group, rewards, DEFAULT_PAIR_CONFIG, 'g');
    expect(pairs.length).toBeGreaterThan(0);
    for (const p of pairs) {
      expect(p.chosenReward).toBeGreaterThan(p.rejectedReward);
      expect(p.taskId).toBe('t1');
      expect(p.chosen[1].content).toMatch(/^answer-/);
    }
  });
  it('enforces the min reward gap', () => {
    const pairs = buildPairsFromGroup(group, rewards, { ...DEFAULT_PAIR_CONFIG, minGap: 0.95 }, 'g');
    expect(pairs).toHaveLength(0);
  });
  it('caps pairs per group', () => {
    const pairs = buildPairsFromGroup(group, rewards, { ...DEFAULT_PAIR_CONFIG, maxPairsPerGroup: 1 }, 'g');
    expect(pairs).toHaveLength(1);
  });
  it('orders winners by reward desc and losers by token count when preferShortRejected', () => {
    const pairs = buildPairsFromGroup(group, rewards, { ...DEFAULT_PAIR_CONFIG, maxPairsPerGroup: 8, preferShortRejected: true }, 'g');
    expect(pairs[0].rejected[1].content).toBe('answer-l1'); // shortest loser first
    const winnerRewards = pairs.map((p) => p.chosenReward);
    expect([...winnerRewards].sort((a, b) => b - a)).toEqual(winnerRewards);
  });
  it('returns [] when all rewards equal (no contrast signal)', () => {
    const same = new Map([['w', 0.5], ['m', 0.5], ['l1', 0.5], ['l2', 0.5]]);
    expect(buildPairsFromGroup(group, same, DEFAULT_PAIR_CONFIG, 'g')).toHaveLength(0);
  });
});

describe('rejection-sampling pairs', () => {
  it('best/worst per round with sufficient gap', () => {
    const rounds = [
      [{ trajectory: traj('r1a', 5), reward: 1.0 }, { trajectory: traj('r1b', 5), reward: 0.1 }],
      [{ trajectory: traj('r2a', 5), reward: 0.9 }, { trajectory: traj('r2b', 5), reward: 0.3 }],
    ];
    const pairs = buildPairsByRejectionSampling('t1', 'prompt', rounds, { ...DEFAULT_PAIR_CONFIG, minGap: 0.3, source: 'rejection-sampling' }, 'rs');
    expect(pairs).toHaveLength(2);
    expect(pairs[0].source).toBe('rejection-sampling');
    expect(pairs[0].chosen[1].content).toBe('answer-r1a');
    expect(pairs[0].rejected[1].content).toBe('answer-r1b');
  });
  it('skips rounds without sufficient gap', () => {
    const rounds = [[{ trajectory: traj('a', 5), reward: 0.6 }, { trajectory: traj('b', 5), reward: 0.5 }]];
    expect(buildPairsByRejectionSampling('t1', 'p', rounds, DEFAULT_PAIR_CONFIG, 'rs')).toHaveLength(0);
  });
});

describe('DPO export assembly', () => {
  it('deduplicates and caps at maxPairsPerEpoch', () => {
    const base: DPOPair = {
      pairId: 'p1', taskId: 't1', prompt: 'p',
      chosen: [{ role: 'assistant', content: 'good' } as never],
      rejected: [{ role: 'assistant', content: 'bad' } as never],
      chosenReward: 1, rejectedReward: 0, source: 'group-contrast',
    };
    const dup = { ...base, pairId: 'p2' };
    const out = assembleDpoExport([base, dup, base], 10);
    expect(out).toHaveLength(1);
  });
  it('caps at maxPairsPerEpoch', () => {
    const pairs: DPOPair[] = Array.from({ length: 12 }, (_, i) => ({
      pairId: `p${i}`, taskId: `t${i}`, prompt: 'p',
      chosen: [{ role: 'assistant', content: `g${i}` } as never],
      rejected: [{ role: 'assistant', content: `b${i}` } as never],
      chosenReward: 1, rejectedReward: 0, source: 'group-contrast' as const,
    }));
    expect(assembleDpoExport(pairs, 5)).toHaveLength(5);
  });
});

describe('SFT export assembly', () => {
  it('keeps only winners above threshold, sorted by reward', () => {
    const candidates = [
      { trajectoryId: 'a', taskId: 't', turns: [{ role: 'assistant', content: 'x', tokenCount: 1 } as never], reward: 0.9, skillsUsed: [] },
      { trajectoryId: 'b', taskId: 't', turns: [{ role: 'assistant', content: 'x', tokenCount: 1 } as never], reward: 0.5, skillsUsed: ['s'] },
      { trajectoryId: 'c', taskId: 't', turns: [{ role: 'assistant', content: 'x', tokenCount: 1 } as never], reward: 0.95, skillsUsed: [] },
    ];
    const out = assembleSftExport(candidates, 0.8, 10);
    expect(out.map((o) => o.exampleId)).toEqual(['sft:c', 'sft:a']);
  });
  it('caps example count', () => {
    const candidates = Array.from({ length: 8 }, (_, i) => ({
      trajectoryId: `t${i}`, taskId: 't', turns: [], reward: 0.9 + i * 0.01, skillsUsed: [],
    }));
    expect(assembleSftExport(candidates, 0.8, 3)).toHaveLength(3);
  });
});

describe('JsonlExportWriter serialization', () => {
  const writer = new JsonlExportWriter({ directory: '/tmp/unused', fileStem: 'test' });
  it('serializes valid DPO pairs to JSONL lines', () => {
    const pair: DPOPair = {
      pairId: 'p1', taskId: 't1', prompt: 'p',
      chosen: [{ role: 'assistant', content: 'good', tokenCount: 1 } as never],
      rejected: [{ role: 'assistant', content: 'bad', tokenCount: 1 } as never],
      chosenReward: 1, rejectedReward: 0, source: 'group-contrast',
    };
    const { payload, count } = writer.serializeDpo([pair]);
    expect(count).toBe(1);
    const lines = payload.trim().split('\n');
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0]).pairId).toBe('p1');
  });
  it('rejects malformed pairs with a typed error', () => {
    const bad = { pairId: '', taskId: '', prompt: '', chosen: [], rejected: [], chosenReward: NaN, rejectedReward: 0, source: 'bogus' } as unknown as DPOPair;
    expect(() => writer.serializeDpo([bad])).toThrow(/invalid DPO pair/);
  });
  it('serializes SFT examples', () => {
    const ex: SFTExample = { exampleId: 's1', taskId: 't1', turns: [{ role: 'assistant', content: 'x', tokenCount: 1 } as never], reward: 1, skillsUsed: [] };
    const { payload, count } = writer.serializeSft([ex]);
    expect(count).toBe(1);
    expect(JSON.parse(payload.trim())).toMatchObject({ exampleId: 's1' });
  });
  it('serializeJsonl emits one JSON object per line and sha256 is stable', () => {
    const payload = serializeJsonl([{ a: 1 }, { a: 2 }]);
    expect(payload.split('\n').filter(Boolean)).toHaveLength(2);
    expect(sha256(payload)).toMatch(/^[0-9a-f]{64}$/);
    expect(sha256(payload)).toBe(sha256(payload));
  });
});
