/**
 * Runtime-metric verifier (family: runtime-metric): scores a candidate on
 * measured runtime properties — token cost, latency, error rate, retry count,
 * tool-call count — against explicit bounds. Unlike behavioral verifiers this
 * family can never be gamed by writing good prose: the numbers come from the
 * execution harness, not from the model.
 */
import { z } from 'zod';
import { BaseVerifier, verifierId } from './base.js';

/** One metric bound: warn (score<1) and hard-fail thresholds. */
export const MetricBoundSchema = z.object({
  /** Path into `structured` (dotted) where the metric lives. */
  path: z.string().min(1),
  /** Metric must be ≤ max (upper bound, e.g. cost, latency). */
  max: z.number().positive().optional(),
  /** Metric must be ≥ min (lower bound, e.g. coverage, tasks completed). */
  min: z.number().nonnegative().optional(),
  /** Score reaches 0 beyond this multiplier of max (default 2). */
  hardFailAtMultiple: z.number().positive().default(2),
});
export type MetricBound = z.infer<typeof MetricBoundSchema>;

/** Author-facing bound: hardFailAtMultiple defaults to 2 when omitted. */
export type MetricBoundInput = Omit<MetricBound, 'hardFailAtMultiple'> & { hardFailAtMultiple?: number };

export interface RuntimeMetricVerifierOptions {
  id?: string;
  bounds: readonly MetricBoundInput[];
  threshold?: number;
  weight?: number;
  /** Path of the metrics object inside `structured` (default 'metrics'). */
  metricsPath?: string;
}

/** Read a dotted path; undefined when any hop is missing. */
function readPath(obj: Record<string, unknown> | undefined, path: string): unknown {
  let cur: unknown = obj;
  for (const seg of path.split('.')) {
    if (cur === null || typeof cur !== 'object') return undefined;
    cur = (cur as Record<string, unknown>)[seg];
  }
  return cur;
}

/** Pure bound evaluation — unit tested directly. */
export function evaluateMetricBound(value: number | undefined, boundInput: MetricBoundInput): { ratio: number; violated: boolean; detail: string } {
  const bound: MetricBound = { ...boundInput, hardFailAtMultiple: boundInput.hardFailAtMultiple ?? 2 };
  if (value === undefined || typeof value !== 'number' || Number.isNaN(value)) {
    return { ratio: 0, violated: true, detail: `metric '${bound.path}' missing or non-numeric` };
  }
  if (bound.max !== undefined) {
    if (value > bound.max * bound.hardFailAtMultiple) {
      return { ratio: 0, violated: true, detail: `${bound.path}=${value} exceeds hard ceiling ${bound.max * bound.hardFailAtMultiple}` };
    }
    if (value > bound.max) {
      // Graceful degradation inside (max, max*multiple]: linear from 1 at
      // max to 0 at the hard ceiling.
      const ratio = 1 - (value - bound.max) / (bound.max * (bound.hardFailAtMultiple - 1));
      return { ratio: Math.max(0, ratio), violated: true, detail: `${bound.path}=${value} over soft bound ${bound.max}` };
    }
    return { ratio: 1, violated: false, detail: `${bound.path}=${value} within bound ≤${bound.max}` };
  }
  if (bound.min !== undefined) {
    if (value < bound.min) return { ratio: 0, violated: true, detail: `${bound.path}=${value} below minimum ${bound.min}` };
    return { ratio: 1, violated: false, detail: `${bound.path}=${value} meets minimum ≥${bound.min}` };
  }
  return { ratio: 1, violated: false, detail: `no bound direction for '${bound.path}'` };
}

export class RuntimeMetricVerifier extends BaseVerifier {
  private readonly bounds: readonly MetricBoundInput[];
  private readonly metricsPath: string;

  constructor(opts: RuntimeMetricVerifierOptions) {
    super({
      id: verifierId('runtime-metric', opts.id ?? 'bounds'),
      family: 'runtime-metric',
      target: 'episode',
      threshold: opts.threshold ?? 1,
      weight: opts.weight,
    });
    this.bounds = opts.bounds;
    this.metricsPath = opts.metricsPath ?? 'metrics';
  }

  protected override async score(input: { content: string; structured?: Record<string, unknown> }) {
    const metrics = readPath(input.structured, this.metricsPath);
    if (metrics === undefined || metrics === null || typeof metrics !== 'object') {
      return { score: 0, message: 'no runtime metrics present (fail-closed)', evidence: { metricsPath: this.metricsPath } };
    }
    const rec = metrics as Record<string, unknown>;
    const evaluations = this.bounds.map((b) => ({ bound: b, ...evaluateMetricBound(readPath(rec, b.path) as number | undefined, b) }));
    const score = evaluations.length === 0 ? 0 : evaluations.reduce((acc, e) => acc + e.ratio, 0) / evaluations.length;
    const violations = evaluations.filter((e) => e.violated);
    return {
      score,
      message: violations.length === 0 ? `${evaluations.length} runtime metrics within bounds` : `${violations.length} metric bound violations: ${violations.map((v) => v.detail).join('; ')}`,
      evidence: { evaluations: evaluations.map((e) => ({ path: e.bound.path, ratio: e.ratio, violated: e.violated, detail: e.detail })) },
    };
  }
}
