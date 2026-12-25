/**
 * feat-compound-interest (P24, financial literacy) - deterministic algorithm.
 *
 * Educational calculation only - this is arithmetic, not investment advice.
 *
 * Formulas (nominal annual rate r%, n compounds per year, t years,
 * per-period contribution PMT at the END of each period):
 *
 *   i        = r / 100 / n
 *   periods  = n * t
 *   growth   = (1 + i) ^ periods
 *   principal part      = P * growth
 *   contribution part   = PMT * ((growth - 1) / i)      when i > 0
 *   contribution part   = PMT * periods                 when i = 0
 *   futureValue         = principal part + contribution part
 *   effective annual rate = (1 + i) ^ n - 1
 *
 * Rounding rules:
 * - All arithmetic runs at full IEEE-754 precision.
 * - Only reported money values are rounded, to cents (2 decimals), with
 *   Math.round - i.e. half up for the non-negative amounts this calculator
 *   produces.
 * - The effective annual rate is rounded to 6 decimals.
 * - interestEarned is computed from unrounded values and then rounded, so it
 *   can differ from (futureValue - principal - contributions) by at most 0.01.
 *
 * Refusals: negative rates, missing inputs and out-of-range values are refused
 * with a clear message instead of returning a misleading number.
 */
import { z } from 'zod'
import type { CapabilityContext, CapabilityOutcome, ExecutableCapability } from '../capability'

const MAX_YEARS = 100
const MAX_AMOUNT = 1_000_000_000_000
const MAX_RATE_PERCENT = 100

const CompoundInterestInputSchema = z.object({
  principal: z.number(),
  annualRatePercent: z.number(),
  years: z.number(),
  compoundsPerYear: z.number().int().min(1).max(365).default(1),
  contributionPerPeriod: z.number().default(0),
})
export type CompoundInterestInput = z.input<typeof CompoundInterestInputSchema>

export function roundMoney(value: number): number {
  return Math.round(value * 100) / 100
}

export function roundRate(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000
}

export interface CompoundInterestProjection {
  futureValue: number
  principalPart: number
  contributionPart: number
  totalContributions: number
  interestEarned: number
  effectiveAnnualRate: number
}

/** Pure projection function shared by the capability and its tests. */
export function projectCompoundInterest(input: {
  principal: number
  annualRatePercent: number
  years: number
  compoundsPerYear: number
  contributionPerPeriod: number
}): CompoundInterestProjection {
  const { principal, annualRatePercent, years, compoundsPerYear, contributionPerPeriod } = input
  const i = annualRatePercent / 100 / compoundsPerYear
  const periods = compoundsPerYear * years
  const growth = (1 + i) ** periods
  const principalPart = principal * growth
  const contributionPart = contributionPerPeriod === 0 ? 0 : i === 0 ? contributionPerPeriod * periods : contributionPerPeriod * ((growth - 1) / i)
  const futureValue = principalPart + contributionPart
  const totalContributions = contributionPerPeriod * periods
  return {
    futureValue: roundMoney(futureValue),
    principalPart: roundMoney(principalPart),
    contributionPart: roundMoney(contributionPart),
    totalContributions: roundMoney(totalContributions),
    interestEarned: roundMoney(futureValue - principal - totalContributions),
    effectiveAnnualRate: roundRate((1 + i) ** compoundsPerYear - 1),
  }
}

