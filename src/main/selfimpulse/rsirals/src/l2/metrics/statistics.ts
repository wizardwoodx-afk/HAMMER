/**
 * Statistical utilities for L2 training telemetry: Welford accumulation,
 * nonparametric bootstrap confidence intervals, paired permutation tests for
 * eval comparisons, and Wilson score intervals for success rates. Pure math,
 * used by metrics + eval-runner consumers (no external stats dependency).
 */
import { TrainingLoopError } from '../errors.js';

/** Online mean/variance accumulator (Welford 1962). */
export class WelfordAccumulator {
  private count = 0;
  private mean = 0;
  private m2 = 0;

  push(x: number): void {
    if (!Number.isFinite(x)) throw new TrainingLoopError(`Welford: non-finite observation ${String(x)}`);
    this.count += 1;
    const delta = x - this.mean;
    this.mean += delta / this.count;
    this.m2 += delta * (x - this.mean);
  }

  pushAll(xs: readonly number[]): void {
    for (const x of xs) this.push(x);
  }

  get countValue(): number {
    return this.count;
  }

  meanValue(): number {
    return this.count === 0 ? 0 : this.mean;
  }

  /** Unbiased sample variance (n−1); 0 for n < 2. */
  variance(): number {
    return this.count < 2 ? 0 : this.m2 / (this.count - 1);
  }

  std(): number {
    return Math.sqrt(this.variance());
  }

  reset(): void {
    this.count = 0;
    this.mean = 0;
    this.m2 = 0;
  }
}

/** Percentile of an unsorted sample (linear interpolation, Type 7). */
export function percentile(sortedSample: readonly number[], p: number): number {
  if (sortedSample.length === 0) return Number.NaN;
  if (sortedSample.length === 1) return sortedSample[0];
  const rank = (p / 100) * (sortedSample.length - 1);
  const lo = Math.floor(rank);
  const hi = Math.ceil(rank);
  if (lo === hi) return sortedSample[lo];
  return sortedSample[lo] + (rank - lo) * (sortedSample[hi] - sortedSample[lo]);
}

export interface BootstrapCI {
  readonly estimate: number;
  readonly lower: number;
  readonly upper: number;
  readonly level: number;
  readonly resamples: number;
}

/**
 * Percentile bootstrap CI for the mean of a sample. Deterministic under a
 * supplied rng; uses B resamples with replacement.
 */
export function bootstrapMeanCI(
  sample: readonly number[],
  options: { level?: number; resamples?: number; rng?: () => number } = {},
): BootstrapCI {
  const level = options.level ?? 0.95;
  const B = options.resamples ?? 1000;
  const rng = options.rng ?? Math.random;
  if (sample.length === 0) {
    throw new TrainingLoopError('bootstrap CI requires a non-empty sample');
  }
  const n = sample.length;
  const estimate = sample.reduce((a, x) => a + x, 0) / n;
  const means: number[] = new Array(B);
  for (let b = 0; b < B; b += 1) {
    let sum = 0;
    for (let i = 0; i < n; i += 1) sum += sample[Math.floor(rng() * n)];
    means[b] = sum / n;
  }
  means.sort((a, b) => a - b);
  const alpha = 1 - level;
  return {
    estimate,
    lower: percentile(means, (alpha / 2) * 100),
    upper: percentile(means, (1 - alpha / 2) * 100),
    level,
    resamples: B,
  };
}

export interface PermutationTestResult {
  readonly meanDifference: number;
  readonly pValue: number;
  readonly permutations: number;
  /** Reject H0 (equal means) at α=0.05. */
  readonly significant: boolean;
}

/**
 * Two-sided paired permutation test (sign-flip variant) for the mean paired
 * difference between two matched samples (e.g. eval success per task across
 * two epochs). Exact when 2^n is small, Monte-Carlo otherwise.
 */
