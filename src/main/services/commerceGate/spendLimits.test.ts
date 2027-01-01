/**
 * Spend limits: category cap validation/persistence and the window counters
 * (spend folds + velocity) replayed from receipts. Counters are pure folds -
 * same receipts, same window, same answer - and only allow verdicts count.
 */
import { describe, expect, it } from 'vitest'
import {
  HOUR,
  MIN,
  expectGateError,
  mkHarness,
  seedSpent
} from './commerceGateTestkit'
import {
  DAY_MS,
  HOUR_MS,
  VELOCITY_1H_MAX,
  VELOCITY_24H_MAX,
  WINDOW_MAX_MS,
  computeSpendIn,
  hostVelocity,
  isSpentReceipt,
  spentByCurrency,
  type SpentReceiptLike
} from './spendLimits'

function receiptLike(over: {
  at: number
  amountMinor?: number
  host?: string
  category?: string
  currency?: string
  kind?: 'allow' | 'deny'
}): SpentReceiptLike & { payload: { intent: { currency: string } } } {
  return {
    payload: {
      verdict:
        over.kind === 'deny'
          ? { kind: 'deny' }
          : { kind: 'allow' },
      intent: {
        merchantHost: over.host ?? 'shop.example.com',
        amountMinor: over.amountMinor ?? 100,
        currency: over.currency ?? 'USD',
        ...(over.category !== undefined ? { category: over.category } : {})
      },
      decidedAt: over.at
    }
  } as SpentReceiptLike & { payload: { intent: { currency: string } } }
}

