/**
 * Benchmark + gate result types (L4).
 * Benchmarks are named suites of tasks; BenchmarkResult records a variant's
 * performance with statistics for the promotion gate.
 */
import { z } from 'zod';

export const BenchmarkTaskSchema = z.object({
  taskId: z.string().min(1),
  /** Task family (used for stratified reporting). */
  family: z.string().min(1).default('general'),
  /** Reference success criterion (verifier id). */
  verifierId: z.string().min(1),
  /** Task difficulty tier. */
  tier: z.enum(['easy', 'medium', 'hard']).default('medium'),
});
export type BenchmarkTask = z.infer<typeof BenchmarkTaskSchema>;

export const BenchmarkSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1).max(200),
  description: z.string().max(8000).optional(),
  tasks: z.array(BenchmarkTaskSchema).min(1),
  /** Whether this benchmark participates in promotion gates. */
  gateEnabled: z.boolean().default(true),
  /** Version of the task content. */
  version: z.number().int().positive().default(1),
});
export type Benchmark = z.infer<typeof BenchmarkSchema>;

/** One evaluated (variant, benchmark) pair. */
export const BenchmarkResultSchema = z.object({
  id: z.string().min(1),
  benchmarkId: z.string().min(1),
  variantId: z.string().min(1),
  policyVersionId: z.string().min(1),
  /** Per-task outcomes in task order. */
  outcomes: z.array(z.object({
    taskId: z.string().min(1),
    episodeId: z.string().min(1),
    success: z.boolean(),
    score: z.number().min(0).max(1),
    durationMs: z.number().int().nonnegative(),
  })).min(1),
  /** Aggregate statistics. */
  stats: z.object({
    passRate: z.number().min(0).max(1),
    meanScore: z.number().min(0).max(1),
    /** Wilson lower bound at the configured confidence (gate metric). */
    passRateLowerBound: z.number().min(0).max(1),
    confidenceLevel: z.number().min(0).max(1),
    n: z.number().int().positive(),
  }),
  /** Gate verdict computed against the configured pass rate. */
  gate: z.object({
    requiredPassRate: z.number().min(0).max(1),
    passed: z.boolean(),
    reason: z.string().max(2000).optional(),
  }),
  createdAt: z.number().int().nonnegative(),
});
export type BenchmarkResult = z.infer<typeof BenchmarkResultSchema>;

/**
 * Wilson score interval lower bound (Wilson 1927) — conservative pass-rate
 * estimate used by benchmark gates instead of the raw MLE.
 */
export function wilsonLowerBound(successes: number, n: number, confidenceLevel = 0.95): number {
  if (n <= 0) return 0;
  const zScore = confidenceLevel >= 0.99 ? 2.576 : confidenceLevel >= 0.975 ? 2.241 : 1.96;
  const p = successes / n;
  const denom = 1 + (zScore * zScore) / n;
  const center = p + (zScore * zScore) / (2 * n);
  const margin = zScore * Math.sqrt((p * (1 - p)) / n + (zScore * zScore) / (4 * n * n));
  return Math.max(0, (center - margin) / denom);
}

/** Summarize outcomes into BenchmarkResult stats + gate. */
export function summarizeBenchmark(input: {
  id: string;
  benchmarkId: string;
  variantId: string;
  policyVersionId: string;
  outcomes: BenchmarkResult['outcomes'];
  requiredPassRate: number;
  confidenceLevel: number;
  createdAt: number;
}): BenchmarkResult {
  const n = input.outcomes.length;
  const successes = input.outcomes.filter((o) => o.success).length;
  const passRate = n > 0 ? successes / n : 0;
  const meanScore = n > 0 ? input.outcomes.reduce((a, o) => a + o.score, 0) / n : 0;
  const lower = wilsonLowerBound(successes, n, input.confidenceLevel);
  const passed = passRate >= input.requiredPassRate;
  return BenchmarkResultSchema.parse({
    id: input.id,
    benchmarkId: input.benchmarkId,
    variantId: input.variantId,
    policyVersionId: input.policyVersionId,
    outcomes: input.outcomes,
    stats: {
      passRate,
      meanScore,
      passRateLowerBound: lower,
      confidenceLevel: input.confidenceLevel,
      n,
    },
    gate: {
      requiredPassRate: input.requiredPassRate,
      passed,
      ...(passed ? {} : { reason: `pass rate ${passRate.toFixed(3)} below required ${input.requiredPassRate}` }),
    },
    createdAt: input.createdAt,
  });
}
