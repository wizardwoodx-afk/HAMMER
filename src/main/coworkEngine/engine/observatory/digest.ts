/**
 * Bounded, mergeable quantile sketch ("t-digest-lite").
 *
 * A window keeps its samples in a weighted, sorted list of centroids. While
 * the list is under the cap, quantiles are exact. When it would exceed the
 * cap, adjacent centroid pairs nearest the median merge, keeping the
 * extremes untouched. Memory stays O(cap) and sketches merge across rollup
 * tiers while preserving p50/p95/p99 closely enough for dashboards and SLO
 * badness fractions.
 */

/** One weighted centroid: value `v` with weight `w`. */
export interface SketchCentroid {
  readonly v: number;
  readonly w: number;
}

/** Serializable form of a sketch. */
export interface SketchSnapshot {
  readonly centroids: readonly SketchCentroid[];
  readonly count: number;
  readonly sum: number;
  readonly min: number;
  readonly max: number;
  readonly compressed: number;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/** Validate a deserialized snapshot before trusting it. */
export function isSketchSnapshot(value: unknown): value is SketchSnapshot {
  if (value === null || typeof value !== "object") return false;
  const candidate = value as Partial<SketchSnapshot>;
  if (
    !isFiniteNumber(candidate.count) ||
    !isFiniteNumber(candidate.sum) ||
    !isFiniteNumber(candidate.min) ||
    !isFiniteNumber(candidate.max) ||
    !isFiniteNumber(candidate.compressed) ||
    !Array.isArray(candidate.centroids)
  ) {
    return false;
  }
  for (const entry of candidate.centroids) {
    if (entry === null || typeof entry !== "object") return false;
    const centroid = entry as Partial<SketchCentroid>;
    if (!isFiniteNumber(centroid.v) || !isFiniteNumber(centroid.w) || (centroid.w ?? 0) <= 0) {
      return false;
    }
  }
  return true;
}

/** A bounded, mergeable, weighted quantile sketch over finite numbers. */
export class QuantileSketch {
  private centroids: SketchCentroid[] = [];
  private totalCount = 0;
  private totalSum = 0;
  private minValue = Number.POSITIVE_INFINITY;
  private maxValue = Number.NEGATIVE_INFINITY;
  private compressCount = 0;
  private readonly cap: number;

  /** The cap is floored at 16. */
  constructor(cap = 512) {
    this.cap = Math.max(16, Math.floor(cap));
  }

  /** Insert one sample with an optional integer weight (at least 1). */
  add(value: number, weight = 1): void {
    if (!isFiniteNumber(value)) return;
    const w = Math.max(1, Math.round(weight));
    this.insertSorted({ v: value, w });
    this.totalCount += w;
    this.totalSum += value * w;
    if (value < this.minValue) this.minValue = value;
    if (value > this.maxValue) this.maxValue = value;
    if (this.centroids.length > this.cap) this.compress();
  }

  /** Merge another sketch into this one, re-compressing if needed. */
  merge(other: QuantileSketch): void {
    for (const centroid of other.centroids) {
      this.insertSorted(centroid);
      this.totalSum += centroid.v * centroid.w;
      this.totalCount += centroid.w;
    }
    if (other.totalCount > 0) {
      if (other.minValue < this.minValue) this.minValue = other.minValue;
      if (other.maxValue > this.maxValue) this.maxValue = other.maxValue;
    }
    if (this.centroids.length > this.cap) this.compress();
  }

  /** Drop every sample. */
  reset(): void {
    this.centroids = [];
    this.totalCount = 0;
    this.totalSum = 0;
    this.minValue = Number.POSITIVE_INFINITY;
    this.maxValue = Number.NEGATIVE_INFINITY;
    this.compressCount = 0;
  }

  /** Total weight of all samples. */
  get size(): number {
    return this.totalCount;
  }

  /** Sum of all values weighted by their counts. */
  get sum(): number {
    return this.totalSum;
  }

  /** Minimum value, or 0 for an empty sketch. */
  get min(): number {
    return this.totalCount === 0 ? 0 : this.minValue;
  }

  /** Maximum value, or 0 for an empty sketch. */
  get max(): number {
    return this.totalCount === 0 ? 0 : this.maxValue;
  }

  /** Number of compression operations performed. */
  get compressed(): number {
    return this.compressCount;
  }

  /** True when no compression has happened yet. */
  get isExact(): boolean {
    return this.centroids.length === this.totalCount;
  }

  /**
   * Quantile in [0, 1]. Exact for weight-1 samples; over compressed
   * centroids the target rank is spread evenly across the centroid's span.
   */
  quantile(q: number): number | null {
    if (this.totalCount === 0) return null;
    const clamped = Math.min(1, Math.max(0, q));
    if (clamped <= 0) return this.minValue;
    if (clamped >= 1) return this.maxValue;

    const target = Math.max(1, Math.ceil(clamped * this.totalCount));
    let cumulative = 0;
    for (let i = 0; i < this.centroids.length; i++) {
      const centroid = this.centroids[i];
      if (centroid === undefined) continue;
      const next = cumulative + centroid.w;
      if (next >= target) {
        if (centroid.w === 1) return centroid.v;
        const lower = i > 0 ? this.centroids[i - 1]?.v ?? centroid.v : centroid.v;
        const upper = i + 1 < this.centroids.length ? this.centroids[i + 1]?.v ?? centroid.v : centroid.v;
        const local = (target - cumulative) / centroid.w;
        return lower + (upper - lower) * local;
      }
      cumulative = next;
    }
    return this.maxValue;
  }

