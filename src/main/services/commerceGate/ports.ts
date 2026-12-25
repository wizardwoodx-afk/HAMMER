/**
 * The commerce gate's ports - everything it consumes from the rest of the
 * product, defined here as narrow structural contracts so the service stays
 * self-contained.
 *
 * The gate deliberately does NOT reimplement what already exists elsewhere:
 *
 *  - approvals: the human-decision inbox is injected (`CommerceApprovalPort`).
 *    `MemoryCommerceApprovalPort` is a complete in-memory reference inbox for
 *    tests and single-process wiring; a durable inbox adapter implements the
 *    same two methods.
 *  - spend budgets: existing budget services are injected
 *    (`CommerceBudgetPort`). `budgetPortFromWakeQueue` adapts the wake queue's
 *    projected spend assessment - the gate never keeps a second budget ledger.
 *  - audit: the signed runtime audit chain is injected (`CommerceAuditPort`).
 *    `auditPortFromRuntimeAudit` adapts its recorder; receipt audit writes are
 *    observational and never change a gate outcome.
 *
 * Nothing here imports Electron, the profile or the agent's filesystem: the
 * ports are the whole outside world.
 */
import { CommerceGateError } from './errors'

/* ── Clock, ids, logger ────────────────────────────────────────────────────── */

/** The single source of time; tests inject a fixed/advancing clock. */
export interface CommerceClock {
  now(): number
}

/** Wall-clock implementation for production wiring. */
export const SYSTEM_COMMERCE_CLOCK: CommerceClock = {
  now: () => Date.now()
}

/** Id factory seam (`mrc_...`, `rct_...`, `run_...`); defaults to util.newId. */
export type CommerceIdFactory = (prefix: string) => string

/** Minimal structured logger; the default writes warnings/errors to console. */
export interface CommerceGateLogger {
  debug(message: string, detail?: Readonly<Record<string, unknown>>): void
  info(message: string, detail?: Readonly<Record<string, unknown>>): void
  warn(message: string, detail?: Readonly<Record<string, unknown>>): void
  error(message: string, detail?: Readonly<Record<string, unknown>>): void
}

export const CONSOLE_COMMERCE_LOGGER: CommerceGateLogger = {
  debug: () => undefined,
  info: () => undefined,
  warn: (message, detail) => console.warn('[commerceGate]', message, detail ?? ''),
  error: (message, detail) => console.error('[commerceGate]', message, detail ?? '')
}

/* ── Events ───────────────────────────────────────────────────────────────── */

export type CommerceEventKind = 'commerce.verdict' | 'commerce.hold' | 'commerce.receipt' | 'commerce.step'

export type CommerceEventPayload = Readonly<Record<string, string | number | boolean | null>>

/** One feed fact; an adapter maps it onto the product's event bus. */
export interface CommerceEvent {
  readonly kind: CommerceEventKind
  readonly at: number
  readonly severity: 'info' | 'notice' | 'warn'
  readonly payload: CommerceEventPayload
}

export interface CommerceEventPort {
  publish(event: CommerceEvent): void
}

/* ── Audit ────────────────────────────────────────────────────────────────── */

/** One observational audit fact; the adapter decides the product's shape. */
export interface CommerceAuditEntry {
  readonly action: string
  readonly outcome: 'allowed' | 'denied' | 'requested' | 'approved' | 'rejected' | 'info' | 'error'
  readonly at: number
  readonly target?: string
  readonly detail?: string
  readonly metadata?: Readonly<Record<string, unknown>>
}

export interface CommerceAuditPort {
  record(entry: CommerceAuditEntry): Promise<void> | void
}

/** The runtime audit recorder shape this adapter consumes (structural). */
export interface RuntimeAuditRecorderLike {
  record(event: {
    actor: 'captain' | 'system'
    actorId: string
    action: string
    outcome: string
    target?: string
    detail?: string
    metadata?: Record<string, unknown>
  }): Promise<unknown> | unknown
}

