/**
 * Money discipline for the commerce gate: the closed ISO-4217 table this
 * product accepts, its minor-unit exponents, canonical currency form, and the
 * integer rules every amount must satisfy.
 *
 * Real money is never a float. `amountMinor` is an integer count of a
 * currency's smallest unit (cents for USD, yen for JPY, fils for KWD), so
 * every sum, cap and comparison in this service is exact integer arithmetic.
 * The table is closed on purpose: a currency outside it is a typed refusal,
 * never a silent default or a guessed exponent.
 */
import { CommerceGateError } from './errors'

/**
 * ISO-4217 codes accepted as money by this service - the trade majors a
 * person or company actually pays in. The set, not the order, is the
 * contract; anything else is `commerceGate.currency_unsupported`.
 */
export const SUPPORTED_CURRENCIES: ReadonlyArray<string> = [
  'AED', 'ARS', 'AUD', 'BGN', 'BHD', 'BRL', 'CAD', 'CHF', 'CLP', 'CNY',
  'COP', 'CZK', 'DKK', 'EGP', 'EUR', 'GBP', 'HKD', 'HUF', 'IDR', 'ILS',
  'INR', 'ISK', 'JPY', 'KES', 'KRW', 'KWD', 'MXN', 'MYR', 'NGN', 'NOK',
  'NZD', 'OMR', 'PEN', 'PHP', 'PLN', 'QAR', 'RON', 'SAR', 'SEK', 'SGD',
  'THB', 'TRY', 'TWD', 'UAH', 'USD', 'VND', 'ZAR'
]

const SUPPORTED_CURRENCY_SET: ReadonlySet<string> = new Set(SUPPORTED_CURRENCIES)

/**
 * ISO-4217 minor-unit exponent per supported code: JPY/KRW/VND/CLP/ISK have
 * none (exponent 0), KWD/BHD/OMR have three, the rest two. Kept beside the
 * accept table so "minor units" is a documented quantity: `amountMinor`
 * counts 10^exponent units of the currency.
 */
export const CURRENCY_MINOR_UNITS: Readonly<Record<string, number>> = {
  AED: 2, ARS: 2, AUD: 2, BGN: 2, BHD: 3, BRL: 2, CAD: 2, CHF: 2, CLP: 0,
  CNY: 2, COP: 2, CZK: 2, DKK: 2, EGP: 2, EUR: 2, GBP: 2, HKD: 2, HUF: 2,
  IDR: 2, ILS: 2, INR: 2, ISK: 0, JPY: 0, KES: 2, KRW: 0, KWD: 3, MXN: 2,
  MYR: 2, NGN: 2, NOK: 2, NZD: 2, OMR: 3, PEN: 2, PHP: 2, PLN: 2, QAR: 2,
  RON: 2, SAR: 2, SEK: 2, SGD: 2, THB: 2, TRY: 2, TWD: 2, UAH: 2, USD: 2,
  VND: 0, ZAR: 2
}

/** Membership check against the closed table (exact code, already normalized). */
export function isSupportedCurrency(code: string): boolean {
  return SUPPORTED_CURRENCY_SET.has(code)
}

/**
 * Canonical currency form: trimmed and uppercased. `usd` and ` USD ` are the
 * same money, so case never decides a payment. Deliberately does not throw -
 * callers choose between a typed refusal (allowlist input) and a
 * `currency_mismatch` verdict (a checkout intent).
 */
export function normalizeCurrency(raw: string): string {
  return raw.trim().toUpperCase()
}

/**
 * Normalize and require table membership: the allowlist-input form.
 * Throws `commerceGate.currency_unsupported` for anything outside the table.
 */
export function assertSupportedCurrency(field: string, raw: string): string {
  const currency = typeof raw === 'string' ? normalizeCurrency(raw) : ''
  if (!isSupportedCurrency(currency)) {
    throw new CommerceGateError(
      'commerceGate.currency_unsupported',
      `${field} '${String(raw)}' is not in the supported ISO-4217 table`,
      { field, currency: raw, supported: SUPPORTED_CURRENCIES.length }
    )
  }
  return currency
}

/**
 * Minor-unit discipline for every money amount this service touches:
 * a safe integer and >= 0. Fractional minors are caller bugs (currencies have
 * finite minor units) and negative spends are not spends. The shared typed
 * code carries the field name so a log always says which limit was wrong.
 */
export function assertMinorUnits(field: string, value: number): void {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new CommerceGateError(
      'commerceGate.minor_units',
      `${field} must be a non-negative integer (minor units), got ${String(value)}`,
      { field, value }
    )
  }
}

/** The minor-unit exponent for a supported code, or undefined outside the table. */
export function minorUnitExponent(currency: string): number | undefined {
  return CURRENCY_MINOR_UNITS[normalizeCurrency(currency)]
}
