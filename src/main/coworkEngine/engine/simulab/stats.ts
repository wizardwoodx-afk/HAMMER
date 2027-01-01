// Numeric helpers shared by the engine and the analysis passes. Everything is
// deterministic and side-effect free: these functions only reduce numbers they
// are given. Distribution draws live in rng.ts.

import type { HistogramBucket, MetricKind, MetricStat, MetricSummary } from './types';

export function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

export function safeDiv(numerator: number, denominator: number): number {
  if (denominator === 0 || !Number.isFinite(denominator)) return 0;
  const quotient = numerator / denominator;
  return Number.isFinite(quotient) ? quotient : 0;
}

export function fin(value: number): number { return Number.isFinite(value) ? value : 0; }

export function mean(values: readonly number[]): number {
  if (values.length === 0) return 0;
  let total = 0;
  for (const value of values) total += value;
  return fin(total / values.length);
}

export function variance(values: readonly number[]): number {
  if (values.length < 2) return 0;
  const average = mean(values);
  let acc = 0;
  for (const value of values) {
    const delta = value - average;
    acc += delta * delta;
  }
  return fin(acc / (values.length - 1));
}

export function stddev(values: readonly number[]): number { return Math.sqrt(variance(values)); }

export function sorted(values: readonly number[]): readonly number[] { return [...values].sort((a, b) => a - b); }

export function quantile(values: readonly number[], q: number): number {
  if (values.length === 0) return 0;
  const ordered = sorted(values);
  const position = clamp01(q) * (ordered.length - 1);
  const low = Math.floor(position);
  const high = Math.ceil(position);
  if (low === high) return fin(ordered[low]);
  const fraction = position - low;
  return fin(ordered[low] * (1 - fraction) + ordered[high] * fraction);
}

export function median(values: readonly number[]): number { return quantile(values, 0.5); }

export function minMax(values: readonly number[]): { readonly min: number; readonly max: number } {
  if (values.length === 0) return { min: 0, max: 0 };
  let minimum = Number.POSITIVE_INFINITY;
  let maximum = Number.NEGATIVE_INFINITY;
  for (const value of values) {
    if (value < minimum) minimum = value;
    if (value > maximum) maximum = value;
  }
  return { min: fin(minimum), max: fin(maximum) };
}

export function sum(values: readonly number[]): number {
  let total = 0;
  for (const value of values) total += value;
  return fin(total);
}

export function summarize(
  id: string, values: readonly number[], kind: MetricKind, stat?: MetricStat, rollingWindow = 0
): MetricSummary {
  const count = values.length;
  const bounds = minMax(values);
  const effectiveStat: MetricStat = stat ?? (kind === 'cumulative' ? 'last' : 'mean');
  return {
    id, kind, stat: effectiveStat, count,
    mean: mean(values), median: median(values), stddev: stddev(values),
    min: bounds.min, max: bounds.max,
    p5: quantile(values, 0.05), p50: quantile(values, 0.5), p95: quantile(values, 0.95),
    first: count > 0 ? fin(values[0]) : 0,
    last: count > 0 ? fin(values[count - 1]) : 0,
    integral: sum(values),
    rollingMean: rollingWindow > 0 && count >= rollingWindow ? mean(values.slice(count - rollingWindow)) : null
  };
}

export function applyStat(values: readonly number[], stat: MetricStat): number {
  switch (stat) {
    case 'mean': return mean(values);
    case 'last': return values.length > 0 ? fin(values[values.length - 1]) : 0;
    case 'first': return values.length > 0 ? fin(values[0]) : 0;
    case 'median': return median(values);
    case 'min': return minMax(values).min;
    case 'max': return minMax(values).max;
    case 'p95': return quantile(values, 0.95);
    case 'integral': return sum(values);
  }
}

export function summaryValue(summary: MetricSummary, stat: MetricStat): number {
  switch (stat) {
    case 'mean': return summary.mean;
    case 'last': return summary.last;
    case 'first': return summary.first;
    case 'median': return summary.median;
    case 'min': return summary.min;
    case 'max': return summary.max;
    case 'p95': return summary.p95;
    case 'integral': return summary.integral;
  }
}

