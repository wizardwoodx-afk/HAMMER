/**
 * Verify-then-Compensate idempotent rollback coordinator routed through the
 * exact same `ToolGateway` (inheriting Wall 1 fencing, Wall 2 conflict
 * blocking, payload-bound idempotency, and live kill-switches).
 *
 * Irreversible actions (e.g. sent emails, destructive drops) are NEVER
 * auto-rolled-back; they immediately halt the workflow into `NEEDS_HUMAN`.
 */
import type { DurableControlStore } from './store'
import type { ToolGateway } from './toolGateway'
import {
  DurableExecutionError,
  type CompensationActionRecord,
  type CompensationStatus,
  type ToolMutationRecord
} from './types'

interface RawCompensationRow {
  comp_id: string
  run_id: string
  tenant_id: string
  mutation_id: string
  compensate_op: string | null
  target: string
  irreversible: number
  status: CompensationStatus
  verify_result_json: string | null
  compensation_mutation_id: string | null
  error: string | null
  created_at: number
  updated_at: number
}

function mapCompensation(row: RawCompensationRow): CompensationActionRecord {
  return {
    compId: row.comp_id,
    runId: row.run_id,
    tenantId: row.tenant_id,
    mutationId: row.mutation_id,
    compensateOp: row.compensate_op,
    target: row.target,
    irreversible: row.irreversible === 1,
    status: row.status,
    verifyResult: row.verify_result_json !== null ? JSON.parse(row.verify_result_json) : undefined,
    compensationMutationId: row.compensation_mutation_id,
    error: row.error,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  }
}

export interface CompensationPlanItem {
  mutationId: string
  compensateOp?: string
  target?: string
  compensationPayload?: unknown
  irreversible?: boolean
  verify: (mutation: ToolMutationRecord) => Promise<'present' | 'absent' | 'unknown'>
  executeCompensation?: (ctx: {
    mutationId: string
    idempotencyKey: string
    payload: unknown
    originalMutation: ToolMutationRecord
  }) => Promise<{ result: unknown; externalRef?: string }>
}

export interface CompensateRunInput {
  runId: string
  tenantId: string
  fenceTok: number
  reason: string
  scheduleId?: string
  finalState?: 'CANCELLED' | 'FAILED' | 'COMPLETED'
  actions: readonly CompensationPlanItem[]
}

export interface CompensateRunResult {
  outcome: 'COMPENSATED' | 'NEEDS_HUMAN'
  actions: CompensationActionRecord[]
  haltedAtMutationId: string | null
}

export class CompensationCoordinator {
  constructor(
    private readonly store: DurableControlStore,
    private readonly gateway: ToolGateway
  ) {}

  listCompensations(runId: string): CompensationActionRecord[] {
    const rows = this.store.db
      .prepare(`SELECT * FROM compensation_actions WHERE run_id = ? ORDER BY created_at ASC`)
      .all(runId) as RawCompensationRow[]
    return rows.map(mapCompensation)
  }

