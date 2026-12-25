/**
 * SeededRng — deterministic sampling engine for dataset generation.
 * Implements mulberry32 (bmadscience; ref: "mulberry32" public-domain PRNG,
 * 32-bit state xorshift-multiply) with a full sampler toolkit (pick, weighted,
 * shuffle, sample, int/range/bool, uuid-shaped variant ids) and seed forking
 * for independent sub-streams. Every dataset generated from the same seed is
 * byte-identical: no Math.random / Date.now ever enters generation paths.
 *
 * String seeds are mixed through the core FNV-1a hashSeed (src/core/utils/rng.ts)
 * so `new SeededRng('demo')` and `new SeededRng(hashSeed('demo'))` agree.
 */
import { hashSeed } from '../../core/utils/rng.js';

/** mulberry32 core step: returns uniform float in [0,1). */
function mulberry32Step(state: number): { next: number; state: number } {
  let t = (state + 0x6d2b79f5) >>> 0;
  t = Math.imul(t ^ (t >>> 15), t | 1) >>> 0;
  t = (t ^ (t + Math.imul(t ^ (t >>> 7), t | 61))) >>> 0;
  return { next: ((t ^ (t >>> 14)) >>> 0) / 4294967296, state: t };
}

/** Serializable RNG state (for resuming generation streams). */
export interface RngState {
  readonly kind: 'mulberry32';
  readonly seed: number;
  readonly position: number;
}

export class SeededRng {
  private state: number;
  private readonly seed: number;
  private position = 0;

  constructor(seed: number | string) {
    this.seed = typeof seed === 'string' ? hashSeed(seed) : seed >>> 0;
    this.state = this.seed;
  }

  /** Uniform float in [0,1). */
  next(): number {
    const { next, state } = mulberry32Step(this.state);
    this.state = state;
    this.position++;
    return next;
  }

  /** Uniform integer in [0, maxExclusive). */
  int(maxExclusive: number): number {
    if (maxExclusive <= 0) throw new RangeError('maxExclusive must be > 0');
    return Math.floor(this.next() * maxExclusive);
  }

  /** Uniform integer in [min, maxInclusive]. */
  intInclusive(min: number, maxInclusive: number): number {
    if (maxInclusive < min) throw new RangeError('max must be >= min');
    return min + this.int(maxInclusive - min + 1);
  }

  /** Uniform float in [min, max). */
  range(min: number, max: number): number {
    if (max < min) throw new RangeError('max must be >= min');
    return min + this.next() * (max - min);
  }

  /** Bernoulli trial with probability p. */
  boolean(p = 0.5): boolean {
    return this.next() < p;
  }

  /** Uniform choice from a non-empty array. */
  pick<T>(items: readonly T[]): T {
    if (items.length === 0) throw new RangeError('pick from empty array');
    return items[this.int(items.length)]!;
  }

  /** Weighted choice; weights need not sum to 1 (must be positive sum). */
  weighted<T>(items: readonly T[], weights: readonly number[]): T {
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

  /** Fisher–Yates shuffle returning a new array (input untouched). */
  shuffle<T>(items: readonly T[]): T[] {
    const out = [...items];
    for (let i = out.length - 1; i > 0; i--) {
      const j = this.int(i + 1);
      [out[i], out[j]] = [out[j]!, out[i]!];
    }
    return out;
  }

  /** Sample k distinct items without replacement (order from the shuffle). */
  sample<T>(items: readonly T[], k: number): T[] {
    if (k > items.length) throw new RangeError('k exceeds population size');
    return this.shuffle(items).slice(0, k);
  }

  /** Deterministic uuid-shaped variant id (RFC 4122 v4 layout, seeded). */
  uuid(): string {
    const hex = (n: number): string => n.toString(16).padStart(4, '0');
    const a = hex(this.int(0x10000)) + hex(this.int(0x10000));
    const b = hex(this.int(0x10000));
    const c = hex((this.int(0x10000) & 0x0fff) | 0x4000); // version 4
    const d = hex((this.int(0x10000) & 0x3fff) | 0x8000); // variant 10
    const e = hex(this.int(0x10000)) + hex(this.int(0x10000)) + hex(this.int(0x10000));
    return `${a}-${b}-${c}-${d}-${e}`;
  }

  /**
   * Derive an independent sub-stream: same class, seed mixed with the label,
   * so consuming the child never disturbs the parent and vice versa.
   */
  fork(label: string): SeededRng {
    return new SeededRng(`${this.seed}:${label}:${this.position}`);
  }

  /** Snapshot for resuming a stream (deterministic replay). */
  getState(): RngState {
    return { kind: 'mulberry32', seed: this.seed, position: this.position };
  }

  /** Number of draws so far (stream position). */
  get draws(): number {
    return this.position;
  }
}

/**
 * Derive a template-scoped variant seed from (run seed, template id): stable
 * across runs and independent between templates.
 */
export function templateVariantSeed(runSeed: number | string, templateId: string): number {
  const base = typeof runSeed === 'string' ? hashSeed(runSeed) : runSeed >>> 0;
  return hashSeed(`${base}:${templateId}`) >>> 0;
}
