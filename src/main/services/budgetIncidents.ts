/**
 * Budget Incidents — the durable record layer over the Spend Budgets ledger
 * in wakeQueue.ts.
 *
 * The wake queue knows WHEN spend crosses a line (warning at 80%, paused at
 * 100% of the current UTC month) but keeps no record of the crossing itself.
 * This service is that record:
 *
 *   - `evaluate(scope)` reads the ledger's current-month assessment and, at
 *     or past the warn threshold (80% by default, configurable), opens a
 *     `warning` incident; at 100% it opens a `hard-stop` incident instead
 *     and fires the registered pause hook.
 *   - `evaluateProjection(scope, additionalUsd)` does the same against a
 *     what-if projection. The incident is marked `source: 'projected'` and
 *     carries `projectedUsd`, so a caller can tell a hypothetical crossing
 *     from recorded spend (the pause hook still fires — whether to pause on
 *     a projection is the caller's decision, and the source is on the record).
 *   - `evaluateEngine(engineId, scopeKind, scopeId)` seeds the scope with
 *     the engine's declared per-task cap (only when the scope has none, so
 *     an operator raise is never overwritten) and turns the same ledger
 *     assessment into a typed spend gate: allow, warn at 80%, or pause at
 *     100% with a stable `spend/hard-stop` code. `evaluateEngineTask` applies
 *     it to a task's own scope (`project:<taskId>`); no second ledger exists.
 *   - Dedupe: while an incident is open for the same scope + window
 *     (YYYY-MM) + threshold, further evaluations return it unchanged —
 *     never stacked, never silently rewritten. A hard-stop supersedes an
 *     open warning for the same scope + window in the same atomic write,
 *     recorded as resolved by `budget-service` with `supersededBy`.
 *   - `resolveIncident(id, { raiseLimitUsd?, approver })` closes an open
 *     incident and records who resolved it and any raise. A raise is applied
 *     through the ledger port BEFORE the incident closes (and must exceed
 *     current spend, or it would still hard-stop); if the incident write
 *     then fails, the raise stands and the still-open incident can simply
 *     be resolved again. Resuming paused work is deliberately NOT done
 *     here — the `onResolve` hook (or the returned record) is how the caller
 *     resumes, mirroring the rule that only a budget-owned pause is ever
 *     released this way.
 *
 * Persistence follows the wake-queue ledger law exactly: lazy root
 * resolution, load-once on first budget use, every mutation rewritten
 * synchronously through the crash-safe atomic writer, in-memory state
 * swapped in only after the write lands, and a corrupt file refused with a
 * typed error and left byte-for-byte unchanged — never silently reset.
 *
 *   <root>/budget-incidents.json
 *   { incidents: BudgetIncident[] }
 *
 * With the default root the file sits beside the spend ledger under
 * `<data root>/wake-queue/`.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { engineDisplayName, resolveEngine, type EngineId } from '@shared/engines'
import { getPaths } from '../paths'
import { atomicWriteFileSync } from '../atomic'
import { newId } from '../util'
import {
  monthKey,
  type BudgetScopeKind,
  type SpendAssessment,
  type SpendProjection
} from './wakeQueue'

/* ── Exported shapes ───────────────────────────────────────────────────────── */

/** The ledger surface this service reads and raises through. The real
 *  WakeQueue satisfies it structurally; tests can pass the real thing. */
export interface BudgetLedgerPort {
  assessment(scopeKind: BudgetScopeKind, scopeId: string): SpendAssessment
  projectedAssessment(scopeKind: BudgetScopeKind, scopeId: string, additionalUsd: number): SpendProjection
  setBudget(scopeKind: BudgetScopeKind, scopeId: string, limitUsd: number): void
  /** Installs a budget only when the scope has none (engine-cap seeding). */
  ensureBudget?: (scopeKind: BudgetScopeKind, scopeId: string, limitUsd: number) => SpendAssessment
  listBudgets?: () => SpendAssessment[]
}

export type BudgetIncidentThreshold = 'warning' | 'hard-stop'
export type BudgetIncidentSource = 'recorded' | 'projected'
export type BudgetIncidentStatus = 'open' | 'resolved'

export interface BudgetIncidentResolution {
  approver: string
  resolvedAt: string
  /** The limit in force when the incident was created. */
  previousLimitUsd: number
  /** The new limit applied through the ledger, when the resolve raised it. */
  raisedLimitUsd?: number
  note?: string
  /** Set when a warning was auto-resolved because a hard-stop superseded it. */
  supersededBy?: BudgetIncidentThreshold
}

