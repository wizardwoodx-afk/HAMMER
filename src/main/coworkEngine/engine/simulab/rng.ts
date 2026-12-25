// Seeded randomness. All simulation draws come from integer-exact generators
// here; there is no Math.random anywhere in the module. A run is reproducible
// from (seed, scenario hash, params) because every consumer forks a dedicated
// stream keyed by its identity instead of sharing draw order.

import type { RngKind } from './types';

export interface RngCore {
  readonly kind: RngKind;
  readonly seed: number;
  next(): number;
}

function normalizeSeed(seed: number): number {
  if (!Number.isFinite(seed)) return 0x9e3779b9;
  return (Math.floor(seed) | 0) >>> 0;
}

export function splitmix32(x: number): number {
  let z = (normalizeSeed(x) + 0x9e3779b9) | 0;
  z = Math.imul(z ^ (z >>> 16), 0x21f0aaad) | 0;
  z = Math.imul(z ^ (z >>> 15), 0x735a2d97) | 0;
  return (z ^ (z >>> 15)) >>> 0;
}

export function fnv1a32(text: string): number {
  let hash = 0x811c9dc5 | 0;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i) | 0;
    hash = Math.imul(hash, 0x01000193) | 0;
  }
  return hash >>> 0;
}

export function deriveSeed(base: number, index: number, streamKey?: string): number {
  const mixed = splitmix32(normalizeSeed(base) ^ splitmix32(index | 0));
  return splitmix32(mixed ^ (streamKey === undefined ? 0 : fnv1a32(streamKey)));
}

export function seedFromString(text: string): number {
  return splitmix32(fnv1a32(text));
}

export function createMulberry32(seed: number): RngCore {
  let state = normalizeSeed(seed);
  return {
    kind: 'mulberry32',
    seed: state,
    next(): number {
      state = (state + 0x6d2b79f5) | 0;
      let value = state;
      value = Math.imul(value ^ (value >>> 15), value | 1);
      value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
      return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
    }
  };
}

export function createXorshift128(seed: number): RngCore {
  const source = normalizeSeed(seed);
  const w0 = splitmix32(source ^ 0x1a2b3c4d) || 0x9e3779b9;
  const w1 = splitmix32(source ^ 0x2b3c4d5e) || 0x85ebca6b;
  const w2 = splitmix32(source ^ 0x3c4d5e6f) || 0xc2b2ae35;
  const w3 = splitmix32(source ^ 0x4d5e6f70) || 0x27d4eb2f;
  let x = w0 >>> 0;
  let y = w1 >>> 0;
  let z = w2 >>> 0;
  let w = w3 >>> 0;
  return {
    kind: 'xorshift128',
    seed: source,
    next(): number {
      const t = (x ^ ((x << 11) | 0)) >>> 0;
      x = y;
      y = z;
      z = w;
      w = (w ^ (w >>> 19) ^ t ^ (t >>> 8)) >>> 0;
      return w / 4294967296;
    }
  };
}

export function createPcg32(seed: number): RngCore {
  const source = BigInt(normalizeSeed(seed));
  const increment = ((source << 1n) | 1n) & 0xffffffffffffffffn;
  const multiplier = 6364136223846793005n;
  const mask = 0xffffffffffffffffn;
  let state = (source ^ 0x853c49e6748fea9bn) & mask;
  return {
    kind: 'pcg32',
    seed: normalizeSeed(seed),
    next(): number {
      state = (state * multiplier + increment) & mask;
      const shifted = Number(((state >> 18n) ^ state) & 0xffffffffn);
      const rotation = Number((state >> 59n) & 31n);
      const output = ((shifted >>> rotation) | (shifted << ((32 - rotation) % 32))) >>> 0;
      return output / 4294967296;
    }
  };
}

export function createRngCore(kind: RngKind, seed: number): RngCore {
  switch (kind) {
    case 'mulberry32': return createMulberry32(seed);
    case 'xorshift128': return createXorshift128(seed);
    case 'pcg32': return createPcg32(seed);
  }
}

export class SimRng {
  private readonly core: RngCore;
  private spare: number | null = null;
  private draws = 0;
  readonly kind: RngKind;
  readonly seed: number;

  constructor(kind: RngKind, seed: number) {
    this.core = createRngCore(kind, seed);
    this.kind = kind;
    this.seed = this.core.seed;
  }

  get drawCount(): number { return this.draws; }

  next(): number { this.draws++; return this.core.next(); }

  uniform(lo: number, hi: number): number {
    if (!Number.isFinite(lo) || !Number.isFinite(hi) || hi <= lo) return lo;
    return lo + this.next() * (hi - lo);
  }

