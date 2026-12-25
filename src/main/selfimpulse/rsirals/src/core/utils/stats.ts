/**
 * Streaming statistics used by L2 (reward sanity), L3 (curation percentiles)
 * and L4 (benchmark gates). Welford's online algorithm avoids catastrophic
 * cancellation; bootstrap CIs back the gate decisions.
 */

/** Welford online accumulator for mean/variance. */
export class Welford {
  private count = 0;
  private mean = 0;
  private m2 = 0;

  /** Push a sample. */
  push(x: number): void {
    this.count++;
    const delta = x - this.mean;
    this.mean += delta / this.count;
    this.m2 += delta * (x - this.mean);
  }

  /** Merge another accumulator (parallel rollout aggregation). */
  merge(other: Welford): void {
    if (other.count === 0) return;
    const total = this.count + other.count;
    const delta = other.mean - this.mean;
    this.mean += (delta * other.count) / total;
    this.m2 += other.m2 + delta * delta * (this.count * other.count) / total;
    this.count = total;
  }

  get n(): number {
    return this.count;
  }

  /** Sample mean (0 for empty). */
  getMean(): number {
    return this.mean;
  }

  /** Sample variance (Bessel-corrected; 0 for n < 2). */
  getVariance(): number {
    return this.count < 2 ? 0 : this.m2 / (this.count - 1);
  }

  /** Sample standard deviation. */
  getStdDev(): number {
    return Math.sqrt(this.getVariance());
  }
}

/** Basic descriptive stats of a sample array. */
export function describe(values: readonly number[]): {
  n: number; mean: number; stdDev: number; min: number; max: number; median: number;
} {
  if (values.length === 0) return { n: 0, mean: 0, stdDev: 0, min: 0, max: 0, median: 0 };
  const sorted = [...values].sort((a, b) => a - b);
  const w = new Welford();
  for (const v of values) w.push(v);
  const n = sorted.length;
  const median = n % 2 === 1 ? sorted[(n - 1) / 2]! : (sorted[n / 2 - 1]! + sorted[n / 2]!) / 2;
  return {
    n,
    mean: w.getMean(),
    stdDev: w.getStdDev(),
    min: sorted[0]!,
    max: sorted[n - 1]!,
    median,
  };
}

/** Nearest-rank percentile of a sample (p in [0,100]). */
export function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) throw new RangeError('percentile of empty sample');
  if (p < 0 || p > 100) throw new RangeError('p must be in [0,100]');
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.max(1, Math.ceil((p / 100) * sorted.length));
  return sorted[Math.min(sorted.length - 1, rank - 1)]!;
}

/** Median absolute deviation (robust spread). */
export function mad(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const med = describe(values).median;
  return describe(values.map((v) => Math.abs(v - med))).median;
}

/**
 * Non-parametric bootstrap confidence interval for the mean.
 * Deterministic when given an Rng (seeded runs); default Math.random otherwise.
 */
export function bootstrapCi(
  values: readonly number[],
  confidenceLevel = 0.95,
  iterations = 2000,
  rand: () => number = Math.random,
): { lower: number; upper: number } {
  if (values.length === 0) return { lower: 0, upper: 0 };
  const means: number[] = [];
  for (let i = 0; i < iterations; i++) {
    let sum = 0;
    for (let j = 0; j < values.length; j++) {
      sum += values[Math.floor(rand() * values.length)]!;
    }
    means.push(sum / values.length);
  }
  means.sort((a, b) => a - b);
  const alpha = 1 - confidenceLevel;
  const lower = means[Math.floor((alpha / 2) * iterations)] ?? means[0]!;
  const upper = means[Math.ceil((1 - alpha / 2) * iterations) - 1] ?? means[means.length - 1]!;
  return { lower, upper };
}

/** Shannon entropy in bits of a categorical sample. */
export function entropy(labels: readonly string[]): number {
  if (labels.length === 0) return 0;
  const counts = new Map<string, number>();
  for (const l of labels) counts.set(l, (counts.get(l) ?? 0) + 1);
  let h = 0;
  for (const c of counts.values()) {
    const p = c / labels.length;
    h -= p * Math.log2(p);
  }
  return h;
}

/** Pearson correlation coefficient of two paired samples. */
export function correlation(xs: readonly number[], ys: readonly number[]): number {
  if (xs.length !== ys.length || xs.length < 2) return 0;
  const wx = new Welford();
  const wy = new Welford();
  for (let i = 0; i < xs.length; i++) {
    wx.push(xs[i]!);
    wy.push(ys[i]!);
  }
  let cov = 0;
  for (let i = 0; i < xs.length; i++) {
    cov += (xs[i]! - wx.getMean()) * (ys[i]! - wy.getMean());
  }
  cov /= xs.length - 1;
  const denom = wx.getStdDev() * wy.getStdDev();
  return denom < 1e-12 ? 0 : cov / denom;
}

/** Two-sample Welch t statistic (gate A/B comparisons in L4). */
export function welchT(a: readonly number[], b: readonly number[]): { t: number; df: number } {
  const wa = new Welford();
  const wb = new Welford();
  for (const v of a) wa.push(v);
  for (const v of b) wb.push(v);
  const va = wa.getVariance() / Math.max(1, wa.n);
  const vb = wb.getVariance() / Math.max(1, wb.n);
  const denom = Math.sqrt(va + vb);
  const t = denom < 1e-12 ? 0 : (wa.getMean() - wb.getMean()) / denom;
  const df = denom < 1e-12 ? 1 : Math.pow(va + vb, 2) / (va * va / Math.max(1, wa.n - 1) + vb * vb / Math.max(1, wb.n - 1));
  return { t, df: Math.max(1, df) };
}