export interface BudgetIncident {
  id: string
  scopeKind: BudgetScopeKind
  scopeId: string
  threshold: BudgetIncidentThreshold
  /** UTC month window the assessment was taken in (`YYYY-MM`). */
  window: string
  limitUsd: number
  observedUsd: number
  /** Projected spend (recorded + hypothetical) for projection incidents. */
  projectedUsd?: number
  pct: number
  source: BudgetIncidentSource
  status: BudgetIncidentStatus
  createdAt: string
  resolvedAt: string | null
  resolution: BudgetIncidentResolution | null
}

export interface BudgetIncidentEvaluation {
  assessment: SpendAssessment
  incident: BudgetIncident | null
  /** True only when this call created the incident. */
  created: boolean
}

/**
 * The typed decision a spend gate hands back before work runs or continues:
 * allow, warn (at the 80% line), or pause (at 100%, with a stable code a
 * caller can branch on instead of the prose).
 */
export type SpendGate =
  | { action: 'allow'; state: 'unlimited' | 'ok'; reason: string }
  | { action: 'warn'; state: 'warning'; reason: string; pct: number; incidentId: string | null }
  | {
      action: 'pause'
      state: 'paused'
      /** Stable code for callers that branch on the reason, not the prose. */
      code: 'spend/hard-stop'
      reason: string
      pct: number
      incidentId: string | null
    }

/** One engine's per-task cap evaluated against the shared spend ledger. */
export interface EngineSpendEvaluation extends BudgetIncidentEvaluation {
  engineId: EngineId
  /** The cap the engine declares (null = the engine declares none). */
  engineLimitUsd: number | null
  /** The cap actually in force: an existing ledger budget wins over the default. */
  effectiveLimitUsd: number | null
  gate: SpendGate
}

export interface BudgetIncidentServiceOptions {
  rootDir?: string
  now?: () => number
  /** Percent at which a warning incident opens. Default 80; must be in (0, 100). */
  warnThresholdPct?: number
  /** The spend ledger to read assessments from and apply raises through. */
  wakeQueue?: BudgetLedgerPort
  /** Fired once, after a hard-stop incident is durable, with a copy of it.
   *  Pause/cancel wiring belongs to the caller; if the hook throws, the
   *  incident stays recorded and the error propagates wrapped. */
  onHardStop?: (incident: BudgetIncident) => void
  /** Fired after a resolution is durable, with a copy of the closed incident.
   *  This is the caller's cue to resume work paused for this incident. */
  onResolve?: (incident: BudgetIncident) => void
}

/* ── Typed errors ────────────────────────────────────────────────────────── */

export class BudgetIncidentsError extends Error {
  override readonly name: string = 'BudgetIncidentsError'
}

/* ── Helpers ─────────────────────────────────────────────────────────────── */

const BUDGET_SCOPE_KINDS: ReadonlySet<string> = new Set(['company', 'agent', 'project'])
const THRESHOLDS: ReadonlySet<string> = new Set(['warning', 'hard-stop'])
const SOURCES: ReadonlySet<string> = new Set(['recorded', 'projected'])
const STATUSES: ReadonlySet<string> = new Set(['open', 'resolved'])
const MONTH_KEY_RE = /^\d{4}-(0[1-9]|1[0-2])$/
const DEFAULT_WARN_THRESHOLD_PCT = 80

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function requireId(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new BudgetIncidentsError(`Budget Incidents requires a non-empty ${field}.`)
  }
  return value
}

function corruptIncidents(detail: string): BudgetIncidentsError {
  return new BudgetIncidentsError(
    `Budget Incidents ledger is corrupt or unreadable (${detail}). It was left unchanged — nothing was deleted or overwritten.`
  )
}

function incidentNumberField(record: Record<string, unknown>, field: string, id: string): number {
  const value = record[field]
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw corruptIncidents(`incident "${id}" field "${field}" is not a finite number >= 0`)
  }
  return value
}

