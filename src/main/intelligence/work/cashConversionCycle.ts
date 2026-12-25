/**
 * feat-cash-conversion-cycle (O03).
 *
 * Deterministic arithmetic on working-capital inputs:
 *
 *   DIO = inventory / costOfGoodsSold × periodDays
 *   DSO = receivables / revenue × periodDays
 *   DPO = payables / purchases × periodDays
 *   CCC = DIO + DSO − DPO
 *
 * plus the cash tied up in operations and the exact effect of a one-day change
 * in each component. Financial calculation only: it never recommends a
 * working-capital policy and never predicts profitability.
 */
import type { CapabilityContext, CapabilityMode, CapabilityOutcome, ExecutableCapability } from '../capability'
import { check, failure, isFiniteNumber, isRecord, modeRefusal, round, success } from './common'

export const CASH_CONVERSION_MODES: readonly CapabilityMode[] = ['work']

export const CASH_CONVERSION_FORMULAS = {
  dio: 'DIO = (inventory / costOfGoodsSold) × periodDays',
  dso: 'DSO = (receivables / revenue) × periodDays',
  dpo: 'DPO = (payables / purchases) × periodDays',
  ccc: 'CCC = DIO + DSO − DPO',
  cashTiedUp: 'cashTiedUp = inventory + receivables − payables'
} as const

/** Product default only: a 365-day period when the caller does not supply one. */
export const CASH_CONVERSION_DEFAULTS = { periodDays: 365 } as const

export interface CashConversionCycleInput {
  inventory: number
  receivables: number
  payables: number
  costOfGoodsSold: number
  revenue: number
  purchases?: number
  periodDays?: number
  scenario?: { inventoryDays?: number; receivableDays?: number; payableDays?: number }
}

export interface CashConversionMetrics {
  dioDays: number
  dsoDays: number
  dpoDays: number
  cccDays: number
  cashTiedUp: number
  componentEffects: {
    inventory: { oneDayIncrease: { cccDays: number; cashTiedUp: number } }
    receivables: { oneDayIncrease: { cccDays: number; cashTiedUp: number } }
    payables: { oneDayIncrease: { cccDays: number; cashTiedUp: number } }
  }
  scenario: {
    deltas: { inventoryDays: number; receivableDays: number; payableDays: number }
    projected: { dioDays: number; dsoDays: number; dpoDays: number; cccDays: number; cashTiedUp: number }
    change: { cccDays: number; cashTiedUp: number }
  } | null
  formulas: typeof CASH_CONVERSION_FORMULAS
  assumptions: string[]
  interpretation: string[]
  disclaimer: string
}

export type CashConversionResult = { ok: true; metrics: CashConversionMetrics } | { ok: false; reasons: string[] }

const DISCLAIMER =
  'Arithmetic on the numbers supplied. Not investment, tax, accounting or working-capital policy advice, and no profitability outcome is predicted.'

function interpret(ccc: number, cashTiedUp: number): string[] {
  const notes: string[] = []
  if (ccc > 0) notes.push('A positive CCC means cash is tied up in operations for that many days before it returns.')
  else if (ccc < 0) notes.push('A negative CCC means supplier and customer timing funds operations; it can reverse quickly and is not automatically desirable.')
  else notes.push('A zero CCC means operating cash returns on the same timeline it leaves.')
  if (cashTiedUp < 0) notes.push('Payables exceed inventory plus receivables on these inputs, so the operating position is financed by supplier terms.')
  return notes
}

