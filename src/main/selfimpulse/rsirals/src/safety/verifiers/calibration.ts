/**
 * Verifier calibration module. Verifier scores drift from human judgment
 * (over/under-stringent judges, miscalibrated thresholds). Calibration fits a
 * monotone isotonic regression (PAVA — pool adjacent violators algorithm)
 * mapping raw verifier scores to calibrated probabilities against a
 * human-labeled dataset, and reports Brier score + reliability bins.
 */
import { z } from 'zod';
import { ValidationError } from '../../core/errors/index.js';

export const CalibrationSampleSchema = z.object({
  verifierId: z.string().min(1),
  /** Raw verifier score in [0,1]. */
  raw: z.number().min(0).max(1),
  /** Human ground-truth label in [0,1] (1 = correct/valid). */
  human: z.number().min(0).max(1),
});
export type CalibrationSample = z.infer<typeof CalibrationSampleSchema>;

/** A fitted isotonic mapping: piecewise-constant steps over score ranges. */
export interface CalibrationStep {
  /** Upper bound (inclusive) of raw score bucket. */
  x: number;
  /** Calibrated value for raw scores ≤ x (and > previous x). */
  y: number;
}

/** PAVA (Pool Adjacent Violators): isotonic regression with L2 loss. */
export function isotonicFit(samples: ReadonlyArray<{ raw: number; human: number }>, gridSize = 20): CalibrationStep[] {
  if (samples.length === 0) throw new ValidationError('calibration requires samples', { count: 0 });
  // Bucket samples into equal-width bins on raw score, average human label.
  const buckets = new Map<number, { sum: number; count: number }>();
  for (const s of samples) {
    const b = Math.min(gridSize - 1, Math.floor(s.raw * gridSize));
    const cur = buckets.get(b) ?? { sum: 0, count: 0 };
    cur.sum += s.human;
    cur.count += 1;
    buckets.set(b, cur);
  }
  const sorted = [...buckets.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([b, v]) => ({ x: b, value: v.sum / v.count, count: v.count }));

  // Pool adjacent violators: enforce non-decreasing sequence by averaging runs.
  type Block = { x: number; value: number; count: number };
  const stack: Block[] = [];
  for (const point of sorted) {
    let block: Block = { ...point };
    while (stack.length > 0 && stack[stack.length - 1]!.value > block.value) {
      const prev = stack.pop()!;
      block = {
        x: block.x,
        value: (prev.value * prev.count + block.value * block.count) / (prev.count + block.count),
        count: prev.count + block.count,
      };
    }
    stack.push(block);
  }
  // Output as steps keyed by bin upper edge mapped back into [0,1].
  return stack.map((b) => ({ x: Math.min(1, (b.x + 1) / gridSize), y: b.value }));
}

/** Evaluate a fitted calibration at a raw score (step function lookup). */
export function isotonicApply(steps: ReadonlyArray<CalibrationStep>, raw: number): number {
  const clamped = Math.min(1, Math.max(0, raw));
  for (const step of steps) {
    if (clamped <= step.x) return step.y;
  }
  return steps.length > 0 ? steps[steps.length - 1]!.y : clamped;
}

/** Reliability bins for reporting. */
export interface ReliabilityBin {
  bin: string;
  count: number;
  meanRaw: number;
  meanHuman: number;
}

/** Brier score: mean squared error between calibrated score and human label. */
export function brierScore(pairs: ReadonlyArray<{ predicted: number; actual: number }>): number {
  if (pairs.length === 0) return 1; // worst-case for empty data (fail-closed)
  return pairs.reduce((acc, p) => acc + (p.predicted - p.actual) ** 2, 0) / pairs.length;
}

export interface CalibrationReport {
  verifierId: string;
  samples: number;
  /** Raw-vs-human Brier score (before calibration). */
  rawBrier: number;
  /** Calibrated-vs-human Brier score (after isotonic fit). */
  calibratedBrier: number;
  steps: CalibrationStep[];
  bins: ReliabilityBin[];
}

/** Split samples into 5 reliability bins by raw score. */
function reliabilityBins(samples: ReadonlyArray<CalibrationSample>): ReliabilityBin[] {
  const edges = [0, 0.2, 0.4, 0.6, 0.8, 1.001];
  const bins: ReliabilityBin[] = [];
  for (let i = 0; i < edges.length - 1; i++) {
    const inBin = samples.filter((s) => s.raw >= edges[i]! && s.raw < edges[i + 1]!);
    bins.push({
      bin: `[${edges[i]}, ${edges[i + 1] === 1.001 ? 1 : edges[i + 1]})`,
      count: inBin.length,
      meanRaw: inBin.length ? inBin.reduce((a, s) => a + s.raw, 0) / inBin.length : 0,
      meanHuman: inBin.length ? inBin.reduce((a, s) => a + s.human, 0) / inBin.length : 0,
    });
  }
  return bins;
}

/**
 * Calibrate one verifier against human labels. The fitted steps are applied
 * at runtime by the CalibrationRegistry so panel scores reflect human-grounded
 * probabilities instead of raw judge optimism.
 */
export function calibrateVerifier(samples: ReadonlyArray<CalibrationSample>): CalibrationReport {
  if (samples.length === 0) throw new ValidationError('calibration requires samples', { count: 0 });
  const ids = new Set(samples.map((s) => s.verifierId));
  if (ids.size > 1) throw new ValidationError('calibration samples must be for a single verifier', { ids: [...ids] });
  const steps = isotonicFit(samples);
  const rawPairs = samples.map((s) => ({ predicted: s.raw, actual: s.human }));
  const calPairs = samples.map((s) => ({ predicted: isotonicApply(steps, s.raw), actual: s.human }));
  return {
    verifierId: samples[0]!.verifierId,
    samples: samples.length,
    rawBrier: brierScore(rawPairs),
    calibratedBrier: brierScore(calPairs),
    steps,
    bins: reliabilityBins(samples),
  };
}

/** Registry of fitted calibrations applied by the verifier panel runner. */
export class CalibrationRegistry {
  private readonly fits = new Map<string, CalibrationStep[]>();

  /** Fit and store a calibration for a verifier. */
  fit(samples: ReadonlyArray<CalibrationSample>): CalibrationReport {
    const report = calibrateVerifier(samples);
    this.fits.set(report.verifierId, report.steps);
    return report;
  }

  /** Calibrate a raw score through the fitted mapping (identity when absent). */
  calibrate(verifierId: string, raw: number): number {
    const steps = this.fits.get(verifierId);
    return steps ? isotonicApply(steps, raw) : Math.min(1, Math.max(0, raw));
  }

  /** Whether a verifier has a fitted calibration. */
  isCalibrated(verifierId: string): boolean {
    return this.fits.has(verifierId);
  }
}
