/**
 * The commerce gate service: one fail-closed checkout pipeline over the
 * ordered check plan and the hash-chained receipt ledger.
 *
 * It composes (and is the only place that wires) the merchant allowlist, the
 * category caps, the hold registry, the receipt ledger and the ordered gate.
 * Everything external is an injected port:
 *
 *  - the human approval inbox (`CommerceApprovalPort`),
 *  - the existing spend budget (`CommerceBudgetPort`),
 *  - the signed audit chain (`CommerceAuditPort`),
 *  - the event feed (`CommerceEventPort`).
 *
 * It deliberately keeps NO second approval queue, NO second budget ledger and
 * NO second audit chain - the new mechanism is the ordered gate plus the
 * commerce-specific receipt ledger, and the rest is borrowed through ports.
 *
 * Concurrency: every evaluation and every hold resolution runs inside one
 * promise-tail critical section, so "read the verified ledger -> check caps ->
 * record the verdict" is atomic per checkout. Two concurrent checkouts can
 * never both spend the last slot of a budget: the second sees the first's
 * receipt.
 */
import { join } from 'node:path'
import { newId } from '../../util'
import { CommerceGateError } from './errors'
import {
  normalizeCheckoutIntent,
  type CheckoutIntent
} from './checkoutIntent'
import { assertOnlyKeys, isNonEmptyString } from './merchantIdentity'
import { MerchantAllowlist } from './merchantAllowlist'
import { CategoryCapStore } from './spendLimits'
import {
  ReceiptLedger,
  autoReceiptKey,
  type ChainStatus,
  type LedgerRead,
  type Receipt,
  type ReceiptReplay,
  type ReceiptStepRecord
} from './receiptLedger'
import { HoldRegistry, heldIntentChanges, type HoldRecord } from './holdRegistry'
import {
  OrderedCheckoutGate,
  type GateRunView,
  type GateStep
} from './orderedCheckoutGate'
import {
  DEFAULT_COMMERCE_APPROVAL_TTL_MS,
  createCommerceCheckPlan
} from './checkoutSteps'
import {
  APPROVAL_GRANTED_REASON,
  DENY_REASONS,
  type CommerceVerdict
} from './verdict'
import {
  CONSOLE_COMMERCE_LOGGER,
  SYSTEM_COMMERCE_CLOCK,
  type CommerceApprovalDecision,
  type CommerceApprovalPort,
  type CommerceAuditEntry,
  type CommerceAuditPort,
  type CommerceBudgetPort,
  type CommerceClock,
  type CommerceEventKind,
  type CommerceEventPayload,
  type CommerceEventPort,
  type CommerceGateLogger,
  type CommerceIdFactory
} from './ports'

/** Fields whose edits re-enter the policy chain (the sanctioned edit surface). */
const RECHECK_EDIT_FIELDS: ReadonlySet<string> = new Set(['amountMinor', 'merchantHost'])
/** Consequence fields that drift legitimately when the edit surface changes. */
const RECHECK_DRIFT_FIELDS: ReadonlySet<string> = new Set(['cartDigest', 'at'])

/** What one checkout evaluation produced, including the ordered trail. */
export interface CommerceGateResult {
  readonly verdict: CommerceVerdict
  readonly runId: string
  readonly trail: ReadonlyArray<ReceiptStepRecord>
  readonly receiptId?: string
  /** True when the idempotency key already had a receipt (nothing appended). */
  readonly duplicate?: boolean
}

export interface CommerceGateOptions {
  /** Data root; this service owns `<root>/commerce-gate/`. */
  readonly rootDir: string
  readonly clock?: CommerceClock
  readonly idFactory?: CommerceIdFactory
  readonly approvals?: CommerceApprovalPort
  readonly budget?: CommerceBudgetPort
  readonly audit?: CommerceAuditPort
  readonly events?: CommerceEventPort
  readonly logger?: CommerceGateLogger
  /** Hold TTL; defaults to one hour. */
  readonly approvalTtlMs?: number
  /** Replace the default ordered plan (must end with the terminal step). */
  readonly steps?: ReadonlyArray<GateStep>
  /** Bounded in-memory run history (default 500 in the ordered gate). */
  readonly maxRuns?: number
}