function parseIncident(raw: unknown): BudgetIncident {
  if (!isRecord(raw)) throw corruptIncidents('an incident entry is not an object')
  const id = typeof raw.id === 'string' && raw.id.trim() ? raw.id : '<missing-id>'
  if (typeof raw.id !== 'string' || !raw.id.trim()) throw corruptIncidents('an incident entry has no id')
  if (typeof raw.scopeId !== 'string' || !raw.scopeId.trim()) throw corruptIncidents(`incident "${id}" has no scopeId`)
  if (typeof raw.scopeKind !== 'string' || !BUDGET_SCOPE_KINDS.has(raw.scopeKind)) {
    throw corruptIncidents(`incident "${id}" has an unknown scopeKind`)
  }
  if (typeof raw.threshold !== 'string' || !THRESHOLDS.has(raw.threshold)) {
    throw corruptIncidents(`incident "${id}" has an unknown threshold`)
  }
  if (typeof raw.window !== 'string' || !MONTH_KEY_RE.test(raw.window)) {
    throw corruptIncidents(`incident "${id}" window is not YYYY-MM`)
  }
  if (typeof raw.source !== 'string' || !SOURCES.has(raw.source)) {
    throw corruptIncidents(`incident "${id}" has an unknown source`)
  }
  if (typeof raw.status !== 'string' || !STATUSES.has(raw.status)) {
    throw corruptIncidents(`incident "${id}" has an unknown status`)
  }
  if (typeof raw.createdAt !== 'string' || !raw.createdAt) throw corruptIncidents(`incident "${id}" has no createdAt`)
  const resolvedAt = raw.resolvedAt ?? null
  if (resolvedAt !== null && typeof resolvedAt !== 'string') {
    throw corruptIncidents(`incident "${id}" resolvedAt is neither a string nor null`)
  }
  let resolution: BudgetIncidentResolution | null = null
  if (raw.resolution !== null && raw.resolution !== undefined) {
    if (!isRecord(raw.resolution)) throw corruptIncidents(`incident "${id}" resolution is not an object`)
    const r = raw.resolution
    if (typeof r.approver !== 'string' || !r.approver.trim()) throw corruptIncidents(`incident "${id}" resolution has no approver`)
    if (typeof r.resolvedAt !== 'string' || !r.resolvedAt) throw corruptIncidents(`incident "${id}" resolution has no resolvedAt`)
    if (typeof r.previousLimitUsd !== 'number' || !Number.isFinite(r.previousLimitUsd) || r.previousLimitUsd < 0) {
      throw corruptIncidents(`incident "${id}" resolution previousLimitUsd is invalid`)
    }
    resolution = {
      approver: r.approver,
      resolvedAt: r.resolvedAt,
      previousLimitUsd: r.previousLimitUsd,
      ...(typeof r.raisedLimitUsd === 'number' ? { raisedLimitUsd: r.raisedLimitUsd } : {}),
      ...(typeof r.note === 'string' ? { note: r.note } : {}),
      ...(typeof r.supersededBy === 'string' && THRESHOLDS.has(r.supersededBy)
        ? { supersededBy: r.supersededBy as BudgetIncidentThreshold }
        : {})
    }
  }
  const status = raw.status as BudgetIncidentStatus
  if (status === 'open' && (resolution !== null || resolvedAt !== null)) {
    throw corruptIncidents(`incident "${id}" is open but carries a resolution`)
  }
  if (status === 'resolved' && (resolution === null || resolvedAt === null)) {
    throw corruptIncidents(`incident "${id}" is resolved but has no resolution`)
  }
  return {
    id,
    scopeKind: raw.scopeKind as BudgetScopeKind,
    scopeId: raw.scopeId,
    threshold: raw.threshold as BudgetIncidentThreshold,
    window: raw.window,
    limitUsd: incidentNumberField(raw, 'limitUsd', id),
    observedUsd: incidentNumberField(raw, 'observedUsd', id),
    ...(raw.projectedUsd !== undefined ? { projectedUsd: incidentNumberField(raw, 'projectedUsd', id) } : {}),
    pct: incidentNumberField(raw, 'pct', id),
    source: raw.source as BudgetIncidentSource,
    status,
    createdAt: raw.createdAt,
    resolvedAt,
    resolution
  }
}

function parseIncidentsFile(raw: string): BudgetIncident[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw corruptIncidents('not valid JSON')
  }
  if (!isRecord(parsed)) throw corruptIncidents('top level is not an object')
  if (parsed.version !== undefined && parsed.version !== 1) {
    throw corruptIncidents(`unsupported version ${String(parsed.version)}`)
  }
  const list = parsed.incidents ?? []
  if (!Array.isArray(list)) throw corruptIncidents('incidents is not an array')
  return list.map(parseIncident)
}

