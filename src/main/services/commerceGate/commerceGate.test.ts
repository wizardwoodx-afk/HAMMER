/**
 * The commerce gate end to end: the ordered ladder's verdicts, the hold
 * lifecycle through an injected approval inbox, receipt dedupe, restart
 * continuity, single-flight concurrency, and the optional policy/budget/audit
 * integrations.
 */
import { describe, expect, it } from 'vitest'
import {
  MIN,
  T0,
  addShop,
  collectingAudit,
  expectGateError,
  fixedBudget,
  intent,
  mkHarness,
  seedSpent,
  type Harness
} from './commerceGateTestkit'
import {
  MemoryCommerceApprovalPort,
  budgetPortFromWakeQueue,
  type CommerceApprovalRequest,
  type CommerceBudgetPort
} from './ports'
import { policyClearanceStep } from './checkoutSteps'
import { TERMINAL_CHECKOUT_STEP, type GateStep } from './orderedCheckoutGate'
import { canonicalJson, sha256Hex } from './receiptChain'
import { CommerceGateError } from './errors'
import { DENY_REASONS, ALLOW_REASON, APPROVAL_GRANTED_REASON } from './verdict'

function inboxOf(h: Harness): MemoryCommerceApprovalPort {
  expect(h.approvals).toBeInstanceOf(MemoryCommerceApprovalPort)
  return h.approvals as MemoryCommerceApprovalPort
}

async function holdOne(h: Harness, amountMinor = 10_000) {
  const held = intent({ amountMinor, at: h.clock.now() })
  const result = await h.gate.evaluate(held)
  expect(result.verdict.kind).toBe('hold-for-approval')
  if (result.verdict.kind !== 'hold-for-approval') throw new Error('unreachable')
  return { held, approvalId: result.verdict.approvalId }
}

