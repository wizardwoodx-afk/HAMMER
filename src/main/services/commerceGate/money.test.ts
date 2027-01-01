/**
 * Money discipline: the closed ISO-4217 table, canonical currency form and
 * integer minor-unit rules. Every refusal is asserted by CODE.
 */
import { describe, expect, it } from 'vitest'
import {
  CURRENCY_MINOR_UNITS,
  SUPPORTED_CURRENCIES,
  assertMinorUnits,
  assertSupportedCurrency,
  isSupportedCurrency,
  minorUnitExponent,
  normalizeCurrency
} from './money'
import { CommerceGateError } from './errors'
import { expectGateError } from './commerceGateTestkit'

describe('money (currency table + minor units)', () => {
  it('lists a closed set of trade-major ISO codes with an exponent for each', () => {
    expect(SUPPORTED_CURRENCIES.length).toBeGreaterThanOrEqual(40)
    expect(new Set(SUPPORTED_CURRENCIES).size).toBe(SUPPORTED_CURRENCIES.length)
    for (const code of SUPPORTED_CURRENCIES) {
      expect(code).toMatch(/^[A-Z]{3}$/)
      expect(typeof CURRENCY_MINOR_UNITS[code]).toBe('number')
    }
    expect(Object.keys(CURRENCY_MINOR_UNITS).sort()).toEqual([...SUPPORTED_CURRENCIES].sort())
  })

  it('knows the real exponents: JPY/KRW/VND/ISK zero, KWD/BHD/OMR three, USD two', () => {
    for (const code of ['JPY', 'KRW', 'VND', 'ISK', 'CLP']) {
      expect(CURRENCY_MINOR_UNITS[code]).toBe(0)
    }
    for (const code of ['KWD', 'BHD', 'OMR']) {
      expect(CURRENCY_MINOR_UNITS[code]).toBe(3)
    }
    expect(CURRENCY_MINOR_UNITS['USD']).toBe(2)
    expect(minorUnitExponent(' usd ')).toBe(2)
    expect(minorUnitExponent('zzz')).toBeUndefined()
  })

  it('normalizes currency by trim + upper case, and membership is exact', () => {
    expect(normalizeCurrency(' usd ')).toBe('USD')
    expect(normalizeCurrency('Eur')).toBe('EUR')
    expect(isSupportedCurrency('USD')).toBe(true)
    expect(isSupportedCurrency('usd')).toBe(false)
    expect(isSupportedCurrency('zzz')).toBe(false)
    expect(isSupportedCurrency('USDX')).toBe(false)
    expect(isSupportedCurrency('')).toBe(false)
  })

  it('assertSupportedCurrency returns the canonical code or refuses typed', async () => {
    expect(assertSupportedCurrency('currency', 'eur')).toBe('EUR')
    for (const bad of ['zzz', 'USDX', '']) {
      const error = await expectGateError(
        async () => assertSupportedCurrency('currency', bad),
        'commerceGate.currency_unsupported'
      )
      expect(error.details.field).toBe('currency')
    }
  })

  it('minor units must be safe non-negative integers', () => {
    expect(() => assertMinorUnits('amountMinor', 0)).not.toThrow()
    expect(() => assertMinorUnits('amountMinor', 1_000)).not.toThrow()
    expect(() => assertMinorUnits('amountMinor', Number.MAX_SAFE_INTEGER)).not.toThrow()
    for (const bad of [-1, 10.5, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 53]) {
      let caught: unknown
      try {
        assertMinorUnits('amountMinor', bad)
      } catch (error) {
        caught = error
      }
      expect(caught).toBeInstanceOf(CommerceGateError)
      expect((caught as CommerceGateError).code).toBe('commerceGate.minor_units')
      expect((caught as CommerceGateError).details.field).toBe('amountMinor')
    }
  })
})