function copyIncident(incident: BudgetIncident): BudgetIncident {
  return incident.resolution ? { ...incident, resolution: { ...incident.resolution } } : { ...incident }
}

/**
 * The ledger scope one task's spend lives in: the task is the project.
 * A per-task engine cap must judge exactly that task's spend, not a shared
 * monthly pot, so each task gets its own scope id.
 */
export function taskSpendScope(taskId: string): { scopeKind: 'project'; scopeId: string } {
  return { scopeKind: 'project', scopeId: requireId(taskId, 'taskId') }
}

/* ── Service ─────────────────────────────────────────────────────────────── */

export class BudgetIncidentService {
  private readonly rootDirOverride?: string
  private resolvedRootDir: string | null = null
  private readonly nowFn: () => number
  private readonly warnThresholdPct: number
  private readonly ledger?: BudgetLedgerPort
  private readonly onHardStop?: (incident: BudgetIncident) => void
  private readonly onResolveHook?: (incident: BudgetIncident) => void

  private loaded = false
  private incidents: BudgetIncident[] = []

  constructor(opts: BudgetIncidentServiceOptions = {}) {
    if (opts.rootDir !== undefined) this.rootDirOverride = requireId(opts.rootDir, 'rootDir')
    if (opts.now !== undefined && typeof opts.now !== 'function') {
      throw new BudgetIncidentsError('Budget Incidents requires the now option to be a function returning epoch milliseconds.')
    }
    this.nowFn = opts.now ?? (() => Date.now())
    const warn = opts.warnThresholdPct ?? DEFAULT_WARN_THRESHOLD_PCT
    if (typeof warn !== 'number' || !Number.isFinite(warn) || warn <= 0 || warn >= 100) {
      throw new BudgetIncidentsError(
        `Budget Incidents warnThresholdPct must be a finite number in (0, 100); got "${String(warn)}".`
      )
    }
    this.warnThresholdPct = warn
    if (opts.onHardStop !== undefined && typeof opts.onHardStop !== 'function') {
      throw new BudgetIncidentsError('Budget Incidents requires onHardStop to be a function when provided.')
    }
    if (opts.onResolve !== undefined && typeof opts.onResolve !== 'function') {
      throw new BudgetIncidentsError('Budget Incidents requires onResolve to be a function when provided.')
    }
    this.ledger = opts.wakeQueue
    this.onHardStop = opts.onHardStop
    this.onResolveHook = opts.onResolve
  }

  /* ── Evaluation ──────────────────────────────────────────────────────── */

  /** Evaluate the ledger's current-month assessment for one scope. */
  evaluate(scopeKind: BudgetScopeKind, scopeId: string): BudgetIncidentEvaluation {
    const ledger = this.requireLedger()
    const assessment = ledger.assessment(scopeKind, requireId(scopeId, 'scopeId'))
    return this.consider(assessment, 'recorded')
  }

  /** Evaluate a what-if spend projection for one scope. Records no spend in
   *  the ledger; a crossing still opens a (projected) incident. */
  evaluateProjection(scopeKind: BudgetScopeKind, scopeId: string, additionalUsd: number): BudgetIncidentEvaluation {
    const ledger = this.requireLedger()
    if (typeof additionalUsd !== 'number' || !Number.isFinite(additionalUsd) || additionalUsd < 0) {
      throw new BudgetIncidentsError(
        `Budget Incidents projected spend must be a finite non-negative number; got "${String(additionalUsd)}".`
      )
    }
    const assessment = ledger.projectedAssessment(scopeKind, requireId(scopeId, 'scopeId'), additionalUsd)
    return this.consider(assessment, 'projected')
  }

