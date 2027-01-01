/**
 * SelfImpulse — the FinOps summary engine.
 *
 * Aggregates two sources into one console view:
 *
 * - **Raw usage rows** injected per call — `{at, coworkerId, provider,
 *   model, costMicros, tokens}`, the ground-truth money the receipts
 *   billed (the composition root reads them from the usage ledger).
 * - **The outcome ledger** (`./outcomes`) — what the money BOUGHT.
 *
 * The engine reconciles the two: total spend from the rows, outcome-
 * attributed spend from in-window outcome records (contributions plus
 * waste), and the unattributed drift between them (a small |drift| means
 * the ledger and the receipts agree; a negative drift means the ledger
 * attributes more than the rows recorded — a data-quality signal worth
 * surfacing, not hiding).
 *
 * ## Definitions (fixed, documented)
 *
 * - **In-window outcome**: an outcome whose effective instant —
 *   `completedAt` when completed, else `registeredAt` — falls inside the
 *   inclusive `[from, to]` window.
 * - **Attributed spend**: Σ over in-window outcomes of
 *   (`totalMicros + wasteMicros`) — every micro the ledger attributes to
 *   an outcome, productive or wasted.
 * - **Waste ratio**: Σ in-window waste / attributed spend (0 when nothing
 *   is attributed).
 * - **Daily series**: UTC day buckets (`YYYY-MM-DD`) over the in-window
 *   rows, zero-filled across every day between the first and the last
 *   observed data day. A span wider than `MAX_DAILY_POINTS` days is
 *   refused with `INVALID_INPUT` — the console narrows the window rather
 *   than shipping a meaningless chart.
 * - **Trend**: ordinary least squares (OLS) slope of spend over the daily
 *   series, in micros per day — real least squares, implemented below
 *   (`olsSlope`), no library. Direction: up when the slope is positive,
 *   down when negative, flat when exactly zero.
 * - **Cost per completed outcome**: mean, median and p90 of the all-in
 *   cost (`totalMicros + wasteMicros`) of in-window COMPLETED outcomes,
 *   via the shared interpolated-percentile helper
 *   (`@main/usage/percentiles`).
 *
 * The engine is read-only over the ledger and stateless over the rows —
 * `summarize` can be called with any slice at any time.
 */

import { z } from 'zod'
import { SelfImpulseError } from '@shared/sovereign'
import { zIsoDate, zMoneyMicros } from '../sovereign-support/contracts'
import { median, p90 } from '../sovereign-support/percentiles'
import type { OutcomeLedger } from './outcomes'

// ---------------------------------------------------------------------------
// Inputs and view types
// ---------------------------------------------------------------------------

/** One raw usage row — the money a receipt billed, with its attribution keys. */
export interface FinOpsUsageRow {
  /** ISO instant of the billed inference. */
  at: string
  /** The coworker whose turn it was. */
  coworkerId: string
  provider: string
  model: string
  costMicros: number
  tokens: number
}

/** One provider+model row of the per-model breakdown. */
export interface FinOpsModelRow {
  provider: string
  model: string
  costMicros: number
  tokens: number
  /** Share of total spend (0..1; 0 when nothing was spent). */
  share: number
}

/** One coworker row of the per-coworker breakdown. */
export interface FinOpsCoworkerRow {
  coworkerId: string
  costMicros: number
  tokens: number
  /** Share of total spend (0..1; 0 when nothing was spent). */
  share: number
}

/** One UTC day bucket of the daily series. */
export interface FinOpsDailyPoint {
  /** UTC day, `YYYY-MM-DD`. */
  day: string
  costMicros: number
  tokens: number
}

/** Cost-per-completed-outcome statistics. */
export interface FinOpsOutcomeStats {
  /** Completed in-window outcomes — 0 means the other fields are 0. */
  count: number
  meanMicros: number
  medianMicros: number
  p90Micros: number
}

/** The spend trend over the daily series. */
export interface FinOpsTrend {
  /** OLS slope of daily spend, micros per day. */
  slopeMicrosPerDay: number
  direction: 'up' | 'down' | 'flat'
}

