/**
 * Human Intervention & Two-Stage Drift Guards.
 *
 * - Single-use approvals bound to
 *   `(tenantId, runId, stepId, argsHash, policyVersion, approver, expiresAt)`.
 * - Consumed atomically inside SQLite and cancels the associated escalation timer.
 * - CHECK 1 (approval time) & CHECK 2 (execution time right before mutation)
 *   validate `configRevision`, live metrics/load thresholds, and policy conditions.
 * - Four human controls: `approve`, `editAndReapprove`, `reject`, `timeout`.
 * - Timeout invariant: NEVER auto-approves on timeout! Either escalates while
 *   preserving `originalDeadlineAt`, or fails closed to `EXPIRED`.
 */
import { canonicalJson, sha256Hex, type DurableControlStore } from './store'
import { TimerManager } from './timers'
import {
  DurableExecutionError,
  type ApprovalRecord,
  type ApprovalStatus,
  type ApprovalTimeoutAction,
  type DurableRunState
} from './types'

export type DriftCheckStage = 'CHECK_1_APPROVAL' | 'CHECK_2_EXECUTION'

export interface MetricThreshold {
  metric: string
  op: 'lte' | 'lt' | 'gte' | 'gt' | 'eq'
  threshold: number
}

export interface DriftBaseline {
  configRevision: string
  policyVersion: string
  metricThresholds?: readonly MetricThreshold[]
  requiredPolicyFlags?: Readonly<Record<string, boolean | string | number>>
}

export interface DriftLiveContext {
  configRevision: string
  policyVersion?: string
  liveMetrics?: Readonly<Record<string, number>>
  policyFlags?: Readonly<Record<string, boolean | string | number>>
  policyConditionsMet?: boolean
  policyConditionReason?: string
}

export interface DriftEvaluationResult {
  ok: boolean
  stage: DriftCheckStage
  reasons: string[]
  checkedAt: number
}

export function computeArgsHash(args: unknown): string {
  return sha256Hex(canonicalJson(args))
}

function compareMetric(actual: number, op: MetricThreshold['op'], threshold: number): boolean {
  switch (op) {
    case 'lte':
      return actual <= threshold
    case 'lt':
      return actual < threshold
    case 'gte':
      return actual >= threshold
    case 'gt':
      return actual > threshold
    case 'eq':
      return actual === threshold
  }
}

export function evaluateDriftGuard(
  stage: DriftCheckStage,
  baseline: DriftBaseline,
  live: DriftLiveContext,
  nowMs = Date.now()
): DriftEvaluationResult {
  const reasons: string[] = []

  if (live.configRevision !== baseline.configRevision) {
    reasons.push(
      `configRevision drifted from "${baseline.configRevision}" to "${live.configRevision}"`
    )
  }

  if (live.policyVersion !== undefined && live.policyVersion !== baseline.policyVersion) {
    reasons.push(
      `policyVersion drifted from "${baseline.policyVersion}" to "${live.policyVersion}"`
    )
  }

  if (baseline.metricThresholds) {
    const metrics = live.liveMetrics ?? {}
    for (const rule of baseline.metricThresholds) {
      const actual = metrics[rule.metric]
      if (actual === undefined || !Number.isFinite(actual)) {
        reasons.push(`live metric "${rule.metric}" missing for drift check`)
        continue
      }
      if (!compareMetric(actual, rule.op, rule.threshold)) {
        reasons.push(
          `live metric "${rule.metric}"=${actual} violated ${rule.op} ${rule.threshold}`
        )
      }
    }
  }

  if (baseline.requiredPolicyFlags) {
    const flags = live.policyFlags ?? {}
    for (const [key, expected] of Object.entries(baseline.requiredPolicyFlags)) {
      if (flags[key] !== expected) {
        reasons.push(
          `policy condition "${key}"=${String(flags[key])} does not equal expected ${String(expected)}`
        )
      }
    }
  }

  if (live.policyConditionsMet === false) {
    reasons.push(live.policyConditionReason ?? 'policy condition check returned false')
  }

  return {
    ok: reasons.length === 0,
    stage,
    reasons,
    checkedAt: nowMs
  }
}

