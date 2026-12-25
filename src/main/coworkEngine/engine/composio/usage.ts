/**
 * Usage aggregation and telemetry emission.
 *
 * Both surfaces are pure transformations over data supplied by the caller: a
 * trailing-window summary over execution ledger rows, and a point-in-time
 * health report over counts. The meter is fire-and-forget through an injected
 * sink and never throws into the execution path.
 */

import {
  ok,
  type ExecutionRecord,
  type HealthCounts,
  type HealthSnapshot,
  type Result,
  type TelemetryRecord,
  type UsageSummary,
} from './types'

const MIN_DAYS = 1
const MAX_DAYS = 90
const DAY_MS = 86_400_000
const TOP_ACTIONS_COUNT = 5

/** Clamp a requested summary window to the supported range. */
export function clampDays(days: number): number {
  return Math.min(Math.max(Math.trunc(days), MIN_DAYS), MAX_DAYS)
}

/** Aggregate execution rows from the trailing `days` window. */
export function summarize(
  rows: ReadonlyArray<ExecutionRecord>,
  days: number,
  now: number,
): Result<UsageSummary> {
  const since = now - clampDays(days) * DAY_MS
  const window = rows.filter((row) => row.createdAt >= since)

  let succeeded = 0
  let failed = 0
  let firewallInterceptions = 0
  const byMode: Record<string, number> = {}
  const toolkits = new Map<string, { count: number; succeeded: number; failed: number; durationTotal: number }>()
  const actionCounts = new Map<string, number>()

  for (const row of window) {
    if (row.status === 'succeeded') succeeded += 1
    if (row.status === 'failed') failed += 1
    if (row.firewallVerdict !== 'clean' || row.status === 'firewalled') firewallInterceptions += 1
    byMode[row.mode] = (byMode[row.mode] ?? 0) + 1

    const stat = toolkits.get(row.toolkitSlug) ?? { count: 0, succeeded: 0, failed: 0, durationTotal: 0 }
    stat.count += 1
    if (row.status === 'succeeded') stat.succeeded += 1
    if (row.status === 'failed') stat.failed += 1
    stat.durationTotal += row.durationMs
    toolkits.set(row.toolkitSlug, stat)

    actionCounts.set(row.actionSlug, (actionCounts.get(row.actionSlug) ?? 0) + 1)
  }

  const terminal = succeeded + failed
  const byToolkit = [...toolkits.entries()]
    .map(([toolkitSlug, stat]) => ({
      toolkitSlug,
      count: stat.count,
      successRate: stat.succeeded + stat.failed > 0 ? stat.succeeded / (stat.succeeded + stat.failed) : 1,
      avgDurationMs: stat.count > 0 ? Math.round(stat.durationTotal / stat.count) : 0,
    }))
    .sort((a, b) => b.count - a.count || a.toolkitSlug.localeCompare(b.toolkitSlug))

  const topActions = [...actionCounts.entries()]
    .map(([actionSlug, count]) => ({ actionSlug, count }))
    .sort((a, b) => b.count - a.count || a.actionSlug.localeCompare(b.actionSlug))
    .slice(0, TOP_ACTIONS_COUNT)

  return ok({
    totalExecutions: window.length,
    successRate: terminal > 0 ? succeeded / terminal : 1,
    byToolkit,
    byMode,
    topActions,
    firewallInterceptions,
  })
}

/** Assemble a point-in-time health report from caller-supplied counts. */
export function healthSnapshot(counts: HealthCounts, liveMode: boolean): HealthSnapshot {
  return {
    catalogToolkits: counts.catalogToolkits,
    catalogActions: counts.catalogActions,
    connections: {
      active: counts.activeConnections,
      pending: counts.pendingConnections,
      revoked: counts.revokedConnections,
      total: counts.totalConnections,
    },
    executions: {
      total: counts.totalExecutions,
      last24h: counts.executionsLast24h,
    },
    pendingTriggerEvents: counts.pendingTriggerEvents,
    liveMode,
  }
}

/** Sink for emitted telemetry observations. */
export type MeterSink = (record: TelemetryRecord) => void

/** Emit a token-usage observation, or a liveness heartbeat when no tokens were used. */
export function createMeter(sink: MeterSink) {
  return {
    record(executionId: string, tokens?: number): void {
      const tokensOut = tokens ?? 0
      sink({
        source: 'integration.broker',
        executionId,
        kind: tokensOut > 0 ? 'token_usage' : 'heartbeat',
        tokensOut,
      })
    },
  } as const
}

export const usage = { clampDays, summarize, healthSnapshot, createMeter } as const
