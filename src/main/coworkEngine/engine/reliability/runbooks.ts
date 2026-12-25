/**
 * Runbooks — automated remediation playbooks for the reliability subsystem.
 *
 * Detection without remediation is only noise. A scheduler tick calls
 * evaluate() (or an individual check) to clean up the failure states the
 * reliability machinery intentionally leaves behind: stale idempotency locks,
 * open circuits past their cooldown, unresolved critical observations, due
 * dead-letter entries and trigger events stuck in processing. Every check is
 * idempotent and safe to re-run.
 */

import { circuitBreaker } from './circuit-breaker'
import { currentTime, reliabilityRepositories } from './types'
import { domainError, err, ok } from './types'
import type { Result } from './types'

/** An in-flight lease this old is a crash leftover. */
export const RUNBOOK_STALE_LOCK_MS = 5 * 60_000
/** A breaker open this long gets a half-open probe. */
export const RUNBOOK_STALE_CIRCUIT_MS = 10 * 60_000
/** Critical observations unresolved this long are escalated. */
export const RUNBOOK_STALE_WATCHDOG_MS = 60 * 60_000
/** Trigger events stuck processing this long are failed for re-drain. */
export const RUNBOOK_STUCK_TRIGGER_MS = 10 * 60_000

const MAX_ACTIONS_PER_CHECK = 20

export interface RunbookCheckResult {
  /** Rows actually mutated by this run. */
  readonly count: number
  /** Candidate rows examined (matched the staleness predicate). */
  readonly examined: number
  /** Human-readable descriptions of what was done. */
  readonly actions: readonly string[]
}

interface RunbookGlobals {
  dlqScans?: Map<string, number>
}

const runbookGlobals = globalThis as unknown as { __coworkRunbooks?: RunbookGlobals }

function dlqScans(): Map<string, number> {
  const state = runbookGlobals.__coworkRunbooks ?? (runbookGlobals.__coworkRunbooks = {})
  state.dlqScans ??= new Map()
  return state.dlqScans
}

function internalFailure(check: string, thrown: unknown): Result<RunbookCheckResult> {
  const message = thrown instanceof Error ? thrown.message : String(thrown)
  return err(domainError('INTERNAL', `Runbook '${check}' failed: ${message}`, { retryable: true }))
}

/**
 * Delete in-flight idempotency records whose lease is far past any legitimate
 * execution so the next attempt starts clean under the same key.
 */
export async function purgeStaleLocks(): Promise<Result<RunbookCheckResult>> {
  try {
    const cutoff = currentTime() - RUNBOOK_STALE_LOCK_MS
    const stale = await reliabilityRepositories().idempotency.listStaleInFlight(cutoff, 500)
    if (stale.length === 0) return ok({ count: 0, examined: 0, actions: [] })

    const purged = await reliabilityRepositories().idempotency.deleteByIds(stale.map((row) => row.id))
    const actions: string[] = [
      `purged ${purged} stale in_flight idempotency lock(s) (lease age > ${Math.round(RUNBOOK_STALE_LOCK_MS / 60_000)} min)`,
    ]
    for (const row of stale.slice(0, MAX_ACTIONS_PER_CHECK - 1)) {
      actions.push(`lock '${row.key}' (scope ${row.scope}, ${row.attempts} attempt(s)) released`)
    }
    return ok({ count: purged, examined: stale.length, actions })
  } catch (thrown) {
    return internalFailure('purgeStaleLocks', thrown)
  }
}

/**
 * Transition breakers open for longer than the stale threshold to half_open so
 * the next guard call probes the dependency. Goes through circuitBreaker so the
 * write-through state stays coherent with live traffic.
 */
export async function resetStaleCircuits(): Promise<Result<RunbookCheckResult>> {
  try {
    const cutoff = currentTime() - RUNBOOK_STALE_CIRCUIT_MS
    const stale = await reliabilityRepositories().circuitStates.listOpenedBefore(cutoff, 200)
    if (stale.length === 0) return ok({ count: 0, examined: 0, actions: [] })

    let count = 0
    const actions: string[] = []
    for (const row of stale) {
      const transitioned = await circuitBreaker.halfOpen(row.dependency)
      if (transitioned.ok) {
        count += 1
        if (actions.length < MAX_ACTIONS_PER_CHECK) {
          const openMinutes = row.openedAt !== null ? Math.round((currentTime() - row.openedAt) / 60_000) : 0
          actions.push(`circuit '${row.dependency}' open for ${openMinutes} min -> half_open (probe next call)`)
        }
      } else if (actions.length < MAX_ACTIONS_PER_CHECK) {
        actions.push(`circuit '${row.dependency}' could not transition: ${transitioned.error.message}`)
      }
    }
    return ok({ count, examined: stale.length, actions })
  } catch (thrown) {
    return internalFailure('resetStaleCircuits', thrown)
  }
}