/**
 * Adapt the product's signed runtime audit chain into a commerce audit sink.
 * Failures are the caller's to swallow (the gate treats audit as
 * observational), and no money detail beyond ids/amounts the receipt already
 * carries is added.
 */
export function auditPortFromRuntimeAudit(recorder: RuntimeAuditRecorderLike): CommerceAuditPort {
  return {
    record: async (entry) => {
      await recorder.record({
        actor: 'system',
        actorId: 'commerce-gate',
        action: entry.action,
        outcome: entry.outcome,
        ...(entry.target !== undefined ? { target: entry.target } : {}),
        ...(entry.detail !== undefined ? { detail: entry.detail } : {}),
        ...(entry.metadata !== undefined ? { metadata: { ...entry.metadata } } : {})
      })
    }
  }
}

/* ── Approvals ────────────────────────────────────────────────────────────── */

export type CommerceRiskBand = 'routine' | 'sensitive' | 'critical'

/** One human-decision request raised by a held checkout. */
export interface CommerceApprovalRequest {
  readonly title: string
  readonly summary: string
  /** SHA-256 of the canonical held intent - the inbox never carries raw details. */
  readonly payloadHash: string
  readonly riskBand: CommerceRiskBand
  readonly requestedBy: string
  /** Governed agent the request is raised for, when the caller knows it. */
  readonly agentId?: string
  readonly editable?: ReadonlyArray<{
    readonly path: string
    readonly label: string
    readonly current: string | number
  }>
}

export interface CommerceApprovalTicket {
  readonly approvalId: string
  readonly expiresAt: number
}

export type CommerceApprovalDecisionKind = 'approve' | 'reject' | 'edit'

/** The human's answer, with the edited fields an 'edit' (or edited approve) carries. */
export interface CommerceApprovalDecision {
  readonly decision: CommerceApprovalDecisionKind
  readonly edited?: Readonly<Record<string, string | number>>
}

/**
 * The approval inbox as this service needs it: raise one request, read one
 * decision. Expiry is the ticket's `expiresAt` (the gate enforces it); a
 * decision that never arrives reads `undefined` forever.
 */
export interface CommerceApprovalPort {
  request(input: CommerceApprovalRequest, opts: { readonly ttlMs: number }): Promise<CommerceApprovalTicket>
  decision(approvalId: string): Promise<CommerceApprovalDecision | undefined>
}

interface MemoryApprovalRecord {
  readonly request: CommerceApprovalRequest
  readonly requestedAt: number
  readonly expiresAt: number
  decision?: CommerceApprovalDecision
  decidedAt?: number
}

/**
 * A complete in-memory approval inbox: requests store, decisions are recorded
 * once, expiry is clock-derived, and every refusal is typed. Used by tests and
 * by single-process wiring until a durable inbox adapter is passed instead.
 */
export class MemoryCommerceApprovalPort implements CommerceApprovalPort {
  private readonly clock: CommerceClock
  private readonly records = new Map<string, MemoryApprovalRecord>()
  private readonly idFactory: CommerceIdFactory
  private sequence = 0

  constructor(clock: CommerceClock, idFactory?: CommerceIdFactory) {
    this.clock = clock
    this.idFactory = idFactory ?? ((prefix) => `${prefix}_${++this.sequence}`)
  }

  async request(input: CommerceApprovalRequest, opts: { readonly ttlMs: number }): Promise<CommerceApprovalTicket> {
    if (!Number.isSafeInteger(opts.ttlMs) || opts.ttlMs <= 0) {
      throw new CommerceGateError('commerceGate.limit_invalid', 'approval ttlMs must be a positive integer', {
        ttlMs: opts.ttlMs
      })
    }
    const approvalId = this.idFactory('approval')
    const now = this.clock.now()
    this.records.set(approvalId, {
      request: { ...input },
      requestedAt: now,
      expiresAt: now + opts.ttlMs
    })
    return { approvalId, expiresAt: now + opts.ttlMs }
  }