  /**
   * Evaluate one engine's declared per-task spend cap against a ledger scope.
   *
   * The engine definition is the source of the cap (Work: USD 100, Personal:
   * USD 50). Seeding goes through `ensureBudget`, so an existing budget for
   * the scope - an operator raise or an incident resolution - is never
   * overwritten by the engine default. The 80% warning and 100% hard stop
   * come from the one Wake Queue assessment, exactly like every other
   * budget; this method adds no second ledger and no second threshold.
   */
  evaluateEngine(engineId: EngineId, scopeKind: BudgetScopeKind, scopeId: string): EngineSpendEvaluation {
    const ledger = this.requireLedger()
    const engine = resolveEngine(engineId)
    const id = requireId(scopeId, 'scopeId')
    const engineLimitUsd = engine.limits.maxSpendPerTaskUsd
    if (engineLimitUsd !== null) {
      if (typeof ledger.ensureBudget !== 'function') {
        throw new BudgetIncidentsError(
          'Budget Incidents evaluateEngine requires the ledger port to expose ensureBudget().'
        )
      }
      ledger.ensureBudget(scopeKind, id, engineLimitUsd)
    }
    const evaluation = this.evaluate(scopeKind, id)
    return {
      engineId: engine.id,
      engineLimitUsd,
      effectiveLimitUsd: evaluation.assessment.limitUsd,
      ...evaluation,
      gate: this.gateFor(engine.id, evaluation)
    }
  }

  /** `evaluateEngine` for a task's own ledger scope (see `taskSpendScope`). */
  evaluateEngineTask(engineId: EngineId, taskId: string): EngineSpendEvaluation {
    const scope = taskSpendScope(taskId)
    return this.evaluateEngine(engineId, scope.scopeKind, scope.scopeId)
  }

  /** Evaluate every configured budget from recorded spend. The periodic
   *  sweep a host runs after spend is recorded elsewhere. */
  evaluateAll(): BudgetIncidentEvaluation[] {
    const ledger = this.requireLedger()
    if (typeof ledger.listBudgets !== 'function') {
      throw new BudgetIncidentsError('Budget Incidents evaluateAll requires the ledger port to expose listBudgets().')
    }
    return ledger.listBudgets().map((assessment) => this.consider(assessment, 'recorded'))
  }

  /* ── Resolution ──────────────────────────────────────────────────────── */

  /**
   * Close an open incident. `approver` is required and recorded. When
   * `raiseLimitUsd` is given it is applied through the ledger first and must
   * exceed current spend (a limit at or below spend would still hard-stop);
   * without a ledger port a raise is refused rather than recorded as a
   * phantom. Resuming paused work stays with the caller — via `onResolve`
   * or by reading the returned record.
   */
  resolveIncident(
    id: string,
    input: { raiseLimitUsd?: number; approver: string; note?: string }
  ): BudgetIncident {
    const incidentId = requireId(id, 'incident id')
    const approver = requireId(input?.approver, 'approver')
    if (input?.note !== undefined && typeof input.note !== 'string') {
      throw new BudgetIncidentsError('Budget Incidents resolution note must be a string when provided.')
    }
    let raise: number | undefined
    if (input?.raiseLimitUsd !== undefined) {
      if (typeof input.raiseLimitUsd !== 'number' || !Number.isFinite(input.raiseLimitUsd) || input.raiseLimitUsd < 0) {
        throw new BudgetIncidentsError(
          `Budget Incidents raiseLimitUsd must be a finite number >= 0; got "${String(input.raiseLimitUsd)}".`
        )
      }
      raise = input.raiseLimitUsd
    }

    this.ensureLoaded()
    const index = this.incidents.findIndex((entry) => entry.id === incidentId)
    if (index < 0) throw new BudgetIncidentsError(`Budget Incidents: no incident with id "${incidentId}".`)
    const current = this.incidents[index]!
    if (current.status !== 'open') {
      throw new BudgetIncidentsError(`Budget Incidents: incident "${incidentId}" is already ${current.status}.`)
    }

    let previousLimitUsd = current.limitUsd
    if (raise !== undefined) {
      const ledger = this.requireLedger(
        'a raiseLimitUsd resolution needs the Wake Queue ledger port to apply the raise through'
      )
      let freshSpentUsd: number
      try {
        const fresh = ledger.assessment(current.scopeKind, current.scopeId)
        freshSpentUsd = fresh.spentUsd
        previousLimitUsd = fresh.limitUsd ?? current.limitUsd
      } catch (error) {
        throw new BudgetIncidentsError(
          `Budget Incidents could not read the current spend for incident "${incidentId}": ${
            error instanceof Error ? error.message : String(error)
          }`
        )
      }
      if (!(raise > freshSpentUsd)) {
        throw new BudgetIncidentsError(
          `Budget Incidents: raiseLimitUsd ${raise} must exceed current spend ${freshSpentUsd} for incident "${incidentId}", or the scope would still be hard-stopped.`
        )
      }
      try {
        ledger.setBudget(current.scopeKind, current.scopeId, raise)
      } catch (error) {
        throw new BudgetIncidentsError(
          `Budget Incidents could not apply the raise for incident "${incidentId}": ${
            error instanceof Error ? error.message : String(error)
          }`
        )
      }
    }

    const resolvedAt = new Date(this.nowMs()).toISOString()
    const resolved: BudgetIncident = {
      ...current,
      status: 'resolved',
      resolvedAt,
      resolution: {
        approver,
        resolvedAt,
        previousLimitUsd,
        ...(raise !== undefined ? { raisedLimitUsd: raise } : {}),
        ...(input?.note !== undefined ? { note: input.note } : {})
      }
    }
    const next = this.incidents.map((entry) => (entry.id === incidentId ? resolved : entry))
    this.persist(next)
    this.incidents = next

    if (this.onResolveHook) {
      try {
        this.onResolveHook(copyIncident(resolved))
      } catch (error) {
        throw new BudgetIncidentsError(
          `Budget Incidents: incident "${incidentId}" is resolved and recorded, but the onResolve hook failed: ${
            error instanceof Error ? error.message : String(error)
          }`
        )
      }
    }
    return copyIncident(resolved)
  }