  private recordAction(input: {
    runId: string
    tenantId: string
    mutationId: string
    compensateOp: string | null
    target: string
    irreversible: boolean
    status: CompensationStatus
    verifyResult?: unknown
    compensationMutationId?: string | null
    error?: string | null
  }): CompensationActionRecord {
    const now = this.store.now()
    const compId = this.store.newId('cmp')
    this.store.db
      .prepare(
        `INSERT INTO compensation_actions (
          comp_id, run_id, tenant_id, mutation_id, compensate_op, target,
          irreversible, status, verify_result_json, compensation_mutation_id,
          error, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        compId,
        input.runId,
        input.tenantId,
        input.mutationId,
        input.compensateOp,
        input.target,
        input.irreversible ? 1 : 0,
        input.status,
        input.verifyResult !== undefined ? JSON.stringify(input.verifyResult) : null,
        input.compensationMutationId ?? null,
        input.error ?? null,
        now,
        now
      )
    const row = this.store.db
      .prepare(`SELECT * FROM compensation_actions WHERE comp_id = ?`)
      .get(compId) as RawCompensationRow
    return mapCompensation(row)
  }

  /**
   * Executes LIFO verify-then-compensate rollback via `ToolGateway`.
   * Halts into `NEEDS_HUMAN` for any irreversible action, unknown verify state,
   * or gateway block (other than `STALE_FENCE`, which rethrows immediately).
   */
  async compensateRun(input: CompensateRunInput): Promise<CompensateRunResult> {
    const run = this.store.assertFence(input.runId, input.fenceTok)

    if (run.state !== 'COMPENSATING') {
      this.store.transitionRun({
        runId: input.runId,
        toState: 'COMPENSATING',
        eventType: 'compensation_started',
        fenceTok: input.fenceTok,
        summary: `Started verify-then-compensate rollback: ${input.reason}`,
        payload: { reason: input.reason, actionCount: input.actions.length }
      })
    }

    const recorded: CompensationActionRecord[] = []
    const reversed = [...input.actions].reverse()

    for (const item of reversed) {
      const mutation = this.gateway.getMutation(item.mutationId)
      if (!mutation || mutation.runId !== input.runId) {
        const failed = this.recordAction({
          runId: input.runId,
          tenantId: input.tenantId,
          mutationId: item.mutationId,
          compensateOp: item.compensateOp ?? null,
          target: item.target ?? 'unknown',
          irreversible: Boolean(item.irreversible),
          status: 'failed',
          error: `Mutation "${item.mutationId}" not found for run "${input.runId}"`
        })
        recorded.push(failed)
        this.store.transitionRun({
          runId: input.runId,
          toState: 'NEEDS_HUMAN',
          eventType: 'compensation_halted_needs_human',
          fenceTok: input.fenceTok,
          lastError: failed.error,
          summary: `Compensation halted to NEEDS_HUMAN: missing mutation ${item.mutationId}`,
          payload: { mutationId: item.mutationId }
        })
        return { outcome: 'NEEDS_HUMAN', actions: recorded, haltedAtMutationId: item.mutationId }
      }

      const target = item.target ?? mutation.target
      const irreversible = Boolean(item.irreversible || mutation.irreversible)
      const compensateOp = item.compensateOp ?? `compensate:${mutation.op}`

      if (irreversible) {
        const halted = this.recordAction({
          runId: input.runId,
          tenantId: input.tenantId,
          mutationId: mutation.mutationId,
          compensateOp: null,
          target,
          irreversible: true,
          status: 'needs_human',
          error: `Irreversible action "${mutation.op}" on "${target}" cannot be auto-compensated`
        })
        recorded.push(halted)
        this.store.transitionRun({
          runId: input.runId,
          toState: 'NEEDS_HUMAN',
          eventType: 'compensation_irreversible_halts_to_needs_human',
          fenceTok: input.fenceTok,
          stepId: mutation.stepId,
          lastError: halted.error,
          summary: `Irreversible action ${mutation.op} on ${target} halted to NEEDS_HUMAN`,
          payload: { mutationId: mutation.mutationId, op: mutation.op, target }
        })
        return { outcome: 'NEEDS_HUMAN', actions: recorded, haltedAtMutationId: mutation.mutationId }
      }

      // Step 1: Verify external state before attempting compensation.
      const verifyOutcome = await item.verify(mutation)
      if (verifyOutcome === 'absent') {
        const skipped = this.recordAction({
          runId: input.runId,
          tenantId: input.tenantId,
          mutationId: mutation.mutationId,
          compensateOp,
          target,
          irreversible: false,
          status: 'verified_absent',
          verifyResult: { state: 'absent' }
        })
        recorded.push(skipped)
        this.store.appendJournal({
          runId: input.runId,
          eventType: 'compensation_verified_absent',
          stepId: mutation.stepId,
          fenceTok: input.fenceTok,
          summary: `Verified ${mutation.op} on ${target} absent; skipped compensation`,
          payload: { mutationId: mutation.mutationId }
        })
        continue
      }

      if (verifyOutcome === 'unknown' || !item.executeCompensation) {
        const errMsg =
          verifyOutcome === 'unknown'
            ? `Verification returned UNKNOWN for ${mutation.op} on ${target}`
            : `No compensation handler provided for ${mutation.op} on ${target}`
        const halted = this.recordAction({
          runId: input.runId,
          tenantId: input.tenantId,
          mutationId: mutation.mutationId,
          compensateOp,
          target,
          irreversible: false,
          status: 'needs_human',
          verifyResult: { state: verifyOutcome },
          error: errMsg
        })
        recorded.push(halted)
        this.store.transitionRun({
          runId: input.runId,
          toState: 'NEEDS_HUMAN',
          eventType: 'compensation_halted_needs_human',
          fenceTok: input.fenceTok,
          stepId: mutation.stepId,
          lastError: errMsg,
          summary: `Compensation halted to NEEDS_HUMAN: ${errMsg}`,
          payload: { mutationId: mutation.mutationId, verifyOutcome }
        })
        return { outcome: 'NEEDS_HUMAN', actions: recorded, haltedAtMutationId: mutation.mutationId }
      }

      // Step 2: Execute idempotent compensation through the SAME ToolGateway.
      try {
        const execFn = item.executeCompensation
        const compResult = await this.gateway.executeMutation({
          runId: input.runId,
          tenantId: input.tenantId,
          stepId: `${mutation.stepId}:compensate`,
          op: compensateOp,
          target,
          payload: item.compensationPayload ?? { compensatesMutationId: mutation.mutationId },
          fenceTok: input.fenceTok,
          scheduleId: input.scheduleId,
          execute: (ctx) =>
            execFn({
              mutationId: ctx.mutationId,
              idempotencyKey: ctx.idempotencyKey,
              payload: ctx.payload,
              originalMutation: mutation
            })
        })

        const done = this.recordAction({
          runId: input.runId,
          tenantId: input.tenantId,
          mutationId: mutation.mutationId,
          compensateOp,
          target,
          irreversible: false,
          status: 'compensated',
          verifyResult: { state: 'present' },
          compensationMutationId: compResult.mutation.mutationId
        })
        recorded.push(done)
      } catch (err: unknown) {
        if (err instanceof DurableExecutionError && err.code === 'STALE_FENCE') {
          throw err
        }
        const errMsg = err instanceof Error ? err.message : String(err)
        const halted = this.recordAction({
          runId: input.runId,
          tenantId: input.tenantId,
          mutationId: mutation.mutationId,
          compensateOp,
          target,
          irreversible: false,
          status: 'needs_human',
          verifyResult: { state: 'present' },
          error: errMsg
        })
        recorded.push(halted)
        this.store.transitionRun({
          runId: input.runId,
          toState: 'NEEDS_HUMAN',
          eventType: 'compensation_halted_needs_human',
          fenceTok: input.fenceTok,
          stepId: mutation.stepId,
          lastError: errMsg,
          summary: `Compensation gateway call halted to NEEDS_HUMAN: ${errMsg}`,
          payload: { mutationId: mutation.mutationId, error: errMsg }
        })
        return { outcome: 'NEEDS_HUMAN', actions: recorded, haltedAtMutationId: mutation.mutationId }
      }
    }

    this.store.transitionRun({
      runId: input.runId,
      toState: input.finalState ?? 'CANCELLED',
      eventType: 'compensation_completed',
      fenceTok: input.fenceTok,
      summary: `Verify-then-compensate completed cleanly (${recorded.length} action(s))`,
      payload: { reason: input.reason, count: recorded.length }
    })

    return { outcome: 'COMPENSATED', actions: recorded, haltedAtMutationId: null }
  }
}