describe('commerce gate (ordered checkout pipeline)', () => {
  it('allows a clean below-threshold checkout and records exactly one receipt', async () => {
    const h = await mkHarness()
    await addShop(h)
    const result = await h.gate.evaluate(intent({ amountMinor: 5_000, at: h.clock.now() }))
    expect(result.verdict).toEqual({ kind: 'allow', reason: ALLOW_REASON })
    expect(result.duplicate).toBe(false)
    expect(result.trail.map((record) => record.stepId)).toEqual([
      'merchant_allowlisted',
      'payee_verified',
      'currency_matched',
      'per_txn_limit',
      'category_limit',
      'merchant_daily_limit',
      'velocity_limit',
      'spend_budget',
      'approval_required',
      TERMINAL_CHECKOUT_STEP
    ])
    const read = await h.gate.readReceipts(10)
    expect(read.receipts).toHaveLength(1)
    expect(read.receipts[0]!.payload.verdict).toEqual({ kind: 'allow', reason: ALLOW_REASON })
    expect(read.receipts[0]!.payload.steps).toHaveLength(10)
    h.dispose()
  })

  it('path 1: unknown host denies merchant_not_allowed; host spelling is normalized', async () => {
    const h = await mkHarness()
    await addShop(h)
    const denied = await h.gate.evaluate(intent({ merchantHost: 'unknown.example.com', at: h.clock.now() }))
    expect(denied.verdict).toEqual({
      kind: 'deny',
      code: 'merchant_not_allowed',
      reason: DENY_REASONS.merchantNotAllowed
    })
    const ok = await h.gate.evaluate(
      intent({ merchantHost: 'WWW.Shop.Example.COM.', amountMinor: 500, at: h.clock.now() })
    )
    expect(ok.verdict.kind).toBe('allow')
    h.dispose()
  })

  it('path 1: a deactivated merchant is off the allowlist', async () => {
    const h = await mkHarness()
    const rule = await addShop(h)
    await h.gate.merchants.setMerchantActive(rule.id, false)
    const result = await h.gate.evaluate(intent({ at: h.clock.now() }))
    expect(result.verdict).toMatchObject({ kind: 'deny', code: 'merchant_not_allowed' })
    h.dispose()
  })

  it('path 2: a pinned merchant denies absent or mismatching payees; casefold matches', async () => {
    const h = await mkHarness()
    await addShop(h, { payeeNamePin: 'acme llc' })
    for (const payeeName of [undefined, 'Evil Corp']) {
      const result = await h.gate.evaluate(
        intent({ amountMinor: 500, at: h.clock.now(), ...(payeeName !== undefined ? { payeeName } : {}) })
      )
      expect(result.verdict).toEqual({ kind: 'deny', code: 'payee_mismatch', reason: DENY_REASONS.payeeMismatch })
    }
    const ok = await h.gate.evaluate(intent({ payeeName: '  ACME LLC ', amountMinor: 500, at: h.clock.now() }))
    expect(ok.verdict.kind).toBe('allow')
    h.dispose()
  })

  it('path 3: currency mismatch denies; ISO case does not matter', async () => {
    const h = await mkHarness()
    await addShop(h)
    const denied = await h.gate.evaluate(intent({ currency: 'EUR', amountMinor: 500, at: h.clock.now() }))
    expect(denied.verdict).toEqual({ kind: 'deny', code: 'currency_mismatch', reason: DENY_REASONS.currencyMismatch })
    const ok = await h.gate.evaluate(intent({ currency: 'usd', amountMinor: 500, at: h.clock.now() }))
    expect(ok.verdict.kind).toBe('allow')
    h.dispose()
  })

  it('path 4: above the per-transaction cap denies; the boundary reaches the hold', async () => {
    const h = await mkHarness()
    await addShop(h)
    const denied = await h.gate.evaluate(intent({ amountMinor: 500_001, at: h.clock.now() }))
    expect(denied.verdict).toEqual({ kind: 'deny', code: 'amount_cap', reason: DENY_REASONS.perTxn })
    const boundary = await h.gate.evaluate(intent({ amountMinor: 500_000, at: h.clock.now() }))
    expect(boundary.verdict.kind).toBe('hold-for-approval')
    h.dispose()
  })

  it('path 5: the category cap denies through the gate', async () => {
    const h = await mkHarness()
    await addShop(h)
    await h.gate.categoryCaps.setCategoryCap({ category: 'groceries', windowMs: 7 * 86_400_000, limitMinor: 10_000 })
    await seedSpent(h, 9, { amountMinor: 1_000, category: 'groceries', stepMs: 10 * MIN })
    const denied = await h.gate.evaluate(intent({ amountMinor: 1_500, category: 'groceries', at: h.clock.now() }))
    expect(denied.verdict).toEqual({ kind: 'deny', code: 'category_cap', reason: DENY_REASONS.categoryCap })
    const ok = await h.gate.evaluate(intent({ amountMinor: 500, category: 'groceries', at: h.clock.now() }))
    expect(ok.verdict.kind).toBe('allow')
    h.dispose()
  })

  it('path 6: the merchant rolling-24h cap denies', async () => {
    const h = await mkHarness()
    await addShop(h, { dailyLimitMinor: 5_000 })
    await seedSpent(h, 9, { amountMinor: 500, stepMs: 10 * MIN })
    const denied = await h.gate.evaluate(intent({ amountMinor: 600, at: h.clock.now() }))
    expect(denied.verdict).toEqual({ kind: 'deny', code: 'amount_cap', reason: DENY_REASONS.merchantDaily })
    h.dispose()
  })

  it('path 7: the 9th transaction on a host within 1h denies velocity-1h', async () => {
    const h = await mkHarness()
    await addShop(h)
    for (let index = 0; index < 8; index += 1) {
      h.clock.advance(1_000)
      const result = await h.gate.evaluate(intent({ amountMinor: 100, at: h.clock.now() }))
      expect(result.verdict.kind).toBe('allow')
    }
    const ninth = await h.gate.evaluate(intent({ amountMinor: 100, at: h.clock.now() }))
    expect(ninth.verdict).toEqual({ kind: 'deny', code: 'velocity', reason: DENY_REASONS.velocity1h })
    h.dispose()
  })

  it('path 7: the 21st transaction within 24h denies velocity-24h', async () => {
    const h = await mkHarness()
    await addShop(h)
    await seedSpent(h, 20, { amountMinor: 100, stepMs: 10 * MIN })
    const denied = await h.gate.evaluate(intent({ amountMinor: 100, at: h.clock.now() }))
    expect(denied.verdict).toEqual({ kind: 'deny', code: 'velocity', reason: DENY_REASONS.velocity24h })
    h.dispose()
  })

  it('path 8: a paused budget denies; a warning passes; a missing budget fails closed', async () => {
    const paused = await mkHarness({ budget: fixedBudget({ state: 'paused' }) })
    await addShop(paused)
    const denied = await paused.gate.evaluate(intent({ amountMinor: 1_000, at: paused.clock.now() }))
    expect(denied.verdict).toEqual({ kind: 'deny', code: 'amount_cap', reason: DENY_REASONS.spendBudget })
    paused.dispose()

    const warning = await mkHarness({ budget: fixedBudget({ state: 'warning' }) })
    await addShop(warning)
    expect((await warning.gate.evaluate(intent({ at: warning.clock.now() }))).verdict.kind).toBe('allow')
    warning.dispose()

    const absent = await mkHarness({ budget: null })
    await addShop(absent)
    const refused = await absent.gate.evaluate(intent({ amountMinor: 1_000, at: absent.clock.now() }))
    expect(refused.verdict).toEqual({
      kind: 'deny',
      code: 'spend_budget_unavailable',
      reason: DENY_REASONS.spendBudgetMissing
    })
    // a free cart moves no money: the missing budget has nothing to refuse
    const free = await absent.gate.evaluate(intent({ amountMinor: 0, at: absent.clock.now() }))
    expect(free.verdict.kind).toBe('allow')
    absent.dispose()
  })

  it('path 9: at/above the threshold holds with exactly one approval request', async () => {
    const h = await mkHarness()
    await addShop(h)
    const held = intent({ amountMinor: 10_000, at: h.clock.now() })
    const result = await h.gate.evaluate(held)
    expect(result.verdict.kind).toBe('hold-for-approval')
    if (result.verdict.kind !== 'hold-for-approval') throw new Error('unreachable')
    expect(result.verdict.reason).toBe('approval-required')
    expect(result.receiptId).toBeUndefined()
    const requests = inboxOf(h).list()
    expect(requests).toHaveLength(1)
    const request = requests[0]!
    expect(request.approvalId).toBe(result.verdict.approvalId)
    expect(request.request.title).toBe('Pay shop.example.com 10000')
    expect(request.request.payloadHash).toBe(sha256Hex(canonicalJson(held)))
    expect(request.request.riskBand).toBe('critical')
    expect(request.request.requestedBy).toBe('commerceGate')
    expect(request.request.editable).toEqual([
      { path: 'amountMinor', label: 'Amount (minor units)', current: 10_000 }
    ])
    // a hold is not terminal: no receipt until it resolves
    expect((await h.gate.readReceipts(10)).receipts).toHaveLength(0)
    // the hold is durable and bound to the held intent
    const hold = await h.gate.holdInfo(result.verdict.approvalId)
    expect(hold?.intent.amountMinor).toBe(10_000)
    expect(hold?.payloadHash).toBe(request.request.payloadHash)
    h.dispose()
  })

  it('path 9 boundary: below the threshold allows, at it holds', async () => {
    const h = await mkHarness()
    await addShop(h)
    expect((await h.gate.evaluate(intent({ amountMinor: 9_999, at: h.clock.now() }))).verdict.kind).toBe('allow')
    expect((await h.gate.evaluate(intent({ amountMinor: 10_000, at: h.clock.now() }))).verdict.kind).toBe(
      'hold-for-approval'
    )
    h.dispose()
  })

  it('path 9: a zero threshold holds even a zero-cost cart', async () => {
    const h = await mkHarness()
    await addShop(h, { approvalThresholdMinor: 0, perTxnLimitMinor: 1_000 })
    expect((await h.gate.evaluate(intent({ amountMinor: 0, at: h.clock.now() }))).verdict.kind).toBe(
      'hold-for-approval'
    )
    h.dispose()
  })

  it('a hold with no approval inbox denies (fail closed), never silently allows', async () => {
    const h = await mkHarness({ approvals: null })
    await addShop(h)
    const result = await h.gate.evaluate(intent({ amountMinor: 10_000, at: h.clock.now() }))
    expect(result.verdict).toEqual({
      kind: 'deny',
      code: 'approval_unavailable',
      reason: DENY_REASONS.approvalMissing
    })
    h.dispose()
  })

  /* ── Order: deny overrides everything, earlier rows win ──────────────────── */

  it('order: path 1 beats 3 (unknown host + wrong currency)', async () => {
    const h = await mkHarness()
    await addShop(h)
    const result = await h.gate.evaluate(
      intent({ merchantHost: 'unknown.example.com', currency: 'EUR', at: h.clock.now() })
    )
    expect(result.verdict).toMatchObject({ kind: 'deny', code: 'merchant_not_allowed' })
    h.dispose()
  })

  it('order: path 2 beats 3 (payee mismatch + wrong currency)', async () => {
    const h = await mkHarness()
    await addShop(h, { payeeNamePin: 'acme llc' })
    const result = await h.gate.evaluate(
      intent({ payeeName: 'Evil Corp', currency: 'EUR', at: h.clock.now() })
    )
    expect(result.verdict).toMatchObject({ kind: 'deny', code: 'payee_mismatch' })
    h.dispose()
  })

  it('order: path 3 beats 4 (wrong currency + per-txn breach)', async () => {
    const h = await mkHarness()
    await addShop(h)
    const result = await h.gate.evaluate(intent({ currency: 'EUR', amountMinor: 999_999, at: h.clock.now() }))
    expect(result.verdict).toMatchObject({ kind: 'deny', code: 'currency_mismatch' })
    h.dispose()
  })

  it('order: path 5 beats 6 (category + merchant-daily both breached)', async () => {
    const h = await mkHarness()
    await addShop(h, { dailyLimitMinor: 5_000 })
    await h.gate.categoryCaps.setCategoryCap({ category: 'groceries', windowMs: 7 * 86_400_000, limitMinor: 6_000 })
    await seedSpent(h, 9, { amountMinor: 500, category: 'groceries', stepMs: 10 * MIN })
    const result = await h.gate.evaluate(intent({ amountMinor: 2_000, category: 'groceries', at: h.clock.now() }))
    expect(result.verdict).toEqual({ kind: 'deny', code: 'category_cap', reason: DENY_REASONS.categoryCap })
    h.dispose()
  })

  it('order: path 6 beats 7 (merchant-daily + velocity both breached)', async () => {
    const h = await mkHarness()
    await addShop(h, { dailyLimitMinor: 5_000 })
    await seedSpent(h, 9, { amountMinor: 500, stepMs: 1_000 })
    const result = await h.gate.evaluate(intent({ amountMinor: 600, at: h.clock.now() }))
    expect(result.verdict).toEqual({ kind: 'deny', code: 'amount_cap', reason: DENY_REASONS.merchantDaily })
    h.dispose()
  })

  it('order: path 7 beats 8 (velocity + budget both breached)', async () => {
    const h = await mkHarness({ budget: fixedBudget({ state: 'paused' }) })
    await addShop(h)
    await seedSpent(h, 8, { amountMinor: 100, stepMs: 1_000 })
    const result = await h.gate.evaluate(intent({ amountMinor: 100, at: h.clock.now() }))
    expect(result.verdict).toEqual({ kind: 'deny', code: 'velocity', reason: DENY_REASONS.velocity1h })
    h.dispose()
  })

  it('order: path 8 beats 9 (budget breach + threshold -> no hold, no approval)', async () => {
    const h = await mkHarness({ budget: fixedBudget({ state: 'paused' }) })
    await addShop(h)
    const result = await h.gate.evaluate(intent({ amountMinor: 20_000, at: h.clock.now() }))
    expect(result.verdict).toEqual({ kind: 'deny', code: 'amount_cap', reason: DENY_REASONS.spendBudget })
    expect(inboxOf(h).list()).toHaveLength(0)
    h.dispose()
  })

  /* ── Hold resolution ────────────────────────────────────────────────────── */

  it('approve resolves into an allow receipt, spend replays it, and it never resolves twice', async () => {
    const h = await mkHarness()
    await addShop(h)
    const { held, approvalId } = await holdOne(h)
    inboxOf(h).decide(approvalId, { decision: 'approve' })
    const resolved = await h.gate.resolveHold({ approvalId, intent: held })
    expect(resolved.receipt.payload.verdict).toEqual({ kind: 'allow', reason: APPROVAL_GRANTED_REASON })
    expect(resolved.receipt.payload.decidedBy).toBe('approval')
    expect(resolved.receipt.payload.approvalId).toBe(approvalId)
    expect((await h.gate.replayReceipts()).spentByCurrency.get('USD')).toBe(10_000)
    await expectGateError(() => h.gate.resolveHold({ approvalId, intent: held }), 'commerceGate.approval_resolved')
    h.dispose()
  })

  it('reject resolves into a deny receipt and the spend never counts', async () => {
    const h = await mkHarness()
    await addShop(h)
    const { held, approvalId } = await holdOne(h)
    inboxOf(h).decide(approvalId, { decision: 'reject' })
    const resolved = await h.gate.resolveHold({ approvalId, intent: held })
    expect(resolved.receipt.payload.verdict).toEqual({
      kind: 'deny',
      code: 'amount_cap',
      reason: DENY_REASONS.rejectedByApprover
    })
    expect((await h.gate.replayReceipts()).spentCount).toBe(0)
    expect((await h.gate.verifyReceipts()).ok).toBe(true)
    h.dispose()
  })

  it('an approved amount edit below the threshold rechecks to allow and records the edited cart', async () => {
    const h = await mkHarness()
    await addShop(h)
    const { approvalId } = await holdOne(h, 15_000)
    inboxOf(h).decide(approvalId, { decision: 'approve' })
    const edited = intent({ amountMinor: 5_000, at: h.clock.now() })
    const resolved = await h.gate.resolveHold({ approvalId, intent: edited })
    expect(resolved.receipt.payload.verdict).toEqual({ kind: 'allow', reason: ALLOW_REASON })
    expect(resolved.receipt.payload.intent.amountMinor).toBe(5_000)
    expect((await h.gate.replayReceipts()).spentByCurrency.get('USD')).toBe(5_000)
    h.dispose()
  })

  it('an approved amount edit above the per-transaction cap rechecks to deny/per-txn', async () => {
    const h = await mkHarness()
    await addShop(h)
    const { approvalId } = await holdOne(h, 15_000)
    inboxOf(h).decide(approvalId, { decision: 'approve' })
    const edited = intent({ amountMinor: 600_001, at: h.clock.now() })
    const resolved = await h.gate.resolveHold({ approvalId, intent: edited })
    expect(resolved.receipt.payload.verdict).toEqual({ kind: 'deny', code: 'amount_cap', reason: DENY_REASONS.perTxn })
    expect((await h.gate.replayReceipts()).spentCount).toBe(0)
    h.dispose()
  })

  it('a recheck that would hold again denies approval-still-required and mints no second approval', async () => {
    const h = await mkHarness()
    await addShop(h)
    const { approvalId } = await holdOne(h, 15_000)
    inboxOf(h).decide(approvalId, { decision: 'approve' })
    const editedUp = intent({ amountMinor: 20_000, at: h.clock.now() })
    const resolved = await h.gate.resolveHold({ approvalId, intent: editedUp })
    expect(resolved.receipt.payload.verdict).toEqual({
      kind: 'deny',
      code: 'amount_cap',
      reason: DENY_REASONS.approvalStillRequired
    })
    // loop-safe: exactly one approval ever existed for this transaction
    expect(inboxOf(h).list()).toHaveLength(1)
    h.dispose()
  })

  it('an edit decision re-evaluates; an edit that changes nothing refuses typed', async () => {
    const h = await mkHarness()
    await addShop(h)
    const first = await holdOne(h, 15_000)
    inboxOf(h).decide(first.approvalId, { decision: 'edit', edited: { amountMinor: 4_000 } })
    const resolved = await h.gate.resolveHold({
      approvalId: first.approvalId,
      intent: intent({ amountMinor: 4_000, at: h.clock.now() })
    })
    expect(resolved.receipt.payload.verdict).toEqual({ kind: 'allow', reason: ALLOW_REASON })

    const second = await holdOne(h, 15_000)
    inboxOf(h).decide(second.approvalId, { decision: 'edit' })
    await expectGateError(
      () => h.gate.resolveHold({ approvalId: second.approvalId, intent: second.held }),
      'commerceGate.edit_unchanged'
    )
    h.dispose()
  })

  it('refuses unknown approvals, pending holds and expired holds typed', async () => {
    const h = await mkHarness({ approvalTtlMs: MIN })
    await addShop(h)
    await expectGateError(
      () => h.gate.resolveHold({ approvalId: 'approval_missing', intent: intent({ at: h.clock.now() }) }),
      'commerceGate.approval_unknown'
    )
    const { held, approvalId } = await holdOne(h)
    await expectGateError(() => h.gate.resolveHold({ approvalId, intent: held }), 'commerceGate.approval_pending')
    h.clock.advance(MIN + 1_000)
    await expectGateError(() => h.gate.resolveHold({ approvalId, intent: held }), 'commerceGate.approval_expired')
    h.dispose()
  })

  it('a resolution intent differing outside amount/host is intent_mismatch', async () => {
    const h = await mkHarness()
    await addShop(h)
    const { held, approvalId } = await holdOne(h)
    inboxOf(h).decide(approvalId, { decision: 'approve' })
    const foreignCart = intent({ amountMinor: 10_000, at: h.clock.now(), cartDigest: 'foreign-cart' })
    await expectGateError(() => h.gate.resolveHold({ approvalId, intent: foreignCart }), 'commerceGate.intent_mismatch')
    const otherCurrency = intent({ amountMinor: 10_000, currency: 'EUR', at: held.at })
    await expectGateError(
      () => h.gate.resolveHold({ approvalId, intent: otherCurrency }),
      'commerceGate.intent_mismatch'
    )
    h.dispose()
  })

  it('refuses malformed resolve commands typed', async () => {
    const h = await mkHarness()
    const held = intent({ at: h.clock.now() })
    await expectGateError(
      () => h.gate.resolveHold({ approvalId: 'approval_x', intent: held, extra: 1 } as never),
      'commerceGate.intent_invalid'
    )
    await expectGateError(
      () => h.gate.resolveHold({ approvalId: '', intent: held }),
      'commerceGate.intent_invalid'
    )
    h.dispose()
  })

  it('a decision pushed through noteDecision resolves after a reopen with a fresh inbox', async () => {
    const h = await mkHarness()
    await addShop(h)
    const { held, approvalId } = await holdOne(h, 12_000)
    await h.gate.noteDecision(approvalId, { decision: 'approve' })
    const freshInbox = new MemoryCommerceApprovalPort(h.clock, h.ids.next)
    const h2 = await h.reopen({ approvals: freshInbox })
    const resolved = await h2.gate.resolveHold({ approvalId, intent: held })
    expect(resolved.receipt.payload.verdict).toEqual({ kind: 'allow', reason: APPROVAL_GRANTED_REASON })
    expect((await h2.gate.replayReceipts()).spentByCurrency.get('USD')).toBe(12_000)
    h.dispose()
  })

  /* ── Idempotency ────────────────────────────────────────────────────────── */

  it('a retried checkout in the same minute records once; the next minute records again', async () => {
    const h = await mkHarness()
    await addShop(h)
    const cart = intent({ amountMinor: 4_000, at: h.clock.now() })
    const first = await h.gate.evaluate(cart)
    const retry = await h.gate.evaluate(cart)
    expect(first.verdict).toEqual({ kind: 'allow', reason: ALLOW_REASON })
    expect(retry.verdict).toEqual(first.verdict)
    expect(retry.duplicate).toBe(true)
    expect(retry.receiptId).toBe(first.receiptId)
    expect((await h.gate.readReceipts(10)).receipts).toHaveLength(1)
    h.clock.advance(61_000)
    const again = await h.gate.evaluate(cart)
    expect(again.duplicate).toBe(false)
    expect((await h.gate.readReceipts(10)).receipts).toHaveLength(2)
    expect((await h.gate.replayReceipts()).spentByCurrency.get('USD')).toBe(8_000)
    h.dispose()
  })

  it('an explicit idempotency key dedupes across minutes', async () => {
    const h = await mkHarness()
    await addShop(h)
    const first = await h.gate.evaluate(intent({ amountMinor: 500, at: h.clock.now() }), {
      idempotencyKey: 'order-77'
    })
    h.clock.advance(5 * MIN)
    const retry = await h.gate.evaluate(intent({ amountMinor: 500, at: h.clock.now() }), {
      idempotencyKey: 'order-77'
    })
    expect(retry.duplicate).toBe(true)
    expect(retry.receiptId).toBe(first.receiptId)
    expect((await h.gate.readReceipts(10)).receipts).toHaveLength(1)
    h.dispose()
  })

  it('a denial records its receipt but never counts as spend', async () => {
    const h = await mkHarness()
    await addShop(h)
    const result = await h.gate.evaluate(intent({ amountMinor: 600_001, at: h.clock.now() }))
    expect(result.verdict).toMatchObject({ kind: 'deny', code: 'amount_cap' })
    const receipts = (await h.gate.readReceipts(10)).receipts
    expect(receipts).toHaveLength(1)
    expect(receipts[0]!.payload.verdict.kind).toBe('deny')
    expect((await h.gate.replayReceipts()).spentCount).toBe(0)
    h.dispose()
  })

  /* ── Concurrency ────────────────────────────────────────────────────────── */

  it('two concurrent checkouts cannot both spend past the daily cap', async () => {
    const h = await mkHarness()
    await addShop(h, { dailyLimitMinor: 1_500 })
    const a = h.gate.evaluate(intent({ amountMinor: 1_000, category: 'a', at: h.clock.now() }))
    const b = h.gate.evaluate(intent({ amountMinor: 1_000, category: 'b', at: h.clock.now() }))
    const [va, vb] = await Promise.all([a, b])
    const kinds = [va.verdict.kind, vb.verdict.kind].sort()
    expect(kinds).toEqual(['allow', 'deny'])
    expect((await h.gate.replayReceipts()).spentByCurrency.get('USD')).toBe(1_000)
    h.dispose()
  })

  /* ── Events + audit (observational) ─────────────────────────────────────── */

  it('verdict and hold events carry honest severity and facts', async () => {
    const audit = collectingAudit()
    const h = await mkHarness({ audit })
    await addShop(h)
    await h.gate.evaluate(intent({ amountMinor: 500, at: h.clock.now() }))
    const hold = await h.gate.evaluate(intent({ amountMinor: 10_000, at: h.clock.now() }))
    await h.gate.evaluate(intent({ merchantHost: 'nope.example.com', at: h.clock.now() }))
    const verdicts = h.events.events.filter((event) => event.kind === 'commerce.verdict')
    expect(verdicts.map((event) => event.severity)).toEqual(['info', 'notice', 'warn'])
    expect(verdicts[0]!.payload).toMatchObject({ verdictKind: 'allow', reason: ALLOW_REASON })
    expect(verdicts[1]!.payload).toMatchObject({
      verdictKind: 'hold-for-approval',
      approvalId: (hold.verdict as { approvalId: string }).approvalId
    })
    expect(verdicts[2]!.payload).toMatchObject({ verdictKind: 'deny', code: 'merchant_not_allowed' })
    const holdEvents = h.events.events.filter((event) => event.kind === 'commerce.hold')
    expect(holdEvents).toHaveLength(1)
    expect(holdEvents[0]!.payload).toMatchObject({ merchantHost: 'shop.example.com', amountMinor: 10_000 })
    // receipts land on the audit chain too
    expect(audit.entries.some((entry) => entry.action === 'commerce.hold')).toBe(true)
    expect(audit.entries.some((entry) => entry.action === 'commerce.receipt')).toBe(true)
    h.dispose()
  })

  it('a failing audit port is observational: the verdict is unchanged and the failure is logged', async () => {
    const h = await mkHarness({
      audit: {
        record: () => {
          throw new Error('audit down')
        }
      }
    })
    await addShop(h)
    const result = await h.gate.evaluate(intent({ amountMinor: 500, at: h.clock.now() }))
    expect(result.verdict.kind).toBe('allow')
    expect(h.logger.warnings().some((line) => line.message.includes('audit write failed'))).toBe(true)
    h.dispose()
  })

  /* ── Injected integrations ──────────────────────────────────────────────── */

  it('adapts the wake queue projection into a budget port', async () => {
    const calls: Array<{ scopeKind: string; scopeId: string; usd: number }> = []
    const queue = {
      projectedAssessment: (scopeKind: 'company' | 'agent' | 'project', scopeId: string, usd: number) => {
        calls.push({ scopeKind, scopeId, usd })
        return { state: usd > 100 ? ('paused' as const) : ('ok' as const) }
      }
    }
    const port: CommerceBudgetPort = budgetPortFromWakeQueue(
      queue,
      { scopeKind: 'company', scopeId: 'acme' },
      ({ amountMinor }) => amountMinor / 100
    )
    const ok = await port.assess({ amountMinor: 5_000, currency: 'USD', merchantHost: 'shop.example.com', at: 0 })
    expect(ok.state).toBe('ok')
    expect(calls[0]).toEqual({ scopeKind: 'company', scopeId: 'acme', usd: 50 })
    const paused = await port.assess({ amountMinor: 20_000, currency: 'USD', merchantHost: 'shop.example.com', at: 0 })
    expect(paused.state).toBe('paused')
    await expectGateError(
      async () =>
        budgetPortFromWakeQueue(queue, { scopeKind: 'company', scopeId: 'acme' }, () => -1).assess({
          amountMinor: 1,
          currency: 'USD',
          merchantHost: 'shop.example.com',
          at: 0
        }),
      'commerceGate.minor_units'
    )
  })

  it('the approval inbox is one-decision and clock-expiring', async () => {
    const h = await mkHarness()
    const inbox = inboxOf(h)
    const request: CommerceApprovalRequest = {
      title: 'Pay example',
      summary: 'summary',
      payloadHash: 'a'.repeat(64),
      riskBand: 'critical',
      requestedBy: 'test'
    }
    const ticket = await inbox.request(request, { ttlMs: MIN })
    expect(await inbox.decision(ticket.approvalId)).toBeUndefined()
    inbox.decide(ticket.approvalId, { decision: 'approve' })
    expect((await inbox.decision(ticket.approvalId))?.decision).toBe('approve')
    expect(() => inbox.decide(ticket.approvalId, { decision: 'reject' })).toThrow(CommerceGateError)

    const expiring = await inbox.request(request, { ttlMs: MIN })
    h.clock.advance(MIN)
    let code: string | undefined
    try {
      inbox.decide(expiring.approvalId, { decision: 'reject' })
    } catch (error) {
      code = (error as CommerceGateError).code
    }
    expect(code).toBe('commerceGate.approval_expired')
    h.dispose()
  })

  it('an optional Policy Gateway clearance row refuses non-allow verdicts', async () => {
    const execute: GateStep = {
      id: TERMINAL_CHECKOUT_STEP,
      title: 'Clearance',
      check: () => ({ outcome: 'pass', reason: 'checkout-cleared' })
    }
    const denying = await mkHarness({
      steps: [
        policyClearanceCheck(() => ({ verdict: 'deny', reason: 'blocked-host' })),
        execute
      ]
    })
    const denied = await denying.gate.evaluate(intent())
    expect(denied.verdict).toEqual({ kind: 'deny', code: 'policy_refused', reason: DENY_REASONS.policyDenied })
    denying.dispose()

    const asking = await mkHarness({
      steps: [
        policyClearanceCheck(() => ({ verdict: 'require_approval', reason: 'needs-human' })),
        execute
      ]
    })
    const held = await asking.gate.evaluate(intent())
    expect(held.verdict).toEqual({
      kind: 'deny',
      code: 'policy_refused',
      reason: DENY_REASONS.policyApprovalRequired
    })
    asking.dispose()

    const allowing = await mkHarness({
      steps: [policyClearanceCheck(() => ({ verdict: 'allow', reason: 'rule_matched' })), execute]
    })
    const allowed = await allowing.gate.evaluate(intent())
    expect(allowed.verdict.kind).toBe('allow')
    allowing.dispose()
  })

  it('pins the default ladder order as policy', async () => {
    const h = await mkHarness()
    // A gate constructed with the default plan exposes it through the runs it makes.
    const result = await h.gate.evaluate(intent({ merchantHost: 'unknown.example.com', at: T0 }))
    expect(result.trail.map((record) => record.stepId)).toEqual(['merchant_allowlisted'])
    h.dispose()
  })
})

/** Local helper: the policy row over a scripted gateway slice. */
function policyClearanceCheck(
  answer: () => { verdict: 'allow' | 'deny' | 'require_approval'; reason: string }
) {
  return policyClearanceStep({ evaluate: answer })
}