function runCompoundInterest(_context: CapabilityContext, input: unknown): CapabilityOutcome {
  const parsed = CompoundInterestInputSchema.safeParse(input)
  if (!parsed.success) {
    const errors = parsed.error.issues.map((issue) => `${issue.path.join('.') || 'input'}: ${issue.message}`)
    return {
      ok: false,
      outputs: { errors },
      rationale: `Cannot project compound interest: ${errors.join('; ')}. Provide principal, annualRatePercent and years.`,
      verification: [{ check: 'input-parses', ok: false, detail: errors.join('; ') }],
    }
  }

  const { principal, annualRatePercent, years, compoundsPerYear, contributionPerPeriod } = parsed.data
  const errors: string[] = []
  if (!Number.isFinite(principal) || !Number.isFinite(annualRatePercent) || !Number.isFinite(years) || !Number.isFinite(contributionPerPeriod)) {
    errors.push('all numeric inputs must be finite numbers')
  }
  if (principal < 0) errors.push('principal cannot be negative')
  if (principal > MAX_AMOUNT) errors.push(`principal above ${MAX_AMOUNT} is outside this educational calculator`)
  if (annualRatePercent < 0) errors.push('a negative annual rate is not supported - this is a savings projection, not a loss model')
  if (annualRatePercent > MAX_RATE_PERCENT) errors.push(`annualRatePercent above ${MAX_RATE_PERCENT} is outside this educational calculator`)
  if (!Number.isInteger(years) || years <= 0 || years > MAX_YEARS) errors.push(`years must be a whole number between 1 and ${MAX_YEARS}`)
  if (contributionPerPeriod < 0) errors.push('contributionPerPeriod cannot be negative')
  if (contributionPerPeriod > MAX_AMOUNT) errors.push(`contributionPerPeriod above ${MAX_AMOUNT} is outside this educational calculator`)

  if (errors.length > 0) {
    return {
      ok: false,
      outputs: { errors },
      rationale: `Cannot project compound interest: ${errors.join('; ')}`,
      verification: [
        { check: 'non-negative-rate', ok: annualRatePercent >= 0, detail: 'negative rates are refused rather than projected' },
        { check: 'inputs-complete', ok: Number.isFinite(principal) && Number.isFinite(annualRatePercent) && Number.isFinite(years), detail: 'principal, annualRatePercent and years are required' },
      ],
    }
  }

  const projection = projectCompoundInterest({ principal, annualRatePercent, years, compoundsPerYear, contributionPerPeriod })
  return {
    ok: true,
    outputs: {
      ...projection,
      inputs: { principal, annualRatePercent, years, compoundsPerYear, contributionPerPeriod },
      periods: compoundsPerYear * years,
      formula: 'FV = P(1 + r/n)^(nt) + PMT[((1 + r/n)^(nt) - 1)/(r/n)]  (PMT at the end of each period; the annuity term is PMT*nt when r = 0)',
      assumptions: [
        'the rate is nominal annual and compounded compoundsPerYear times per year',
        'contributions are made at the end of each compounding period',
        'no fees, taxes or inflation are modelled',
        'educational projection only - not investment, tax or retirement advice',
      ],
      note: 'Educational calculation only; not investment advice. Real outcomes differ with fees, taxes, inflation and variable returns.',
    },
    rationale: `Projected ${projection.futureValue} after ${years} year(s): ${projection.interestEarned} of that is interest on ${principal} principal and ${projection.totalContributions} of contributions. Educational arithmetic, not investment advice.`,
    verification: [
      {
        check: 'money-rounded-to-cents',
        ok: [projection.futureValue, projection.principalPart, projection.contributionPart, projection.totalContributions, projection.interestEarned].every((value) => Math.abs(value * 100 - Math.round(value * 100)) < 1e-9),
        detail: 'every reported money value is rounded to cents',
      },
      {
        check: 'parts-reconcile',
        ok: Math.abs(projection.futureValue - (projection.principalPart + projection.contributionPart)) <= 0.01,
        detail: 'future value equals the principal part plus the contribution part within one cent of rounding',
      },
      {
        check: 'effective-rate-consistent',
        ok: projection.effectiveAnnualRate >= annualRatePercent / 100 - 1e-9,
        detail: 'compounding never reduces the effective annual rate below the nominal rate',
      },
    ],
  }
}

export const compoundInterestCapability: ExecutableCapability = {
  id: 'feat-compound-interest',
  researchId: 'ev-p24-financial-literacy',
  capability: 'Project compound interest and savings with explicit formulas',
  implementationType: 'deterministic-algorithm',
  modes: ['personal'],
  executionConditions: ['compound interest', 'savings projection', 'future value'],
  requiredInputs: ['principal', 'annualRatePercent', 'years'],
  expectedOutputs: ['future value', 'interest earned', 'effective annual rate', 'formula and assumptions'],
  validationTests: [
    '1000 at 5 percent for 10 years compounds to 1628.89',
    'a zero rate returns the principal plus contributions',
    'monthly compounding exceeds annual compounding at the same nominal rate',
    'a negative rate is refused with a clear message',
    'missing or out-of-range inputs are refused with a clear message',
  ],
  limitations: [
    'Educational calculation only; it is not investment, tax or retirement advice.',
    'No fees, taxes or inflation are modelled.',
  ],
  run: runCompoundInterest,
}