interface RawApprovalRow {
  approval_id: string
  tenant_id: string
  run_id: string
  step_id: string
  op: string
  target: string
  args_hash: string
  policy_version: string
  config_revision: string
  approver: string | null
  status: ApprovalStatus
  decision_note: string | null
  edited_args_json: string | null
  escalation_timer_id: string | null
  original_deadline_at: number
  expires_at: number
  escalation_level: number
  max_escalations: number
  timeout_action: ApprovalTimeoutAction
  created_at: number
  decided_at: number | null
  consumed_at: number | null
}

function mapApproval(row: RawApprovalRow): ApprovalRecord {
  return {
    approvalId: row.approval_id,
    tenantId: row.tenant_id,
    runId: row.run_id,
    stepId: row.step_id,
    op: row.op,
    target: row.target,
    argsHash: row.args_hash,
    policyVersion: row.policy_version,
    configRevision: row.config_revision,
    approver: row.approver,
    status: row.status,
    decisionNote: row.decision_note,
    editedArgs: row.edited_args_json !== null ? JSON.parse(row.edited_args_json) : undefined,
    escalationTimerId: row.escalation_timer_id,
    originalDeadlineAt: row.original_deadline_at,
    expiresAt: row.expires_at,
    escalationLevel: row.escalation_level,
    maxEscalations: row.max_escalations,
    timeoutAction: row.timeout_action,
    createdAt: row.created_at,
    decidedAt: row.decided_at,
    consumedAt: row.consumed_at
  }
}

export interface RequestApprovalInput {
  approvalId?: string
  tenantId: string
  runId: string
  stepId: string
  op: string
  target: string
  args: unknown
  policyVersion: string
  configRevision?: string
  originalDeadlineAt?: number
  expiresAt: number
  maxEscalations?: number
  timeoutAction?: ApprovalTimeoutAction
  transitionRunToWaiting?: boolean
  fenceTok?: number
}

export interface ApproveInput {
  approvalId: string
  tenantId: string
  runId: string
  stepId: string
  argsHash: string
  policyVersion: string
  approver: string
  decisionNote?: string
  driftBaseline?: Omit<DriftBaseline, 'configRevision' | 'policyVersion'>
  liveContext: DriftLiveContext
}

export interface EditAndReapproveInput {
  approvalId: string
  approver: string
  editedArgs: unknown
  policyVersion?: string
  decisionNote?: string
  expiresAt?: number
  driftBaseline?: Omit<DriftBaseline, 'configRevision' | 'policyVersion'>
  liveContext: DriftLiveContext
}

export interface RejectInput {
  approvalId: string
  approver: string
  reason: string
  transitionToState?: 'CANCELLED' | 'FAILED' | 'COMPENSATING'
}

export interface HandleTimeoutResult {
  action: 'escalated' | 'expired' | 'noop'
  approval: ApprovalRecord
  nextTimerId: string | null
}

export interface VerifyAndConsumeApprovalInput {
  approvalId: string
  tenantId: string
  runId: string
  stepId: string
  argsHash: string
  policyVersion: string
  driftBaseline?: Omit<DriftBaseline, 'configRevision' | 'policyVersion'>
  liveContext?: DriftLiveContext
}

export class ApprovalManager {
  private readonly timers: TimerManager

  constructor(
    private readonly store: DurableControlStore,
    timers?: TimerManager
  ) {
    this.timers = timers ?? new TimerManager(store)
  }