export interface EvaluateCheckoutOptions {
  /** Caller-chosen idempotency key; defaults to cart+verdict+minute. */
  readonly idempotencyKey?: string
}

export interface ResolveHoldCommand {
  readonly approvalId: string
  readonly intent: CheckoutIntent
}

export interface ResolveHoldResult {
  readonly receipt: Receipt
  readonly verdict: CommerceVerdict
}

/**
 * The composed commerce gate. Sub-modules are exposed for rich wiring (the
 * allowlist editor, cap editor, ledger export); the policy surface is the
 * methods below.
 */
export class CommerceGate {
  readonly merchants: MerchantAllowlist
  readonly categoryCaps: CategoryCapStore
  readonly receipts: ReceiptLedger
  readonly holds: HoldRegistry

  private readonly clock: CommerceClock
  private readonly logger: CommerceGateLogger
  private readonly approvals?: CommerceApprovalPort
  private readonly auditPort?: CommerceAuditPort
  private readonly events?: CommerceEventPort
  private readonly gate: OrderedCheckoutGate
  private readonly approvalTtlMs: number
  private tail: Promise<unknown> = Promise.resolve()

  constructor(opts: CommerceGateOptions) {
    this.clock = opts.clock ?? SYSTEM_COMMERCE_CLOCK
    this.logger = opts.logger ?? CONSOLE_COMMERCE_LOGGER
    const idFactory: CommerceIdFactory = opts.idFactory ?? ((prefix) => newId(prefix))
    this.approvalTtlMs = opts.approvalTtlMs ?? DEFAULT_COMMERCE_APPROVAL_TTL_MS
    if (!Number.isSafeInteger(this.approvalTtlMs) || this.approvalTtlMs <= 0) {
      throw new CommerceGateError('commerceGate.limit_invalid', 'approvalTtlMs must be a positive integer', {
        approvalTtlMs: this.approvalTtlMs
      })
    }
    if (opts.approvals !== undefined) this.approvals = opts.approvals
    if (opts.audit !== undefined) this.auditPort = opts.audit
    if (opts.events !== undefined) this.events = opts.events

    const dir = join(opts.rootDir, 'commerce-gate')
    this.merchants = new MerchantAllowlist({ dir, clock: this.clock, idFactory, logger: this.logger })
    this.categoryCaps = new CategoryCapStore({ dir, logger: this.logger })
    this.holds = new HoldRegistry({ dir, logger: this.logger })
    this.receipts = new ReceiptLedger({
      dir,
      idFactory,
      logger: this.logger,
      ...(opts.events !== undefined ? { events: opts.events } : {}),
      ...(opts.audit !== undefined ? { audit: opts.audit } : {})
    })
    const plan =
      opts.steps ??
      createCommerceCheckPlan({
        merchants: this.merchants,
        categoryCaps: this.categoryCaps,
        clock: this.clock,
        ...(opts.budget !== undefined ? { budget: opts.budget } : {}),
        ...(opts.approvals !== undefined ? { approvals: opts.approvals } : {}),
        approvalTtlMs: this.approvalTtlMs
      })
    this.gate = new OrderedCheckoutGate({
      steps: plan,
      clock: this.clock,
      receiptSource: this.receipts,
      idFactory,
      logger: this.logger,
      ...(opts.maxRuns !== undefined ? { maxRuns: opts.maxRuns } : {}),
      onHold: async (pending) => {
        await this.holds.put({
          approvalId: pending.approvalId,
          runId: pending.runId,
          intent: pending.intent,
          payloadHash: pending.payloadHash,
          stepId: pending.stepId,
          createdAt: pending.createdAt,
          expiresAt: pending.expiresAt
        })
      }
    })
  }

  /** Load every durable store (idempotent; every path awaits it). */
  async ready(): Promise<void> {
    await Promise.all([
      this.merchants.ready(),
      this.categoryCaps.ready(),
      this.holds.ready(),
      this.receipts.ready()
    ])
  }