/** The complete FinOps summary view for the renderer console. */
export interface FinOpsSummaryView {
  /** The effective inclusive window actually summarized. */
  window: { from: string; to: string }
  /** Σ row cost. */
  totalSpendMicros: number
  /** Σ row tokens. */
  totalTokens: number
  /** Rows in window. */
  rowCount: number
  /** In-window outcomes (open + completed). */
  outcomeCount: number
  /** In-window completed outcomes. */
  completedOutcomeCount: number
  /** Σ (contributions + waste) of in-window outcomes. */
  attributedMicros: number
  /** totalSpend − attributed (negative = over-attribution). */
  unattributedMicros: number
  /** Σ in-window outcome waste. */
  wasteMicros: number
  /** waste / attributed (0 when nothing attributed). */
  wasteRatio: number
  byModel: FinOpsModelRow[]
  byCoworker: FinOpsCoworkerRow[]
  daily: FinOpsDailyPoint[]
  perCompletedOutcome: FinOpsOutcomeStats
  trend: FinOpsTrend
}

/** The summarize call's input. */
export interface FinOpsSummaryInput {
  /** Raw usage rows (ground truth spend). */
  rows: readonly FinOpsUsageRow[]
  /** Inclusive window start (ISO); defaults to the earliest row / now. */
  from?: string
  /** Inclusive window end (ISO); defaults to the latest row / now. */
  to?: string
}

/** Maximum number of daily buckets a summary will zero-fill. */
export const MAX_DAILY_POINTS = 400

const zFinOpsUsageRow = z.object({
  at: zIsoDate,
  coworkerId: z.string().min(1).max(64),
  provider: z.string().min(1).max(64),
  model: z.string().min(1).max(128),
  costMicros: zMoneyMicros,
  tokens: z.number().int().nonnegative()
})

// ---------------------------------------------------------------------------
// Pure math helpers
// ---------------------------------------------------------------------------

/** Milliseconds of one UTC day. */
const DAY_MS = 86_400_000

/**
 * The UTC day key (`YYYY-MM-DD`) of an ISO instant — the bucket key of
 * the daily series. Derived arithmetically from the epoch day so no
 * timezone machinery can shift it.
 */
export function utcDayKey(iso: string): string {
  const ms = Date.parse(iso)
  if (Number.isNaN(ms)) {
    throw new SelfImpulseError('INVALID_INPUT', `not an ISO instant: '${iso}'`)
  }
  return new Date(Math.floor(ms / DAY_MS) * DAY_MS).toISOString().slice(0, 10)
}

/**
 * The ordinary least squares slope of `y` over its index (x = 0..n−1):
 *
 * ```text
 * slope = Σ (x − x̄)(y − ȳ) / Σ (x − x̄)²
 * ```
 *
 * Real OLS, closed form, computed exactly as written. A sample of fewer
 * than two points has no defined slope and yields 0. The caller's array
 * is never mutated.
 */
export function olsSlope(y: readonly number[]): number {
  if (!Array.isArray(y)) {
    throw new SelfImpulseError('INVALID_INPUT', 'y must be an array of numbers')
  }
  const n = y.length
  if (n < 2) return 0
  for (let i = 0; i < n; i++) {
    if (typeof y[i] !== 'number' || !Number.isFinite(y[i])) {
      throw new SelfImpulseError('INVALID_INPUT', `sample at index ${i} is not finite`)
    }
  }
  let xMean = 0
  let yMean = 0
  for (let i = 0; i < n; i++) {
    xMean += i
    yMean += y[i]
  }
  xMean /= n
  yMean /= n
  let sxy = 0
  let sxx = 0
  for (let i = 0; i < n; i++) {
    const dx = i - xMean
    sxy += dx * (y[i] - yMean)
    sxx += dx * dx
  }
  if (sxx === 0) return 0
  return sxy / sxx
}

/** The trend of a daily spend series (slope + direction). */
export function trendOf(costs: readonly number[]): FinOpsTrend {
  const slope = olsSlope(costs)
  if (slope > 0) return { slopeMicrosPerDay: slope, direction: 'up' }
  if (slope < 0) return { slopeMicrosPerDay: slope, direction: 'down' }
  return { slopeMicrosPerDay: slope, direction: 'flat' }
}

/** The arithmetic mean of a non-empty sample; 0 for an empty one. */
function meanOf(values: readonly number[]): number {
  if (values.length === 0) return 0
  let sum = 0
  for (const v of values) sum += v
  return sum / values.length
}

// ---------------------------------------------------------------------------
// The engine
// ---------------------------------------------------------------------------

/** Construction options for {@link FinOpsSummaryEngine}. */
export interface FinOpsSummaryEngineOptions {
  /** The outcome ledger (what the money bought). */
  ledger: OutcomeLedger
}

/**
 * The FinOps summary engine: reconciles raw usage rows against the
 * outcome ledger and renders the complete `FinOpsSummaryView` for the
 * renderer console. Read-only over the ledger; stateless over the rows.
 */
