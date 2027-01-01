/**
 * The ordered checkout gate: a deterministic sequence of required checks that
 * a purchase must pass, in order, before it can execute.
 *
 * The plan is policy. Steps run one at a time, exactly once, in the declared
 * order, and the gate refuses any attempt to cheat the order with typed
 * reasons:
 *
 *  - `step_unknown`            - the id is not in this plan.
 *  - `step_out_of_order`       - a later (non-terminal) step was attempted
 *                                while an earlier one is still required.
 *  - `step_skipped`            - the terminal `execute` step was attempted
 *                                while required checks are still pending -
 *                                the dangerous case: buying without checking.
 *  - `step_already_executed`   - a step with a recorded verdict was attempted
 *                                again (a hold is the one exception: it is
 *                                resolved through the approval flow, not by
 *                                re-advancing the gate).
 *  - `run_terminated`          - the run already denied or allowed; nothing
 *                                advances past a terminal verdict.
 *
 * Every step's verdict (pass / deny / hold, its reason, deny code and time) is
 * appended to the run trail; the trail is what the receipt ledger records, so
 * the ordered path that produced a verdict is auditable forever.
 *
 * A deny is terminal and fail-closed: later steps never run. A hold pauses the
 * run (the human inbox owns the decision); the gate never mints a second
 * approval for the same checkout - a re-check that would hold again is mapped
 * to a deny by the approval step itself.
 */
import { newId } from '../../util'
import { CommerceGateError } from './errors'
import { assertCheckoutIntent, type CheckoutIntent } from './checkoutIntent'
import type { Receipt, ReceiptStepRecord } from './receiptLedger'
import { ALLOW_REASON, DENY_REASONS, HOLD_REASON, type CommerceDenyCode, type CommerceVerdict } from './verdict'
import { canonicalJson, sha256Hex } from './receiptChain'
import type { CommerceClock, CommerceGateLogger, CommerceIdFactory } from './ports'

/** The terminal step id every plan must end with (clearance to execute). */
export const TERMINAL_CHECKOUT_STEP = 'execute'

/** What one step sees when it runs. */
export interface GateStepContext {
  readonly intent: CheckoutIntent
  readonly nowMs: number
  /** Chain-verified receipts, loaded once per run. */
  readonly receipts: ReadonlyArray<Receipt>
  /** True on the single re-check after an approved edit (never mints a hold). */
  readonly recheck: boolean
}

/** One step's answer. Anything else a step returns is treated as an error. */
export type GateStepOutcome =
  | { readonly outcome: 'pass'; readonly reason: string }
  | { readonly outcome: 'deny'; readonly code: CommerceDenyCode; readonly reason: string }
  | {
      readonly outcome: 'hold'
      readonly approvalId: string
      readonly expiresAt: number
      readonly reason: string
    }

/** One named required check. `check` must be deterministic for its context. */
export interface GateStep {
  readonly id: string
  readonly title: string
  readonly check: (context: GateStepContext) => GateStepOutcome | Promise<GateStepOutcome>
}

export type GateRunState = 'running' | 'awaiting_approval' | 'allowed' | 'denied'

/** The hold a paused run is waiting on. */
export interface GatePendingHold {
  readonly approvalId: string
  readonly stepId: string
  readonly expiresAt: number
}

/** Observable state of one run (a copy - callers cannot mutate the gate). */
export interface GateRunView {
  readonly runId: string
  readonly state: GateRunState
  readonly recheck: boolean
  readonly intent: CheckoutIntent
  readonly trail: ReadonlyArray<ReceiptStepRecord>
  readonly nextStepId: string | null
  readonly hold?: GatePendingHold
  readonly verdict?: CommerceVerdict
  readonly startedAt: number
  readonly finishedAt?: number
}

/** The durable hold the gate asks its sink to persist when a run holds. */
export interface PendingHoldRecord {
  readonly runId: string
  readonly approvalId: string
  readonly stepId: string
  readonly intent: CheckoutIntent
  readonly payloadHash: string
  readonly createdAt: number
  readonly expiresAt: number
}