export function computeCashConversionCycle(input: unknown): CashConversionResult {
  if (!isRecord(input)) return { ok: false, reasons: ['input must be an object'] }

  const reasons: string[] = []
  const requireFinite = (key: string, minimum: number, exclusive: boolean): number | null => {
    const value = input[key]
    if (!isFiniteNumber(value)) {
      reasons.push(`${key} must be a finite number`)
      return null
    }
    if (exclusive ? value <= minimum : value < minimum) {
      reasons.push(`${key} must be ${exclusive ? 'greater than' : 'at least'} ${minimum}`)
      return null
    }
    return value
  }

  const inventory = requireFinite('inventory', 0, false)
  const receivables = requireFinite('receivables', 0, false)
  const payables = requireFinite('payables', 0, false)
  const costOfGoodsSold = requireFinite('costOfGoodsSold', 0, true)
  const revenue = requireFinite('revenue', 0, true)

  let purchases: number | null = null
  if (input.purchases !== undefined) purchases = requireFinite('purchases', 0, true)

  let periodDays: number | null = null
  if (input.periodDays !== undefined) {
    periodDays = requireFinite('periodDays', 0, true)
    if (periodDays !== null && !Number.isInteger(periodDays)) {
      reasons.push('periodDays must be a positive integer')
      periodDays = null
    }
  }

  if (reasons.length > 0) return { ok: false, reasons }

  // The validator above guarantees these are numbers when no reason was collected.
  const inv = inventory as number
  const rec = receivables as number
  const pay = payables as number
  const cogs = costOfGoodsSold as number
  const rev = revenue as number
  const days = periodDays ?? CASH_CONVERSION_DEFAULTS.periodDays
  const purchasesUsed = purchases ?? cogs

  const assumptions: string[] = []
  if (purchases === null) assumptions.push('purchases was not supplied; DPO uses costOfGoodsSold as the denominator')
  if (periodDays === null) assumptions.push(`periodDays was not supplied; ${CASH_CONVERSION_DEFAULTS.periodDays} days is used`)

  const dio = (inv / cogs) * days
  const dso = (rec / rev) * days
  const dpo = (pay / purchasesUsed) * days
  const ccc = dio + dso - dpo
  const cashTiedUp = inv + rec - pay
  const inventoryCashPerDay = cogs / days
  const receivableCashPerDay = rev / days
  const payableCashPerDay = purchasesUsed / days

  let scenario: CashConversionMetrics['scenario'] = null
  if (input.scenario !== undefined) {
    if (!isRecord(input.scenario)) return { ok: false, reasons: ['scenario must be an object'] }
    const parseDelta = (key: string): number => {
      const value = input.scenario !== undefined && isRecord(input.scenario) ? input.scenario[key] : undefined
      if (value === undefined) return 0
      if (!isFiniteNumber(value)) {
        reasons.push(`scenario.${key} must be a finite number`)
        return 0
      }
      return value
    }
    const deltas = {
      inventoryDays: parseDelta('inventoryDays'),
      receivableDays: parseDelta('receivableDays'),
      payableDays: parseDelta('payableDays')
    }
    if (reasons.length > 0) return { ok: false, reasons }
    const projectedDio = dio + deltas.inventoryDays
    const projectedDso = dso + deltas.receivableDays
    const projectedDpo = dpo + deltas.payableDays
    if (projectedDio < 0) return { ok: false, reasons: ['scenario would make inventory days negative'] }
    if (projectedDso < 0) return { ok: false, reasons: ['scenario would make receivable days negative'] }
    if (projectedDpo < 0) return { ok: false, reasons: ['scenario would make payable days negative'] }
    const projectedCcc = projectedDio + projectedDso - projectedDpo
    const projectedCash =
      cashTiedUp + deltas.inventoryDays * inventoryCashPerDay + deltas.receivableDays * receivableCashPerDay - deltas.payableDays * payableCashPerDay
    scenario = {
      deltas,
      projected: {
        dioDays: round(projectedDio),
        dsoDays: round(projectedDso),
        dpoDays: round(projectedDpo),
        cccDays: round(projectedCcc),
        cashTiedUp: round(projectedCash)
      },
      change: { cccDays: round(projectedCcc - ccc), cashTiedUp: round(projectedCash - cashTiedUp) }
    }
  }

  return {
    ok: true,
    metrics: {
      dioDays: round(dio),
      dsoDays: round(dso),
      dpoDays: round(dpo),
      cccDays: round(ccc),
      cashTiedUp: round(cashTiedUp),
      componentEffects: {
        inventory: { oneDayIncrease: { cccDays: 1, cashTiedUp: round(inventoryCashPerDay) } },
        receivables: { oneDayIncrease: { cccDays: 1, cashTiedUp: round(receivableCashPerDay) } },
        payables: { oneDayIncrease: { cccDays: -1, cashTiedUp: round(-payableCashPerDay) } }
      },
      scenario,
      formulas: CASH_CONVERSION_FORMULAS,
      assumptions,
      interpretation: interpret(ccc, cashTiedUp),
      disclaimer: DISCLAIMER
    }
  }
}

export const cashConversionCycleCapability: ExecutableCapability = {
  id: 'feat-cash-conversion-cycle',
  researchId: 'ev-working-capital-profitability',
  capability:
    'Compute the cash conversion cycle (DIO + DSO − DPO), the cash tied up in operations and the exact effect of a change in each component, with input validation and explicit formulas.',
  implementationType: 'deterministic-algorithm',
  modes: [...CASH_CONVERSION_MODES],
  executionConditions: ['cash conversion cycle', 'working capital', 'receivables', 'payables', 'inventory', 'dio', 'dso', 'dpo'],
  requiredInputs: ['inventory', 'receivables', 'payables', 'costOfGoodsSold', 'revenue'],
  expectedOutputs: ['dioDays', 'dsoDays', 'dpoDays', 'cccDays', 'cashTiedUp', 'componentEffects'],
  validationTests: [
    'Known inputs produce DIO + DSO − DPO and the cash tied up in operations.',
    'A one-day increase in DIO raises CCC by exactly one day.',
    'A negative CCC is reported with its interpretation, not as a recommendation.',
    'Negative amounts, zero denominators and non-finite numbers are refused.'
  ],
  limitations: [
    'Only as accurate as the accounting inputs supplied.',
    'It computes working-capital arithmetic; it does not estimate profitability or recommend a policy.'
  ],
  run(context: CapabilityContext, input: unknown): CapabilityOutcome {
    const refusal = modeRefusal(CASH_CONVERSION_MODES, context)
    if (refusal) return failure(refusal, {}, [check('mode-supported', false, refusal)])

    const result = computeCashConversionCycle(input)
    if (!result.ok) {
      return failure('The cash conversion cycle could not be computed.', { reasons: result.reasons }, [
        check('input-valid', false, result.reasons.join(' '))
      ])
    }

    const metrics = result.metrics
    return success(
      { metrics, createdAt: new Date(context.now).toISOString(), profile: context.profile ?? 'unspecified' },
      `CCC is ${metrics.cccDays} days (DIO ${metrics.dioDays} + DSO ${metrics.dsoDays} − DPO ${metrics.dpoDays}) with ${metrics.cashTiedUp} tied up in operations.`,
      [
        check('input-valid', true, 'All amounts and denominators were validated.'),
        check('formula-explicit', true, `${CASH_CONVERSION_FORMULAS.ccc}; ${CASH_CONVERSION_FORMULAS.cashTiedUp}.`),
        check('no-investment-advice', true, 'No policy recommendation or profitability prediction is produced.')
      ]
    )
  }
}
