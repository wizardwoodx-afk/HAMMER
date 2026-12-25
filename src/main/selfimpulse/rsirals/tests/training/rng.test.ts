// Spec: SeededRng (mulberry32) — deterministic sampling, sampler toolkit,
// seed forking and template variant-seed derivation for dataset generation.

import { describe, expect, it } from 'vitest';
import { hashSeed } from '../../src/core/utils/rng.js';
import { SeededRng, templateVariantSeed } from '../../src/training/generator/rng.js';

describe('SeededRng determinism', () => {
  it('reproduces the identical draw sequence from the same numeric seed', () => {
    const a = new SeededRng(1234);
    const b = new SeededRng(1234);
    const seqA = Array.from({ length: 50 }, () => a.next());
    const seqB = Array.from({ length: 50 }, () => b.next());
    expect(seqA).toEqual(seqB);
  });

  it('treats a string seed as hashSeed(string)', () => {
    const fromString = new SeededRng('demo-seed');
    const fromHash = new SeededRng(hashSeed('demo-seed'));
    expect(Array.from({ length: 20 }, () => fromString.next())).toEqual(
      Array.from({ length: 20 }, () => fromHash.next()),
    );
  });

  it('produces different streams for different seeds', () => {
    const a = new SeededRng(1);
    const b = new SeededRng(2);
    const seqA = Array.from({ length: 32 }, () => a.next());
    const seqB = Array.from({ length: 32 }, () => b.next());
    expect(seqA).not.toEqual(seqB);
  });

  it('yields floats in [0,1) over a long run', () => {
    const rng = new SeededRng(42);
    let min = 1;
    let max = 0;
    for (let i = 0; i < 10_000; i++) {
      const x = rng.next();
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThan(1);
      min = Math.min(min, x);
      max = Math.max(max, x);
    }
    // A uniform sample of 10k draws must approach the bounds.
    expect(min).toBeLessThan(0.01);
    expect(max).toBeGreaterThan(0.99);
  });

  it('is roughly uniform: a bucketed histogram has no empty extreme buckets', () => {
    const rng = new SeededRng(7);
    const buckets = new Array<number>(10).fill(0);
    for (let i = 0; i < 100_000; i++) buckets[Math.floor(rng.next() * 10)]!++;
    // Each bucket should hold ~10k ± 5% (mulberry32 passes this easily).
    for (const count of buckets) {
      expect(count).toBeGreaterThan(9_000);
      expect(count).toBeLessThan(11_000);
    }
  });
});

describe('SeededRng integer and float samplers', () => {
  it('int(maxExclusive) stays in [0, maxExclusive)', () => {
    const rng = new SeededRng(99);
    for (let i = 0; i < 1_000; i++) {
      const v = rng.int(5);
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(5);
      expect(Number.isInteger(v)).toBe(true);
    }
  });

  it('int() rejects non-positive bounds', () => {
    const rng = new SeededRng(1);
    expect(() => rng.int(0)).toThrow(RangeError);
    expect(() => rng.int(-3)).toThrow(RangeError);
  });

  it('intInclusive covers the whole closed range', () => {
    const rng = new SeededRng(5);
    const seen = new Set<number>();
    for (let i = 0; i < 1_000; i++) seen.add(rng.intInclusive(2, 6));
    expect([...seen].sort()).toEqual([2, 3, 4, 5, 6]);
    expect(() => rng.intInclusive(6, 2)).toThrow(RangeError);
  });

  it('range(min, max) stays within [min, max)', () => {
    const rng = new SeededRng(11);
    for (let i = 0; i < 1_000; i++) {
      const v = rng.range(10, 20);
      expect(v).toBeGreaterThanOrEqual(10);
      expect(v).toBeLessThan(20);
    }
    expect(() => rng.range(20, 10)).toThrow(RangeError);
  });

  it('boolean(p) respects degenerate probabilities', () => {
    expect(new SeededRng(1).boolean(0)).toBe(false);
    expect(new SeededRng(1).boolean(1)).toBe(true);
    const rng = new SeededRng(3);
    let trueCount = 0;
    for (let i = 0; i < 10_000; i++) if (rng.boolean(0.25)) trueCount++;
    // Bernoulli(0.25): 10k trials land within ±5% of 2500.
    expect(trueCount).toBeGreaterThan(2_000);
    expect(trueCount).toBeLessThan(3_000);
  });
});