export class FinOpsSummaryEngine {
  readonly #ledger: OutcomeLedger

  constructor(opts: FinOpsSummaryEngineOptions) {
    if (typeof opts !== 'object' || opts === null || !opts.ledger) {
      throw new SelfImpulseError('INVALID_INPUT', 'FinOpsSummaryEngine requires a ledger')
    }
    this.#ledger = opts.ledger
  }

  /**
   * Summarize a set of usage rows against the ledger over a window.
   *
   * The window defaults to the rows' own extent (or `[now, now]` with no
   * rows); given bounds must satisfy `from ≤ to` and rows outside them
   * are excluded before any aggregation. Every number in the view is
   * defined by the module header; nothing is sampled or estimated.
   */
  async summarize(input: FinOpsSummaryInput): Promise<FinOpsSummaryView> {
    if (typeof input !== 'object' || input === null || !Array.isArray(input.rows)) {
      throw new SelfImpulseError('INVALID_INPUT', 'summary input needs a rows array')
    }
    for (let i = 0; i < input.rows.length; i++) {
      const parsed = zFinOpsUsageRow.safeParse(input.rows[i])
      if (!parsed.success) {
        throw new SelfImpulseError(
          'INVALID_INPUT',
          `usage row at index ${i} failed validation`,
          { details: { issues: parsed.error.issues.map((issue) => issue.message) } }
        )
      }
    }
    if (input.from !== undefined && Number.isNaN(Date.parse(input.from))) {
      throw new SelfImpulseError('INVALID_INPUT', 'from must be an ISO instant')
    }
    if (input.to !== undefined && Number.isNaN(Date.parse(input.to))) {
      throw new SelfImpulseError('INVALID_INPUT', 'to must be an ISO instant')
    }

    const rows = input.rows as readonly FinOpsUsageRow[]
    const nowIso = new Date().toISOString()
    let from = input.from
    let to = input.to
    if (from === undefined) {
      from = rows.length === 0 ? nowIso : minIso(rows.map((r) => r.at))
    }
    if (to === undefined) {
      to = rows.length === 0 ? nowIso : maxIso(rows.map((r) => r.at))
    }
    if (Date.parse(from) > Date.parse(to)) {
      throw new SelfImpulseError('INVALID_INPUT', 'window from must not be after to')
    }

    const inWindow = rows.filter((row) => row.at >= from && row.at <= to)

    // --- totals over the rows -------------------------------------------
    let totalSpendMicros = 0
    let totalTokens = 0
    for (const row of inWindow) {
      totalSpendMicros += row.costMicros
      totalTokens += row.tokens
    }

    // --- outcome reconciliation ------------------------------------------
    // In-window outcome = effective instant (completedAt ?? registeredAt)
    // inside [from, to] — the ledger is listed whole and filtered here so
    // the definition is implemented exactly as documented.
    const outcomes = await this.#ledger.listOutcomes()
    let outcomeCount = 0
    let completedOutcomeCount = 0
    let attributedMicros = 0
    let wasteMicros = 0
    const completedCosts: number[] = []
    for (const outcome of outcomes) {
      const effectiveAt = outcome.completedAt ?? outcome.registeredAt
      if (effectiveAt < from || effectiveAt > to) continue
      outcomeCount++
      attributedMicros += outcome.totalMicros + outcome.wasteMicros
      wasteMicros += outcome.wasteMicros
      if (outcome.frozen) {
        completedOutcomeCount++
        completedCosts.push(outcome.totalMicros + outcome.wasteMicros)
      }
    }
    const wasteRatio = attributedMicros === 0 ? 0 : wasteMicros / attributedMicros

    // --- breakdowns -------------------------------------------------------
    const byModel = modelBreakdown(inWindow, totalSpendMicros)
    const byCoworker = coworkerBreakdown(inWindow, totalSpendMicros)

    // --- daily series + trend --------------------------------------------
    const daily = dailySeries(inWindow)
    const trend = trendOf(daily.map((point) => point.costMicros))

    // --- cost per completed outcome ---------------------------------------
    const perCompletedOutcome: FinOpsOutcomeStats = completedCosts.length === 0
      ? { count: 0, meanMicros: 0, medianMicros: 0, p90Micros: 0 }
      : {
          count: completedCosts.length,
          meanMicros: meanOf(completedCosts),
          medianMicros: median(completedCosts),
          p90Micros: p90(completedCosts)
        }

    return {
      window: { from, to },
      totalSpendMicros,
      totalTokens,
      rowCount: inWindow.length,
      outcomeCount,
      completedOutcomeCount,
      attributedMicros,
      unattributedMicros: totalSpendMicros - attributedMicros,
      wasteMicros,
      wasteRatio,
      byModel,
      byCoworker,
      daily,
      perCompletedOutcome,
      trend
    }
  }
}