  /** Fraction of weight strictly above `threshold`. */
  fractionAbove(threshold: number): number {
    if (this.totalCount === 0) return 0;
    let above = 0;
    for (const centroid of this.centroids) {
      if (centroid.v > threshold) above += centroid.w;
    }
    return above / this.totalCount;
  }

  /** Fraction of weight at or above `threshold`. */
  fractionAtOrAbove(threshold: number): number {
    if (this.totalCount === 0) return 0;
    let atOrAbove = 0;
    for (const centroid of this.centroids) {
      if (centroid.v >= threshold) atOrAbove += centroid.w;
    }
    return atOrAbove / this.totalCount;
  }

  /** Arithmetic mean, or null when empty. */
  mean(): number | null {
    return this.totalCount === 0 ? null : this.totalSum / this.totalCount;
  }

  /** Value with the given fraction of samples above it. */
  valueAboveFraction(fraction: number): number | null {
    return this.quantile(1 - Math.min(1, Math.max(0, fraction)));
  }

  /** Serializable snapshot. */
  toJSON(): SketchSnapshot {
    return {
      centroids: this.centroids,
      count: this.totalCount,
      sum: roundTo6(this.totalSum),
      min: this.totalCount === 0 ? 0 : roundTo6(this.minValue),
      max: this.totalCount === 0 ? 0 : roundTo6(this.maxValue),
      compressed: this.compressCount,
    };
  }

  /** Rebuild a sketch from a validated or rejected snapshot. */
  static fromJSON(value: unknown, cap = 512): QuantileSketch {
    const sketch = new QuantileSketch(cap);
    if (!isSketchSnapshot(value)) return sketch;
    for (const centroid of value.centroids) {
      sketch.insertSorted({ v: centroid.v, w: Math.max(1, Math.round(centroid.w)) });
    }
    sketch.totalCount = value.count;
    sketch.totalSum = value.sum;
    sketch.minValue = value.count > 0 ? value.min : Number.POSITIVE_INFINITY;
    sketch.maxValue = value.count > 0 ? value.max : Number.NEGATIVE_INFINITY;
    sketch.compressCount = value.compressed;
    return sketch;
  }

  /** Binary insert into the sorted centroid list, stable for equal values. */
  private insertSorted(centroid: SketchCentroid): void {
    let lo = 0;
    let hi = this.centroids.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      const current = this.centroids[mid];
      if (current !== undefined && current.v < centroid.v) lo = mid + 1;
      else hi = mid;
    }
    this.centroids.splice(lo, 0, centroid);
  }

  /** Merge the adjacent pair nearest the median until back under half the cap. */
  private compress(): void {
    const target = Math.floor(this.cap / 2);
    while (this.centroids.length > target) {
      const n = this.centroids.length;
      const mid = Math.floor(n / 2);
      const leftIndex = mid - 1;
      const rightIndex = mid;
      if (leftIndex < 0 || rightIndex >= n) break;
      const left = this.centroids[leftIndex];
      const right = this.centroids[rightIndex];
      if (left === undefined || right === undefined) break;
      const weight = left.w + right.w;
      const merged: SketchCentroid = {
        v: (left.v * left.w + right.v * right.w) / weight,
        w: weight,
      };
      this.centroids.splice(leftIndex, 2, merged);
      this.compressCount += 1;
    }
  }
}

/** Round to six decimals for stable serialization. */
function roundTo6(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}

/** Interpolated percentile over a plain array of finite numbers. */
export function percentileOfSamples(samples: readonly number[], q: number): number | null {
  const finite = samples.filter(isFiniteNumber);
  if (finite.length === 0) return null;
  const sorted = [...finite].sort((a, b) => a - b);
  const clamped = Math.min(1, Math.max(0, q));
  if (clamped === 0) return sorted[0] ?? null;
  if (clamped === 1) return sorted[sorted.length - 1] ?? null;
  const position = clamped * (sorted.length - 1);
  const lower = Math.floor(position);
  const upper = Math.ceil(position);
  if (lower === upper) return sorted[lower] ?? null;
  const lo = sorted[lower] ?? 0;
  const hi = sorted[upper] ?? 0;
  return lo * (1 - (position - lower)) + hi * (position - lower);
}

/** Arithmetic mean over finite samples; null when none. */
export function meanOfSamples(samples: readonly number[]): number | null {
  let sum = 0;
  let count = 0;
  for (const sample of samples) {
    if (isFiniteNumber(sample)) {
      sum += sample;
      count += 1;
    }
  }
  return count === 0 ? null : sum / count;
}