  uniformInt(lo: number, hi: number): number {
    if (hi <= lo) return Math.floor(lo);
    return lo + Math.floor(this.next() * (hi - lo + 1));
  }

  int(maxExclusive: number): number {
    if (!(maxExclusive > 0)) return 0;
    return Math.floor(this.next() * maxExclusive);
  }

  bool(probability = 0.5): boolean {
    if (probability >= 1) return true;
    if (probability <= 0) return false;
    return this.next() < probability;
  }

  bernoulli(probability: number): 0 | 1 { return this.bool(probability) ? 1 : 0; }

  normal(mu = 0, sigma = 1): number {
    if (!(sigma > 0)) return mu;
    if (this.spare !== null) {
      const cached = this.spare;
      this.spare = null;
      return mu + sigma * cached;
    }
    let u1 = this.next();
    if (u1 <= 0) u1 = Number.MIN_VALUE;
    const u2 = this.next();
    const radius = Math.sqrt(-2 * Math.log(u1));
    const theta = 2 * Math.PI * u2;
    this.spare = radius * Math.sin(theta);
    return mu + sigma * radius * Math.cos(theta);
  }

  lognormal(mu = 0, sigma = 1): number {
    const value = Math.exp(this.normal(mu, sigma));
    return Number.isFinite(value) ? value : Number.MAX_VALUE;
  }

  exponential(rate: number): number {
    if (!(rate > 0)) return 0;
    const uniform = Math.max(this.next(), Number.MIN_VALUE);
    return -Math.log(uniform) / rate;
  }

  poisson(lambda: number): number {
    if (!(lambda > 0)) return 0;
    if (lambda <= 30) {
      const limit = Math.exp(-lambda);
      let count = 0;
      let product = 1;
      do { count++; product *= this.next(); } while (product > limit);
      return count - 1;
    }
    return Math.max(0, Math.round(lambda + Math.sqrt(lambda) * this.normal(0, 1)));
  }

  triangular(lo: number, mode: number, hi: number): number {
    if (hi <= lo) return lo;
    const middle = Math.min(Math.max(mode, lo), hi);
    const uniform = this.next();
    const fraction = (middle - lo) / (hi - lo);
    if (uniform < fraction) return lo + Math.sqrt(uniform * (hi - lo) * (middle - lo));
    return hi - Math.sqrt((1 - uniform) * (hi - lo) * (hi - middle));
  }

  discreteChoice(weights: readonly number[]): number {
    if (weights.length === 0) return 0;
    let total = 0;
    for (const weight of weights) if (Number.isFinite(weight) && weight > 0) total += weight;
    if (!(total > 0)) return this.int(weights.length);
    const target = this.next() * total;
    let accumulated = 0;
    for (let i = 0; i < weights.length; i++) {
      const weight = weights[i];
      if (Number.isFinite(weight) && weight > 0) {
        accumulated += weight;
        if (target < accumulated) return i;
      }
    }
    return weights.length - 1;
  }

  fork(streamKey: string): SimRng {
    return new SimRng(this.kind, deriveSeed(this.seed, 0, streamKey));
  }

  gamma(shape: number, scale = 1): number {
    if (!(shape > 0) || !(scale > 0)) return 0;
    if (shape < 1) {
      return this.gamma(shape + 1, scale) * Math.pow(Math.max(this.next(), Number.MIN_VALUE), 1 / shape);
    }
    const d = shape - 1 / 3;
    const c = 1 / Math.sqrt(9 * d);
    for (;;) {
      let x: number;
      let v: number;
      do {
        x = this.normal(0, 1);
        v = 1 + c * x;
      } while (v <= 0);
      v = v * v * v;
      const uniform = this.next();
      const x2 = x * x;
      if (uniform < 1 - 0.331 * x2 * x2) return d * v * scale;
      if (Math.log(Math.max(uniform, Number.MIN_VALUE)) < 0.5 * x2 + d * (1 - v + Math.log(Math.max(v, Number.MIN_VALUE)))) {
        return d * v * scale;
      }
    }
  }

  beta(alpha: number, betaParam: number): number {
    if (!(alpha > 0) || !(betaParam > 0)) return 0;
    const x = this.gamma(alpha, 1);
    const y = this.gamma(betaParam, 1);
    const total = x + y;
    return total > 0 ? x / total : 0.5;
  }

  weibull(shape: number, scale = 1): number {
    if (!(shape > 0) || !(scale > 0)) return 0;
    return scale * Math.pow(-Math.log(Math.max(this.next(), Number.MIN_VALUE)), 1 / shape);
  }

