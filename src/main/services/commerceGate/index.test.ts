/**
 * The barrel is the folder's public surface: every documented export must be
 * reachable through it, and the composed service must construct through the
 * same names a consumer imports.
 */
import { describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as surface from './index'
import { FixedClock, T0, merchantFixture } from './commerceGateTestkit'

describe('commerce gate barrel', () => {
  it('exports the composed service, the ordered gate, the ledger and the ports', () => {
    expect(typeof surface.CommerceGate).toBe('function')
    expect(typeof surface.commerceGate).toBe('function')
    expect(typeof surface.OrderedCheckoutGate).toBe('function')
    expect(typeof surface.ReceiptLedger).toBe('function')
    expect(typeof surface.MemoryCommerceApprovalPort).toBe('function')
    expect(typeof surface.budgetPortFromWakeQueue).toBe('function')
    expect(typeof surface.auditPortFromRuntimeAudit).toBe('function')
    expect(surface.TERMINAL_CHECKOUT_STEP).toBe('execute')
    expect(surface.DEFAULT_COMMERCE_STEP_IDS[surface.DEFAULT_COMMERCE_STEP_IDS.length - 1]).toBe('execute')
    expect(surface.ALLOW_REASON).toBe('within-limits')
    expect(surface.HOLD_REASON).toBe('approval-required')
    expect(surface.DENY_REASONS.perTxn).toBe('per-txn')
  })

  it('constructs a working gate through the barrel exports', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'si-commerce-barrel-'))
    try {
      const clock = new FixedClock(T0)
      const gate = surface.commerceGate({
        rootDir: dir,
        clock,
        approvals: new surface.MemoryCommerceApprovalPort(clock),
        budget: { assess: () => ({ state: 'unlimited' }) }
      })
      await gate.ready()
      await gate.merchants.addMerchant(merchantFixture())
      const result = await gate.evaluate(
        surface.normalizeCheckoutIntent({
          merchantHost: 'shop.example.com',
          amountMinor: 500,
          currency: 'USD',
          cartDigest: 'cart-1',
          at: T0
        })
      )
      expect(result.verdict.kind).toBe('allow')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
