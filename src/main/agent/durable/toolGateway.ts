/**
 * Sole Durably Serialized Tool Gateway (Wall 2).
 *
 * Every side-effecting tool mutation must flow through this gateway:
 * - Enforces Wall 1 fencing (`fence_tok`) on every send.
 * - Enforces payload-bound idempotency keys `idem(runId, op, target, payloadHash)`.
 * - Persists `PREPARED -> DISPATCHED -> CONFIRMED | UNKNOWN` in `tool_mutations`.
 * - Blocks conflicting mutations on the same `(tenantId, target)` while an
 *   earlier command is `DISPATCHED` or `UNKNOWN`.
 * - Optionally verifies & atomically consumes a single-use approval and runs
 *   CHECK 2 (execution-time) drift guard immediately before dispatch.
 * - Enforces scoped kill-switches (`pauseRun`, `freezeSchedule`,
 *   `haltAllMutations`) directly against SQLite with zero redeploy.
 */
import {
  ApprovalManager,
  computeArgsHash,
  evaluateDriftGuard,
  type DriftBaseline,
  type DriftLiveContext
} from './driftGuard'
import {
  computeIdempotencyKey,
  computePayloadHash,
  type DurableControlStore
} from './store'
import {
  DurableExecutionError,
  type KillSwitchRecord,
  type KillSwitchScope,
  type ToolMutationRecord,
  type ToolMutationStatus
} from './types'

interface RawMutationRow {
  mutation_id: string
  run_id: string
  tenant_id: string
  step_id: string
  op: string
  target: string
  payload_hash: string
  idempotency_key: string
  payload_json: string
  status: ToolMutationStatus
  irreversible: number
  external_ref: string | null
  result_json: string | null
  error: string | null
  fence_tok: number
  approval_id: string | null
  attempts: number
  created_at: number
  updated_at: number
}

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