/**
 * Escalate critical observations nobody resolved in time and mark them
 * resolved; terminal actions never match again, so the check is idempotent.
 */
export async function escalateStaleWatchdogs(): Promise<Result<RunbookCheckResult>> {
  try {
    const cutoff = currentTime() - RUNBOOK_STALE_WATCHDOG_MS
    const stale = await reliabilityRepositories().watchdogRecords.listStaleCritical(cutoff, 200)
    if (stale.length === 0) return ok({ count: 0, examined: 0, actions: [] })

    const escalated = await reliabilityRepositories().watchdogRecords.escalate(
      stale.map((row) => row.id),
      currentTime(),
    )
    const actions: string[] = [
      `escalated ${escalated} critical watchdog observation(s) unresolved for > ${Math.round(RUNBOOK_STALE_WATCHDOG_MS / 60_000)} min`,
    ]
    for (const row of stale.slice(0, MAX_ACTIONS_PER_CHECK - 1)) {
      actions.push(`${row.kind} on ${row.target} '${row.targetId}' escalated for human review`)
    }
    return ok({ count: escalated, examined: stale.length, actions })
  } catch (thrown) {
    return internalFailure('escalateStaleWatchdogs', thrown)
  }
}

/**
 * Count due dead-letter entries with replay budget remaining. This is a scan,
 * not a replay: the replay runs in deadLetter.processDue with a real executor.
 * The in-memory counter proves the runbook pass is alive.
 */
export async function scanDueDeadLetters(): Promise<Result<RunbookCheckResult>> {
  try {
    const due = await reliabilityRepositories().deadLetters.findDue(currentTime(), 200)
    const replayable = due.filter((row) => row.attempts < row.maxAttempts)
    if (replayable.length === 0) return ok({ count: 0, examined: due.length, actions: [] })

    const actions: string[] = [
      `${replayable.length} dead-letter entr${replayable.length === 1 ? 'y' : 'ies'} due for replay (of ${due.length} due rows scanned)`,
    ]
    let count = 0
    for (const row of replayable) {
      const scans = (dlqScans().get(row.id) ?? 0) + 1
      dlqScans().set(row.id, scans)
      count += 1
      if (actions.length < MAX_ACTIONS_PER_CHECK) {
        actions.push(
          `dlq ${row.source} '${row.subjectRef}' due (attempt ${row.attempts}/${row.maxAttempts}, scan #${scans})`,
        )
      }
    }
    return ok({ count, examined: due.length, actions })
  } catch (thrown) {
    return internalFailure('scanDueDeadLetters', thrown)
  }
}

/**
 * Mark trigger events stuck in processing as failed and make them due
 * immediately so the drain loop re-picks them. The attempt count is preserved
 * so the drain keeps its own retry budget.
 */
export async function failStuckTriggerEvents(): Promise<Result<RunbookCheckResult>> {
  try {
    const cutoff = currentTime() - RUNBOOK_STUCK_TRIGGER_MS
    const stuck = await reliabilityRepositories().triggerEvents.listStuck(cutoff, 500)
    if (stuck.length === 0) return ok({ count: 0, examined: 0, actions: [] })

    const failed = await reliabilityRepositories().triggerEvents.failStuck(
      stuck.map((row) => row.id),
      currentTime(),
    )
    const actions: string[] = [
      `re-drained ${failed} trigger event(s) stuck in 'processing' for > ${Math.round(RUNBOOK_STUCK_TRIGGER_MS / 60_000)} min`,
    ]
    for (const row of stuck.slice(0, MAX_ACTIONS_PER_CHECK - 1)) {
      actions.push(`trigger event '${row.id}' (trigger ${row.triggerId}) failed for re-drain after ${row.attemptCount} attempt(s)`)
    }
    return ok({ count: failed, examined: stuck.length, actions })
  } catch (thrown) {
    return internalFailure('failStuckTriggerEvents', thrown)
  }
}

