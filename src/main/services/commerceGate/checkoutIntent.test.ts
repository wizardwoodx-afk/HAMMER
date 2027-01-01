/**
 * Checkout intent: strict shape validation (unknown fields refuse), money and
 * time discipline, and normalization that canonicalizes identity fields
 * without ever rounding money.
 */
import { describe, expect, it } from 'vitest'
import {
  CHECKOUT_INTENT_FIELDS,
  assertCheckoutIntent,
  normalizeCheckoutIntent,
  type CheckoutIntent
} from './checkoutIntent'
import { expectGateError, intent } from './commerceGateTestkit'

describe('checkout intent (validation + normalization)', () => {
  it('accepts a well-formed intent with the optional fields absent or present', () => {
    expect(() => assertCheckoutIntent(intent())).not.toThrow()
    expect(() =>
      assertCheckoutIntent(intent({ payeeName: 'Acme LLC', category: 'groceries' }))
    ).not.toThrow()
    expect(CHECKOUT_INTENT_FIELDS).toHaveLength(7)
  })

  it('refuses unknown fields with intent_invalid', async () => {
    await expectGateError(
      async () => assertCheckoutIntent({ ...intent(), extra: 'nope' } as unknown as CheckoutIntent),
      'commerceGate.intent_invalid'
    )
  })

  it('refuses bad money with minor_units, not a verdict', async () => {
    for (const amountMinor of [-1, 10.5, Number.NaN]) {
      await expectGateError(
        async () => assertCheckoutIntent({ ...intent(), amountMinor } as CheckoutIntent),
        'commerceGate.minor_units'
      )
    }
  })

  it('refuses empty identity fields and bad time with intent_invalid', async () => {
    const cases: CheckoutIntent[] = [
      { ...intent(), merchantHost: ' ' },
      { ...intent(), currency: '' },
      { ...intent(), cartDigest: '' },
      { ...intent(), at: -5 },
      { ...intent(), at: 1.5 },
      { ...intent(), payeeName: '   ' },
      { ...intent(), category: '' }
    ]
    for (const candidate of cases) {
      await expectGateError(async () => assertCheckoutIntent(candidate), 'commerceGate.intent_invalid')
    }
  })

  it('normalizes host and currency canonically and trims the cart digest', () => {
    const normalized = normalizeCheckoutIntent(
      intent({ merchantHost: 'WWW.Shop.Example.COM.', currency: ' usd ', cartDigest: '  digest-1  ' })
    )
    expect(normalized.merchantHost).toBe('shop.example.com')
    expect(normalized.currency).toBe('USD')
    expect(normalized.cartDigest).toBe('digest-1')
  })

  it('never rounds money: a fractional amount still refuses after normalization', async () => {
    await expectGateError(
      async () => normalizeCheckoutIntent({ ...intent(), amountMinor: 10.5 }),
      'commerceGate.minor_units'
    )
  })

  it('keeps the presented payee name and category verbatim (identity is the pin compare)', () => {
    const normalized = normalizeCheckoutIntent(intent({ payeeName: 'Acme LLC', category: 'Groceries' }))
    expect(normalized.payeeName).toBe('Acme LLC')
    expect(normalized.category).toBe('Groceries')
  })
})