  requestApproval(input: RequestApprovalInput): ApprovalRecord {
    return this.store.transaction(() => {
      const run = this.store.requireRun(input.runId)
      const now = this.store.now()
      const approvalId = input.approvalId ?? this.store.newId('apr')
      const argsHash = computeArgsHash(input.args)
      const configRevision = input.configRevision ?? run.configRevision
      const originalDeadlineAt = input.originalDeadlineAt ?? input.expiresAt
      const expiresAt = Math.min(input.expiresAt, originalDeadlineAt)
      const timeoutAction: ApprovalTimeoutAction = input.timeoutAction ?? 'fail_closed'
      const maxEscalations = Math.max(0, Math.floor(input.maxEscalations ?? 0))

      const timer = this.timers.scheduleTimer({
        runId: input.runId,
        tenantId: input.tenantId,
        kind: 'approval_timeout',
        wakeAt: expiresAt,
        payloadRef: approvalId
      })

      this.store.db
        .prepare(
          `INSERT INTO approvals (
            approval_id, tenant_id, run_id, step_id, op, target,
            args_hash, policy_version, config_revision, approver, status,
            decision_note, edited_args_json, escalation_timer_id,
            original_deadline_at, expires_at, escalation_level, max_escalations,
            timeout_action, created_at, decided_at, consumed_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 'pending', NULL, NULL, ?, ?, ?, 0, ?, ?, ?, NULL, NULL)`
        )
        .run(
          approvalId,
          input.tenantId,
          input.runId,
          input.stepId,
          input.op,
          input.target,
          argsHash,
          input.policyVersion,
          configRevision,
          timer.timerId,
          originalDeadlineAt,
          expiresAt,
          maxEscalations,
          timeoutAction,
          now
        )

      if (input.transitionRunToWaiting !== false && run.state !== 'WAITING_HUMAN') {
        this.store.transitionRun({
          runId: input.runId,
          toState: 'WAITING_HUMAN',
          eventType: 'approval_requested',
          stepId: input.stepId,
          fenceTok: input.fenceTok,
          systemOverride: input.fenceTok === undefined,
          summary: `Parked waiting for human approval ${approvalId} (${input.op} on ${input.target})`,
          payload: { approvalId, argsHash, policyVersion: input.policyVersion, expiresAt, originalDeadlineAt }
        })
      } else {
        this.store.appendJournal({
          runId: input.runId,
          eventType: 'approval_requested',
          stepId: input.stepId,
          fenceTok: input.fenceTok ?? null,
          summary: `Approval requested ${approvalId} (${input.op} on ${input.target})`,
          payload: { approvalId, argsHash, policyVersion: input.policyVersion, expiresAt, originalDeadlineAt }
        })
      }

      return this.requireApproval(approvalId)
    })
  }

  getApproval(approvalId: string): ApprovalRecord | null {
    const row = this.store.db
      .prepare(`SELECT * FROM approvals WHERE approval_id = ?`)
      .get(approvalId) as RawApprovalRow | undefined
    return row ? mapApproval(row) : null
  }

  requireApproval(approvalId: string): ApprovalRecord {
    const record = this.getApproval(approvalId)
    if (!record) {
      throw new DurableExecutionError(
        'APPROVAL_NOT_FOUND',
        `Approval "${approvalId}" not found`,
        { approvalId }
      )
    }
    return record
  }

