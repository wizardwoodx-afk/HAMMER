import { z } from 'zod'
import { defineTool, toolResultError } from '../../../agent/tools/types'

const MAX_NUMBERS = 1_000_000

export type StatsOp = 'summary' | 'mean' | 'median' | 'stdev' | 'variance' | 'percentile'

export interface StatsSummary {
  readonly op: 'summary'
  readonly count: number
  readonly min: number
  readonly max: number
  readonly mean: number
  readonly median: number
  readonly stdev: number | null
  readonly p90: number
}

export type StatsResult =
  | StatsSummary
  | { readonly op: Exclude<StatsOp, 'summary'>; readonly count: number; readonly value: number; readonly percentile?: number }

export function meanOf(numbers: readonly number[]): number {
  let sum = 0
  for (const n of numbers) sum += n
  return sum / numbers.length
}

export function medianOf(sorted: readonly number[]): number {
  const mid = Math.floor(sorted.length / 2)
  if (sorted.length % 2 === 1) return sorted[mid] ?? 0
  const left = sorted[mid - 1] ?? 0
  const right = sorted[mid] ?? 0
  return (left + right) / 2
}

// Sample variance uses n-1: the estimator, not the population form.
export function sampleVariance(numbers: readonly number[], mean: number): number {
  let acc = 0
  for (const n of numbers) acc += (n - mean) * (n - mean)
  return acc / (numbers.length - 1)
}

export function percentileOf(sorted: readonly number[], p: number): number {
  if (sorted.length === 1) return sorted[0] ?? 0
  const rank = (p / 100) * (sorted.length - 1)
  const lower = Math.floor(rank)
  const upper = Math.ceil(rank)
  const frac = rank - lower
  const a = sorted[lower] ?? 0
  const b = sorted[upper] ?? a
  return a + (b - a) * frac
}

function clean(n: number): number {
  return Math.round(n * 1e10) / 1e10
}

// A single value has no sample spread, so stdev is reported as null rather than zero.
export function summarize(numbers: readonly number[]): StatsSummary {
  const sorted = [...numbers].sort((a, b) => a - b)
  const n = numbers.length
  const mean = meanOf(numbers)
  return {
    op: 'summary',
    count: n,
    min: sorted[0] ?? 0,
    max: sorted[n - 1] ?? 0,
    mean: clean(mean),
    median: clean(medianOf(sorted)),
    stdev: n >= 2 ? clean(Math.sqrt(sampleVariance(numbers, mean))) : null,
    p90: clean(percentileOf(sorted, 90))
  }
}

export function computeStats(
  numbers: readonly number[],
  op: StatsOp = 'summary',
  percentile?: number
): StatsResult {
  if (numbers.length === 0) throw new Error('numbers must be a non-empty array')
  if (numbers.length > MAX_NUMBERS) throw new Error(`numbers is capped at ${MAX_NUMBERS} values`)
  for (const n of numbers) {
    if (!Number.isFinite(n)) throw new Error('every element of numbers must be a finite number')
  }

  const sorted = [...numbers].sort((a, b) => a - b)
  const n = numbers.length
  const mean = meanOf(numbers)

  if (op === 'summary') return summarize(numbers)

  if (op === 'mean' || op === 'median') {
    const value = op === 'mean' ? mean : medianOf(sorted)
    return { op, count: n, value: clean(value) }
  }

  if (op === 'stdev' || op === 'variance') {
    if (n < 2) throw new Error(`sample ${op} needs at least 2 numbers`)
    const variance = sampleVariance(numbers, mean)
    return { op, count: n, value: clean(op === 'variance' ? variance : Math.sqrt(variance)) }
  }

  if (percentile === undefined || !Number.isFinite(percentile) || percentile < 0 || percentile > 100) {
    throw new Error('percentile op requires a percentile between 0 and 100')
  }
  return { op: 'percentile', count: n, percentile, value: clean(percentileOf(sorted, percentile)) }
}

const OPS = ['summary', 'mean', 'median', 'stdev', 'variance', 'percentile'] as const

export const statsTool = defineTool({
  name: 'utility_stats',
  title: 'Statistics',
  description:
    'Descriptive statistics over a list of numbers: summary (count/min/max/mean/median/stdev/p90), mean, median, ' +
    'sample variance and standard deviation (n-1), and interpolated percentiles.',
  schema: z.object({
    numbers: z.array(z.number().finite()).min(1).max(MAX_NUMBERS).describe('Numbers to describe.'),
    op: z.enum(OPS).optional().describe('Statistic to compute. Defaults to summary.'),
    percentile: z.number().min(0).max(100).optional().describe('Percentile between 0 and 100, required for the percentile op.')
  }),
  sideEffect: 'none',
  risk: 'low',
  approval: 'never',
  execute: async (args) => {
    try {
      return { content: JSON.stringify(computeStats(args.numbers, args.op ?? 'summary', args.percentile)) }
    } catch (error) {
      return toolResultError(error)
    }
  }
})