export function pairedPermutationTest(
  a: readonly number[],
  b: readonly number[],
  options: { permutations?: number; rng?: () => number } = {},
): PermutationTestResult {
  if (a.length !== b.length) {
    throw new TrainingLoopError(`paired test requires equal lengths: ${a.length} vs ${b.length}`);
  }
  const n = a.length;
  if (n === 0) {
    return { meanDifference: 0, pValue: 1, permutations: 0, significant: false };
  }
  const diffs = a.map((x, i) => x - b[i]);
  const observed = diffs.reduce((s, d) => s + d, 0) / n;
  const rng = options.rng ?? Math.random;
  let extremes = 0;
  let total: number;
  const twoPowN = 2 ** n;
  if (options.permutations === undefined && twoPowN <= 20_000) {
    // Exact enumeration of all ±1 sign assignments.
    total = twoPowN;
    for (let mask = 0; mask < twoPowN; mask += 1) {
      let sum = 0;
      for (let i = 0; i < n; i += 1) {
        sum += (mask & (1 << i)) !== 0 ? -diffs[i] : diffs[i];
      }
      if (Math.abs(sum / n) >= Math.abs(observed) - 1e-15) extremes += 1;
    }
  } else {
    total = options.permutations ?? 10_000;
    for (let p = 0; p < total; p += 1) {
      let sum = 0;
      for (let i = 0; i < n; i += 1) {
        const sign = rng() < 0.5 ? -1 : 1;
        sum += sign * diffs[i];
      }
      if (Math.abs(sum / n) >= Math.abs(observed) - 1e-15) extremes += 1;
    }
  }
  const pValue = extremes / total;
  return { meanDifference: observed, pValue, permutations: total, significant: pValue < 0.05 };
}

/**
 * Wilson score interval for a binomial success rate — preferred over the
 * normal approximation at small n (Wilson 1927).
 */
export function wilsonInterval(
  successes: number,
  trials: number,
  level = 0.95,
): { lower: number; upper: number; center: number } {
  if (trials <= 0) return { lower: 0, upper: 0, center: 0 };
  if (successes < 0 || successes > trials) {
    throw new TrainingLoopError(`invalid binomial sample: ${successes}/${trials}`);
  }
  const z = zScoreForLevel(level);
  const p = successes / trials;
  const denom = 1 + (z * z) / trials;
  const center = (p + (z * z) / (2 * trials)) / denom;
  const half = (z / denom) * Math.sqrt((p * (1 - p)) / trials + (z * z) / (4 * trials * trials));
  return {
    lower: Math.max(0, center - half),
    upper: Math.min(1, center + half),
    center,
  };
}

/** Two-sided z quantile for a confidence level (table + BSM rational fit). */
export function zScoreForLevel(level: number): number {
  const table: readonly { level: number; z: number }[] = [
    { level: 0.9, z: 1.6449 },
    { level: 0.95, z: 1.96 },
    { level: 0.98, z: 2.3263 },
    { level: 0.99, z: 2.5758 },
    { level: 0.999, z: 3.2905 },
  ];
  for (const entry of table) {
    if (Math.abs(entry.level - level) < 1e-9) return entry.z;
  }
  // Beasley–Springer–Moro rational approximation of Φ⁻¹.
  const p = (1 + level) / 2;
  const a = [-3.969683028665376e1, 2.209460984245205e2, -2.759285104469687e2, 1.38357751867269e2, -3.066479806614716e1, 2.506628277459239];
  const b = [-5.447609879822406e1, 1.615858368580409e2, -1.556989798598866e2, 6.680131188771972e1, -1.328068155288572e1];
  const c = [-7.784894002430293e-3, -3.223964580411365e-1, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
  const d = [7.784695709041462e-3, 3.224671290700398e-1, 2.445134137142996, 3.754408661907416];
  const pl = 0.02425;
  if (p < pl) {
    const q = Math.sqrt(-2 * Math.log(p));
    return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  }
  if (p > 1 - pl) {
    const q = Math.sqrt(-2 * Math.log(1 - p));
    return -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  }
  const q = p - 0.5;
  const r = q * q;
  return ((((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q) / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
}

/** Cohen's d effect size for two independent samples. */
export function cohensD(a: readonly number[], b: readonly number[]): number {
  const na = a.length;
  const nb = b.length;
  if (na < 2 || nb < 2) return 0;
  const ma = a.reduce((s, x) => s + x, 0) / na;
  const mb = b.reduce((s, x) => s + x, 0) / nb;
  const va = a.reduce((s, x) => s + (x - ma) ** 2, 0) / (na - 1);
  const vb = b.reduce((s, x) => s + (x - mb) ** 2, 0) / (nb - 1);
  const pooled = Math.sqrt(((na - 1) * va + (nb - 1) * vb) / (na + nb - 2));
  return pooled === 0 ? 0 : (ma - mb) / pooled;
}
