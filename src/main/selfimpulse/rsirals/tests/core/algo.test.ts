/** Tests for seeded RNG, statistics, text similarity and templates. */
import { describe, expect, it } from 'vitest';
import { Rng, hashSeed, splitmix32 } from '../../src/core/utils/rng.js';
import { Welford, describe as describeSample, percentile, mad, entropy, correlation, welchT, bootstrapCi } from '../../src/core/utils/stats.js';
import { tokenize, jaccard, tokenOverlap, levenshtein, editSimilarity, lcsLength, estimateTokens, truncateToTokenBudget, escapeRegExp, slugify, dedent } from '../../src/core/utils/text.js';
import { extractSlots, validateTemplate, renderTemplate, renderTemplateLenient } from '../../src/core/utils/template.js';
import { chunk } from '../../src/core/utils/batch.js';

describe('Rng', () => {
  it('is deterministic per seed', () => {
    const a = new Rng(42);
    const b = new Rng(42);
    expect([a.next(), a.next(), a.next()]).toEqual([b.next(), b.next(), b.next()]);
  });

  it('different seeds diverge', () => {
    const ra = new Rng(1);
    const rb = new Rng(2);
    const a = Array.from({ length: 8 }, () => ra.next());
    const b = Array.from({ length: 8 }, () => rb.next());
    expect(a).not.toEqual(b);
  });

  it('int/range/boolean stay in bounds', () => {
    const r = new Rng('s');
    for (let i = 0; i < 200; i++) {
      const v = r.int(5);
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(5);
      expect(r.range(2, 3)).toBeGreaterThanOrEqual(2);
      expect(r.boolean(1)).toBe(true);
      expect(r.boolean(0)).toBe(false);
    }
    expect(() => r.int(0)).toThrow(RangeError);
  });

  it('gaussian has roughly zero mean over many draws', () => {
    const r = new Rng(7);
    const xs = Array.from({ length: 5000 }, () => r.gaussian());
    const d = describeSample(xs);
    expect(d.mean).toBeCloseTo(0, 1);
    expect(d.stdDev).toBeCloseTo(1, 1);
  });

  it('weightedChoice respects weights', () => {
    const r = new Rng(11);
    const counts = [0, 0];
    for (let i = 0; i < 1000; i++) {
      const pick = r.weightedChoice(['a', 'b'], [9, 1]);
      counts[pick === 'a' ? 0 : 1]++;
    }
    expect(counts[0]).toBeGreaterThan(700);
  });

  it('shuffle is a permutation and sample is distinct', () => {
    const r = new Rng(3);
    const base = [1, 2, 3, 4, 5, 6];
    const shuffled = r.shuffle(base);
    expect([...shuffled].sort((a, b) => a - b)).toEqual(base);
    const sampled = r.sample(base, 3);
    expect(new Set(sampled).size).toBe(3);
    expect(() => r.sample(base, 7)).toThrow(RangeError);
  });

  it('hashSeed is stable; splitmix32 is uniform-ish', () => {
    expect(hashSeed('abc')).toBe(hashSeed('abc'));
    const f = splitmix32(1);
    const xs = Array.from({ length: 100 }, () => f());
    expect(xs.every((x) => x >= 0 && x < 1)).toBe(true);
  });
});

