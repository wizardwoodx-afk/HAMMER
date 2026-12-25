/**
 * Direction-aware period comparison.
 *
 * A raw trend delta says a metric moved; it does not say whether that was good.
 * This module knows which direction is good for each metric, so a rise in
 * runs-failed is a regression and a rise in runs-completed is an improvement.
 * Everything is derived from stored counts on both periods.
 */

import type { MetricDelta, OperationalReport } from '@co-think/contracts'
import { TrendBuilder, type TrendReport } from './trends.js'
import type { SqliteDatabase } from '@co-think/storage'
import type { ReportPeriod } from './operations.js'

/** Whether a higher value is good (true), bad (false), or neutral (null). */
export type MetricDirection = 'higher-good' | 'lower-good' | 'neutral'

export const METRIC_DIRECTION: Readonly<Record<string, MetricDirection>> = {
  runsCompleted: 'higher-good',
  runsFailed: 'lower-good',
  actionsExecuted: 'higher-good',
  actionsDenied: 'lower-good',
  approvalsRequested: 'neutral',
  approvalsGranted: 'higher-good',
  artifactsCreated: 'higher-good',
  goalsAdvanced: 'higher-good',
  commitmentsKept: 'higher-good',
  commitmentsMissed: 'lower-good',
  attentionSurfaced: 'higher-good',
  attentionDismissed: 'neutral',
  knowledgeAdded: 'higher-good'
}

export interface ClassifiedDelta {
  readonly delta: MetricDelta
  readonly direction: MetricDirection
  /** "improved", "regressed" or "flat" - the good/bad reading of the move. */
  readonly reading: 'improved' | 'regressed' | 'flat'
}

export interface ReportComparison {
  readonly improved: readonly ClassifiedDelta[]
  readonly regressed: readonly ClassifiedDelta[]
  readonly flat: readonly ClassifiedDelta[]
  /** Net reading across all classified metrics. */
  readonly net: 'improved' | 'regressed' | 'flat'
  readonly improvedCount: number
  readonly regressedCount: number
}

function classify(delta: MetricDelta): ClassifiedDelta {
  const direction = METRIC_DIRECTION[delta.metric] ?? 'neutral'
  let reading: ClassifiedDelta['reading'] = 'flat'
  if (delta.direction !== 'flat' && direction !== 'neutral') {
    const movedGood = direction === 'higher-good' ? delta.direction === 'up' : delta.direction === 'down'
    reading = movedGood ? 'improved' : 'regressed'
  }
  return { delta, direction, reading }
}

/** Classify a trend's deltas into improved / regressed / flat buckets. */
export function classifyTrend(trend: TrendReport): ReportComparison {
  const classified = trend.deltas.map(classify)
  const improved = classified.filter((entry) => entry.reading === 'improved')
  const regressed = classified.filter((entry) => entry.reading === 'regressed')
  const flat = classified.filter((entry) => entry.reading === 'flat')
  const net: ReportComparison['net'] =
    improved.length > regressed.length ? 'improved' : regressed.length > improved.length ? 'regressed' : 'flat'
  return {
    improved,
    regressed,
    flat,
    net,
    improvedCount: improved.length,
    regressedCount: regressed.length
  }
}

/** Build a comparison directly from the database for a period. */
export function comparePeriod(db: SqliteDatabase, period: ReportPeriod): ReportComparison {
  return classifyTrend(new TrendBuilder(db).build(period))
}

/** Classify two reports without a database (e.g. in the renderer or a test). */
export function compareReports(current: OperationalReport, previous: OperationalReport): ReportComparison {
  const deltas: MetricDelta[] = (Object.keys(METRIC_DIRECTION) as (keyof OperationalReport)[])
    .filter((key) => typeof current[key] === 'number')
    .map((key) => {
      const now = Number(current[key])
      const before = Number(previous[key])
      const change = now - before
      const label = key.replace(/([A-Z])/g, ' $1').replace(/^./, (c) => c.toUpperCase())
      return {
        metric: String(key),
        label,
        current: now,
        previous: before,
        change,
        changePct: before === 0 ? null : Math.round((change / before) * 100),
        direction: change > 0 ? 'up' : change < 0 ? 'down' : 'flat'
      }
    })
  return classifyTrend({ current, previous, deltas })
}