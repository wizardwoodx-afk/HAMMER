import { z } from 'zod'
import { defineTool, toolResultError } from '../../../agent/tools/types'

export const UNITS = ['m', 'km', 'mi', 'ft', 'kg', 'lb', 'c', 'f', 'kb', 'mb', 'gb', 'tib', 'mib'] as const

const LENGTH: Readonly<Record<string, number>> = { m: 1, km: 1000, mi: 1609.344, ft: 0.3048 }
const MASS: Readonly<Record<string, number>> = { kg: 1, lb: 0.45359237 }
// SI decimal units use powers of 1000; IEC binary units use powers of 1024.
const DIGITAL: Readonly<Record<string, number>> = { kb: 1e3, mb: 1e6, gb: 1e9, mib: 1048576, tib: 1099511627776 }

type Category = 'length' | 'mass' | 'temperature' | 'digital'

const CATEGORY_OF: Readonly<Record<string, Category>> = {
  m: 'length', km: 'length', mi: 'length', ft: 'length',
  kg: 'mass', lb: 'mass',
  c: 'temperature', f: 'temperature',
  kb: 'digital', mb: 'digital', gb: 'digital', mib: 'digital', tib: 'digital'
}

export interface ConversionResult {
  readonly ok: boolean
  readonly result: number
  readonly formula: string
  readonly category: Category | null
  readonly error?: string
}

function fail(error: string): ConversionResult {
  return { ok: false, result: 0, formula: '', category: null, error }
}

function label(unit: string): string {
  if (unit === 'c') return '°C'
  if (unit === 'f') return '°F'
  return unit
}

function display(n: number): string {
  return String(Number(n.toPrecision(12)))
}

function factorOf(unit: string): number | null {
  if (unit in LENGTH) return LENGTH[unit] as number
  if (unit in MASS) return MASS[unit] as number
  if (unit in DIGITAL) return DIGITAL[unit] as number
  return null
}

export function convertUnits(value: number, from: string, to: string): ConversionResult {
  if (!Number.isFinite(value)) return fail('value must be a finite number')
  const fromCat = CATEGORY_OF[from]
  const toCat = CATEGORY_OF[to]
  if (fromCat === undefined || toCat === undefined) {
    return fail(`unknown unit — valid units: ${UNITS.join(', ')}`)
  }
  if (fromCat !== toCat) {
    return fail(`cannot convert ${label(from)} (${fromCat}) to ${label(to)} (${toCat}) — categories do not overlap`)
  }

  if (from === to) {
    return {
      ok: true,
      result: value,
      formula: `${display(value)} ${label(from)} = ${display(value)} ${label(to)} (identity)`,
      category: fromCat
    }
  }

  if (fromCat === 'temperature') {
    const celsius = from === 'c' ? value : (value - 32) * (5 / 9)
    const result = to === 'c' ? celsius : celsius * (9 / 5) + 32
    const formula = to === 'c'
      ? `(${display(value)} − 32) × 5/9 = ${display(result)} °C`
      : `${display(celsius)} °C × 9/5 + 32 = ${display(result)} °F`
    return { ok: true, result, formula, category: fromCat }
  }

  const fromFactor = factorOf(from)
  const toFactor = factorOf(to)
  if (fromFactor === null || toFactor === null) return fail(`missing factor for ${from} or ${to}`)
  const result = (value * fromFactor) / toFactor
  return {
    ok: true,
    result,
    formula: `${display(value)} × ${display(fromFactor)} ÷ ${display(toFactor)} = ${display(result)} ${label(to)}`,
    category: fromCat
  }
}

export const unitsTool = defineTool({
  name: 'utility_units',
  title: 'Unit converter',
  description:
    'Convert a value between units of length, mass, temperature (with offset formulas), and digital storage ' +
    '(SI 1000-based and IEC 1024-based). The result carries the formula that produced it.',
  schema: z.object({
    value: z.number().finite().describe('The quantity to convert.'),
    from: z.enum(UNITS).describe('Source unit.'),
    to: z.enum(UNITS).describe('Target unit.')
  }),
  sideEffect: 'none',
  risk: 'low',
  approval: 'never',
  execute: async (args) => {
    try {
      const conversion = convertUnits(args.value, args.from, args.to)
      if (!conversion.ok) return { content: `Error: ${conversion.error ?? 'conversion failed'}`, isError: true }
      return { content: `${conversion.formula}` }
    } catch (error) {
      return toolResultError(error)
    }
  }
})
