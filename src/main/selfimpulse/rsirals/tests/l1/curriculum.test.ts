/**
 * Tests for curriculum estimation (difficulty bands, next-practice proposal,
 * banded few-shot picking) over episode history.
 */
import { describe, it, expect } from 'vitest';
import {
  estimateDifficulties,
  CurriculumSampler,
  pickBandedFewShot,
  curriculumSnapshot,
} from '../../src/l1/episodes/curriculum.js';
import { makeEpisode } from './fakes.js';

describe('estimateDifficulties', () => {
  it('assigns bands by success rate', () => {
    const episodes = [
      ...Array.from({ length: 10 }, () => makeEpisode({ taskType: 'easy-type', outcome: 'success', reward: 1 })),
      ...Array.from({ length: 10 }, () => makeEpisode({ taskType: 'hard-type', outcome: 'failure', reward: 0 })),
      ...Array.from({ length: 10 }, () => makeEpisode({ taskType: 'mid-type', outcome: 'success', reward: 1 })),
      ...Array.from({ length: 10 }, () => makeEpisode({ taskType: 'mid-type', outcome: 'failure', reward: 0 })),
    ];
    const diffs = estimateDifficulties(episodes, { minSamples: 3, hardAbove: 0.85, easyBelow: 0.4 });
    const byType = new Map(diffs.map((d) => [d.taskType, d]));
    expect(byType.get('easy-type')?.band).toBe('easy');
    expect(byType.get('hard-type')?.band).toBe('hard');
    expect(byType.get('mid-type')?.band).toBe('medium');
    expect(byType.get('easy-type')?.successRate).toBeCloseTo(1, 5);
    expect(byType.get('hard-type')?.confidence).toBeGreaterThan(0.9);
  });

  it('marks under-sampled types as unknown', () => {
    const diffs = estimateDifficulties([makeEpisode({ taskType: 'rare' })], { minSamples: 3 });
    expect(diffs[0].band).toBe('unknown');
    expect(diffs[0].samples).toBe(1);
  });

  it('bumps long medium struggles to hard', () => {
    const episodes = Array.from({ length: 10 }, (_, i) =>
      makeEpisode({ taskType: 'struggle', outcome: i < 5 ? 'success' : 'failure', reward: i < 5 ? 1 : 0 }),
    );
    // 50% success with many steps → hard when normalizedSteps is high
    const diffs = estimateDifficulties(episodes, { maxSteps: 2, minSamples: 3 });
    expect(diffs[0].band).toBe('hard');
  });
});

describe('CurriculumSampler.propose', () => {
  it('proposes the hard type when there is headroom', () => {
    const episodes = [
      ...Array.from({ length: 10 }, () => makeEpisode({ taskType: 'hard-type', outcome: 'failure', reward: 0 })),
      ...Array.from({ length: 10 }, () => makeEpisode({ taskType: 'easy-type', outcome: 'success', reward: 1 })),
    ];
    const proposal = new CurriculumSampler().propose(episodes);
    expect(proposal).not.toBeNull();
    expect(proposal!.taskType).toBe('hard-type');
    expect(proposal!.predictedGain).toBeGreaterThan(0);
    expect(proposal!.reason).toContain('hard');
  });

  it('diversifies when all types are saturated', () => {
    const episodes = [
      ...Array.from({ length: 8 }, () => makeEpisode({ taskType: 'a', outcome: 'success', reward: 1 })),
      ...Array.from({ length: 4 }, () => makeEpisode({ taskType: 'b', outcome: 'success', reward: 1 })),
    ];
    const proposal = new CurriculumSampler().propose(episodes);
    expect(proposal).not.toBeNull();
    expect(proposal!.reason).toContain('diversify');
    expect(proposal!.taskType).toBe('b'); // least sampled
  });

  it('returns null for an empty history', () => {
    expect(new CurriculumSampler().propose([])).toBeNull();
  });

  it('produces a valid band histogram and snapshot', () => {
    const episodes = [
      ...Array.from({ length: 6 }, () => makeEpisode({ taskType: 'x', outcome: 'success', reward: 1 })),
      ...Array.from({ length: 6 }, () => makeEpisode({ taskType: 'y', outcome: 'failure', reward: 0 })),
    ];
    const snap = curriculumSnapshot(episodes);
    expect(snap.difficulties).toHaveLength(2);
    expect(snap.generatedAt).toBeTruthy();
    const hist = new CurriculumSampler().bandHistogram(episodes);
    expect(hist.unknown).toBe(0);
    expect(hist.easy + hist.hard).toBe(2);
  });
});

describe('pickBandedFewShot', () => {
  it('mixes hard and medium exemplars from successful episodes', () => {
    const successes = [
      ...Array.from({ length: 5 }, () => makeEpisode({ taskType: 'hard-t', outcome: 'success', reward: 0.9 })),
      ...Array.from({ length: 5 }, () => makeEpisode({ taskType: 'mid-t', outcome: 'success', reward: 0.7 })),
      ...Array.from({ length: 5 }, () => makeEpisode({ taskType: 'hard-t', outcome: 'failure', reward: 0 })),
    ];
    const picked = pickBandedFewShot(successes, 3, { minSamples: 3 });
    expect(picked.length).toBeLessThanOrEqual(3);
    expect(picked.every((e) => e.outcome === 'success')).toBe(true);
  });
});
