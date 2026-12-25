import { describe, expect, it } from 'vitest'
import type { CapabilityContext } from '../capability'
import { compoundInterestCapability, projectCompoundInterest, roundMoney } from './compoundInterest'

const context: CapabilityContext = { mode: 'personal', requestText: 'how much will my savings grow with compound interest?', now: 1_700_000_000_000 }

const run = async (input: unknown) => compoundInterestCapability.run(context, input)

describe('feat-compound-interest', () => {
  it('projects 1000 at 5 percent for 10 years to 1628.89', async () => {
    const outcome = await run({ principal: 1000, annualRatePercent: 5, years: 10 })
    expect(outcome.ok).toBe(true)
    expect(outcome.outputs.futureValue).toBe(1628.89)
    expect(outcome.outputs.interestEarned).toBe(628.89)
    expect(outcome.outputs.effectiveAnnualRate).toBe(0.05)
    expect(outcome.outputs.note).toContain('not investment advice')
  })

  it('compounds more often means a higher future value at the same nominal rate', async () => {
    const annual = await run({ principal: 1000, annualRatePercent: 5, years: 10, compoundsPerYear: 1 })
    const monthly = await run({ principal: 1000, annualRatePercent: 5, years: 10, compoundsPerYear: 12 })
    expect(monthly.outputs.futureValue as number).toBeGreaterThan(annual.outputs.futureValue as number)
    expect(monthly.outputs.futureValue).toBe(1647.01)
    expect(monthly.outputs.effectiveAnnualRate).toBe(0.051162)
  })

  it('adds end-of-period contributions as an annuity', async () => {
    const outcome = await run({ principal: 1000, annualRatePercent: 5, years: 10, compoundsPerYear: 12, contributionPerPeriod: 100 })
    expect(outcome.outputs.futureValue).toBe(17175.24)
    expect(outcome.outputs.totalContributions).toBe(12000)
    expect(outcome.outputs.interestEarned).toBe(4175.24)
  })

  it('a zero rate is a plain sum, not a division by zero', async () => {
    const outcome = await run({ principal: 1000, annualRatePercent: 0, years: 10, compoundsPerYear: 12, contributionPerPeriod: 100 })
    expect(outcome.outputs.futureValue).toBe(13000)
    expect(outcome.outputs.interestEarned).toBe(0)
    expect(outcome.outputs.effectiveAnnualRate).toBe(0)
  })

  it('refuses a negative rate with a clear message', async () => {
    const outcome = await run({ principal: 1000, annualRatePercent: -3, years: 5 })
    expect(outcome.ok).toBe(false)
    expect((outcome.outputs.errors as string[]).join(' ')).toContain('negative annual rate')
  })

  it('refuses missing and out-of-range inputs with clear messages', async () => {
    const missing = await run({ annualRatePercent: 5, years: 5 })
    expect(missing.ok).toBe(false)
    expect((missing.outputs.errors as string[]).join(' ')).toContain('principal')

    const zeroYears = await run({ principal: 1000, annualRatePercent: 5, years: 0 })
    expect(zeroYears.ok).toBe(false)
    expect((zeroYears.outputs.errors as string[]).join(' ')).toContain('years must be a whole number')

    const badFrequency = await run({ principal: 1000, annualRatePercent: 5, years: 1, compoundsPerYear: 0 })
    expect(badFrequency.ok).toBe(false)

    const negativeContribution = await run({ principal: 1000, annualRatePercent: 5, years: 1, contributionPerPeriod: -50 })
    expect(negativeContribution.ok).toBe(false)
    expect((negativeContribution.outputs.errors as string[]).join(' ')).toContain('contributionPerPeriod cannot be negative')
  })

  it('handles the zero edge case and rounds only the reported money', async () => {
    const zero = await run({ principal: 0, annualRatePercent: 0, years: 5 })
    expect(zero.outputs.futureValue).toBe(0)

    const projection = projectCompoundInterest({ principal: 1234.56, annualRatePercent: 3.3, years: 7, compoundsPerYear: 4, contributionPerPeriod: 0 })
    expect(projection.futureValue).toBe(roundMoney(projection.futureValue))
    expect(Math.abs(projection.futureValue * 100 - Math.round(projection.futureValue * 100))).toBeLessThan(1e-9)
  })

  it('is deterministic', async () => {
    const input = { principal: 500, annualRatePercent: 4, years: 3, compoundsPerYear: 4, contributionPerPeriod: 25 }
    expect(await run(input)).toEqual(await run(input))
  })
})