export interface OrderedCheckoutGateOptions {
  /** The ordered plan; must be non-empty, unique, and end with `execute`. */
  readonly steps: ReadonlyArray<GateStep>
  readonly clock: CommerceClock
  /** Chain-verified receipt source (the receipt ledger satisfies this). */
  readonly receiptSource: { readVerified(): Promise<ReadonlyArray<Receipt>> }
  readonly idFactory?: CommerceIdFactory
  readonly logger?: CommerceGateLogger
  /** Bounded run memory (oldest runs are pruned). Default 500. */
  readonly maxRuns?: number
  /** Persist a hold before the run view is returned. A throw is fail-closed. */
  readonly onHold?: (hold: PendingHoldRecord) => Promise<void>
}

interface GateRunInternal {
  readonly runId: string
  readonly intent: CheckoutIntent
  readonly recheck: boolean
  readonly startedAt: number
  trail: ReceiptStepRecord[]
  state: GateRunState
  hold?: GatePendingHold
  verdict?: CommerceVerdict
  finishedAt?: number
  /** The once-per-run receipt snapshot the steps share. */
  receipts?: ReadonlyArray<Receipt>
}

const DEFAULT_MAX_RUNS = 500

function isGateStepOutcome(value: unknown): value is GateStepOutcome {
  if (typeof value !== 'object' || value === null) return false
  const outcome = value as Record<string, unknown>
  if (typeof outcome.reason !== 'string' || outcome.reason.trim() === '') return false
  if (outcome.outcome === 'pass') return true
  if (outcome.outcome === 'deny') return typeof outcome.code === 'string'
  if (outcome.outcome === 'hold') {
    return (
      typeof outcome.approvalId === 'string' &&
      outcome.approvalId.trim() !== '' &&
      typeof outcome.expiresAt === 'number'
    )
  }
  return false
}

export class OrderedCheckoutGate {
  private readonly steps: ReadonlyArray<GateStep>
  private readonly clock: CommerceClock
  private readonly receiptSource: { readVerified(): Promise<ReadonlyArray<Receipt>> }
  private readonly idFactory: CommerceIdFactory
  private readonly logger?: CommerceGateLogger
  private readonly maxRuns: number
  private readonly onHold?: (hold: PendingHoldRecord) => Promise<void>
  private readonly runs = new Map<string, GateRunInternal>()

  constructor(opts: OrderedCheckoutGateOptions) {
    this.steps = [...opts.steps]
    this.clock = opts.clock
    this.receiptSource = opts.receiptSource
    this.idFactory = opts.idFactory ?? ((prefix) => newId(prefix))
    if (opts.logger !== undefined) this.logger = opts.logger
    this.maxRuns = opts.maxRuns ?? DEFAULT_MAX_RUNS
    if (opts.onHold !== undefined) this.onHold = opts.onHold
    this.validatePlan()
  }

  private validatePlan(): void {
    if (this.steps.length === 0) {
      throw new CommerceGateError('commerceGate.plan_invalid', 'a checkout plan needs at least one step')
    }
    const seen = new Set<string>()
    for (const step of this.steps) {
      if (typeof step.id !== 'string' || step.id.trim() === '') {
        throw new CommerceGateError('commerceGate.plan_invalid', 'every checkout step needs a non-empty id')
      }
      if (seen.has(step.id)) {
        throw new CommerceGateError('commerceGate.plan_invalid', `duplicate checkout step id '${step.id}'`, {
          stepId: step.id
        })
      }
      seen.add(step.id)
      if (typeof step.title !== 'string' || step.title.trim() === '') {
        throw new CommerceGateError('commerceGate.plan_invalid', `checkout step '${step.id}' needs a title`, {
          stepId: step.id
        })
      }
      if (typeof step.check !== 'function') {
        throw new CommerceGateError('commerceGate.plan_invalid', `checkout step '${step.id}' needs a check function`, {
          stepId: step.id
        })
      }
    }
    const last = this.steps[this.steps.length - 1]!
    if (last.id !== TERMINAL_CHECKOUT_STEP) {
      throw new CommerceGateError(
        'commerceGate.plan_invalid',
        `the last checkout step must be '${TERMINAL_CHECKOUT_STEP}', got '${last.id}'`,
        { lastStepId: last.id }
      )
    }
  }

