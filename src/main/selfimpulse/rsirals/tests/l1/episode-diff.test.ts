/**
 * Tests for episode similarity: min-hash signatures, trajectory LCS similarity,
 * near-duplicate clustering and the diversity guard.
 */
import { describe, it, expect } from 'vitest';
import {
  minhashSignature,
  signatureSimilarity,
  textSimilarity,
  trajectorySimilarity,
  compareEpisodes,
  clusterEpisodes,
  diverseSubset,
} from '../../src/l1/episodes/episode-diff.js';
import { makeEpisode } from './fakes.js';

describe('minhash + text similarity', () => {
  it('gives identical texts identical signatures', () => {
    const a = minhashSignature('deploy the staging service with canary checks');
    const b = minhashSignature('deploy the staging service with canary checks');
    expect(signatureSimilarity(a, b)).toBe(1);
  });

  it('separates dissimilar texts and correlates similar ones', () => {
    const a = minhashSignature('write unit tests for the payment module');
    const b = minhashSignature('write unit tests for the refund module');
    const c = minhashSignature('clean the postgres vacuum settings');
    expect(signatureSimilarity(a, b)).toBeGreaterThan(signatureSimilarity(a, c));
    expect(signatureSimilarity(a, c)).toBeLessThan(0.3);
  });

  it('textSimilarity matches jaccard expectations', () => {
    expect(textSimilarity('abc', 'abc')).toBe(1);
    expect(textSimilarity('completely different', 'wholly unrelated')).toBeLessThan(0.2);
  });
});

describe('trajectorySimilarity', () => {
  it('is high for identical tool sequences', () => {
    const a = makeEpisode({ tools: [{ name: 'shell' }, { name: 'git' }, { name: 'deploy' }] });
    const b = makeEpisode({ tools: [{ name: 'shell' }, { name: 'git' }, { name: 'deploy' }] });
    expect(trajectorySimilarity(a, b)).toBeCloseTo(1, 5);
  });

  it('is zero when either side has no tool calls', () => {
    const a = makeEpisode({});
    const b = makeEpisode({});
    expect(trajectorySimilarity(a, b)).toBe(0);
  });
});

describe('compareEpisodes', () => {
  it('combines text and trajectory similarity', () => {
    const a = makeEpisode({ taskInput: 'migrate database schema to v2', tools: [{ name: 'shell' }] });
    const b = makeEpisode({ taskInput: 'migrate database schema to v2', tools: [{ name: 'shell' }] });
    const c = makeEpisode({ taskInput: 'draw a cat picture', tools: [{ name: 'browser' }] });
    const same = compareEpisodes(a, b);
    expect(same.combined).toBeGreaterThan(0.9);
    const diff = compareEpisodes(a, c);
    expect(diff.combined).toBeLessThan(same.combined);
  });
});

describe('clusterEpisodes', () => {
  it('groups near-duplicates and separates distinct tasks', () => {
    const dup = () => makeEpisode({ taskInput: 'fix the flaky login test in the auth suite' });
    const other = () => makeEpisode({ taskInput: 'refactor the pricing microservice billing plan' });
    const clusters = clusterEpisodes([dup(), dup(), other(), dup(), other()], 0.8);
    expect(clusters).toHaveLength(2);
    expect(clusters[0].memberIds.length).toBe(3);
    expect(clusters[0].cohesion).toBeGreaterThanOrEqual(0.8);
    expect(clusters[1].memberIds.length).toBe(2);
  });

  it('returns one cluster per unique episode when nothing matches', () => {
    const clusters = clusterEpisodes(
      [makeEpisode({ taskInput: 'alpha' }), makeEpisode({ taskInput: 'omega' })],
      0.95,
    );
    expect(clusters).toHaveLength(2);
  });
});

describe('diverseSubset', () => {
  it('filters near-duplicates from a candidate list', () => {
    const dupText = 'optimize the slow checkout query';
    const candidates = [
      makeEpisode({ taskInput: dupText }),
      makeEpisode({ taskInput: dupText }),
      makeEpisode({ taskInput: dupText }),
      makeEpisode({ taskInput: 'optimize the slow checkout query path' }),
      makeEpisode({ taskInput: 'install TLS certificates on the edge proxy' }),
    ];
    const picked = diverseSubset(candidates, 5, 0.85);
    expect(picked.length).toBeLessThan(candidates.length);
    expect(picked[0].taskInput).toBe(dupText);
  });

  it('respects k', () => {
    const pool = Array.from({ length: 10 }, (_, i) =>
      makeEpisode({ taskInput: `task variant ${i}: ${['alpha', 'bravo', 'charlie', 'delta', 'echo'][i % 5]} procedure number ${i * 37} on rack ${i}` }),
    );
    expect(diverseSubset(pool, 3)).toHaveLength(3);
  });
});