  cauchy(location = 0, scale = 1): number {
    if (!(scale > 0)) return location;
    return location + scale * Math.tan(Math.PI * (Math.max(this.next(), Number.MIN_VALUE) - 0.5));
  }

  laplace(location = 0, scale = 1): number {
    if (!(scale > 0)) return location;
    const uniform = this.next() - 0.5;
    return location - scale * Math.sign(uniform) * Math.log(Math.max(1 - 2 * Math.abs(uniform), Number.MIN_VALUE));
  }

  chiSquared(degreesOfFreedom: number): number {
    return this.gamma(Math.max(1, Math.round(degreesOfFreedom)) / 2, 2);
  }

  studentT(degreesOfFreedom: number): number {
    const df = Math.max(1, Math.round(degreesOfFreedom));
    const chi = this.chiSquared(df);
    return chi > 0 ? this.normal(0, 1) / Math.sqrt(chi / df) : 0;
  }

  geometric(probability: number): number {
    if (!(probability > 0)) return Number.MAX_SAFE_INTEGER;
    if (probability >= 1) return 1;
    return Math.max(1, Math.ceil(Math.log(Math.max(this.next(), Number.MIN_VALUE)) / Math.log(1 - probability)));
  }

  negativeBinomial(successes: number, probability: number): number {
    const r = Math.max(1, Math.round(successes));
    if (!(probability > 0) || probability >= 1) return r;
    return this.poisson(this.gamma(r, (1 - probability) / probability));
  }

  hypergeometric(population: number, successes: number, draws: number): number {
    const total = Math.max(1, Math.floor(population));
    let remainingSuccesses = Math.min(total, Math.max(0, Math.floor(successes)));
    let remainingPopulation = total;
    const count = Math.min(total, Math.max(0, Math.floor(draws)));
    let picked = 0;
    for (let i = 0; i < count; i++) {
      const probability = remainingPopulation > 0 ? remainingSuccesses / remainingPopulation : 0;
      if (this.bool(probability)) {
        picked++;
        remainingSuccesses--;
        if (remainingSuccesses === 0) break;
      }
      remainingPopulation--;
      if (remainingPopulation <= 0) break;
    }
    return picked;
  }

  erlang(phases: number, rate: number): number {
    if (!(rate > 0)) return 0;
    return this.gamma(Math.max(1, Math.round(phases)), 1 / rate);
  }

  empirical(xs: readonly number[], cumulativeWeights: readonly number[]): number {
    const length = Math.min(xs.length, cumulativeWeights.length);
    if (length === 0) return 0;
    if (length === 1) return xs[0];
    const target = this.next();
    if (target <= cumulativeWeights[0]) return xs[0];
    for (let i = 1; i < length; i++) {
      if (target <= cumulativeWeights[i]) {
        const span = cumulativeWeights[i] - cumulativeWeights[i - 1];
        if (!(span > 0)) return xs[i];
        const fraction = (target - cumulativeWeights[i - 1]) / span;
        return xs[i - 1] + fraction * (xs[i] - xs[i - 1]);
      }
    }
    return xs[length - 1];
  }

  pick<T>(values: readonly T[], weights: readonly number[]): T {
    if (values.length === 0) throw new Error('rng.pick: empty values');
    const index = this.discreteChoice(weights.slice(0, values.length));
    return values[Math.min(index, values.length - 1)];
  }

  shuffle<T>(items: readonly T[]): T[] {
    const output = [...items];
    for (let i = output.length - 1; i > 0; i--) {
      const j = this.int(i + 1);
      const tmp = output[i];
      output[i] = output[j];
      output[j] = tmp;
    }
    return output;
  }
}

export function createRng(seed: number, kind: RngKind = 'mulberry32'): SimRng {
  return new SimRng(kind, seed);
}

export function seedProbe(kind: RngKind, seed: number, draws: number): readonly number[] {
  const rng = createRng(seed, kind);
  const output: number[] = [];
  const bounded = Math.max(0, Math.min(10_000, Math.floor(draws)));
  for (let i = 0; i < bounded; i++) output.push(rng.next());
  return output;
}

export const DISTRIBUTIONS: readonly string[] = Object.freeze([
  'uniform', 'uniformInt', 'int', 'bool', 'bernoulli', 'normal', 'lognormal',
  'exponential', 'poisson', 'triangular', 'discreteChoice', 'gamma', 'beta',
  'weibull', 'cauchy', 'laplace', 'chiSquared', 'studentT', 'geometric',
  'negativeBinomial', 'hypergeometric', 'erlang', 'empirical', 'pick', 'shuffle'
]);
