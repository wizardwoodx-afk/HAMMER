import { describe, expect, it } from 'vitest'
import { hostMatchesSites, hostOfUrl, normalizeSite, parseSitesList } from './sites'

describe('normalizeSite', () => {
  it('accepts bare hosts and normalizes what people paste', () => {
    expect(normalizeSite('GitHub.com')).toBe('github.com')
    expect(normalizeSite('https://user:pass@github.com:443/a/b?q=1')).toBe('github.com')
    expect(normalizeSite('.example.com.')).toBe('example.com')
    expect(normalizeSite('sub.domain.example.co.uk')).toBe('sub.domain.example.co.uk')
  })

  it('rejects non-hosts instead of guessing', () => {
    expect(normalizeSite('')).toBeNull()
    expect(normalizeSite('   ')).toBeNull()
    expect(normalizeSite('not a host')).toBeNull()
    expect(normalizeSite('http://')).toBeNull()
    expect(normalizeSite('-bad.example.com')).toBeNull()
    expect(normalizeSite('a..b')).toBeNull()
    expect(normalizeSite('x'.repeat(300))).toBeNull()
  })
})

describe('parseSitesList', () => {
  it('splits, normalizes and dedupes one pasted string', () => {
    expect(parseSitesList('github.com, https://news.ycombinator.com/ ; GITHUB.com\nbank.example')).toEqual([
      'github.com',
      'news.ycombinator.com',
      'bank.example'
    ])
  })

  it('accepts arrays and drops invalid entries', () => {
    expect(parseSitesList(['a.example.com', 'a..b', 42, 'b.example.com'])).toEqual([
      'a.example.com',
      'b.example.com'
    ])
  })

  it('returns an empty list for anything else', () => {
    expect(parseSitesList(undefined)).toEqual([])
    expect(parseSitesList(null)).toEqual([])
    expect(parseSitesList(7)).toEqual([])
  })

  it('caps the list', () => {
    const many = Array.from({ length: 150 }, (_, i) => `s${i}.example.com`).join(' ')
    expect(parseSitesList(many)).toHaveLength(100)
  })
})

describe('hostMatchesSites', () => {
  const sites = ['github.com', 'bank.example']

  it('matches the site and its subdomains on label boundaries', () => {
    expect(hostMatchesSites('github.com', sites)).toBe(true)
    expect(hostMatchesSites('api.github.com', sites)).toBe(true)
    expect(hostMatchesSites('.bank.example', sites)).toBe(true)
  })

  it('does not match look-alikes', () => {
    expect(hostMatchesSites('notgithub.com', sites)).toBe(false)
    expect(hostMatchesSites('github.com.evil.test', sites)).toBe(false)
    expect(hostMatchesSites('', sites)).toBe(false)
  })

  it('an empty list matches nothing (choose-only with nothing chosen)', () => {
    expect(hostMatchesSites('github.com', [])).toBe(false)
  })
})

describe('hostOfUrl', () => {
  it('reads http(s) hosts and refuses everything else', () => {
    expect(hostOfUrl('https://Example.com/x')).toBe('example.com')
    expect(hostOfUrl('ftp://example.com/x')).toBe('')
    expect(hostOfUrl('not a url')).toBe('')
  })
})
