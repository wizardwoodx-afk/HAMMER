// Spec: minhash dedupe — near-duplicate detection, clustering, exact oracle.

import { describe, expect, it } from 'vitest';
import { dedupeByMinHash, dedupeTrajectories, exactJaccard, clusterNearDuplicates } from '../../src/l3/curation/minhash.js';
import { makeTrajectory, makeStep } from './helpers.js';

const A = 'compute the sum of the first ten prime numbers then verify each addition step carefully';
const A_DUP = 'compute the sum of the first ten prime numbers then verify each addition step carefully today';
const B = 'write a haiku about autumn leaves falling slowly over quiet mountain villages';

describe('dedupeByMinHash', () => {
  it('keeps the first occurrence and flags near-duplicates', () => {
    const { kept, duplicates } = dedupeByMinHash(
      [{ id: '1', text: A }, { id: '2', text: A_DUP }, { id: '3', text: B }],
      0.7,
    );
    expect(kept.map((k) => k.id)).toEqual(['1', '3']);
    expect(duplicates).toHaveLength(1);
    expect(duplicates[0]).toMatchObject({ id: '2', duplicateOf: '1' });
    expect(duplicates[0].similarity).toBeGreaterThan(0.7);
  });

  it('never flags dissimilar texts', () => {
    const { duplicates } = dedupeByMinHash([{ id: '1', text: A }, { id: '2', text: B }], 0.7);
    expect(duplicates).toHaveLength(0);
  });

  it('is idempotent on identical inputs', () => {
    const input = [{ id: 'x', text: A }];
    const r1 = dedupeByMinHash(input, 0.5);
    expect(r1.kept).toHaveLength(1);
    expect(r1.duplicates).toHaveLength(0);
  });
});

describe('exactJaccard (oracle)', () => {
  it('identical texts score 1, disjoint 0', () => {
    expect(exactJaccard(A, A)).toBe(1);
    expect(exactJaccard(A, B)).toBe(0);
  });

  it('near-duplicate scores high', () => {
    expect(exactJaccard(A, A_DUP)).toBeGreaterThan(0.8);
  });
});

describe('clusterNearDuplicates', () => {
  it('groups similar texts into one cluster', () => {
    const clusters = clusterNearDuplicates(
      [{ id: '1', text: A }, { id: '2', text: A_DUP }, { id: '3', text: B }],
      0.6,
    );
    const withA = clusters.find((c) => c.includes('1'));
    expect(withA).toContain('2');
    expect(withA).not.toContain('3');
  });
});

describe('dedupeTrajectories', () => {
  it('deduplicates trajectories by rendered text, keeping first', () => {
    const t1 = makeTrajectory({ id: 'a', steps: [makeStep(0, { action: A })] });
    const t2 = makeTrajectory({ id: 'b', steps: [makeStep(0, { action: A })] });
    const t3 = makeTrajectory({ id: 'c', steps: [makeStep(0, { action: B })] });
    const { kept, duplicates } = dedupeTrajectories([t1, t2, t3], (t) => t.steps.map((s) => s.action).join(' '), 0.8);
    expect(kept.map((t) => t.id)).toEqual(['a', 'c']);
    expect(duplicates[0]).toMatchObject({ id: 'b', duplicateOf: 'a' });
  });
});