describe('stats', () => {
  it('Welford matches two-pass computation', () => {
    const xs = [1, 2, 3, 4, 5, 6, 7];
    const w = new Welford();
    for (const x of xs) w.push(x);
    const mean = xs.reduce((a, b) => a + b, 0) / xs.length;
    const varr = xs.reduce((a, x) => a + (x - mean) ** 2, 0) / (xs.length - 1);
    expect(w.getMean()).toBeCloseTo(mean);
    expect(w.getVariance()).toBeCloseTo(varr);
  });

  it('Welford merge equals full-sample computation', () => {
    const xs = [1, 2, 3, 10, 20, 30];
    const a = new Welford();
    const b = new Welford();
    for (const x of xs.slice(0, 3)) a.push(x);
    for (const x of xs.slice(3)) b.push(x);
    a.merge(b);
    const full = new Welford();
    for (const x of xs) full.push(x);
    expect(a.getMean()).toBeCloseTo(full.getMean());
    expect(a.getVariance()).toBeCloseTo(full.getVariance());
  });

  it('describe/percentile/mad', () => {
    const d = describeSample([1, 2, 3, 4, 100]);
    expect(d.median).toBe(3);
    expect(d.min).toBe(1);
    expect(d.max).toBe(100);
    expect(percentile([10, 20, 30, 40, 50], 50)).toBe(30);
    expect(percentile([10, 20, 30, 40], 50)).toBe(20);
    expect(mad([1, 1, 2, 2, 100])).toBe(1);
    expect(() => percentile([], 50)).toThrow(RangeError);
  });

  it('bootstrap CI brackets the mean; entropy/correlation behave', () => {
    let seed = 1;
    const rand = () => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed / 2147483648;
    };
    const ci = bootstrapCi([1, 1, 1, 1, 9], 0.9, 500, rand);
    expect(ci.lower).toBeGreaterThan(0.5);
    expect(ci.upper).toBeLessThan(9);
    expect(entropy(['a', 'a', 'b', 'b'])).toBeCloseTo(1);
    expect(entropy(['a', 'a', 'a'])).toBeCloseTo(0);
    expect(correlation([1, 2, 3], [2, 4, 6])).toBeCloseTo(1);
    const { t } = welchT([10, 11, 12], [0, 1, 2]);
    expect(t).toBeGreaterThan(5);
  });
});

describe('text', () => {
  it('tokenize/jaccard/tokenOverlap', () => {
    expect(tokenize('Hello, world! hello')).toEqual(['hello', 'world', 'hello']);
    expect(jaccard('a b c', 'a b d')).toBeCloseTo(0.5);
    expect(jaccard('', '')).toBe(1);
    expect(tokenOverlap('x y', 'x y x')).toBeCloseTo(2 * 2 / 5);
  });

  it('levenshtein/editSimilarity/lcsLength', () => {
    expect(levenshtein('kitten', 'sitting')).toBe(3);
    expect(levenshtein('', 'abc')).toBe(3);
    expect(editSimilarity('abc', 'abc')).toBe(1);
    expect(editSimilarity('abc', 'xyz')).toBe(0);
    expect(lcsLength('abcde', 'ace')).toBe(3);
  });

  it('token estimates and truncation', () => {
    expect(estimateTokens('a'.repeat(40))).toBe(10);
    const long = 'word '.repeat(200);
    const cut = truncateToTokenBudget(long, 20);
    expect(cut).toContain('truncated');
    expect(estimateTokens(cut)).toBeLessThanOrEqual(21);
    expect(truncateToTokenBudget('short', 100)).toBe('short');
  });

  it('escapeRegExp/slugify/dedent', () => {
    expect(escapeRegExp('a.b*c')).toBe('a\\.b\\*c');
    expect(slugify('My Cool Skill! v2')).toBe('my-cool-skill-v2');
    expect(dedent('  a\n  b\n')).toBe('a\nb\n');
  });
});

describe('template', () => {
  it('extracts and validates slots', () => {
    expect(extractSlots('Hi {{name}}, {{ user.name }}!')).toEqual(['name', 'user.name']);
    const v = validateTemplate('{{a}} {{b}}', new Set(['a']));
    expect(v.ok).toBe(false);
    expect(v.missing).toEqual(['b']);
  });

  it('renders slots, dotted paths and if-blocks', () => {
    const out = renderTemplate('{{#if tools}}T:{{tools}}{{/if}} {{a.b}}', { tools: ['x'], a: { b: 7 } });
    expect(out).toBe('T:["x"] 7');
    expect(renderTemplate('{{#if missing}}X{{/if}}ok', {})).toBe('ok');
    expect(() => renderTemplate('{{nope}}', {})).toThrow(/slot 'nope'/);
  });

  it('lenient render leaves missing slots empty', () => {
    expect(renderTemplateLenient('a={{x}} b={{y}}', { y: 2 })).toBe('a= b=2');
  });
});

describe('chunk smoke', () => {
  it('empty input yields no chunks', () => {
    expect(chunk([], 3)).toEqual([]);
  });
});
