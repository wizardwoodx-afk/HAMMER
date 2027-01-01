/**
 * Running advantage normalizer (Welford online mean/variance) used to whiten
 * GRPO/GAE advantages across epochs without storing the full history.
 * Welford (1962); standard PPO/GRPO practice (arXiv:1707.06347 §impl).
 */
import { AdvantageError } from '../errors.js';

export class RunningNormalizer {
  private count = 0;
  private mean = 0;
  private m2 = 0;

  /** Observes one batch of values (order-independent update). */
  observe(values: readonly number[]): void {
    for (const x of values) {
      if (!Number.isFinite(x)) {
        throw new AdvantageError(`non-finite value observed: ${String(x)}`);
      }
      this.count += 1;
      const delta = x - this.mean;
      this.mean += delta / this.count;
      this.m2 += delta * (x - this.mean);
    }
  }

  /** Current running mean. */
  getMean(): number {
    return this.count === 0 ? 0 : this.mean;
  }

  /** Current running (population) variance. */
  getVariance(): number {
    return this.count < 2 ? 0 : this.m2 / this.count;
  }

  /** Current running std (population), floored by `epsilon`. */
  getStd(epsilon = 1e-6): number {
    return Math.sqrt(this.getVariance()) + epsilon;
  }

  /** Whitens a value against the running statistics. */
  normalize(x: number, epsilon = 1e-6): number {
    return (x - this.getMean()) / this.getStd(epsilon);
  }

  /** Whitens a whole batch. */
  normalizeAll(values: readonly number[], epsilon = 1e-6): number[] {
    return values.map((x) => this.normalize(x, epsilon));
  }

  /** Number of observations seen so far. */
  getCount(): number {
    return this.count;
  }

  /** Resets the accumulator (new training run). */
  reset(): void {
    this.count = 0;
    this.mean = 0;
    this.m2 = 0;
  }

  /** Checkpoint snapshot. */
  exportState(): { count: number; mean: number; m2: number } {
    return { count: this.count, mean: this.mean, m2: this.m2 };
  }

  /** Restores from a checkpoint snapshot. */
  importState(state: { count?: number; mean?: number; m2?: number }): void {
    this.count = state.count ?? 0;
    this.mean = state.mean ?? 0;
    this.m2 = state.m2 ?? 0;
  }
}

/**
 * Per-domain normalizers: advantages from different task domains live on
 * different scales, so whitening is keyed by domain tag.
 */
export class DomainNormalizers {
  private readonly domains = new Map<string, RunningNormalizer>();

  observe(domain: string, values: readonly number[]): void {
    this.normalizerFor(domain).observe(values);
  }

  normalize(domain: string, x: number, epsilon = 1e-6): number {
    const n = this.domains.get(domain);
    if (n === undefined || n.getCount() < 2) return x;
    return n.normalize(x, epsilon);
  }

  normalizerFor(domain: string): RunningNormalizer {
    let n = this.domains.get(domain);
    if (n === undefined) {
      n = new RunningNormalizer();
      this.domains.set(domain, n);
    }
    return n;
  }

  listDomains(): readonly string[] {
    return [...this.domains.keys()];
  }
}
