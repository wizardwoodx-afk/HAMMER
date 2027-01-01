/**
 * The bounded company pass the app's heartbeat tick runs.
 *
 * One tick does at most three things per active organization, and never more
 * than `maxPerTick` dispatches in total:
 *
 *   1. reconcile: a heartbeat left `dispatched` by a previous process is
 *      closed from the task's real state (done -> completed, error/vanished ->
 *      failed). Nothing is re-run.
 *   2. select: `dueHeartbeats()` - the same selector the service uses, so a
 *      scheduled wake is never pulled early and a paused agent is skipped.
 *   3. dispatch: hand the selected wakes to the runtime port, capped, with an
 *      admission check in front. A refusal (kill switch, exhausted budget, the
 *      runtime itself) is recorded on the heartbeat with an attempt count and
 *      a deferred retry - never silently dropped and never retried in a loop.
 *
 * The heartbeat state machine is the idempotency source: only a `queued`
 * heartbeat is ever selected, and a settled dispatch becomes `dispatched`. The
 * pass adds a per-service in-flight guard so two overlapping ticks cannot both
 * select the same wake before either settles it.
 *
 * Every failure stays inside the pass: a broken company document, a runtime
 * that throws, or an unreadable kill switch becomes a log line and a report
 * entry, never an exception the proactive tick has to survive.
 */
import type { Budget, Heartbeat, AgentMember, Organization } from './schemas'
import type { CompanyService, HeartbeatDispatchReport } from './service'

export const COMPANY_MAX_HEARTBEATS_PER_TICK = 2
export const COMPANY_MAX_HEARTBEAT_ATTEMPTS = 5

export type CompanyTaskState = 'draft' | 'running' | 'waiting' | 'paused' | 'done' | 'error' | 'missing'

export interface CompanyHeartbeatPassOptions {
  service: CompanyService
  /** ISO clock, injectable for deterministic tests. */
  now?: () => string
  /** Total dispatches across all organizations in one pass. */
  maxPerTick?: number
  /** A refused wake is parked after this many attempts. */
  maxAttempts?: number
  /** The emergency kill switch. A throw is read as engaged (fail closed). */
  isKilled?: () => boolean
  /** The real state of a dispatched task, for restart reconciliation. */
  taskStatus?: (taskId: string) => CompanyTaskState | undefined
  log?: (message: string, error?: unknown) => void
}

export interface CompanyHeartbeatPassReport {
  skipped: 'kill-switch' | 'in-flight' | null
  organizations: number
  selected: number
  dispatched: HeartbeatDispatchReport['dispatched']
  refused: HeartbeatDispatchReport['refused']
  pending: HeartbeatDispatchReport['pending']
  reconciled: Array<{
    organizationId: string
    heartbeatId: string
    runId: string | null
    resolvedAs: 'completed' | 'failed'
  }>
  errors: string[]
}

function emptyReport(skipped: CompanyHeartbeatPassReport['skipped']): CompanyHeartbeatPassReport {
  return {
    skipped,
    organizations: 0,
    selected: 0,
    dispatched: [],
    refused: [],
    pending: [],
    reconciled: [],
    errors: []
  }
}

function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause)
}

/** The first covering budget with no headroom, if any. */
export function exhaustedBudget(budgets: readonly Budget[], agentId: string): Budget | null {
  for (const budget of budgets) {
    const covers =
      budget.scope === 'company' || (budget.scope === 'agent' && budget.scopeId === agentId)
    if (covers && budget.spentCents >= budget.limitCents) return budget
  }
  return null
}

function budgetRefusal(budgets: readonly Budget[], agent: AgentMember): string | null {
  const budget = exhaustedBudget(budgets, agent.id)
  if (!budget) return null
  return `The ${budget.scope} budget is exhausted (${budget.spentCents} of ${budget.limitCents} cents spent).`
}