  /* ── Reads ───────────────────────────────────────────────────────────── */

  getIncident(id: string): BudgetIncident | null {
    const incidentId = requireId(id, 'incident id')
    this.ensureLoaded()
    const found = this.incidents.find((entry) => entry.id === incidentId)
    return found ? copyIncident(found) : null
  }

  /** Incidents matching the filter, newest first. Copies — mutating them
   *  cannot rewrite the ledger. */
  listIncidents(filter?: {
    status?: BudgetIncidentStatus
    scopeKind?: BudgetScopeKind
    scopeId?: string
    window?: string
  }): BudgetIncident[] {
    this.ensureLoaded()
    return this.incidents
      .filter((entry) => {
        if (filter?.status !== undefined && entry.status !== filter.status) return false
        if (filter?.scopeKind !== undefined && entry.scopeKind !== filter.scopeKind) return false
        if (filter?.scopeId !== undefined && entry.scopeId !== filter.scopeId) return false
        if (filter?.window !== undefined && entry.window !== filter.window) return false
        return true
      })
      .reverse()
      .map(copyIncident)
  }

  openIncidents(filter?: { scopeKind?: BudgetScopeKind; scopeId?: string; window?: string }): BudgetIncident[] {
    return this.listIncidents({ ...filter, status: 'open' })
  }

  /* ── Internals ───────────────────────────────────────────────────────── */

  private requireLedger(detail?: string): BudgetLedgerPort {
    if (!this.ledger) {
      throw new BudgetIncidentsError(
        `Budget Incidents requires a Wake Queue ledger port${detail ? ` — ${detail}` : ''}.`
      )
    }
    return this.ledger
  }