  /** One critical section at a time (promise tail; not reentrant by design). */
  private exclusive<T>(work: () => Promise<T>): Promise<T> {
    const next = this.tail.then(work, work)
    this.tail = next.then(
      () => undefined,
      () => undefined
    )
    return next
  }

  /**
   * Walk the ordered plan for one checkout and record the terminal verdict.
   * A hold persists its bound intent and returns without a receipt - the
   * receipt lands when the hold resolves.
   */
  async evaluate(rawIntent: CheckoutIntent, opts: EvaluateCheckoutOptions = {}): Promise<CommerceGateResult> {
    const intent = normalizeCheckoutIntent(rawIntent)
    if (
      opts.idempotencyKey !== undefined &&
      (typeof opts.idempotencyKey !== 'string' || opts.idempotencyKey.trim() === '')
    ) {
      throw new CommerceGateError('commerceGate.idempotency_key_invalid', 'idempotencyKey must be a non-empty string', {
        idempotencyKey: opts.idempotencyKey
      })
    }
    return this.exclusive(async () => {
      await this.ready()
      const run = await this.gate.evaluate(intent)
      if (run.verdict === undefined) {
        throw new CommerceGateError('commerceGate.run_terminated', 'checkout run ended without a verdict', {
          runId: run.runId
        })
      }
      const verdict = run.verdict
      if (verdict.kind === 'hold-for-approval') {
        this.publishVerdict(intent, verdict, run.runId, 'checkout')
        await this.audit({
          action: 'commerce.hold',
          outcome: 'requested',
          at: this.clock.now(),
          target: intent.merchantHost,
          detail: verdict.reason,
          metadata: {
            approvalId: verdict.approvalId,
            runId: run.runId,
            amountMinor: intent.amountMinor,
            currency: intent.currency
          }
        })
        return { verdict, runId: run.runId, trail: run.trail }
      }
      const decidedAt = this.clock.now()
      const idempotencyKey = opts.idempotencyKey ?? autoReceiptKey(intent, verdict, decidedAt)
      const recorded = await this.receipts.record({
        intent,
        verdict,
        decidedAt,
        decidedBy: 'auto',
        idempotencyKey,
        steps: run.trail
      })
      if (recorded.duplicate) {
        this.logger.debug('duplicate checkout receipt suppressed', {
          idempotencyKey,
          receiptId: recorded.receipt.id
        })
      }
      this.publishVerdict(intent, verdict, run.runId, 'checkout', recorded.receipt.id)
      return {
        verdict,
        runId: run.runId,
        trail: run.trail,
        receiptId: recorded.receipt.id,
        duplicate: recorded.duplicate
      }
    })
  }