function mapMutation(row: RawMutationRow): ToolMutationRecord {
  return {
    mutationId: row.mutation_id,
    runId: row.run_id,
    tenantId: row.tenant_id,
    stepId: row.step_id,
    op: row.op,
    target: row.target,
    payloadHash: row.payload_hash,
    idempotencyKey: row.idempotency_key,
    payload: JSON.parse(row.payload_json),
    status: row.status,
    irreversible: row.irreversible === 1,
    externalRef: row.external_ref,
    result: row.result_json !== null ? JSON.parse(row.result_json) : undefined,
    error: row.error,
    fenceTok: row.fence_tok,
    approvalId: row.approval_id,
    attempts: row.attempts,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  }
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

export const GLOBAL_MUTATIONS_TARGET = '*'

export interface ExecutionDriftCheck {
  policyVersion?: string
  baseline?: Omit<DriftBaseline, 'configRevision' | 'policyVersion'>
  liveContext: DriftLiveContext
}

export interface ExecuteMutationInput<T> {
  runId: string
  tenantId: string
  stepId: string
  op: string
  target: string
  payload: unknown
  fenceTok: number
  irreversible?: boolean
  scheduleId?: string
  approval?: {
    approvalId: string
    policyVersion: string
  }
  driftCheck?: ExecutionDriftCheck
  execute: (ctx: {
    mutationId: string
    idempotencyKey: string
    payload: unknown
  }) => Promise<{ result: T; externalRef?: string }>
}

export interface ExecuteMutationResult<T> {
  replayed: boolean
  status: 'CONFIRMED'
  mutation: ToolMutationRecord
  result: T
}

export class ToolGateway {
  private readonly approvals: ApprovalManager

  constructor(
    private readonly store: DurableControlStore,
    approvals?: ApprovalManager
  ) {
    this.approvals = approvals ?? new ApprovalManager(store)
  }

  // -------------------------------------------------------------------------
  // Scoped Kill-Switches (zero-redeploy SQLite enforcement)
  // -------------------------------------------------------------------------

  private setKillSwitch(
    scope: KillSwitchScope,
    targetId: string,
    reason: string,
    activatedBy: string
  ): KillSwitchRecord {
    const now = this.store.now()
    const switchId = this.store.newId('ksw')
    this.store.db
      .prepare(
        `INSERT INTO kill_switches (
          switch_id, scope, target_id, reason, active, activated_by, activated_at, cleared_at
        ) VALUES (?, ?, ?, ?, 1, ?, ?, NULL)
        ON CONFLICT(scope, target_id) DO UPDATE SET
          reason = excluded.reason,
          active = 1,
          activated_by = excluded.activated_by,
          activated_at = excluded.activated_at,
          cleared_at = NULL`
      )
      .run(switchId, scope, targetId, reason, activatedBy, now)

    const row = this.store.db
      .prepare(`SELECT * FROM kill_switches WHERE scope = ? AND target_id = ?`)
      .get(scope, targetId) as RawKillSwitchRow
    return mapKillSwitch(row)
  }

  private clearKillSwitch(scope: KillSwitchScope, targetId: string): boolean {
    const info = this.store.db
      .prepare(
        `UPDATE kill_switches
         SET active = 0, cleared_at = ?
         WHERE scope = ? AND target_id = ? AND active = 1`
      )
      .run(this.store.now(), scope, targetId)
    return info.changes === 1
  }

  pauseRun(runId: string, reason: string, activatedBy = 'operator'): KillSwitchRecord {
    return this.setKillSwitch('run', runId, reason, activatedBy)
  }

  resumeRun(runId: string): boolean {
    return this.clearKillSwitch('run', runId)
  }

  freezeSchedule(scheduleId: string, reason: string, activatedBy = 'operator'): KillSwitchRecord {
    return this.setKillSwitch('schedule', scheduleId, reason, activatedBy)
  }

  unfreezeSchedule(scheduleId: string): boolean {
    return this.clearKillSwitch('schedule', scheduleId)
  }

  haltAllMutations(reason: string, activatedBy = 'operator'): KillSwitchRecord {
    return this.setKillSwitch('global_mutations', GLOBAL_MUTATIONS_TARGET, reason, activatedBy)
  }

  resumeAllMutations(): boolean {
    return this.clearKillSwitch('global_mutations', GLOBAL_MUTATIONS_TARGET)
  }

  getActiveKillSwitches(): KillSwitchRecord[] {
    const rows = this.store.db
      .prepare(`SELECT * FROM kill_switches WHERE active = 1 ORDER BY activated_at ASC`)
      .all() as RawKillSwitchRow[]
    return rows.map(mapKillSwitch)
  }

  findBlockingKillSwitch(runId: string, scheduleId?: string): KillSwitchRecord | null {
    const rows = this.getActiveKillSwitches()
    for (const sw of rows) {
      if (sw.scope === 'global_mutations' && sw.targetId === GLOBAL_MUTATIONS_TARGET) {
        return sw
      }
      if (sw.scope === 'run' && sw.targetId === runId) {
        return sw
      }
      if (scheduleId && sw.scope === 'schedule' && sw.targetId === scheduleId) {
        return sw
      }
    }
    return null
  }

  private assertNotKilled(runId: string, scheduleId?: string): void {
    const blocking = this.findBlockingKillSwitch(runId, scheduleId)
    if (blocking) {
      throw new DurableExecutionError(
        'KILL_SWITCH_ACTIVE',
        `Gateway blocked mutation: kill-switch "${blocking.scope}:${blocking.targetId}" active (${blocking.reason})`,
        {
          switchId: blocking.switchId,
          scope: blocking.scope,
          targetId: blocking.targetId,
          reason: blocking.reason
        }
      )
    }
  }

  // -------------------------------------------------------------------------
  // Mutation Inspection & Reconciliation
  // -------------------------------------------------------------------------

  getMutation(mutationId: string): ToolMutationRecord | null {
    const row = this.store.db
      .prepare(`SELECT * FROM tool_mutations WHERE mutation_id = ?`)
      .get(mutationId) as RawMutationRow | undefined
    return row ? mapMutation(row) : null
  }

  getMutationByIdempotencyKey(idempotencyKey: string): ToolMutationRecord | null {
    const row = this.store.db
      .prepare(`SELECT * FROM tool_mutations WHERE idempotency_key = ?`)
      .get(idempotencyKey) as RawMutationRow | undefined
    return row ? mapMutation(row) : null
  }

  listMutations(filter?: {
    runId?: string
    tenantId?: string
    target?: string
    status?: ToolMutationStatus
  }): ToolMutationRecord[] {
    const clauses: string[] = []
    const params: unknown[] = []
    if (filter?.runId) {
      clauses.push('run_id = ?')
      params.push(filter.runId)
    }
    if (filter?.tenantId) {
      clauses.push('tenant_id = ?')
      params.push(filter.tenantId)
    }
    if (filter?.target) {
      clauses.push('target = ?')
      params.push(filter.target)
    }
    if (filter?.status) {
      clauses.push('status = ?')
      params.push(filter.status)
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : ''
    const rows = this.store.db
      .prepare(`SELECT * FROM tool_mutations ${where} ORDER BY created_at ASC`)
      .all(...params) as RawMutationRow[]
    return rows.map(mapMutation)
  }

  hasBlockingMutation(tenantId: string, target: string, excludeMutationId?: string): ToolMutationRecord | null {
    const row = excludeMutationId
      ? (this.store.db
          .prepare(
            `SELECT * FROM tool_mutations
             WHERE tenant_id = ? AND target = ? AND status IN ('DISPATCHED', 'UNKNOWN')
               AND mutation_id != ?
             ORDER BY created_at ASC LIMIT 1`
          )
          .get(tenantId, target, excludeMutationId) as RawMutationRow | undefined)
      : (this.store.db
          .prepare(
            `SELECT * FROM tool_mutations
             WHERE tenant_id = ? AND target = ? AND status IN ('DISPATCHED', 'UNKNOWN')
             ORDER BY created_at ASC LIMIT 1`
          )
          .get(tenantId, target) as RawMutationRow | undefined)
    return row ? mapMutation(row) : null
  }

  /**
   * Reconciles an `UNKNOWN` or `DISPATCHED` mutation once external state has
   * been verified. Protected by Wall 1 `fence_tok`.
   */
  reconcileMutation(
    mutationId: string,
    fenceTok: number,
    resolution:
      | { status: 'CONFIRMED'; result?: unknown; externalRef?: string }
      | { status: 'UNKNOWN'; error: string }
  ): ToolMutationRecord {
    try {
      return this.store.transaction(() => {
        const mutation = this.getMutation(mutationId)
        if (!mutation) {
          throw new DurableExecutionError('MUTATION_NOT_FOUND', `Mutation "${mutationId}" not found`)
        }
        this.store.assertFenceInTransaction(mutation.runId, fenceTok)
        const now = this.store.now()
        if (resolution.status === 'CONFIRMED') {
          this.store.db
            .prepare(
              `UPDATE tool_mutations
               SET status = 'CONFIRMED', result_json = ?, external_ref = ?,
                   error = NULL, fence_tok = ?, updated_at = ?
               WHERE mutation_id = ? AND status IN ('DISPATCHED', 'UNKNOWN')`
            )
            .run(
              JSON.stringify(resolution.result ?? null),
              resolution.externalRef ?? mutation.externalRef,
              fenceTok,
              now,
              mutationId
            )
        } else {
          this.store.db
            .prepare(
              `UPDATE tool_mutations
               SET status = 'UNKNOWN', error = ?, fence_tok = ?, updated_at = ?
               WHERE mutation_id = ? AND status IN ('DISPATCHED', 'UNKNOWN')`
            )
            .run(resolution.error, fenceTok, now, mutationId)
        }
        this.store.appendJournal({
          runId: mutation.runId,
          eventType: `mutation_reconciled_${resolution.status.toLowerCase()}`,
          stepId: mutation.stepId,
          fenceTok,
          summary: `Reconciled mutation ${mutationId} -> ${resolution.status}`,
          payload: { mutationId, status: resolution.status }
        })
        return this.getMutation(mutationId)!
      })
    } catch (err: unknown) {
      if (err instanceof DurableExecutionError && err.code === 'STALE_FENCE') {
        this.store.incrementMetric('stale_fence_rejects', 1)
      }
      throw err
    }
  }

  // -------------------------------------------------------------------------
  // Wall 2 Durably Serialized Execution
  // -------------------------------------------------------------------------

  async executeMutation<T>(input: ExecuteMutationInput<T>): Promise<ExecuteMutationResult<T>> {
    // 1. Live kill-switch check (zero redeploy)
    this.assertNotKilled(input.runId, input.scheduleId)

    // 2. Wall 1 fence check
    this.store.assertFence(input.runId, input.fenceTok)

    const payloadHash = computePayloadHash(input.payload)
    const argsHash = computeArgsHash(input.payload)
    const idempotencyKey = computeIdempotencyKey(input.runId, input.op, input.target, payloadHash)

    let replayedResult: ExecuteMutationResult<T> | null = null
    let mutationId = ''

    try {
      // 3. Atomic Wall 2 prepare + conflict check + approval consume + CHECK 2 drift + dispatch
      this.store.transaction(() => {
        this.assertNotKilled(input.runId, input.scheduleId)
        const run = this.store.assertFenceInTransaction(input.runId, input.fenceTok)

        const existing = this.getMutationByIdempotencyKey(idempotencyKey)
        if (existing) {
          if (existing.payloadHash !== payloadHash) {
            throw new DurableExecutionError(
              'IDEMPOTENCY_CONFLICT',
              `Mutation idempotency key "${idempotencyKey}" bound to a different payload hash`,
              { idempotencyKey, existingHash: existing.payloadHash, payloadHash }
            )
          }
          if (existing.status === 'CONFIRMED') {
            replayedResult = {
              replayed: true,
              status: 'CONFIRMED',
              mutation: existing,
              result: existing.result as T
            }
            return
          }
          if (existing.status === 'DISPATCHED' || existing.status === 'UNKNOWN') {
            throw new DurableExecutionError(
              'MUTATION_IN_DOUBT',
              `Mutation "${existing.mutationId}" is ${existing.status}; reconcile before retry`,
              { mutationId: existing.mutationId, status: existing.status, idempotencyKey }
            )
          }
        }

        // Wall 2: Block conflicting mutations on the same (tenantId, target)
        // while an earlier command is DISPATCHED or UNKNOWN.
        const blocker = this.hasBlockingMutation(input.tenantId, input.target, existing?.mutationId)
        if (blocker) {
          throw new DurableExecutionError(
            'CONFLICTING_MUTATION_IN_FLIGHT',
            `Wall 2 blocked "${input.op}" on "${input.target}": mutation "${blocker.mutationId}" (${blocker.op}) is ${blocker.status}`,
            {
              target: input.target,
              blockedOp: input.op,
              blockerMutationId: blocker.mutationId,
              blockerOp: blocker.op,
              blockerStatus: blocker.status
            }
          )
        }

        // CHECK 2 (execution-time) drift guard + atomic single-use approval consume
        if (input.approval) {
          this.approvals.verifyAndConsumeApproval({
            approvalId: input.approval.approvalId,
            tenantId: input.tenantId,
            runId: input.runId,
            stepId: input.stepId,
            argsHash,
            policyVersion: input.approval.policyVersion,
            driftBaseline: input.driftCheck?.baseline,
            liveContext: input.driftCheck?.liveContext
          })
        } else if (input.driftCheck) {
          const drift = evaluateDriftGuard(
            'CHECK_2_EXECUTION',
            {
              configRevision: run.configRevision,
              policyVersion: input.driftCheck.policyVersion ?? 'default',
              metricThresholds: input.driftCheck.baseline?.metricThresholds,
              requiredPolicyFlags: input.driftCheck.baseline?.requiredPolicyFlags
            },
            input.driftCheck.liveContext,
            this.store.now()
          )
          if (!drift.ok) {
            throw new DurableExecutionError(
              'DRIFT_ABORT',
              `CHECK 2 (execution-time) drift guard aborted mutation "${input.op}" on "${input.target}": ${drift.reasons.join('; ')}`,
              { stage: drift.stage, reasons: drift.reasons, op: input.op, target: input.target }
            )
          }
        }

        const now = this.store.now()
        if (existing && existing.status === 'PREPARED') {
          mutationId = existing.mutationId
          this.store.db
            .prepare(
              `UPDATE tool_mutations
               SET status = 'DISPATCHED', fence_tok = ?, attempts = attempts + 1,
                   approval_id = COALESCE(?, approval_id), updated_at = ?
               WHERE mutation_id = ? AND status = 'PREPARED'`
            )
            .run(input.fenceTok, input.approval?.approvalId ?? null, now, mutationId)
        } else {
          mutationId = this.store.newId('mut')
          this.store.db
            .prepare(
              `INSERT INTO tool_mutations (
                mutation_id, run_id, tenant_id, step_id, op, target,
                payload_hash, idempotency_key, payload_json, status,
                irreversible, external_ref, result_json, error, fence_tok,
                approval_id, attempts, created_at, updated_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'PREPARED', ?, NULL, NULL, NULL, ?, ?, 1, ?, ?)`
            )
            .run(
              mutationId,
              input.runId,
              input.tenantId,
              input.stepId,
              input.op,
              input.target,
              payloadHash,
              idempotencyKey,
              JSON.stringify(input.payload ?? null),
              input.irreversible ? 1 : 0,
              input.fenceTok,
              input.approval?.approvalId ?? null,
              now,
              now
            )

          // Re-verify kill-switch + fence right at PREPARED -> DISPATCHED edge
          this.assertNotKilled(input.runId, input.scheduleId)
          this.store.assertFenceInTransaction(input.runId, input.fenceTok)

          this.store.db
            .prepare(
              `UPDATE tool_mutations
               SET status = 'DISPATCHED', updated_at = ?
               WHERE mutation_id = ? AND status = 'PREPARED'`
            )
            .run(now, mutationId)
        }

        this.store.appendJournal({
          runId: input.runId,
          eventType: 'mutation_dispatched',
          stepId: input.stepId,
          fenceTok: input.fenceTok,
          summary: `Gateway dispatched ${input.op} on ${input.target} (${mutationId})`,
          payload: {
            mutationId,
            idempotencyKey,
            op: input.op,
            target: input.target,
            irreversible: Boolean(input.irreversible)
          }
        })
      })
    } catch (err: unknown) {
      // Persist CHECK 2 drift abort & stale fence metrics OUTSIDE the rolled-back transaction!
      if (err instanceof DurableExecutionError && err.code === 'STALE_FENCE') {
        this.store.incrementMetric('stale_fence_rejects', 1)
      } else if (err instanceof DurableExecutionError && err.code === 'DRIFT_ABORT') {
        this.store.incrementMetric('drift_aborts', 1)
        this.store.appendJournal({
          runId: input.runId,
          eventType: 'drift_abort_check_2',
          stepId: input.stepId,
          fenceTok: input.fenceTok,
          summary: err.message,
          payload: { ...(err.details ?? {}), op: input.op, target: input.target }
        })
      }
      throw err
    }

    if (replayedResult) {
      return replayedResult
    }

    // 4. Execute side effect outside SQLite write lock
    try {
      const outcome = await input.execute({
        mutationId,
        idempotencyKey,
        payload: input.payload
      })

      const confirmed = this.store.transaction(() => {
        const now = this.store.now()
        this.store.db
          .prepare(
            `UPDATE tool_mutations
             SET status = 'CONFIRMED', result_json = ?, external_ref = ?,
                 error = NULL, updated_at = ?
             WHERE mutation_id = ? AND status = 'DISPATCHED'`
          )
          .run(
            JSON.stringify(outcome.result ?? null),
            outcome.externalRef ?? null,
            now,
            mutationId
          )
        this.store.appendJournal({
          runId: input.runId,
          eventType: 'mutation_confirmed',
          stepId: input.stepId,
          fenceTok: input.fenceTok,
          summary: `Gateway confirmed ${input.op} on ${input.target} (${mutationId})`,
          payload: { mutationId, externalRef: outcome.externalRef ?? null }
        })
        return this.getMutation(mutationId)!
      })

      return {
        replayed: false,
        status: 'CONFIRMED',
        mutation: confirmed,
        result: outcome.result
      }
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err)
      this.store.transaction(() => {
        const now = this.store.now()
        this.store.db
          .prepare(
            `UPDATE tool_mutations
             SET status = 'UNKNOWN', error = ?, updated_at = ?
             WHERE mutation_id = ? AND status = 'DISPATCHED'`
          )
          .run(message, now, mutationId)
        this.store.appendJournal({
          runId: input.runId,
          eventType: 'mutation_unknown',
          stepId: input.stepId,
          fenceTok: input.fenceTok,
          summary: `Gateway marked ${input.op} on ${input.target} UNKNOWN (${mutationId}): ${message}`,
          payload: { mutationId, error: message }
        })
      })
      throw new DurableExecutionError(
        'MUTATION_OUTCOME_UNKNOWN',
        `Mutation "${mutationId}" (${input.op} on ${input.target}) outcome is UNKNOWN: ${message}`,
        { mutationId, idempotencyKey, target: input.target, originalError: message }
      )
    }
  }
}
