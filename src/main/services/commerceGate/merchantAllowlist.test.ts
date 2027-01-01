/**
 * Merchant allowlist: identity normalization, typed validation, claim-stable
 * de-duplication (host + pin, inactive entries included), activation, and
 * durable persistence.
 */
import { describe, expect, it } from 'vitest'
import { addShop, expectGateError, mkHarness, merchantFixture } from './commerceGateTestkit'
import { selectMerchantRule } from './merchantAllowlist'

describe('merchant allowlist', () => {
  it('adds a normalized rule assigned id, createdAt and active', async () => {
    const h = await mkHarness()
    expect(() => h.dispose()).not.toThrow()
    const rule = await addShop(h, {
      host: 'WWW.Shop.Example.COM.',
      currency: 'eur',
      payeeNamePin: 'ACME LLC',
      categories: [' Groceries ', 'groceries', 'Travel']
    })
    expect(rule.id).toMatch(/^merchant_/)
    expect(rule.host).toBe('shop.example.com')
    expect(rule.currency).toBe('EUR')
    expect(rule.payeeNamePin).toBe('acme llc')
    expect(rule.categories).toEqual(['groceries', 'travel'])
    expect(rule.active).toBe(true)
    expect(rule.createdAt).toBe(h.clock.now())
    h.dispose()
  })

  it('refuses unsupported currency, bad minor units, bad categories and unknown fields', async () => {
    const h = await mkHarness()
    await expectGateError(() => addShop(h, { currency: 'zzz' }), 'commerceGate.currency_unsupported')
    await expectGateError(() => addShop(h, { perTxnLimitMinor: 10.5 }), 'commerceGate.minor_units')
    await expectGateError(() => addShop(h, { dailyLimitMinor: -1 }), 'commerceGate.minor_units')
    await expectGateError(() => addShop(h, { categories: ['ok', ''] }), 'commerceGate.categories_invalid')
    await expectGateError(
      () => h.gate.merchants.addMerchant({ ...merchantFixture(), extra: 'nope' } as never),
      'commerceGate.merchant_invalid'
    )
    const units = await expectGateError(
      () => addShop(h, { approvalThresholdMinor: Number.NaN }),
      'commerceGate.minor_units'
    )
    expect(units.details.field).toBe('approvalThresholdMinor')
    h.dispose()
  })

  it('requires the approval threshold at or below the per-transaction cap', async () => {
    const h = await mkHarness()
    await expectGateError(
      () => addShop(h, { perTxnLimitMinor: 500, approvalThresholdMinor: 501 }),
      'commerceGate.threshold_above_limit'
    )
    const boundary = await addShop(h, { host: 'edge.example.com', perTxnLimitMinor: 500, approvalThresholdMinor: 500 })
    expect(boundary.approvalThresholdMinor).toBe(500)
    h.dispose()
  })

  it('de-dupes by host + pin: any spelling of the same pair is a typed duplicate', async () => {
    const h = await mkHarness()
    await addShop(h)
    for (const over of [{}, { host: 'WWW.SHOP.EXAMPLE.COM' }, { host: 'https://shop.example.com/x' }]) {
      const error = await expectGateError(() => addShop(h, over), 'commerceGate.merchant_duplicate')
      expect(error.details.existingId).toMatch(/^merchant_/)
    }
    h.dispose()
  })

  it('same host with a different pin is a distinct merchant; same pin in any case is not', async () => {
    const h = await mkHarness()
    const pinned = await addShop(h, { payeeNamePin: 'Acme LLC' })
    await expectGateError(() => addShop(h, { payeeNamePin: 'acme llc' }), 'commerceGate.merchant_duplicate')
    const other = await addShop(h, { payeeNamePin: 'other corp' })
    expect(other.id).not.toBe(pinned.id)
    h.dispose()
  })

  it('an inactive merchant still claims its identity', async () => {
    const h = await mkHarness()
    const rule = await addShop(h, { payeeNamePin: 'acme llc' })
    await h.gate.merchants.setMerchantActive(rule.id, false)
    await expectGateError(() => addShop(h, { payeeNamePin: 'ACME LLC' }), 'commerceGate.merchant_duplicate')
    h.dispose()
  })

  it('activates/deactivates; an unknown id refuses typed', async () => {
    const h = await mkHarness()
    const rule = await addShop(h)
    expect((await h.gate.merchants.setMerchantActive(rule.id, false)).active).toBe(false)
    expect((await h.gate.merchants.setMerchantActive(rule.id, true)).active).toBe(true)
    await expectGateError(() => h.gate.merchants.setMerchantActive('merchant_missing', false), 'commerceGate.merchant_unknown')
    h.dispose()
  })

  it('lists in creation order and only active rules for a host', async () => {
    const h = await mkHarness()
    const first = await addShop(h, { host: 'a.example.com' })
    h.clock.advance(1)
    const second = await addShop(h, { host: 'b.example.com' })
    const list = await h.gate.merchants.listMerchants()
    expect(list.map((rule) => rule.id)).toEqual([first.id, second.id])
    await h.gate.merchants.setMerchantActive(first.id, false)
    expect(await h.gate.merchants.activeRulesForHost('A.EXAMPLE.COM')).toHaveLength(0)
    expect(await h.gate.merchants.activeRulesForHost('b.example.com')).toHaveLength(1)
    h.dispose()
  })

  it('persists across a reopen over the same directory', async () => {
    const h = await mkHarness()
    await addShop(h, { payeeNamePin: 'acme llc' })
    await addShop(h, { host: 'other.example.com' })
    const h2 = await h.reopen()
    const list = await h2.gate.merchants.listMerchants()
    expect(list).toHaveLength(2)
    expect(list[0]?.payeeNamePin).toBe('acme llc')
    h.dispose()
  })

  it('selects deterministically: pin match wins, else unpinned, else fail closed', async () => {
    const h = await mkHarness()
    const unpinned = await addShop(h)
    const pinned = await addShop(h, { payeeNamePin: 'acme llc' })
    const rules = await h.gate.merchants.activeRulesForHost('shop.example.com')
    expect(selectMerchantRule(rules, undefined)).toEqual({ rule: unpinned })
    expect(selectMerchantRule(rules, 'ACME LLC')).toEqual({ rule: pinned })
    expect(selectMerchantRule([], 'acme')).toBeUndefined()
    await h.gate.merchants.setMerchantActive(unpinned.id, false)
    const onlyPinned = await h.gate.merchants.activeRulesForHost('shop.example.com')
    expect(selectMerchantRule(onlyPinned, 'someone else')).toEqual({ payeeMismatch: true })
    h.dispose()
  })
})