describe('spend limits (category caps + velocity counters)', () => {
  it('validates the cap window band [1h, 30d], limit and category with typed codes', async () => {
    const h = await mkHarness()
    const caps = h.gate.categoryCaps
    for (const windowMs of [HOUR_MS - 1, WINDOW_MAX_MS + 1, 1.5]) {
      await expectGateError(
        () => caps.setCategoryCap({ category: 'groceries', windowMs, limitMinor: 1 }),
        'commerceGate.window_out_of_bounds'
      )
    }
    await expectGateError(
      () => caps.setCategoryCap({ category: 'groceries', windowMs: DAY_MS, limitMinor: -1 }),
      'commerceGate.minor_units'
    )
    await expectGateError(
      () => caps.setCategoryCap({ category: '  ', windowMs: DAY_MS, limitMinor: 10 }),
      'commerceGate.category_invalid'
    )
    await expectGateError(
      () =>
        caps.setCategoryCap({ category: 'groceries', windowMs: DAY_MS, limitMinor: 10, extra: 1 } as never),
      'commerceGate.cap_invalid'
    )
    // the band edges are legal
    await caps.setCategoryCap({ category: 'groceries', windowMs: HOUR_MS, limitMinor: 1 })
    await caps.setCategoryCap({ category: 'travel', windowMs: WINDOW_MAX_MS, limitMinor: 2 })
    h.dispose()
  })

  it('normalizes the category and upserts (a mapping, not a list)', async () => {
    const h = await mkHarness()
    const caps = h.gate.categoryCaps
    await caps.setCategoryCap({ category: '  Groceries ', windowMs: DAY_MS, limitMinor: 5_000 })
    await caps.setCategoryCap({ category: 'GROCERIES', windowMs: 7 * DAY_MS, limitMinor: 9_000 })
    expect(await caps.categoryCaps()).toEqual([
      { category: 'groceries', windowMs: 7 * DAY_MS, limitMinor: 9_000 }
    ])
    expect(await caps.capFor('Groceries')).toEqual({
      category: 'groceries',
      windowMs: 7 * DAY_MS,
      limitMinor: 9_000
    })
    h.dispose()
  })

  it('persists caps across a reopen', async () => {
    const h = await mkHarness()
    await h.gate.categoryCaps.setCategoryCap({ category: 'groceries', windowMs: 7 * DAY_MS, limitMinor: 9_000 })
    const h2 = await h.reopen()
    expect(await h2.gate.categoryCaps.capFor('GROCERIES')).toEqual({
      category: 'groceries',
      windowMs: 7 * DAY_MS,
      limitMinor: 9_000
    })
    h.dispose()
  })

  it('only allow verdicts count as spent', () => {
    expect(isSpentReceipt(receiptLike({ at: 0 }))).toBe(true)
    expect(isSpentReceipt(receiptLike({ at: 0, kind: 'deny' }))).toBe(false)
    const totals = computeSpendIn(
      [receiptLike({ at: 10, amountMinor: 1_000 }), receiptLike({ at: 10, amountMinor: 2_000, kind: 'deny' })],
      0,
      100
    )
    expect(totals.totalMinor).toBe(1_000)
    expect(totals.spentCount).toBe(1)
  })

  it('window cuts are exact and inclusive on both ends', () => {
    const receipts = [receiptLike({ at: 0 }), receiptLike({ at: 50 }), receiptLike({ at: 100 }), receiptLike({ at: 101 })]
    expect(computeSpendIn(receipts, 0, 100).spentCount).toBe(3)
    expect(computeSpendIn(receipts, 51, 100).spentCount).toBe(1)
    expect(computeSpendIn(receipts, 101, 101).spentCount).toBe(1)
  })

  it('per-host and per-category cuts normalize their keys', () => {
    const totals = computeSpendIn(
      [
        receiptLike({ at: 10, amountMinor: 100, host: 'WWW.Shop.Example.COM.', category: 'Groceries' }),
        receiptLike({ at: 20, amountMinor: 200, host: 'shop.example.com', category: 'groceries' }),
        receiptLike({ at: 30, amountMinor: 400, host: 'other.example.com' })
      ],
      0,
      100
    )
    expect(totals.byHost.get('shop.example.com')).toBe(300)
    expect(totals.byHost.get('other.example.com')).toBe(400)
    expect(totals.hostCounts.get('shop.example.com')).toBe(2)
    expect(totals.byCategory.get('groceries')).toBe(300)
    expect(totals.totalMinor).toBe(700)
  })

  it('velocity reports 1h / 24h / 7d windows per host', () => {
    const base = 1_000_000_000
    const receipts = [
      receiptLike({ at: base, amountMinor: 100, host: 'shop.example.com' }),
      receiptLike({ at: base + 2 * HOUR, amountMinor: 200, host: 'shop.example.com' }),
      receiptLike({ at: base + 26 * HOUR, amountMinor: 400, host: 'shop.example.com' }),
      receiptLike({ at: base + 26 * HOUR, amountMinor: 800, host: 'other.example.com' })
    ]
    const now = base + 26 * HOUR
    const velocity = hostVelocity(receipts, 'shop.example.com', now)
    expect(velocity.count1h).toBe(1)
    expect(velocity.spend1hMinor).toBe(400)
    expect(velocity.count24h).toBe(2)
    expect(velocity.spend24hMinor).toBe(600)
    expect(velocity.spend7dMinor).toBe(700)
    // an unrelated host never leaks in
    expect(hostVelocity(receipts, 'third.example.com', now).count24h).toBe(0)
  })

  it('a receipt leaves the 1h window but stays in 24h as the clock advances', async () => {
    const h = await mkHarness()
    await seedSpent(h, 1, { amountMinor: 5_000, stepMs: 0 })
    const receipts = await h.gate.receipts.readVerified()
    expect(hostVelocity(receipts, 'shop.example.com', h.clock.now()).count1h).toBe(1)
    h.clock.advance(HOUR + MIN)
    expect(hostVelocity(receipts, 'shop.example.com', h.clock.now()).count1h).toBe(0)
    expect(hostVelocity(receipts, 'shop.example.com', h.clock.now()).count24h).toBe(1)
    h.dispose()
  })

  it('velocity constants are the documented policy numbers', () => {
    expect(VELOCITY_1H_MAX).toBe(8)
    expect(VELOCITY_24H_MAX).toBe(20)
  })

  it('spent totals per currency are never summed across currencies', () => {
    const totals = spentByCurrency(
      [
        receiptLike({ at: 10, amountMinor: 1_000, currency: 'USD' }),
        receiptLike({ at: 20, amountMinor: 500, currency: 'EUR' }),
        receiptLike({ at: 30, amountMinor: 250, currency: 'usd' }),
        receiptLike({ at: 40, amountMinor: 999, currency: 'USD', kind: 'deny' })
      ],
      0,
      100
    )
    expect(totals.get('USD')).toBe(1_250)
    expect(totals.get('EUR')).toBe(500)
    expect(totals.size).toBe(2)
  })
})