describe('SeededRng collection samplers', () => {
  it('pick throws on empty arrays and returns members otherwise', () => {
    const rng = new SeededRng(13);
    expect(() => rng.pick([] as number[])).toThrow(RangeError);
    const items = ['a', 'b', 'c'];
    for (let i = 0; i < 100; i++) expect(items).toContain(rng.pick(items));
  });

  it('weighted() samples every item when weights are positive', () => {
    const rng = new SeededRng(17);
    const items = ['x', 'y', 'z'];
    const counts = new Map<string, number>([['x', 0], ['y', 0], ['z', 0]]);
    for (let i = 0; i < 12_000; i++) {
      const picked = rng.weighted(items, [1, 1, 2]);
      counts.set(picked, counts.get(picked)! + 1);
    }
    // weights 1:1:2 → 25% / 25% / 50% (±5%).
    expect(counts.get('x')!).toBeGreaterThan(2_400);
    expect(counts.get('x')!).toBeLessThan(3_600);
    expect(counts.get('z')!).toBeGreaterThan(4_800);
    expect(counts.get('z')!).toBeLessThan(7_200);
  });

  it('weighted() validates shape and weights', () => {
    const rng = new SeededRng(19);
    expect(() => rng.weighted(['a'], [])).toThrow(RangeError);
    expect(() => rng.weighted(['a', 'b'], [1])).toThrow(RangeError);
    expect(() => rng.weighted(['a', 'b'], [0, 0])).toThrow(RangeError);
  });

  it('shuffle returns a deterministic permutation of the input', () => {
    const source = [1, 2, 3, 4, 5, 6, 7, 8];
    const a = new SeededRng(21).shuffle(source);
    const b = new SeededRng(21).shuffle(source);
    expect(a).toEqual(b);
    expect([...a].sort((x, y) => x - y)).toEqual(source);
    expect(source).toEqual([1, 2, 3, 4, 5, 6, 7, 8]); // input untouched
    const other = new SeededRng(22).shuffle(source);
    expect(other).not.toEqual(a); // different seed → different permutation
  });

  it('sample(k) picks distinct items without replacement', () => {
    const rng = new SeededRng(23);
    const source = Array.from({ length: 20 }, (_, i) => i);
    const picked = rng.sample(source, 8);
    expect(new Set(picked).size).toBe(8);
    expect(() => rng.sample(source, 21)).toThrow(RangeError);
    expect(rng.sample(source, 0)).toEqual([]);
  });
});

describe('SeededRng derived streams and state', () => {
  it('uuid() renders an RFC 4122 v4-shaped id deterministically', () => {
    const a = new SeededRng(31);
    const b = new SeededRng(31);
    const ua = a.uuid();
    expect(ua).toBe(b.uuid());
    // canonical 8-4-4-4-12 layout
    expect(ua).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    const parts = ua.split('-');
    expect(parts[2]!.startsWith('4')).toBe(true); // version nibble
    expect(['8', '9', 'a', 'b']).toContain(parts[3]![0]!); // variant 10xx
    // successive draws differ
    expect(a.uuid()).not.toBe(ua);
  });

  it('fork(label) streams are independent of the parent and each other', () => {
    const parent = new SeededRng(37);
    const childA1 = parent.fork('child-a');
    const childA2 = parent.fork('child-a');
    // Same label + same parent position → same child stream.
    expect(Array.from({ length: 10 }, () => childA1.next())).toEqual(
      Array.from({ length: 10 }, () => childA2.next()),
    );
    const childB = parent.fork('child-b');
    expect(Array.from({ length: 10 }, () => childB.next())).not.toEqual(
      Array.from({ length: 10 }, () => childA1.next()),
    );
    // Consuming children does not advance the parent.
    const before = parent.next();
    childA1.next();
    childB.next();
    expect(parent.next()).not.toBe(before);
  });

  it('getState() snapshots the stream position for replay', () => {
    const rng = new SeededRng(41);
    const first = Array.from({ length: 5 }, () => rng.next());
    const state = rng.getState();
    expect(state.kind).toBe('mulberry32');
    expect(state.seed).toBe(41);
    expect(state.position).toBe(5);
    expect(rng.draws).toBe(5);
    // Replaying from the recorded seed reproduces the same prefix + suffix.
    const replay = new SeededRng(state.seed);
    const replayed = Array.from({ length: 8 }, () => replay.next());
    const original = [...first];
    const rng2 = new SeededRng(41);
    rng2.next(); rng2.next(); rng2.next(); rng2.next(); rng2.next();
    original.push(rng2.next(), rng2.next(), rng2.next());
    expect(replayed).toEqual(original);
  });
});

describe('templateVariantSeed', () => {
  it('derives a stable seed from (run seed, template id)', () => {
    expect(templateVariantSeed('run-1', 'tool-use.t1')).toBe(templateVariantSeed('run-1', 'tool-use.t1'));
    expect(templateVariantSeed(7, 'tool-use.t1')).toBe(templateVariantSeed(7, 'tool-use.t1'));
  });

  it('differs across templates and across run seeds', () => {
    const s1 = templateVariantSeed('run-1', 'tool-use.t1');
    const s2 = templateVariantSeed('run-1', 'tool-use.t2');
    const s3 = templateVariantSeed('run-2', 'tool-use.t1');
    expect(new Set([s1, s2, s3]).size).toBe(3);
  });

  it('accepts both numeric and string run seeds with the same mixing', () => {
    // String '7' and number 7 mix differently (string goes through hashSeed).
    expect(templateVariantSeed('7', 't')).not.toBe(templateVariantSeed(7, 't'));
    expect(templateVariantSeed(7, 't')).toBe(templateVariantSeed(7, 't'));
  });

  it('returns unsigned 32-bit values', () => {
    for (const seed of ['alpha', 'beta', 0, 0xffffffff, 12345]) {
      const v = templateVariantSeed(seed, 'tool-use.t1');
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThanOrEqual(0xffffffff);
      expect(Number.isInteger(v)).toBe(true);
    }
  });
});