  listApprovals(filter?: { runId?: string; status?: ApprovalStatus }): ApprovalRecord[] {
    const clauses: string[] = []
    const params: unknown[] = []
    if (filter?.runId) {
      clauses.push('run_id = ?')
      params.push(filter.runId)
    }
    if (filter?.status) {
      clauses.push('status = ?')
      params.push(filter.status)
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : ''
    const rows = this.store.db
      .prepare(`SELECT * FROM approvals ${where} ORDER BY created_at ASC`)
      .all(...params) as RawApprovalRow[]
    return rows.map(mapApproval)
  }

  private assertBindingMatches(
    approval: ApprovalRecord,
    expected: {
      tenantId: string
      runId: string
      stepId: string
      argsHash: string
      policyVersion: string
    }
  ): void {
    const mismatches: string[] = []
    if (approval.tenantId !== expected.tenantId) mismatches.push('tenantId')
    if (approval.runId !== expected.runId) mismatches.push('runId')
    if (approval.stepId !== expected.stepId) mismatches.push('stepId')
    if (approval.argsHash !== expected.argsHash) mismatches.push('argsHash')
    if (approval.policyVersion !== expected.policyVersion) mismatches.push('policyVersion')
    if (mismatches.length > 0) {
      throw new DurableExecutionError(
        'APPROVAL_BINDING_MISMATCH',
        `Approval "${approval.approvalId}" binding mismatch on: ${mismatches.join(', ')}`,
        { approvalId: approval.approvalId, mismatches }
      )
    }
  }

  /**
   * Human control 1: `approve` with CHECK 1 (approval-time) drift guard.
   */
  approve(input: ApproveInput): ApprovalRecord {
    const now = this.store.now()
    const preview = this.requireApproval(input.approvalId)

    // Evaluate CHECK 1 before committing approval; persist drift abort metric + journal outside rollback!
    const drift = evaluateDriftGuard(
      'CHECK_1_APPROVAL',
      {
        configRevision: preview.configRevision,
        policyVersion: preview.policyVersion,
        metricThresholds: input.driftBaseline?.metricThresholds,
        requiredPolicyFlags: input.driftBaseline?.requiredPolicyFlags
      },
      input.liveContext,
      now
    )
    if (!drift.ok) {
      this.store.incrementMetric('drift_aborts', 1)
      this.store.appendJournal({
        runId: preview.runId,
        eventType: 'drift_abort_check_1',
        stepId: preview.stepId,
        summary: `CHECK 1 drift abort on approval ${preview.approvalId}: ${drift.reasons.join('; ')}`,
        payload: { approvalId: preview.approvalId, stage: drift.stage, reasons: drift.reasons }
      })
      throw new DurableExecutionError(
        'DRIFT_ABORT',
        `CHECK 1 (approval-time) drift guard aborted approval "${preview.approvalId}": ${drift.reasons.join('; ')}`,
        { approvalId: preview.approvalId, stage: drift.stage, reasons: drift.reasons }
      )
    }

    return this.store.transaction(() => {
      const approval = this.requireApproval(input.approvalId)
      if (approval.status !== 'pending') {
        throw new DurableExecutionError(
          approval.status === 'consumed' ? 'APPROVAL_ALREADY_CONSUMED' : 'APPROVAL_INVALID_STATE',
          `Cannot approve "${approval.approvalId}" in status "${approval.status}"`,
          { approvalId: approval.approvalId, status: approval.status }
        )
      }
      if (now >= approval.expiresAt || now >= approval.originalDeadlineAt) {
        throw new DurableExecutionError(
          'APPROVAL_EXPIRED',
          `Approval "${approval.approvalId}" has expired`,
          { approvalId: approval.approvalId, expiresAt: approval.expiresAt, now }
        )
      }
      this.assertBindingMatches(approval, input)

      const info = this.store.db
        .prepare(
          `UPDATE approvals
           SET status = 'approved', approver = ?, decision_note = ?, decided_at = ?
           WHERE approval_id = ? AND status = 'pending'`
        )
        .run(input.approver, input.decisionNote ?? null, now, approval.approvalId)
      if (info.changes !== 1) {
        throw new DurableExecutionError(
          'APPROVAL_INVALID_STATE',
          `Approval "${approval.approvalId}" was concurrently modified`
        )
      }

      if (approval.escalationTimerId) {
        this.timers.cancelTimer(approval.escalationTimerId)
      }

      this.store.appendJournal({
        runId: approval.runId,
        eventType: 'approval_granted',
        stepId: approval.stepId,
        summary: `Approval ${approval.approvalId} approved by ${input.approver} (CHECK 1 passed)`,
        payload: {
          approvalId: approval.approvalId,
          approver: input.approver,
          argsHash: approval.argsHash,
          policyVersion: approval.policyVersion
        }
      })
      return this.requireApproval(approval.approvalId)
    })
  }

  /**
   * Human control 2: `editAndReapprove` supersedes the old approval, checks
   * CHECK 1 drift against the edited context, preserves `originalDeadlineAt`,
   * and issues a new single-use approval bound to the edited `argsHash`.
   */
  editAndReapprove(input: EditAndReapproveInput): ApprovalRecord {
    const now = this.store.now()
    const oldApproval = this.requireApproval(input.approvalId)
    const nextPolicyVersion = input.policyVersion ?? oldApproval.policyVersion

    const drift = evaluateDriftGuard(
      'CHECK_1_APPROVAL',
      {
        configRevision: oldApproval.configRevision,
        policyVersion: nextPolicyVersion,
        metricThresholds: input.driftBaseline?.metricThresholds,
        requiredPolicyFlags: input.driftBaseline?.requiredPolicyFlags
      },
      input.liveContext,
      now
    )
    if (!drift.ok) {
      this.store.incrementMetric('drift_aborts', 1)
      this.store.appendJournal({
        runId: oldApproval.runId,
        eventType: 'drift_abort_check_1',
        stepId: oldApproval.stepId,
        summary: `CHECK 1 drift abort on editAndReapprove ${oldApproval.approvalId}: ${drift.reasons.join('; ')}`,
        payload: { approvalId: oldApproval.approvalId, stage: drift.stage, reasons: drift.reasons }
      })
      throw new DurableExecutionError(
        'DRIFT_ABORT',
        `CHECK 1 drift guard aborted editAndReapprove "${oldApproval.approvalId}": ${drift.reasons.join('; ')}`,
        { approvalId: oldApproval.approvalId, stage: drift.stage, reasons: drift.reasons }
      )
    }

    return this.store.transaction(() => {
      const current = this.requireApproval(input.approvalId)
      if (current.status !== 'pending' && current.status !== 'approved') {
        throw new DurableExecutionError(
          current.status === 'consumed' ? 'APPROVAL_ALREADY_CONSUMED' : 'APPROVAL_INVALID_STATE',
          `Cannot editAndReapprove "${current.approvalId}" in status "${current.status}"`
        )
      }
      if (now >= current.originalDeadlineAt) {
        throw new DurableExecutionError(
          'APPROVAL_EXPIRED',
          `Approval "${current.approvalId}" passed originalDeadlineAt`
        )
      }

      this.store.db
        .prepare(
          `UPDATE approvals SET status = 'superseded', decided_at = ? WHERE approval_id = ?`
        )
        .run(now, current.approvalId)
      if (current.escalationTimerId) {
        this.timers.cancelTimer(current.escalationTimerId)
      }

      const newApprovalId = this.store.newId('apr')
      const newArgsHash = computeArgsHash(input.editedArgs)
      const expiresAt = Math.min(
        input.expiresAt ?? current.originalDeadlineAt,
        current.originalDeadlineAt
      )

      this.store.db
        .prepare(
          `INSERT INTO approvals (
            approval_id, tenant_id, run_id, step_id, op, target,
            args_hash, policy_version, config_revision, approver, status,
            decision_note, edited_args_json, escalation_timer_id,
            original_deadline_at, expires_at, escalation_level, max_escalations,
            timeout_action, created_at, decided_at, consumed_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'approved', ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, NULL)`
        )
        .run(
          newApprovalId,
          current.tenantId,
          current.runId,
          current.stepId,
          current.op,
          current.target,
          newArgsHash,
          nextPolicyVersion,
          current.configRevision,
          input.approver,
          input.decisionNote ?? null,
          JSON.stringify(input.editedArgs),
          current.originalDeadlineAt,
          expiresAt,
          current.escalationLevel,
          current.maxEscalations,
          current.timeoutAction,
          now,
          now
        )

      this.store.appendJournal({
        runId: current.runId,
        eventType: 'approval_edited_and_reapproved',
        stepId: current.stepId,
        summary: `Approval ${current.approvalId} superseded by ${newApprovalId} (edited by ${input.approver})`,
        payload: {
          supersededApprovalId: current.approvalId,
          newApprovalId,
          newArgsHash,
          approver: input.approver
        }
      })

      return this.requireApproval(newApprovalId)
    })
  }

  /**
   * Human control 3: `reject` cancels escalation timer and optionally
   * transitions the parked run to a terminal/compensating state.
   */
  reject(input: RejectInput): ApprovalRecord {
    return this.store.transaction(() => {
      const approval = this.requireApproval(input.approvalId)
      if (approval.status !== 'pending' && approval.status !== 'approved') {
        throw new DurableExecutionError(
          approval.status === 'consumed' ? 'APPROVAL_ALREADY_CONSUMED' : 'APPROVAL_INVALID_STATE',
          `Cannot reject approval "${approval.approvalId}" in status "${approval.status}"`
        )
      }
      const now = this.store.now()
      this.store.db
        .prepare(
          `UPDATE approvals
           SET status = 'rejected', approver = ?, decision_note = ?, decided_at = ?
           WHERE approval_id = ?`
        )
        .run(input.approver, input.reason, now, approval.approvalId)
      if (approval.escalationTimerId) {
        this.timers.cancelTimer(approval.escalationTimerId)
      }

      const targetState: DurableRunState | undefined = input.transitionToState
      if (targetState) {
        this.store.transitionRun({
          runId: approval.runId,
          toState: targetState,
          eventType: 'approval_rejected',
          stepId: approval.stepId,
          systemOverride: true,
          lastError: input.reason,
          summary: `Approval ${approval.approvalId} rejected by ${input.approver}: ${input.reason}`,
          payload: { approvalId: approval.approvalId, approver: input.approver, reason: input.reason }
        })
      } else {
        this.store.appendJournal({
          runId: approval.runId,
          eventType: 'approval_rejected',
          stepId: approval.stepId,
          summary: `Approval ${approval.approvalId} rejected by ${input.approver}: ${input.reason}`,
          payload: { approvalId: approval.approvalId, approver: input.approver, reason: input.reason }
        })
      }
      return this.requireApproval(approval.approvalId)
    })
  }

  /**
   * Human control 4: `timeout` — NEVER auto-approves on timeout!
   * Either escalates (preserving `originalDeadlineAt` unchanged) OR fails
   * closed to `EXPIRED`.
   */
  handleTimeout(
    approvalId: string,
    nowMs?: number,
    options?: { escalationWindowMs?: number }
  ): HandleTimeoutResult {
    return this.store.transaction(() => {
      const approval = this.requireApproval(approvalId)
      if (approval.status !== 'pending') {
        return { action: 'noop' as const, approval, nextTimerId: null }
      }

      const now = nowMs ?? this.store.now()
      if (approval.escalationTimerId) {
        this.timers.cancelTimer(approval.escalationTimerId)
      }

      const canEscalate =
        approval.timeoutAction === 'escalate' &&
        approval.escalationLevel < approval.maxEscalations &&
        now < approval.originalDeadlineAt

      if (canEscalate) {
        const escalationWindowMs = Math.max(1000, options?.escalationWindowMs ?? 60_000)
        const nextLevel = approval.escalationLevel + 1
        // Always cap next window at the preserved immutable originalDeadlineAt!
        const nextExpiresAt = Math.min(approval.originalDeadlineAt, now + escalationWindowMs)
        const nextTimer = this.timers.scheduleTimer({
          runId: approval.runId,
          tenantId: approval.tenantId,
          kind: 'approval_timeout',
          wakeAt: nextExpiresAt,
          payloadRef: approval.approvalId
        })

        this.store.db
          .prepare(
            `UPDATE approvals
             SET escalation_level = ?, expires_at = ?, escalation_timer_id = ?
             WHERE approval_id = ? AND status = 'pending'`
          )
          .run(nextLevel, nextExpiresAt, nextTimer.timerId, approval.approvalId)

        this.store.appendJournal({
          runId: approval.runId,
          eventType: 'approval_escalated',
          stepId: approval.stepId,
          summary: `Approval ${approval.approvalId} timed out -> escalated to level ${nextLevel} (original deadline preserved)`,
          payload: {
            approvalId: approval.approvalId,
            escalationLevel: nextLevel,
            originalDeadlineAt: approval.originalDeadlineAt,
            nextExpiresAt,
            nextTimerId: nextTimer.timerId
          }
        })

        return {
          action: 'escalated' as const,
          approval: this.requireApproval(approval.approvalId),
          nextTimerId: nextTimer.timerId
        }
      }

      // Fail closed: mark expired and transition run to EXPIRED (never auto-approve!)
      this.store.db
        .prepare(
          `UPDATE approvals
           SET status = 'expired', decision_note = 'timeout_fail_closed', decided_at = ?
           WHERE approval_id = ? AND status = 'pending'`
        )
        .run(now, approval.approvalId)

      const run = this.store.requireRun(approval.runId)
      if (run.state !== 'EXPIRED' && run.state !== 'CANCELLED' && run.state !== 'COMPLETED' && run.state !== 'FAILED') {
        this.store.transitionRun({
          runId: approval.runId,
          toState: 'EXPIRED',
          eventType: 'approval_expired_fail_closed',
          stepId: approval.stepId,
          systemOverride: true,
          lastError: `Approval ${approval.approvalId} timed out (fail-closed EXPIRED)`,
          summary: `Approval ${approval.approvalId} expired fail-closed; never auto-approved`,
          payload: {
            approvalId: approval.approvalId,
            originalDeadlineAt: approval.originalDeadlineAt,
            escalationLevel: approval.escalationLevel
          }
        })
      }

      return {
        action: 'expired' as const,
        approval: this.requireApproval(approval.approvalId),
        nextTimerId: null
      }
    })
  }

  /**
   * Atomically verifies binding, single-use status, expiry, and CHECK 2
   * execution-time drift guard, then consumes the approval and cancels its
   * associated escalation timer. Intended to run inside the ToolGateway
   * transaction immediately before mutation dispatch.
   */
  verifyAndConsumeApproval(input: VerifyAndConsumeApprovalInput): ApprovalRecord {
    const now = this.store.now()
    const approval = this.requireApproval(input.approvalId)

    if (approval.status === 'consumed') {
      throw new DurableExecutionError(
        'APPROVAL_ALREADY_CONSUMED',
        `Single-use approval "${approval.approvalId}" was already consumed at ${approval.consumedAt}`,
        { approvalId: approval.approvalId, consumedAt: approval.consumedAt }
      )
    }
    if (approval.status !== 'approved') {
      throw new DurableExecutionError(
        'APPROVAL_INVALID_STATE',
        `Approval "${approval.approvalId}" is "${approval.status}", expected "approved"`,
        { approvalId: approval.approvalId, status: approval.status }
      )
    }

    this.assertBindingMatches(approval, input)

    if (now >= approval.expiresAt || now >= approval.originalDeadlineAt) {
      throw new DurableExecutionError(
        'APPROVAL_EXPIRED',
        `Approval "${approval.approvalId}" expired before execution`,
        { approvalId: approval.approvalId, expiresAt: approval.expiresAt, originalDeadlineAt: approval.originalDeadlineAt, now }
      )
    }

    if (input.liveContext) {
      const drift = evaluateDriftGuard(
        'CHECK_2_EXECUTION',
        {
          configRevision: approval.configRevision,
          policyVersion: approval.policyVersion,
          metricThresholds: input.driftBaseline?.metricThresholds,
          requiredPolicyFlags: input.driftBaseline?.requiredPolicyFlags
        },
        input.liveContext,
        now
      )
      if (!drift.ok) {
        // Throw DRIFT_ABORT without consuming approval; caller persists drift metric + journal outside rollback!
        throw new DurableExecutionError(
          'DRIFT_ABORT',
          `CHECK 2 (execution-time) drift guard aborted "${approval.approvalId}": ${drift.reasons.join('; ')}`,
          { approvalId: approval.approvalId, stage: drift.stage, reasons: drift.reasons }
        )
      }
    }

    const info = this.store.db
      .prepare(
        `UPDATE approvals
         SET status = 'consumed', consumed_at = ?
         WHERE approval_id = ? AND status = 'approved'`
      )
      .run(now, approval.approvalId)
    if (info.changes !== 1) {
      throw new DurableExecutionError(
        'APPROVAL_ALREADY_CONSUMED',
        `Approval "${approval.approvalId}" could not be atomically consumed (already used)`
      )
    }

    if (approval.escalationTimerId) {
      this.timers.cancelTimer(approval.escalationTimerId)
    }

    this.store.appendJournal({
      runId: approval.runId,
      eventType: 'approval_consumed',
      stepId: approval.stepId,
      summary: `Consumed single-use approval ${approval.approvalId}`,
      payload: {
        approvalId: approval.approvalId,
        argsHash: approval.argsHash,
        policyVersion: approval.policyVersion
      }
    })

    return this.requireApproval(approval.approvalId)
  }
}
