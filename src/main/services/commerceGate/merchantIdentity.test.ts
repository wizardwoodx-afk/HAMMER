/**
 * Merchant identity: host canonicalization (case, www, root dot, URL form,
 * IDN punycode), payee pin casefolding, and the shared payload guards.
 */
import { describe, expect, it } from 'vitest'
import {
  assertOnlyKeys,
  casefold,
  isNonEmptyString,
  normalizeMerchantHost,
  normalizePayeeNamePin,
  safeMerchantHost
} from './merchantIdentity'

describe('merchant identity (host + payee normalization)', () => {
  it('normalizes host: lowercase, www-strip, trailing dot, URL form', () => {
    expect(normalizeMerchantHost('WWW.Shop.Example.COM')).toBe('shop.example.com')
    expect(normalizeMerchantHost('www.www.example.com')).toBe('example.com')
    expect(normalizeMerchantHost('shop.example.com.')).toBe('shop.example.com')
    expect(normalizeMerchantHost('https://www.shop.example.com/checkout?x=1')).toBe('shop.example.com')
    expect(normalizeMerchantHost('WWW.EXAMPLE.COM')).toBe('example.com')
  })

  it('punycode-normalizes internationalized hosts', () => {
    expect(normalizeMerchantHost('Bücher.de')).toBe('xn--bcher-kva.de')
    expect(normalizeMerchantHost('WWW.BÜCHER.DE')).toBe('xn--bcher-kva.de')
    expect(normalizeMerchantHost('www.xn--bcher-kva.de')).toBe('xn--bcher-kva.de')
    // a non-www label is identity, not noise
    expect(normalizeMerchantHost('shop.xn--bcher-kva.de')).toBe('shop.xn--bcher-kva.de')
  })

  it('keeps www.com itself: the www-strip never eats the registrable label', () => {
    expect(normalizeMerchantHost('www.com')).toBe('www.com')
  })

  it('refuses garbage hosts with commerceGate.host_invalid', () => {
    for (const bad of ['', '   ', 'not a host', 'shop/nope', 'localhost', 'http://[bad']) {
      expect(() => normalizeMerchantHost(bad)).toThrow()
      let code: string | undefined
      try {
        normalizeMerchantHost(bad)
      } catch (error) {
        code = (error as { code?: string }).code
      }
      expect(code).toBe('commerceGate.host_invalid')
    }
  })

  it('casefolds NFKC + trim + lower, and pins must be non-empty', () => {
    expect(casefold('  ACME LLC ')).toBe('acme llc')
    expect(casefold('Açme')).toBe('açme')
    expect(normalizePayeeNamePin('ACME LLC')).toBe('acme llc')
    expect(() => normalizePayeeNamePin('   ')).toThrow()
  })

  it('isNonEmptyString only accepts strings with real content', () => {
    expect(isNonEmptyString('x')).toBe(true)
    expect(isNonEmptyString('  x ')).toBe(true)
    expect(isNonEmptyString('   ')).toBe(false)
    expect(isNonEmptyString('')).toBe(false)
    expect(isNonEmptyString(42)).toBe(false)
    expect(isNonEmptyString(undefined)).toBe(false)
  })

  it('assertOnlyKeys refuses unknown fields with the given typed code', () => {
    expect(() => assertOnlyKeys('cmd', 'commerceGate.merchant_invalid', { a: 1 }, ['a'])).not.toThrow()
    let code: string | undefined
    try {
      assertOnlyKeys('cmd', 'commerceGate.merchant_invalid', { a: 1, extra: 2 }, ['a'])
    } catch (error) {
      code = (error as { code?: string }).code
    }
    expect(code).toBe('commerceGate.merchant_invalid')
  })

  it('safeMerchantHost never throws: normalized when possible, folded otherwise', () => {
    expect(safeMerchantHost('WWW.Shop.Example.COM')).toBe('shop.example.com')
    expect(safeMerchantHost('localhost')).toBe('localhost')
    expect(safeMerchantHost('')).toBe('')
  })
})