export function summarizeAcrossRuns(
  id: string, kind: MetricKind, stat: MetricStat, perRun: readonly number[]
): MetricSummary {
  const base = summarize(id, perRun, kind, stat);
  const objective = applyStat(perRun, stat);
  return { ...base, stat, integral: objective, last: objective };
}

export interface HistogramResult {
  readonly buckets: readonly HistogramBucket[];
  readonly underflow: number;
  readonly overflow: number;
  readonly min: number;
  readonly max: number;
  readonly binWidth: number;
}

export function histogram(values: readonly number[], bucketCount: number): HistogramResult {
  const count = Math.max(1, Math.min(200, Math.floor(bucketCount)));
  const bounds = minMax(values);
  const span = bounds.max - bounds.min;
  const width = span > 0 ? span / count : 1;
  const buckets: HistogramBucket[] = [];
  for (let i = 0; i < count; i++) {
    const from = bounds.min + i * width;
    buckets.push({ from: fin(from), to: i === count - 1 ? bounds.max : fin(from + width), count: 0 });
  }
  let underflow = 0;
  let overflow = 0;
  for (const value of values) {
    if (!Number.isFinite(value)) continue;
    if (value < bounds.min) { underflow++; continue; }
    if (value > bounds.max) { overflow++; continue; }
    if (span <= 0) { buckets[0] = { ...buckets[0], count: buckets[0].count + 1 }; continue; }
    const index = Math.min(count - 1, Math.floor((value - bounds.min) / width));
    buckets[index] = { ...buckets[index], count: buckets[index].count + 1 };
  }
  return { buckets, underflow, overflow, min: bounds.min, max: bounds.max, binWidth: fin(width) };
}

export class ConvergenceTracker {
  private window: number[] = [];
  private previousMean: number | null = null;
  private lastDelta = Number.POSITIVE_INFINITY;
  private atRun: number | null = null;
  private readonly all: number[] = [];

  constructor(private readonly windowSize: number, private readonly deltaThreshold: number) {}

  push(value: number): boolean {
    const sample = fin(value);
    this.all.push(sample);
    if (this.atRun !== null) return false;
    this.window.push(sample);
    if (this.window.length < Math.max(2, this.windowSize)) return false;
    const currentMean = mean(this.window);
    if (this.previousMean !== null) {
      const denominator = Math.max(Math.abs(this.previousMean), 1e-12);
      this.lastDelta = Math.abs(currentMean - this.previousMean) / denominator;
      if (this.lastDelta <= this.deltaThreshold) {
        this.atRun = this.all.length - 1;
        return true;
      }
    }
    this.previousMean = currentMean;
    this.window = [];
    return false;
  }

  get converged(): boolean { return this.atRun !== null; }

  report(): {
    readonly converged: boolean; readonly atRun: number | null; readonly lastDelta: number;
    readonly threshold: number; readonly windowSize: number; readonly mean: number;
  } {
    return {
      converged: this.converged, atRun: this.atRun,
      lastDelta: Number.isFinite(this.lastDelta) ? this.lastDelta : 0,
      threshold: this.deltaThreshold, windowSize: Math.max(2, this.windowSize),
      mean: mean(this.all)
    };
  }
}

export function pairedDeltas(a: readonly number[], b: readonly number[]): readonly number[] {
  const count = Math.min(a.length, b.length);
  const deltas: number[] = [];
  for (let i = 0; i < count; i++) deltas.push(fin(a[i] - b[i]));
  return deltas;
}

export function winCounts(a: readonly number[], b: readonly number[], epsilon = 0): {
  readonly winsA: number; readonly winsB: number; readonly ties: number;
} {
  const count = Math.min(a.length, b.length);
  let winsA = 0;
  let winsB = 0;
  let ties = 0;
  for (let i = 0; i < count; i++) {
    const delta = a[i] - b[i];
    if (Math.abs(delta) <= epsilon) ties++;
    else if (delta > 0) winsA++;
    else winsB++;
  }
  return { winsA, winsB, ties };
}

export function pairedT(deltas: readonly number[]): {
  readonly mean: number; readonly stddev: number; readonly n: number; readonly t: number;
} {
  const average = mean(deltas);
  const deviation = stddev(deltas);
  const t = deltas.length > 1 && deviation > 1e-12 ? average / (deviation / Math.sqrt(deltas.length)) : 0;
  return { mean: average, stddev: deviation, n: deltas.length, t: fin(t) };
}