  /**
   * Resolve one held checkout from the human's decision. The decision comes
   * from the hold record (pushed by `noteDecision`) or from the inbox port
   * (pulled). Only amount/host edits re-enter the ordered plan, exactly once;
   * a re-check that would hold again records a deny, never a second approval.
   */
  async resolveHold(cmd: ResolveHoldCommand): Promise<ResolveHoldResult> {
    if (typeof cmd !== 'object' || cmd === null) {
      throw new CommerceGateError('commerceGate.intent_invalid', 'resolveHold command is required')
    }
    assertOnlyKeys('resolveHold', 'commerceGate.intent_invalid', cmd, ['approvalId', 'intent'])
    if (!isNonEmptyString(cmd.approvalId)) {
      throw new CommerceGateError('commerceGate.intent_invalid', 'approvalId must be a non-empty string', {
        approvalId: cmd.approvalId
      })
    }
    const presented = normalizeCheckoutIntent(cmd.intent)
    return this.exclusive(async () => {
      await this.ready()
      const hold = await this.holds.get(cmd.approvalId)
      if (hold === undefined) {
        throw new CommerceGateError('commerceGate.approval_unknown', `approval '${cmd.approvalId}' is not a commerce hold`, {
          approvalId: cmd.approvalId
        })
      }
      if (hold.resolvedAt !== undefined) {
        throw new CommerceGateError('commerceGate.approval_resolved', `approval '${cmd.approvalId}' already resolved`, {
          approvalId: cmd.approvalId,
          resolvedAt: hold.resolvedAt
        })
      }
      const inboxDecision =
        hold.decision === undefined && this.approvals !== undefined
          ? await this.approvals.decision(cmd.approvalId)
          : undefined
      const decision = hold.decision ?? inboxDecision?.decision
      const now = this.clock.now()
      if (decision === undefined) {
        if (now >= hold.expiresAt) {
          throw new CommerceGateError(
            'commerceGate.approval_expired',
            `approval '${cmd.approvalId}' expired without a decision; nothing may resolve it`,
            { approvalId: cmd.approvalId, expiresAt: hold.expiresAt }
          )
        }
        throw new CommerceGateError('commerceGate.approval_pending', `approval '${cmd.approvalId}' has not been decided`, {
          approvalId: cmd.approvalId,
          retryable: true
        })
      }
      const changed = heldIntentChanges(hold.intent, presented)
      const editedAmountOrHost = changed.has('amountMinor') || changed.has('merchantHost')
      for (const field of changed) {
        const permitted =
          editedAmountOrHost && (RECHECK_EDIT_FIELDS.has(field) || RECHECK_DRIFT_FIELDS.has(field))
        if (!permitted) {
          throw new CommerceGateError(
            'commerceGate.intent_mismatch',
            `resolveHold intent differs from the held intent in '${field}' (only amountMinor/merchantHost edits re-enter the gate)`,
            { approvalId: cmd.approvalId, changed: [...changed] }
          )
        }
      }
      if (decision === 'edit' && changed.size === 0) {
        throw new CommerceGateError(
          'commerceGate.edit_unchanged',
          `approval '${cmd.approvalId}' was edited but the intent did not change`,
          { approvalId: cmd.approvalId }
        )
      }

      let verdict: CommerceVerdict
      let trail: ReadonlyArray<ReceiptStepRecord>
      if (decision === 'reject') {
        verdict = { kind: 'deny', code: 'amount_cap', reason: DENY_REASONS.rejectedByApprover }
        trail = [
          { stepId: hold.stepId, outcome: 'deny', reason: DENY_REASONS.rejectedByApprover, code: 'amount_cap', at: now }
        ]
      } else if (changed.size > 0) {
        const recheck = await this.gate.evaluate(presented, { recheck: true })
        if (recheck.verdict === undefined) {
          throw new CommerceGateError('commerceGate.run_terminated', 'recheck ended without a verdict', {
            approvalId: cmd.approvalId
          })
        }
        verdict = recheck.verdict
        trail = recheck.trail
      } else {
        verdict = { kind: 'allow', reason: APPROVAL_GRANTED_REASON }
        trail = [{ stepId: hold.stepId, outcome: 'pass', reason: APPROVAL_GRANTED_REASON, at: now }]
      }

      const recorded = await this.receipts.record({
        intent: presented,
        verdict,
        decidedAt: now,
        decidedBy: 'approval',
        idempotencyKey: `approval:${cmd.approvalId}`,
        approvalId: cmd.approvalId,
        steps: trail
      })
      await this.holds.markResolved(cmd.approvalId, now)
      if (hold.runId !== undefined) this.gate.settleApproval(hold.runId, verdict)
      this.publishVerdict(presented, verdict, hold.runId ?? '', 'resolution', recorded.receipt.id)
      await this.audit({
        action: 'commerce.hold.resolved',
        outcome:
          verdict.kind === 'allow' ? 'approved' : verdict.kind === 'deny' ? 'rejected' : 'info',
        at: now,
        target: presented.merchantHost,
        detail: verdict.reason,
        metadata: {
          approvalId: cmd.approvalId,
          receiptId: recorded.receipt.id,
          amountMinor: presented.amountMinor,
          currency: presented.currency
        }
      })
      return { receipt: recorded.receipt, verdict }
    })
  }

