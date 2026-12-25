import { describe, expect, it } from 'vitest'
import { cashConversionCycleCapability, computeCashConversionCycle } from './cashConversionCycle'
import type { CapabilityContext, CapabilityOutcome } from '../capability'

const context: CapabilityContext = {
  mode: 'work',
  profile: 'business_operator',
  requestText: 'work out our cash conversion cycle',
  now: 1_700_000_000_000
}

function run(input: unknown, overrides: Partial<CapabilityContext> = {}): CapabilityOutcome {
  return cashConversionCycleCapability.run({ ...context, ...overrides }, input) as CapabilityOutcome
}

const base = {
  inventory: 100,
  receivables: 200,
  payables: 150,
  costOfGoodsSold: 730,
  revenue: 1460,
  purchases: 730,
  periodDays: 365
}

describe('feat-cash-conversion-cycle', () => {
  it('computes DIO, DSO, DPO, CCC and cash tied up', () => {
    const result = computeCashConversionCycle(base)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.metrics.dioDays).toBe(50)
    expect(result.metrics.dsoDays).toBe(50)
    expect(result.metrics.dpoDays).toBe(75)
    expect(result.metrics.cccDays).toBe(25)
    expect(result.metrics.cashTiedUp).toBe(150)
    expect(result.metrics.formulas.ccc).toBe('CCC = DIO + DSO − DPO')
  })

  it('exposes the exact cash effect of a one-day change in each component', () => {
    const result = computeCashConversionCycle(base)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.metrics.componentEffects.inventory.oneDayIncrease).toEqual({ cccDays: 1, cashTiedUp: 2 })
    expect(result.metrics.componentEffects.receivables.oneDayIncrease).toEqual({ cccDays: 1, cashTiedUp: 4 })
    expect(result.metrics.componentEffects.payables.oneDayIncrease).toEqual({ cccDays: -1, cashTiedUp: -2 })
  })

  it('projects a scenario change without recommending it', () => {
    const result = computeCashConversionCycle({ ...base, scenario: { inventoryDays: -10 } })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.metrics.scenario?.projected.cccDays).toBe(15)
    expect(result.metrics.scenario?.change).toEqual({ cccDays: -10, cashTiedUp: -20 })
    expect(result.metrics.disclaimer).toMatch(/Not investment/)
    expect(JSON.stringify(result.metrics)).not.toMatch(/you should|we recommend/i)
  })

  it('defaults purchases to COGS and the period to 365 days, and says so', () => {
    const result = computeCashConversionCycle({ ...base, purchases: undefined, periodDays: undefined })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.metrics.dpoDays).toBe(75)
    expect(result.metrics.assumptions).toEqual([
      'purchases was not supplied; DPO uses costOfGoodsSold as the denominator',
      'periodDays was not supplied; 365 days is used'
    ])
  })

  it('reports a negative CCC as arithmetic, not as a goal', () => {
    const result = computeCashConversionCycle({ inventory: 10, receivables: 10, payables: 1000, costOfGoodsSold: 365, revenue: 365, periodDays: 365 })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.metrics.cccDays).toBe(-980)
    expect(result.metrics.interpretation.join(' ')).toMatch(/not automatically desirable/)
  })

  it('refuses invalid amounts and denominators', () => {
    expect(computeCashConversionCycle(null).ok).toBe(false)
    expect(computeCashConversionCycle({ ...base, inventory: -1 }).ok).toBe(false)
    expect(computeCashConversionCycle({ ...base, costOfGoodsSold: 0 }).ok).toBe(false)
    expect(computeCashConversionCycle({ ...base, revenue: Number.NaN }).ok).toBe(false)
    expect(computeCashConversionCycle({ ...base, periodDays: 12.5 }).ok).toBe(false)
    expect(computeCashConversionCycle({ ...base, scenario: { inventoryDays: -100 } }).ok).toBe(false)
    expect(computeCashConversionCycle({ ...base, scenario: 'shorter' }).ok).toBe(false)
  })

  it('runs through the capability with explicit formula verification', () => {
    const outcome = run(base)
    expect(outcome.ok).toBe(true)
    expect(outcome.verification.find((entry) => entry.check === 'formula-explicit')?.ok).toBe(true)
    expect(outcome.verification.find((entry) => entry.check === 'no-investment-advice')?.ok).toBe(true)
    expect(outcome.rationale).toMatch(/CCC is 25 days/)
  })

  it('fails closed outside the work mode', () => {
    const outcome = run(base, { mode: 'personal' })
    expect(outcome.ok).toBe(false)
    expect(outcome.verification[0]).toMatchObject({ check: 'mode-supported', ok: false })
  })

  it('declares its research provenance and implementation type', () => {
    expect(cashConversionCycleCapability.id).toBe('feat-cash-conversion-cycle')
    expect(cashConversionCycleCapability.researchId).toBe('ev-working-capital-profitability')
    expect(cashConversionCycleCapability.implementationType).toBe('deterministic-algorithm')
  })
})