export function confidenceFromT(t: number, sampleSize: number): number {
  const shrink = sampleSize >= 20 ? 1 : sampleSize / 20;
  return clamp01((Math.abs(t) / 4) * shrink);
}

function lgamma(x: number): number {
  const coefficients = [
    0.99999999999980993, 676.5203681218851, -1259.1392167224028,
    771.32342877765313, -176.61502916214059, 12.507343278686905,
    -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7
  ];
  if (x < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * x)) - lgamma(1 - x);
  const shifted = x - 1;
  let accumulator = coefficients[0];
  const t = shifted + 7.5;
  for (let i = 1; i < 9; i++) accumulator += coefficients[i] / (shifted + i);
  return 0.5 * Math.log(2 * Math.PI) + (shifted + 0.5) * Math.log(t) - t + Math.log(accumulator);
}

function betacf(a: number, b: number, x: number): number {
  const maxIterations = 200;
  const tiny = 1e-300;
  const qab = a + b;
  const qap = a + 1;
  const qam = a - 1;
  let c = 1;
  let d = 1 - (qab * x) / qap;
  if (Math.abs(d) < tiny) d = tiny;
  d = 1 / d;
  let h = d;
  for (let m = 1; m <= maxIterations; m++) {
    const m2 = 2 * m;
    let partial = (m * (b - m) * x) / ((qam + m2) * (a + m2));
    d = 1 + partial * d;
    if (Math.abs(d) < tiny) d = tiny;
    c = 1 + partial / c;
    if (Math.abs(c) < tiny) c = tiny;
    d = 1 / d;
    h *= d * c;
    partial = (-(a + m) * (qab + m) * x) / ((a + m2) * (qap + m2));
    d = 1 + partial * d;
    if (Math.abs(d) < tiny) d = tiny;
    c = 1 + partial / c;
    if (Math.abs(c) < tiny) c = tiny;
    d = 1 / d;
    const delta = d * c;
    h *= delta;
    if (Math.abs(delta - 1) < 3e-12) break;
  }
  return h;
}

function betai(a: number, b: number, x: number): number {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const logBeta = lgamma(a + b) - lgamma(a) - lgamma(b) + a * Math.log(x) + b * Math.log(1 - x);
  const front = Math.exp(logBeta);
  return x < (a + 1) / (a + b + 2)
    ? (front * betacf(a, b, x)) / a
    : 1 - (front * betacf(b, a, 1 - x)) / b;
}

export function welchTTest(a: readonly number[], b: readonly number[]): {
  readonly t: number; readonly df: number; readonly pValue: number;
} | null {
  if (a.length < 2 || b.length < 2) return null;
  const varianceA = variance(a);
  const varianceB = variance(b);
  const nA = a.length;
  const nB = b.length;
  const standardErrorSquared = varianceA / nA + varianceB / nB;
  if (!(standardErrorSquared > 1e-12)) return null;
  const t = (mean(a) - mean(b)) / Math.sqrt(standardErrorSquared);
  const denominator = (varianceA * varianceA) / (nA * nA * (nA - 1)) + (varianceB * varianceB) / (nB * nB * (nB - 1));
  const df = standardErrorSquared * standardErrorSquared > 1e-12
    ? (standardErrorSquared * standardErrorSquared) / denominator
    : nA + nB - 2;
  return { t: fin(t), df: fin(df), pValue: clamp01(betai(df / 2, 0.5, df / (df + t * t))) };
}

export function formatNumber(value: number): string {
  if (!Number.isFinite(value)) return '0';
  const absolute = Math.abs(value);
  if (absolute >= 1e9) return `${(value / 1e9).toFixed(2)}B`;
  if (absolute >= 1e6) return `${(value / 1e6).toFixed(2)}M`;
  if (absolute >= 1e4) return `${(value / 1e3).toFixed(2)}k`;
  if (absolute >= 100) return value.toFixed(1);
  if (absolute >= 1) return value.toFixed(3);
  if (absolute === 0) return '0';
  return value.toPrecision(3);
}

export function formatP(value: number): string {
  return value < 1e-4 ? '<1e-4' : value.toFixed(4);
}