  /**
   * Record a decision for one of OUR holds (the push path: an inbox adapter
   * that knows the human's answer calls this). Foreign approval ids are
   * ignored - the gate never touches another feature's approvals.
   */
  async noteDecision(approvalId: string, decision: CommerceApprovalDecision): Promise<void> {
    if (!isNonEmptyString(approvalId)) {
      throw new CommerceGateError('commerceGate.approval_unknown', 'approvalId must be a non-empty string', {
        approvalId
      })
    }
    const hold = await this.holds.get(approvalId)
    if (hold === undefined || hold.resolvedAt !== undefined || hold.decision !== undefined) return
    await this.holds.setDecision(approvalId, decision.decision, {
      ...(decision.edited !== undefined ? { edited: decision.edited } : {}),
      decidedAt: this.clock.now()
    })
  }

  /** The stashed hold for an approval id, or undefined when it is not ours. */
  holdInfo(approvalId: string): Promise<HoldRecord | undefined> {
    return this.holds.get(approvalId)
  }

  /** Every hold, oldest first. */
  listHolds(): Promise<ReadonlyArray<HoldRecord>> {
    return this.holds.list()
  }

  /** The live run view for a run id (undefined once pruned or unknown). */
  getRun(runId: string): GateRunView | undefined {
    return this.gate.get(runId)
  }

  /** The newest `limit` verified receipts, oldest to newest. */
  readReceipts(limit: number): Promise<LedgerRead> {
    return this.receipts.read(limit)
  }

  /** Full receipt-chain verification. */
  verifyReceipts(): Promise<ChainStatus> {
    return this.receipts.verify()
  }

  /** Fold the verified receipt chain into counters and the idempotency index. */
  replayReceipts(): Promise<ReceiptReplay> {
    return this.receipts.replay()
  }

  /** The verified receipt for an idempotency key, or undefined. */
  findReceipt(idempotencyKey: string): Promise<Receipt | undefined> {
    return this.receipts.findByIdempotencyKey(idempotencyKey)
  }

  private publishVerdict(
    intent: CheckoutIntent,
    verdict: CommerceVerdict,
    runId: string,
    origin: 'checkout' | 'recheck' | 'resolution',
    receiptId?: string
  ): void {
    if (this.events === undefined) return
    const payload: CommerceEventPayload = {
      origin,
      runId,
      merchantHost: intent.merchantHost,
      amountMinor: intent.amountMinor,
      currency: intent.currency,
      cartDigest: intent.cartDigest,
      verdictKind: verdict.kind,
      reason: verdict.reason,
      ...(verdict.kind === 'deny' ? { code: verdict.code } : {}),
      ...(verdict.kind === 'hold-for-approval' ? { approvalId: verdict.approvalId } : {}),
      ...(receiptId !== undefined ? { receiptId } : {})
    }
    const severity = verdict.kind === 'deny' ? 'warn' : verdict.kind === 'allow' ? 'info' : 'notice'
    this.publish('commerce.verdict', severity, payload)
    if (verdict.kind === 'hold-for-approval') {
      this.publish('commerce.hold', 'notice', {
        approvalId: verdict.approvalId,
        runId,
        merchantHost: intent.merchantHost,
        amountMinor: intent.amountMinor,
        currency: intent.currency,
        cartDigest: intent.cartDigest
      })
    }
  }

  private publish(kind: CommerceEventKind, severity: 'info' | 'notice' | 'warn', payload: CommerceEventPayload): void {
    if (this.events === undefined) return
    try {
      this.events.publish({ kind, at: this.clock.now(), severity, payload })
    } catch (error) {
      this.logger.warn('commerce event listener failed', {
        kind,
        error: error instanceof Error ? error.message : String(error)
      })
    }
  }

  private async audit(entry: CommerceAuditEntry): Promise<void> {
    if (this.auditPort === undefined) return
    try {
      await this.auditPort.record(entry)
    } catch (error) {
      this.logger.warn('commerce audit write failed (observational)', {
        action: entry.action,
        error: error instanceof Error ? error.message : String(error)
      })
    }
  }
}

/** Construct a commerce gate over one data root (no singleton: wiring is the caller's). */
export function commerceGate(opts: CommerceGateOptions): CommerceGate {
  return new CommerceGate(opts)
}
