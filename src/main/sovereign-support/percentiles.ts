/**
 * SelfImpulse — order statistics over numeric samples.
 *
 * Real median / p90 / p99 over plain arrays of numbers: no dependencies, no
 * sampling shortcuts, one shared quantile definition used everywhere in the
 * usage analytics layer (the spend-anomaly detector takes the median of
 * per-run costs, dashboards take p90/p99 of run costs and token counts).
 *
 * The estimator is linear interpolation between closest ranks — the "R-7"
 * rule, the default of NumPy's `percentile`, pandas `quantile`, Excel's
 * `PERCENTILE.INC` and R's type-7 quantile:
 *
 * ```
 * h = (n − 1) · q            with n = number of samples, q ∈ [0, 1]
 * result = a[⌊h⌋] + (h − ⌊h⌋) · (a[⌈h⌉] − a[⌊h⌋])
 * ```
 *
 * Properties that follow directly:
 *
 * - `q = 0` returns the minimum, `q = 1` the maximum (interpolation
 *   boundaries clamp to the ends, never extrapolate).
 * - A single sample returns that sample for every `q`.
 * - The median of an even-length sample interpolates the two middle values
 *   (e.g. median of `[1, 2, 3, 4]` is `2.5`), of an odd-length sample it is
 *   the exact middle element (e.g. median of `[1, 2, 3]` is `2`).
 * - Input order is irrelevant — the sample is sorted on a copy; the caller's
 *   array is never mutated.
 *
 * Validation is strict because these numbers feed spend alerts: the input
 * must be a non-empty array of finite numbers and `q` a finite number in
 * `[0, 1]`; anything else throws `SelfImpulseError('INVALID_INPUT')`.
 */
import { SelfImpulseError } from './contracts'

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

/**
 * Human-readable rendering of an invalid sample for error messages — `NaN`,
 * `Infinity` and friends have no honest CSV/JSON form, so they are described
 * rather than interpolated into the message.
 */
function describeSample(value: unknown): string {
  if (typeof value === 'number') return String(value)
  if (value === null) return 'null'
  if (value === undefined) return 'undefined'
  return `type ${typeof value}`
}

/**
 * Assert that `values` is a non-empty array of finite numbers. Empty samples
 * are rejected rather than answered with `NaN` or `0` — a spend alert based
 * on a silent zero would be worse than an explicit failure.
 */
function assertSamples(values: readonly number[]): void {
  if (!Array.isArray(values)) {
    throw new SelfImpulseError('INVALID_INPUT', 'values must be an array of numbers')
  }
  if (values.length === 0) {
    throw new SelfImpulseError('INVALID_INPUT', 'at least one sample is required')
  }
  for (let i = 0; i < values.length; i++) {
    const sample = values[i]
    if (typeof sample !== 'number' || !Number.isFinite(sample)) {
      throw new SelfImpulseError(
        'INVALID_INPUT',
        `sample at index ${i} is not a finite number (${describeSample(sample)})`
      )
    }
  }
}

/** Assert that `q` is a finite probability in the closed interval [0, 1]. */
function assertQuantile(q: number): void {
  if (typeof q !== 'number' || !Number.isFinite(q)) {
    throw new SelfImpulseError(
      'INVALID_INPUT',
      `quantile must be a finite number between 0 and 1 (got ${describeSample(q)})`
    )
  }
  if (q < 0 || q > 1) {
    throw new SelfImpulseError(
      'INVALID_INPUT',
      `quantile must be between 0 and 1 inclusive (got ${q})`
    )
  }
}

// ---------------------------------------------------------------------------
// Sorting
// ---------------------------------------------------------------------------

/**
 * A sorted copy of `values` in ascending order. The caller's array is left
 * untouched; the copy is private to the callee. Ascending numeric sort uses
 * a comparator (not the default lexicographic sort, which would order
 * `10` before `9`).
 */
export function sortedNumeric(values: readonly number[]): number[] {
  assertSamples(values)
  const copy = [...values]
  copy.sort((a, b) => a - b)
  return copy
}

// ---------------------------------------------------------------------------
// Quantiles
// ---------------------------------------------------------------------------

/**
 * The interpolated quantile of an ALREADY SORTED ascending sample — the core
 * R-7 formula. `sorted` is assumed valid (non-empty, finite, ascending);
 * callers go through `quantile`, which validates and sorts.
 *
 * Interpolation boundaries:
 * - `q = 0` → `h = 0` → exact first element (minimum).
 * - `q = 1` → `h = n − 1` → exact last element (maximum).
 * - `h` integral → exact element, no interpolation weight applied.
 */
function quantileSorted(sorted: readonly number[], q: number): number {
  const n = sorted.length
  if (n === 1) return sorted[0]
  const h = (n - 1) * q
  const low = Math.floor(h)
  const high = Math.ceil(h)
  if (low === high) return sorted[low]
  return sorted[low] + (h - low) * (sorted[high] - sorted[low])
}

/**
 * The `q`-quantile of `values` (0 = minimum, 0.5 = median, 1 = maximum)
 * using linear interpolation between closest ranks (R-7). The input is
 * validated and sorted on a copy — order and mutation-safety are guaranteed.
 *
 * Examples (hand-checked):
 * - `quantile([10, 1, 7], 0.5)` → `7` (odd length, exact middle)
 * - `quantile([4, 1, 3, 2], 0.5)` → `2.5` (even length, interpolated)
 * - `quantile([1..10], 0.9)` → `9.1` (`h = 9 · 0.9 = 8.1` → 9 + 0.1·(10−9))
 * - `quantile([5], 0.99)` → `5` (single sample)
 */
export function quantile(values: readonly number[], q: number): number {
  assertQuantile(q)
  const sorted = sortedNumeric(values)
  return quantileSorted(sorted, q)
}

/**
 * The median (50th percentile). Odd-length samples yield the exact middle
 * element; even-length samples yield the midpoint of the two middle
 * elements. Used by the spend-anomaly detector as the robust center of
 * per-run costs.
 */
export function median(values: readonly number[]): number {
  return quantile(values, 0.5)
}

/**
 * The 90th percentile — the value below which 90% of samples fall. Nine of
 * ten samples are ≤ this value; the tail above it is what a latency or cost
 * dashboard highlights.
 */
export function p90(values: readonly number[]): number {
  return quantile(values, 0.9)
}

/**
 * The 99th percentile — the value below which 99% of samples fall. The
 * classic "worst normal case" marker for dashboards.
 */
export function p99(values: readonly number[]): number {
  return quantile(values, 0.99)
}
