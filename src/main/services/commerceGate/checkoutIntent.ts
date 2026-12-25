/**
 * The checkout intent - the single input every commerce decision is about -
 * with its strict validation and its canonical normalization.
 *
 * Validation is shape only: unknown fields refuse, identity fields must be
 * non-empty, `amountMinor` is integer money and `at` is a non-negative epoch.
 * Currency VALUE (does it match the merchant's?) is policy and becomes a
 * verdict; currency SHAPE is a caller bug and refuses typed.
 */
import { CommerceGateError } from './errors'
import { assertOnlyKeys, isNonEmptyString, normalizeMerchantHost } from './merchantIdentity'
import { assertMinorUnits, normalizeCurrency } from './money'

/** One prospective purchase, fully described before any check runs. */
export interface CheckoutIntent {
  /** Merchant identity, normalized by the gate (`www.`/case/IDN-insensitive). */
  readonly merchantHost: string
  /** Presented payee name; compared casefolded against a pinned merchant rule. */
  readonly payeeName?: string
  /** Amount in the currency's minor units - integer, >= 0. */
  readonly amountMinor: number
  /** ISO-4217 code; case-insensitive, canonicalized to upper case. */
  readonly currency: string
  /** Spending category, matched casefolded against category caps. */
  readonly category?: string
  /** Digest of the cart contents: the intent's identity for dedupe and binding. */
  readonly cartDigest: string
  /** Epoch milliseconds the caller observed the intent. */
  readonly at: number
}

/** Field names a CheckoutIntent may legally carry (extras are a typed refusal). */
export const CHECKOUT_INTENT_FIELDS = [
  'merchantHost',
  'payeeName',
  'amountMinor',
  'currency',
  'category',
  'cartDigest',
  'at'
] as const

/**
 * Validate one intent. Throws `commerceGate.intent_invalid` for shape errors
 * and `commerceGate.minor_units` for bad money - never invents a verdict code
 * for a caller bug.
 */
export function assertCheckoutIntent(intent: CheckoutIntent): void {
  if (typeof intent !== 'object' || intent === null || Array.isArray(intent)) {
    throw new CommerceGateError('commerceGate.intent_invalid', 'checkout intent must be an object', {
      intentType: typeof intent
    })
  }
  assertOnlyKeys('CheckoutIntent', 'commerceGate.intent_invalid', intent, CHECKOUT_INTENT_FIELDS)
  if (!isNonEmptyString(intent.merchantHost)) {
    throw new CommerceGateError('commerceGate.intent_invalid', 'merchantHost must be a non-empty string', {
      merchantHost: intent.merchantHost
    })
  }
  if (intent.payeeName !== undefined && !isNonEmptyString(intent.payeeName)) {
    throw new CommerceGateError(
      'commerceGate.intent_invalid',
      'payeeName must be a non-empty string when present',
      { payeeName: intent.payeeName }
    )
  }
  assertMinorUnits('amountMinor', intent.amountMinor)
  if (!isNonEmptyString(intent.currency)) {
    throw new CommerceGateError('commerceGate.intent_invalid', 'currency must be a non-empty string', {
      currency: intent.currency
    })
  }
  if (intent.category !== undefined && !isNonEmptyString(intent.category)) {
    throw new CommerceGateError(
      'commerceGate.intent_invalid',
      'category must be a non-empty string when present',
      { category: intent.category }
    )
  }
  if (!isNonEmptyString(intent.cartDigest)) {
    throw new CommerceGateError('commerceGate.intent_invalid', 'cartDigest must be a non-empty string', {
      cartDigest: intent.cartDigest
    })
  }
  if (typeof intent.at !== 'number' || !Number.isSafeInteger(intent.at) || intent.at < 0) {
    throw new CommerceGateError('commerceGate.intent_invalid', 'at must be a non-negative integer (epoch ms)', {
      at: intent.at
    })
  }
}

/**
 * Validate, then canonicalize the fields identity is keyed on: merchant host
 * (punycode-lowercase, `www.`-stripped) and currency (upper case). Amounts
 * must already be integer minor units - normalization never rounds money.
 */
export function normalizeCheckoutIntent(intent: CheckoutIntent): CheckoutIntent {
  assertCheckoutIntent(intent)
  return {
    ...intent,
    merchantHost: normalizeMerchantHost(intent.merchantHost),
    currency: normalizeCurrency(intent.currency),
    cartDigest: intent.cartDigest.trim()
  }
}
