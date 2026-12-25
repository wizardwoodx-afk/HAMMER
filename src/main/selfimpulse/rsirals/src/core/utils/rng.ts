/**
 * Seeded pseudo-random number generation for deterministic runs.
 * RSIRALS 'deterministic' feature flag requires all sampling (rollout
 * temperature jitter, curation sampling, mutation selection) to derive from
 * a single run seed (config.seed). Implements xoshiro128** + SplitMix32.
 */

/** SplitMix32: fast stateless mixer, used to expand a 32-bit seed. */
export function splitmix32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x9e3779b9) >>> 0;
    let z = state;
    z = (Math.imul(z ^ (z >>> 16), 0x21f0aaad) >>> 0) as number;
    z = (Math.imul(z ^ (z >>> 15), 0x735a2d97) >>> 0) as number;
    return ((z ^ (z >>> 15)) >>> 0) / 4294967296;
  };
}

/** xoshiro128** stateful PRNG: better statistical quality than mulberry32 for rollouts. */
export class Rng {
  private s0: number;
  private s1: number;
  private s2: number;
  private s3: number;
  private gaussSpare: number | null = null;

  constructor(seed: number | string) {
    const mix = splitmix32(typeof seed === 'string' ? hashSeed(seed) : seed >>> 0);
    const u32 = (): number => (mix() * 4294967296) >>> 0;
    this.s0 = u32() || 1;
    this.s1 = u32() || 2;
    this.s2 = u32() || 3;
    this.s3 = u32() || 4;
  }

  /** Uniform float in [0,1). */
  next(): number {
    const result = (Math.imul(rotl(Math.imul(this.s1, 5) >>> 0, 7) >>> 0, 9) >>> 0) as number;
    const t = (this.s1 << 9) >>> 0;
    this.s2 = (this.s2 ^ this.s0) >>> 0;
    this.s3 = (this.s3 ^ this.s1) >>> 0;
    this.s1 = (this.s1 ^ this.s2) >>> 0;
    this.s0 = (this.s0 ^ this.s3) >>> 0;
    this.s2 = (this.s2 ^ t) >>> 0;
    this.s3 = rotl(this.s3, 11);
    return result / 4294967296;
  }

  /** Uniform integer in [0, maxExclusive). */
  int(maxExclusive: number): number {
    if (maxExclusive <= 0) throw new RangeError('maxExclusive must be > 0');
    return Math.floor(this.next() * maxExclusive);
  }

  /** Uniform float in [min, max). */
  range(min: number, max: number): number {
    return min + this.next() * (max - min);
  }

  /** Box–Muller standard normal. */
  gaussian(mean = 0, stdDev = 1): number {
    if (this.gaussSpare !== null) {
      const spare = this.gaussSpare;
      this.gaussSpare = null;
      return mean + stdDev * spare;
    }
    let u: number;
    let v: number;
    let s: number;
    do {
      u = this.next() * 2 - 1;
      v = this.next() * 2 - 1;
      s = u * u + v * v;
    } while (s === 0 || s >= 1);
    const factor = Math.sqrt((-2 * Math.log(s)) / s);
    this.gaussSpare = v * factor;
    return mean + stdDev * u * factor;
  }

  /** Bernoulli trial with probability `p`. */
  boolean(p = 0.5): boolean {
    return this.next() < p;
  }

  /** Uniform choice from a non-empty array. */
  choice<T>(items: readonly T[]): T {
    if (items.length === 0) throw new RangeError('choice from empty array');
    return items[this.int(items.length)]!;
  }

  /** Weighted choice; weights need not sum to 1. */
  weightedChoice<T>(items: readonly T[], weights: readonly number[]): T {
    if (items.length !== weights.length || items.length === 0) {
      throw new RangeError('items and weights must be non-empty and equal length');
    }
    const total = weights.reduce((a, b) => a + b, 0);
    if (total <= 0) throw new RangeError('weights must sum to a positive value');
    let x = this.next() * total;
    for (let i = 0; i < items.length; i++) {
      x -= weights[i]!;
      if (x < 0) return items[i]!;
    }
    return items[items.length - 1]!;
  }

  /** Fisher–Yates shuffle (returns a new array). */
  shuffle<T>(items: readonly T[]): T[] {
    const out = [...items];
    for (let i = out.length - 1; i > 0; i--) {
      const j = this.int(i + 1);
      [out[i], out[j]] = [out[j]!, out[i]!];
    }
    return out;
  }

  /** Sample `k` distinct items without replacement. */
  sample<T>(items: readonly T[], k: number): T[] {
    if (k > items.length) throw new RangeError('k exceeds population size');
    return this.shuffle(items).slice(0, k);
  }

  /** Derive an independent sub-RNG (stable per-label streams). */
  fork(label: string): Rng {
    return new Rng(`${typeof this.s0}:${label}`);
  }
}

/** Deterministic 32-bit FNV-1a string hash for seeding. */
export function hashSeed(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

function rotl(x: number, k: number): number {
  return ((x << k) | (x >>> (32 - k))) >>> 0;
}

/** Module-level RNG for non-deterministic contexts (convenience). */
export const globalRng = new Rng(Date.now() ^ 0x5f3759df);
