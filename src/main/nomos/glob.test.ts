import { describe, expect, it } from 'vitest'
import { GLOB_MAX_PATTERN, globAny, globMatch } from './glob'

describe('globMatch', () => {
  it('matches a star as any run, including none and across separators', () => {
    expect(globMatch('*', 'anything')).toBe(true)
    expect(globMatch('*', '')).toBe(true)
    expect(globMatch('connector:*', 'connector:slack')).toBe(true)
    expect(globMatch('https://api.example.com/*', 'https://api.example.com/v1/charges')).toBe(true)
    expect(globMatch('a*b', 'ab')).toBe(true)
    expect(globMatch('a*b', 'aX Y Zb')).toBe(true)
  })

  it('matches a question mark as exactly one character', () => {
    expect(globMatch('agent:?', 'agent:1')).toBe(true)
    expect(globMatch('agent:?', 'agent:12')).toBe(false)
    expect(globMatch('agent:?', 'agent:')).toBe(false)
    expect(globMatch('a?c', 'abc')).toBe(true)
    expect(globMatch('a?c', 'ac')).toBe(false)
  })

  it('treats every other character as literal (no regex underneath)', () => {
    expect(globMatch('literal.dots', 'literalxdots')).toBe(false)
    expect(globMatch('literal.dots', 'literal.dots')).toBe(true)
    expect(globMatch('a+b', 'aab')).toBe(false)
    expect(globMatch('a+b', 'a+b')).toBe(true)
    expect(globMatch('(group)', '(group)')).toBe(true)
    expect(globMatch('^anchored$', 'anchored')).toBe(false)
  })

  it('is case-insensitive by default and case-sensitive on request', () => {
    expect(globMatch('Gmail.Send*', 'gmail.send_email')).toBe(true)
    expect(globMatch('Gmail.Send*', 'gmail.send_email', { caseSensitive: true })).toBe(false)
    expect(globMatch('vault:/Conv-*', 'vault:/conv-1', { caseSensitive: true })).toBe(false)
  })

  it('keeps backslashes literal so Windows paths are matchable', () => {
    const pattern = String.raw`C:\Users\*\projects\*`
    expect(globMatch(pattern, String.raw`C:\Users\owner\projects\app`)).toBe(true)
    expect(globMatch(pattern, String.raw`C:/Users/owner/projects/app`)).toBe(false)
  })

  it('backtracks correctly across several stars', () => {
    expect(globMatch('a*b*c', 'aXbYbZc')).toBe(true)
    expect(globMatch('a*b*c', 'aXbYbZ')).toBe(false)
    expect(globMatch('**', 'anything')).toBe(true)
    expect(globMatch('*a*a*', 'banana')).toBe(true)
  })

  it('fails closed: an empty pattern matches nothing, not everything', () => {
    expect(globMatch('', '')).toBe(false)
    expect(globMatch('', 'anything')).toBe(false)
  })

  it('rejects over-long patterns and values instead of grinding', () => {
    expect(globMatch('*'.repeat(GLOB_MAX_PATTERN + 1), 'x')).toBe(false)
    expect(globMatch('*', 'x'.repeat(64 * 1024 + 1))).toBe(false)
  })

  it('handles unicode text as plain characters', () => {
    expect(globMatch('νόμος:*', 'νόμος:gate')).toBe(true)
    expect(globMatch('δ?γ', 'δγ')).toBe(false)
  })
})

describe('globAny', () => {
  it('matches when any non-blank pattern matches', () => {
    expect(globAny(['nomatch_*', 'allowed_*'], 'allowed_tool')).toBe(true)
    expect(globAny([], 'allowed_tool')).toBe(false)
  })

  it('skips blank entries so a stray comma cannot become a universal allow', () => {
    expect(globAny(['', '   '], 'anything')).toBe(false)
    expect(globAny(['  allowed_*  '], 'allowed_tool')).toBe(true)
  })
})
