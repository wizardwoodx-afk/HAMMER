/**
 * Real SQLite-computed operational telemetry for the durable runtime.
 * Every count, age, and lag is derived directly from persisted tables —
 * zero placeholder or fabricated metrics.
 */
import type { DurableControlStore } from './store'
import type { DurableTelemetrySnapshot, KillSwitchRecord, KillSwitchScope } from './types'

interface RawKillSwitchRow {
  switch_id: string
  scope: KillSwitchScope
  target_id: string
  reason: string
  active: number
  activated_by: string
  activated_at: number
  cleared_at: number | null
}

function mapKillSwitch(row: RawKillSwitchRow): KillSwitchRecord {
  return {
    switchId: row.switch_id,
    scope: row.scope,
    targetId: row.target_id,
    reason: row.reason,
    active: row.active === 1,
    activatedBy: row.activated_by,
    activatedAt: row.activated_at,
    clearedAt: row.cleared_at
  }
}

function countQuery(store: DurableControlStore, sql: string, ...params: unknown[]): number {
  const row = store.db.prepare(sql).get(...params) as { count: number } | undefined
  return row?.count ?? 0
}

export function getDurableTelemetrySnapshot(
  store: DurableControlStore,
  nowMs?: number
): DurableTelemetrySnapshot {
  const now = nowMs ?? store.now()

  const parkedWaitingHuman = countQuery(
    store,
    `SELECT COUNT(*) AS count FROM workflow_runs WHERE state = 'WAITING_HUMAN'`
  )
  const parkedWaitingTimer = countQuery(
    store,
    `SELECT COUNT(*) AS count FROM workflow_runs WHERE state = 'WAITING_TIMER'`
  )
  const needsHumanCount = countQuery(
    store,
    `SELECT COUNT(*) AS count FROM workflow_runs WHERE state = 'NEEDS_HUMAN'`
  )

  const oldestApprovalRow = store.db
    .prepare(`SELECT MIN(created_at) AS oldest FROM approvals WHERE status = 'pending'`)
    .get() as { oldest: number | null } | undefined
  const oldestApprovalAgeMs =
    oldestApprovalRow?.oldest !== null && oldestApprovalRow?.oldest !== undefined
      ? Math.max(0, now - oldestApprovalRow.oldest)
      : 0

  const overdueTimerRow = store.db
    .prepare(
      `SELECT MIN(wake_at) AS earliest_due FROM durable_timers WHERE status = 'pending' AND wake_at <= ?`
    )
    .get(now) as { earliest_due: number | null } | undefined
  const maxOverduePendingLagMs =
    overdueTimerRow?.earliest_due !== null && overdueTimerRow?.earliest_due !== undefined
      ? Math.max(0, now - overdueTimerRow.earliest_due)
      : 0

  const totalLagMs = store.getMetric('timer_total_lag_ms')
  const fireCount = store.getMetric('timer_fire_count')
  const avgFiredLagMs = fireCount > 0 ? Math.round(totalLagMs / fireCount) : 0
  const maxObservedLagMs = store.getMetric('timer_max_lag_ms')

  const timerFiringLagMs = Math.max(avgFiredLagMs, maxOverduePendingLagMs)
  const timerFiringLagMaxMs = Math.max(maxObservedLagMs, maxOverduePendingLagMs)

  const unknownLlmInvocations = countQuery(
    store,
    `SELECT COUNT(*) AS count FROM llm_invocations WHERE status = 'UNKNOWN'`
  )
  const unknownToolMutations = countQuery(
    store,
    `SELECT COUNT(*) AS count FROM tool_mutations WHERE status = 'UNKNOWN'`
  )

  const activeKillSwitches = (
    store.db
      .prepare(`SELECT * FROM kill_switches WHERE active = 1 ORDER BY activated_at ASC`)
      .all() as RawKillSwitchRow[]
  ).map(mapKillSwitch)

  return {
    capturedAt: now,
    parkedWaitingHuman,
    parkedWaitingTimer,
    oldestApprovalAgeMs,
    timerFiringLagMs,
    timerFiringLagMaxMs,
    staleFenceRejects: store.getMetric('stale_fence_rejects'),
    unknownInvocations: unknownLlmInvocations + unknownToolMutations,
    unknownLlmInvocations,
    unknownToolMutations,
    budgetHits: store.getMetric('budget_hits'),
    driftAborts: store.getMetric('drift_aborts'),
    needsHumanCount,
    activeKillSwitches
  }
}