  async decision(approvalId: string): Promise<CommerceApprovalDecision | undefined> {
    const record = this.records.get(approvalId)
    return record?.decision === undefined ? undefined : { ...record.decision }
  }

  /**
   * Record the human's answer. One decision per request: unknown, expired and
   * already-decided ids refuse typed instead of overwriting history.
   */
  decide(approvalId: string, decision: CommerceApprovalDecision): void {
    const record = this.records.get(approvalId)
    if (record === undefined) {
      throw new CommerceGateError('commerceGate.approval_unknown', `approval '${approvalId}' does not exist`, {
        approvalId
      })
    }
    if (record.decision !== undefined) {
      throw new CommerceGateError('commerceGate.approval_resolved', `approval '${approvalId}' was already decided`, {
        approvalId
      })
    }
    const now = this.clock.now()
    if (now >= record.expiresAt) {
      throw new CommerceGateError('commerceGate.approval_expired', `approval '${approvalId}' has expired`, {
        approvalId,
        expiresAt: record.expiresAt
      })
    }
    this.records.set(approvalId, { ...record, decision: { ...decision }, decidedAt: now })
  }

  /** Every stored request, oldest first (operator views and tests). */
  list(): ReadonlyArray<{ readonly approvalId: string; readonly request: CommerceApprovalRequest; readonly expiresAt: number; readonly decided: boolean }> {
    return [...this.records.entries()].map(([approvalId, record]) => ({
      approvalId,
      request: record.request,
      expiresAt: record.expiresAt,
      decided: record.decision !== undefined
    }))
  }
}

/* ── Spend budget ─────────────────────────────────────────────────────────── */

/** What the gate asks a budget service before money moves. */
export interface CommerceBudgetAsk {
  readonly amountMinor: number
  readonly currency: string
  readonly merchantHost: string
  readonly at: number
}

/**
 * One budget answer. `paused` denies (the 100% hard stop); `warning` passes
 * but is surfaced (the 80% warn, same policy as the wake queue).
 */
export interface CommerceBudgetAssessment {
  readonly state: 'ok' | 'warning' | 'paused' | 'unlimited'
  readonly remainingMinor?: number
  readonly reason?: string
}

export interface CommerceBudgetPort {
  assess(ask: CommerceBudgetAsk): Promise<CommerceBudgetAssessment> | CommerceBudgetAssessment
}

/**
 * The wake queue's budget surface this adapter needs (structural - no import
 * of the service, so the commerce folder never owns a second budget ledger).
 */
export interface WakeQueueBudgetLike {
  projectedAssessment(
    scopeKind: 'company' | 'agent' | 'project',
    scopeId: string,
    additionalUsd: number
  ): { readonly state: 'ok' | 'warning' | 'paused' | 'unlimited' }
}

/**
 * Adapt the existing spend budget into the gate's port. Money is valued by
 * the caller (`valueUsd`) because only the caller knows the conversion for
 * its currency; the adapter only projects and maps the state.
 */
export function budgetPortFromWakeQueue(
  queue: WakeQueueBudgetLike,
  scope: { readonly scopeKind: 'company' | 'agent' | 'project'; readonly scopeId: string },
  valueUsd: (spend: { readonly amountMinor: number; readonly currency: string }) => number
): CommerceBudgetPort {
  return {
    assess: (ask) => {
      const usd = valueUsd({ amountMinor: ask.amountMinor, currency: ask.currency })
      if (typeof usd !== 'number' || !Number.isFinite(usd) || usd < 0) {
        throw new CommerceGateError('commerceGate.minor_units', 'valuation must be a finite non-negative USD amount', {
          usd
        })
      }
      const projected = queue.projectedAssessment(scope.scopeKind, scope.scopeId, usd)
      return { state: projected.state, reason: `wake-queue:${scope.scopeKind}:${scope.scopeId}` }
    }
  }
}
