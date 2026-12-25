import { describe, expect, it } from 'vitest'
import { addressSecurity, normalizeAddress, searchUrlFor } from './browserAddress'

describe('normalizeAddress (the omnibox decision)', () => {
  it('navigates a dotted host, with or without a scheme', () => {
    expect(normalizeAddress('example.com')).toEqual({ url: 'https://example.com/' })
    expect(normalizeAddress('https://example.com/path?q=1')).toEqual({
      url: 'https://example.com/path?q=1'
    })
    expect(normalizeAddress('docs.example.co.uk/guide')).toEqual({
      url: 'https://docs.example.co.uk/guide'
    })
  })

  it('navigates host:port and localhost as addresses, not schemes', () => {
    expect(normalizeAddress('example.com:8080/x')).toEqual({ url: 'https://example.com:8080/x' })
    expect(normalizeAddress('localhost:3000/app')).toEqual({ url: 'https://localhost:3000/app' })
    expect(normalizeAddress('192.168.1.10:9000')).toEqual({ url: 'https://192.168.1.10:9000/' })
  })

  it('searches a spaced phrase instead of refusing it', () => {
    expect(normalizeAddress('how to cook rice')).toEqual({
      url: searchUrlFor('how to cook rice')
    })
    expect(normalizeAddress('best laptops 2026')).toEqual({ url: searchUrlFor('best laptops 2026') })
  })

  it('searches a bare word with no host in it', () => {
    expect(normalizeAddress('weather')).toEqual({ url: searchUrlFor('weather') })
    expect(normalizeAddress('volcanoes')).toEqual({ url: searchUrlFor('volcanoes') })
  })

  it('still refuses non-http schemes and empty input', () => {
    expect(normalizeAddress('file:///etc/hosts')).toEqual({
      error: 'Only http and https pages open here (not file:).'
    })
    expect(normalizeAddress('javascript:alert(1)')).toEqual({
      error: 'Only http and https pages open here (not javascript:).'
    })
    expect(normalizeAddress('   ')).toEqual({ error: 'Enter a web address or a search.' })
  })

  it('strips credentials from a typed address before it goes anywhere', () => {
    const check = normalizeAddress('https://user:secretpass@example.com/')
    expect(check).toEqual({ url: 'https://example.com/' })
    expect('url' in check && check.url).not.toContain('secretpass')
  })
})

describe('addressSecurity', () => {
  it('reports the truth about the loaded URL', () => {
    expect(addressSecurity('https://example.com/')).toBe('secure')
    expect(addressSecurity('http://example.com/')).toBe('insecure')
    expect(addressSecurity('')).toBe('none')
    expect(addressSecurity('not a url')).toBe('none')
  })
})