  private nowMs(): number {
    const value = this.nowFn()
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw new BudgetIncidentsError('Budget Incidents clock returned an invalid time.')
    }
    return value
  }

  private thresholdFor(pct: number | null): BudgetIncidentThreshold | null {
    if (pct === null) return null
    if (pct >= 100) return 'hard-stop'
    if (pct >= this.warnThresholdPct) return 'warning'
    return null
  }

  /** Turn one assessment into the typed gate a caller acts on. */
  private gateFor(engineId: EngineId, evaluation: BudgetIncidentEvaluation): SpendGate {
    const { assessment, incident } = evaluation
    const where = `${engineDisplayName(engineId)} spend (${assessment.scopeKind}:${assessment.scopeId})`
    if (assessment.limitUsd === null) {
      return { action: 'allow', state: 'unlimited', reason: `${where} has no limit configured.` }
    }
    const pct = assessment.pct ?? 0
    const amounts = `$${assessment.spentUsd.toFixed(2)} of $${assessment.limitUsd.toFixed(2)} (${pct.toFixed(1)}%)`
    const incidentId = incident?.id ?? null
    if (assessment.state === 'paused') {
      return {
        action: 'pause',
        state: 'paused',
        code: 'spend/hard-stop',
        reason: `${where} hit its hard stop at ${amounts}. Raise the limit or resolve the incident before continuing.`,
        pct,
        incidentId
      }
    }
    if (assessment.state === 'warning') {
      return {
        action: 'warn',
        state: 'warning',
        reason: `${where} is at ${amounts}; the hard stop is at 100%.`,
        pct,
        incidentId
      }
    }
    return { action: 'allow', state: 'ok', reason: `${where} is within its limit at ${amounts}.` }
  }

  private consider(assessment: SpendAssessment, source: BudgetIncidentSource): BudgetIncidentEvaluation {
    this.ensureLoaded()
    const threshold = assessment.limitUsd === null ? null : this.thresholdFor(assessment.pct)
    if (threshold === null) return { assessment, incident: null, created: false }

    const window = monthKey(this.nowMs())
    const openForScope = this.incidents.filter(
      (entry) =>
        entry.status === 'open' &&
        entry.scopeKind === assessment.scopeKind &&
        entry.scopeId === assessment.scopeId &&
        entry.window === window
    )
    const sameThreshold = openForScope.find((entry) => entry.threshold === threshold)
    if (sameThreshold) return { assessment, incident: copyIncident(sameThreshold), created: false }
    if (threshold === 'warning') {
      const hard = openForScope.find((entry) => entry.threshold === 'hard-stop')
      if (hard) return { assessment, incident: copyIncident(hard), created: false }
    }

    const nowIso = new Date(this.nowMs()).toISOString()
    const incident: BudgetIncident = {
      id: newId('binc'),
      scopeKind: assessment.scopeKind,
      scopeId: assessment.scopeId,
      threshold,
      window,
      limitUsd: assessment.limitUsd ?? 0,
      observedUsd: assessment.spentUsd,
      ...(source === 'projected' ? { projectedUsd: assessment.spentUsd } : {}),
      pct: assessment.pct ?? 0,
      source,
      status: 'open',
      createdAt: nowIso,
      resolvedAt: null,
      resolution: null
    }

    // A hard-stop supersedes an open warning for this scope + window in the
    // same write, so the record never shows two open alerts for one crossing.
    const next = this.incidents.map((entry) => {
      if (
        threshold === 'hard-stop' &&
        entry.status === 'open' &&
        entry.threshold === 'warning' &&
        entry.scopeKind === assessment.scopeKind &&
        entry.scopeId === assessment.scopeId &&
        entry.window === window
      ) {
        return {
          ...entry,
          status: 'resolved' as const,
          resolvedAt: nowIso,
          resolution: {
            approver: 'budget-service',
            resolvedAt: nowIso,
            previousLimitUsd: entry.limitUsd,
            note: 'superseded-by-hard-stop',
            supersededBy: 'hard-stop' as const
          }
        } satisfies BudgetIncident
      }
      return entry
    })
    next.push(incident)
    this.persist(next)
    this.incidents = next

    if (threshold === 'hard-stop' && this.onHardStop) {
      try {
        this.onHardStop(copyIncident(incident))
      } catch (error) {
        throw new BudgetIncidentsError(
          `Budget Incidents: hard-stop incident "${incident.id}" is recorded, but the onHardStop pause hook failed: ${
            error instanceof Error ? error.message : String(error)
          }`
        )
      }
    }
    return { assessment, incident: copyIncident(incident), created: true }
  }

  private rootDir(): string {
    if (this.rootDirOverride !== undefined) return this.rootDirOverride
    this.resolvedRootDir ??= join(getPaths().root, 'wake-queue')
    return this.resolvedRootDir
  }

  private ledgerFile(): string {
    return join(this.rootDir(), 'budget-incidents.json')
  }

  private ensureLoaded(): void {
    if (this.loaded) return
    let raw: string
    try {
      raw = readFileSync(this.ledgerFile(), 'utf8')
    } catch (error) {
      if ((error as { code?: unknown } | null)?.code === 'ENOENT') {
        this.loaded = true
        return
      }
      throw corruptIncidents(error instanceof Error ? error.message : 'unreadable incidents file')
    }
    const parsed = parseIncidentsFile(raw)
    this.incidents = parsed
    this.loaded = true
  }

  private persist(incidents: BudgetIncident[]): void {
    try {
      atomicWriteFileSync(this.ledgerFile(), JSON.stringify({ version: 1, incidents }, null, 2))
    } catch (error) {
      throw new BudgetIncidentsError(
        `Budget Incidents ledger could not be saved: ${error instanceof Error ? error.message : String(error)}`
      )
    }
  }
}