function resolutionFor(
  state: CompanyTaskState | undefined
): { status: 'completed' | 'failed'; result: string } | null {
  if (state === 'done') return { status: 'completed', result: 'The dispatched task finished.' }
  if (state === 'error') return { status: 'failed', result: 'The dispatched task ended in error.' }
  if (state === 'missing') return { status: 'failed', result: 'The dispatched task no longer exists.' }
  return null
}

const passesInFlight = new WeakSet<CompanyService>()

export async function runCompanyHeartbeatPass(
  options: CompanyHeartbeatPassOptions
): Promise<CompanyHeartbeatPassReport> {
  const { service } = options
  const now = options.now ?? (() => new Date().toISOString())
  const maxPerTick = Math.max(1, Math.floor(options.maxPerTick ?? COMPANY_MAX_HEARTBEATS_PER_TICK))
  const maxAttempts = Math.max(1, Math.floor(options.maxAttempts ?? COMPANY_MAX_HEARTBEAT_ATTEMPTS))
  const log = options.log ?? (() => undefined)

  if (passesInFlight.has(service)) return emptyReport('in-flight')

  let killed: boolean
  try {
    killed = options.isKilled?.() === true
  } catch (error) {
    killed = true
    log('the kill switch could not be read; treating it as engaged', error)
  }
  if (killed) return emptyReport('kill-switch')

  passesInFlight.add(service)
  const report = emptyReport(null)
  try {
    let organizations: Organization[]
    try {
      organizations = (await service.listOrganizations()).filter(
        (organization) => organization.status === 'active'
      )
    } catch (error) {
      report.errors.push(errorMessage(error))
      log('could not list organizations', error)
      return report
    }
    report.organizations = organizations.length
    let remaining = maxPerTick

    for (const organization of organizations) {
      try {
        await reconcileDispatched(service, organization.id, options.taskStatus, report, log)

        if (remaining <= 0) continue
        const due = await service.dueHeartbeats(organization.id, now(), {
          maxPerTick: remaining,
          maxAttempts
        })
        if (due.length === 0) continue

        const budgets = await service.listBudgets(organization.id)
        const outcome = await service.dispatchDue(organization.id, now(), {
          maxPerTick: remaining,
          maxAttempts,
          admit: (heartbeat: Heartbeat, agent: AgentMember) => {
            const reason = budgetRefusal(budgets, agent)
            return reason ? { accepted: false, reason } : { accepted: true }
          }
        })
        remaining -= outcome.selected.length
        report.selected += outcome.selected.length
        report.dispatched.push(...outcome.dispatched)
        report.refused.push(...outcome.refused)
        report.pending.push(...outcome.pending)
      } catch (error) {
        report.errors.push(`${organization.id}: ${errorMessage(error)}`)
        log(`heartbeat pass failed for organization "${organization.id}"`, error)
      }
    }
  } finally {
    passesInFlight.delete(service)
  }
  return report
}

async function reconcileDispatched(
  service: CompanyService,
  organizationId: string,
  taskStatus: CompanyHeartbeatPassOptions['taskStatus'],
  report: CompanyHeartbeatPassReport,
  log: (message: string, error?: unknown) => void
): Promise<void> {
  const heartbeats = await service.listHeartbeats(organizationId)
  for (const heartbeat of heartbeats) {
    if (heartbeat.status !== 'dispatched') continue
    const state = heartbeat.runId ? taskStatus?.(heartbeat.runId) : 'missing'
    const resolution = resolutionFor(state)
    if (!resolution) continue
    try {
      const result = await service.resolveHeartbeat(organizationId, heartbeat.id, resolution)
      if (!result.ok) {
        log(`could not reconcile heartbeat "${heartbeat.id}": ${result.message}`)
        continue
      }
      report.reconciled.push({
        organizationId,
        heartbeatId: heartbeat.id,
        runId: heartbeat.runId,
        resolvedAs: resolution.status
      })
    } catch (error) {
      log(`could not reconcile heartbeat "${heartbeat.id}"`, error)
    }
  }
}