  /** The plan's step ids in their pinned order. */
  get stepIds(): ReadonlyArray<string> {
    return this.steps.map((step) => step.id)
  }

  /** Open one run for an intent (validated; nothing executes yet). */
  begin(intent: CheckoutIntent, opts: { readonly recheck?: boolean } = {}): GateRunView {
    assertCheckoutIntent(intent)
    const run: GateRunInternal = {
      runId: this.idFactory('run'),
      intent: { ...intent },
      recheck: opts.recheck === true,
      startedAt: this.clock.now(),
      trail: [],
      state: 'running'
    }
    this.runs.set(run.runId, run)
    this.pruneRuns()
    return this.view(run)
  }

  /** Current run state, or undefined for an unknown/pruned id. */
  get(runId: string): GateRunView | undefined {
    const run = this.runs.get(runId)
    return run === undefined ? undefined : this.view(run)
  }

  /**
   * Execute exactly the next required step. Refuses every ordering violation
   * with its own typed reason (see the module header).
   */
  async advance(runId: string, stepId: string): Promise<GateRunView> {
    const run = this.runs.get(runId)
    if (run === undefined) {
      throw new CommerceGateError('commerceGate.run_unknown', `checkout run '${runId}' does not exist`, { runId })
    }
    if (run.state === 'allowed' || run.state === 'denied') {
      throw new CommerceGateError(
        'commerceGate.run_terminated',
        `checkout run '${runId}' already ended (${run.state}); no step may advance it`,
        { runId, state: run.state }
      )
    }
    if (run.state === 'awaiting_approval') {
      throw new CommerceGateError(
        'commerceGate.approval_pending',
        `checkout run '${runId}' is waiting on approval '${run.hold?.approvalId ?? 'unknown'}'`,
        { runId, approvalId: run.hold?.approvalId }
      )
    }
    const index = this.steps.findIndex((step) => step.id === stepId)
    if (index === -1) {
      throw new CommerceGateError('commerceGate.step_unknown', `'${stepId}' is not a step of this checkout plan`, {
        stepId
      })
    }
    if (run.trail.some((record) => record.stepId === stepId)) {
      throw new CommerceGateError(
        'commerceGate.step_already_executed',
        `checkout step '${stepId}' already ran for run '${runId}'`,
        { runId, stepId }
      )
    }
    const expected = this.steps[run.trail.length]
    if (expected === undefined || expected.id !== stepId) {
      const expectedId = expected?.id ?? null
      // The terminal step attempted while required checks are pending is the
      // dangerous skip, and gets its own reason.
      if (stepId === TERMINAL_CHECKOUT_STEP && index > run.trail.length) {
        throw new CommerceGateError(
          'commerceGate.step_skipped',
          `checkout run '${runId}' cannot execute: required step '${String(expectedId)}' has not run`,
          { runId, attempted: stepId, firstMissing: expectedId }
        )
      }
      throw new CommerceGateError(
        'commerceGate.step_out_of_order',
        `checkout run '${runId}' expected step '${String(expectedId)}', got '${stepId}'`,
        { runId, expected: expectedId, attempted: stepId }
      )
    }

    const nowMs = this.clock.now()
    run.receipts ??= await this.receiptSource.readVerified()
    let outcome: GateStepOutcome
    try {
      const raw = await expected.check({
        intent: run.intent,
        nowMs,
        receipts: run.receipts,
        recheck: run.recheck
      })
      if (!isGateStepOutcome(raw)) {
        throw new Error('step returned an illegal outcome')
      }
      outcome = raw
    } catch (error) {
      this.logger?.error('checkout step failed; denying (fail closed)', {
        runId,
        stepId,
        error: error instanceof Error ? error.message : String(error)
      })
      outcome = { outcome: 'deny', code: 'policy_refused', reason: 'step-error' }
    }

    // Loop safety is structural: a re-check after an approved edit never mints
    // a hold, whatever the plan's approval step does.
    if (run.recheck && outcome.outcome === 'hold') {
      outcome = { outcome: 'deny', code: 'amount_cap', reason: DENY_REASONS.approvalStillRequired }
    }

    const record: ReceiptStepRecord = {
      stepId,
      outcome: outcome.outcome,
      reason: outcome.reason,
      ...(outcome.outcome === 'deny' ? { code: outcome.code } : {}),
      at: this.clock.now()
    }
    run.trail.push(record)

    if (outcome.outcome === 'deny') {
      run.state = 'denied'
      run.verdict = { kind: 'deny', code: outcome.code, reason: outcome.reason }
      run.finishedAt = this.clock.now()
      return this.view(run)
    }
    if (outcome.outcome === 'hold') {
      run.state = 'awaiting_approval'
      run.hold = { approvalId: outcome.approvalId, stepId, expiresAt: outcome.expiresAt }
      run.verdict = { kind: 'hold-for-approval', approvalId: outcome.approvalId, reason: HOLD_REASON }
      if (this.onHold !== undefined) {
        try {
          await this.onHold({
            runId: run.runId,
            approvalId: outcome.approvalId,
            stepId,
            intent: { ...run.intent },
            payloadHash: sha256Hex(canonicalJson(run.intent)),
            createdAt: this.clock.now(),
            expiresAt: outcome.expiresAt
          })
        } catch (error) {
          throw new CommerceGateError(
            'commerceGate.hold_persist_failed',
            `failed to persist hold '${outcome.approvalId}'`,
            {
              approvalId: outcome.approvalId,
              cause: error instanceof Error ? error.message : String(error)
            }
          )
        }
      }
      return this.view(run)
    }
    if (run.trail.length === this.steps.length) {
      run.state = 'allowed'
      run.verdict = { kind: 'allow', reason: ALLOW_REASON }
      run.finishedAt = this.clock.now()
    }
    return this.view(run)
  }