/** The lexicographically smallest ISO instant of the sample. */
function minIso(values: readonly string[]): string {
  let min = values[0]
  for (const value of values) {
    if (value < min) min = value
  }
  return min
}

/** The lexicographically largest ISO instant of the sample. */
function maxIso(values: readonly string[]): string {
  let max = values[0]
  for (const value of values) {
    if (value > max) max = value
  }
  return max
}

/** Provider+model breakdown, cost-descending with a stable key tiebreak. */
function modelBreakdown(
  rows: readonly FinOpsUsageRow[],
  totalSpendMicros: number
): FinOpsModelRow[] {
  const buckets = new Map<string, FinOpsModelRow>()
  for (const row of rows) {
    const key = `${row.provider}::${row.model}`
    const existing = buckets.get(key)
    if (existing === undefined) {
      buckets.set(key, {
        provider: row.provider,
        model: row.model,
        costMicros: row.costMicros,
        tokens: row.tokens,
        share: 0
      })
    } else {
      existing.costMicros += row.costMicros
      existing.tokens += row.tokens
    }
  }
  const list = [...buckets.values()]
  for (const row of list) {
    row.share = totalSpendMicros === 0 ? 0 : row.costMicros / totalSpendMicros
  }
  list.sort((a, b) =>
    a.costMicros === b.costMicros
      ? `${a.provider}::${a.model}`.localeCompare(`${b.provider}::${b.model}`)
      : b.costMicros - a.costMicros
  )
  return list
}

/** Coworker breakdown, cost-descending with a stable id tiebreak. */
function coworkerBreakdown(
  rows: readonly FinOpsUsageRow[],
  totalSpendMicros: number
): FinOpsCoworkerRow[] {
  const buckets = new Map<string, FinOpsCoworkerRow>()
  for (const row of rows) {
    const existing = buckets.get(row.coworkerId)
    if (existing === undefined) {
      buckets.set(row.coworkerId, {
        coworkerId: row.coworkerId,
        costMicros: row.costMicros,
        tokens: row.tokens,
        share: 0
      })
    } else {
      existing.costMicros += row.costMicros
      existing.tokens += row.tokens
    }
  }
  const list = [...buckets.values()]
  for (const row of list) {
    row.share = totalSpendMicros === 0 ? 0 : row.costMicros / totalSpendMicros
  }
  list.sort((a, b) =>
    a.costMicros === b.costMicros
      ? a.coworkerId.localeCompare(b.coworkerId)
      : b.costMicros - a.costMicros
  )
  return list
}

/**
 * The zero-filled UTC daily series over the rows. Spans every day from
 * the first to the last observed data day; a span wider than
 * `MAX_DAILY_POINTS` days is refused (narrow the window). Returns `[]`
 * for an empty row set.
 */
function dailySeries(rows: readonly FinOpsUsageRow[]): FinOpsDailyPoint[] {
  if (rows.length === 0) return []
  const buckets = new Map<string, FinOpsDailyPoint>()
  for (const row of rows) {
    const key = utcDayKey(row.at)
    const existing = buckets.get(key)
    if (existing === undefined) {
      buckets.set(key, { day: key, costMicros: row.costMicros, tokens: row.tokens })
    } else {
      existing.costMicros += row.costMicros
      existing.tokens += row.tokens
    }
  }
  const days = [...buckets.keys()].sort()
  const first = days[0]
  const last = days[days.length - 1]
  if (first === undefined || last === undefined) return []
  const firstMs = Date.parse(`${first}T00:00:00.000Z`)
  const lastMs = Date.parse(`${last}T00:00:00.000Z`)
  const spanDays = Math.round((lastMs - firstMs) / DAY_MS) + 1
  if (spanDays > MAX_DAILY_POINTS) {
    throw new SelfImpulseError(
      'INVALID_INPUT',
      `daily series spans ${spanDays} days; narrow the window to at most ${MAX_DAILY_POINTS} days`
    )
  }
  const series: FinOpsDailyPoint[] = []
  for (let dayMs = firstMs; dayMs <= lastMs; dayMs += DAY_MS) {
    const key = new Date(dayMs).toISOString().slice(0, 10)
    const bucket = buckets.get(key)
    series.push(bucket ?? { day: key, costMicros: 0, tokens: 0 })
  }
  return series
}