export interface RunbookEvaluation {
  readonly evaluated: number
  readonly remediated: number
  readonly actions: readonly string[]
}

/** Run every check in order; all checks run even when one fails. */
export async function evaluate(): Promise<Result<RunbookEvaluation>> {
  const results: Array<{ name: string; result: Result<RunbookCheckResult> }> = [
    { name: 'purgeStaleLocks', result: await purgeStaleLocks() },
    { name: 'resetStaleCircuits', result: await resetStaleCircuits() },
    { name: 'escalateStaleWatchdogs', result: await escalateStaleWatchdogs() },
    { name: 'scanDueDeadLetters', result: await scanDueDeadLetters() },
    { name: 'failStuckTriggerEvents', result: await failStuckTriggerEvents() },
  ]

  let evaluated = 0
  let remediated = 0
  const actions: string[] = []
  const failedChecks: string[] = []

  for (const entry of results) {
    if (!entry.result.ok) {
      failedChecks.push(entry.name)
      actions.push(`runbook '${entry.name}' FAILED: ${entry.result.error.message}`)
      continue
    }
    evaluated += entry.result.value.examined
    remediated += entry.result.value.count
    actions.push(...entry.result.value.actions)
  }

  if (failedChecks.length > 0) {
    return err(
      domainError('INTERNAL', `Runbook evaluation completed with failures: ${failedChecks.join(', ')}.`, {
        details: { failedChecks: failedChecks.join(','), evaluated, remediated },
        retryable: true,
      }),
    )
  }
  return ok({ evaluated, remediated, actions })
}

/** Scheduler-facing runbook facade. */
export const runbooks = { evaluate } as const

export interface RunbookCatalogEntry {
  readonly id: string
  readonly name: string
  readonly trigger: string
  readonly action: string
  readonly safetyNote: string
}

/** Metadata for every automated playbook, for ops surfaces. */
export const RUNBOOK_CATALOG: ReadonlyArray<RunbookCatalogEntry> = [
  {
    id: 'purge-stale-locks',
    name: 'Purge stale idempotency locks',
    trigger: `IdempotencyRecord in_flight with lockedAt older than ${Math.round(RUNBOOK_STALE_LOCK_MS / 60_000)} minutes`,
    action: 'Delete the stale lock rows so the next attempt starts clean under the same key',
    safetyNote:
      'Deletion only touches leases far past the takeover window, so a live long-running execution cannot be raced.',
  },
  {
    id: 'reset-stale-circuits',
    name: 'Re-probe stale open circuits',
    trigger: `CircuitState open with openedAt older than ${Math.round(RUNBOOK_STALE_CIRCUIT_MS / 60_000)} minutes`,
    action: 'Transition to half_open through circuitBreaker.halfOpen() so the next call probes the dependency',
    safetyNote:
      'Transitions go through the breaker object, never raw row writes, to stay coherent with live traffic.',
  },
  {
    id: 'escalate-stale-watchdogs',
    name: 'Escalate stale critical observations',
    trigger: `WatchdogRecord severity critical, unresolved, action not already terminal, observedAt older than ${Math.round(RUNBOOK_STALE_WATCHDOG_MS / 60_000)} minutes`,
    action: "Set actionTaken 'escalated' and resolve the row for human review",
    safetyNote: 'Only touches rows nobody has acted on; terminal actions never match again.',
  },
  {
    id: 'scan-due-dead-letters',
    name: 'Scan due dead-letter entries',
    trigger: 'DeadLetterEntry pending with nextRetryAt due and replay budget remaining',
    action: 'Increment the per-entry scan counter and emit ops log lines (replay runs in deadLetter.processDue)',
    safetyNote: 'Read-only against the store; scan counters are in-memory telemetry and reset on restart.',
  },
  {
    id: 'fail-stuck-trigger-events',
    name: 'Re-drain stuck trigger events',
    trigger: `ComposioTriggerEvent processing with processAfter older than ${Math.round(RUNBOOK_STUCK_TRIGGER_MS / 60_000)} minutes`,
    action: "Mark failed with a watchdog error text and set processAfter to now so the drain loop re-picks them",
    safetyNote: 'The conditional update only affects rows still processing and preserves their attempt count.',
  },
] as const