  /**
   * Walk the plan in order until the run is terminal or held. This is the
   * checkout entry: it never reorders or skips - it is advance() in a loop.
   */
  async evaluate(intent: CheckoutIntent, opts: { readonly recheck?: boolean } = {}): Promise<GateRunView> {
    let run = this.begin(intent, opts)
    while (run.state === 'running' && run.nextStepId !== null) {
      run = await this.advance(run.runId, run.nextStepId)
    }
    return run
  }

  /**
   * Close a held run once its approval resolved elsewhere (the hold resolver
   * records the terminal receipt). The trail keeps the hold record - the
   * receipt is the terminal truth. Returns undefined for unknown/not-held runs.
   */
  settleApproval(runId: string, verdict: CommerceVerdict): GateRunView | undefined {
    const run = this.runs.get(runId)
    if (run === undefined || run.state !== 'awaiting_approval') return undefined
    run.state = verdict.kind === 'allow' ? 'allowed' : verdict.kind === 'deny' ? 'denied' : 'awaiting_approval'
    run.verdict = verdict
    if (verdict.kind !== 'hold-for-approval') {
      run.finishedAt = this.clock.now()
      run.hold = undefined
    }
    return this.view(run)
  }

  private view(run: GateRunInternal): GateRunView {
    const next = run.state === 'running' ? this.steps[run.trail.length]?.id ?? null : null
    return {
      runId: run.runId,
      state: run.state,
      recheck: run.recheck,
      intent: { ...run.intent },
      trail: run.trail.map((record) => ({ ...record })),
      nextStepId: next,
      ...(run.hold !== undefined ? { hold: { ...run.hold } } : {}),
      ...(run.verdict !== undefined ? { verdict: run.verdict } : {}),
      startedAt: run.startedAt,
      ...(run.finishedAt !== undefined ? { finishedAt: run.finishedAt } : {})
    }
  }

  private pruneRuns(): void {
    if (this.runs.size <= this.maxRuns) return
    for (const [runId, run] of this.runs) {
      if (this.runs.size <= this.maxRuns) break
      if (run.state === 'allowed' || run.state === 'denied') this.runs.delete(runId)
    }
    for (const runId of this.runs.keys()) {
      if (this.runs.size <= this.maxRuns) break
      this.runs.delete(runId)
    }
  }
}
