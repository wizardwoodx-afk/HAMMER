import { describe, expect, it } from 'vitest'
import { domainToASCII, domainToUnicode } from 'node:url'
import {
  canonicalizeHost,
  confusableAsciiOf,
  decodeHostLabel,
  hostChainViolation,
  isMixedScriptLabel,
  levenshtein,
  MAX_HOST_LABEL_LENGTH,
  normalizeHostForPin,
  PROTECTED_LOGIN_BRANDS,
  punycodeDecode,
  scriptsOfLabel,
  scriptOfCodePoint,
  skeletonOf
} from './hostIdentity'

describe('punycode decoding (bounded, fail closed)', () => {
  it('decodes the standard punycode vectors', () => {
    expect(punycodeDecode('mnchen-3ya')).toBe('münchen')
    expect(punycodeDecode('bcher-kva')).toBe('bücher')
    expect(punycodeDecode('80ak6aa92e')).toBe('аррӏе')
    expect(punycodeDecode('e1afmkfd')).toBe('пример')
    expect(punycodeDecode('wgv71a119e')).toBe('日本語')
  })

  it('agrees with the platform IDNA decoder on ordinary IDN labels', () => {
    for (const label of ['münchen', 'bücher', 'пример', 'παράδειγμα', '日本語']) {
      const ascii = domainToASCII(label)
      expect(ascii.startsWith('xn--'), ascii).toBe(true)
      const decoded = punycodeDecode(ascii.slice(4))
      expect(decoded, label).toBe(domainToUnicode(ascii))
    }
  })

  it('refuses malformed extended parts instead of guessing', () => {
    expect(punycodeDecode('mnchen-3yA')).toBeUndefined() // uppercase digit
    expect(punycodeDecode('mnchen-3ya!')).toBeUndefined() // illegal digit
    expect(punycodeDecode('a'.repeat(4) + '-99999999999999999999999999')).toBeUndefined() // overflow
  })

  it('decodeHostLabel passes ASCII labels and refuses disguise-shaped xn-- labels', () => {
    expect(decodeHostLabel('example')).toEqual({ text: 'example', idn: false })
    expect(decodeHostLabel('xn--mnchen-3ya')).toEqual({ text: 'münchen', idn: true })
    // 'abc' in punycode is 'abc-' - an xn-- label that decodes to ASCII-only is IDNA-invalid.
    expect(decodeHostLabel('xn--abc-')).toBeUndefined()
    expect(decodeHostLabel('xn--')).toBeUndefined()
    expect(decodeHostLabel('')).toBeUndefined()
  })
})

describe('script classification', () => {
  it('classifies code points into bounded script families', () => {
    expect(scriptOfCodePoint(0x61)).toBe('latin') // a
    expect(scriptOfCodePoint(0x4e2d)).toBe('han') // 中
    expect(scriptOfCodePoint(0x0430)).toBe('cyrillic') // а
    expect(scriptOfCodePoint(0x03b1)).toBe('greek') // α
    expect(scriptOfCodePoint(0x31)).toBeUndefined() // digit: common
    expect(scriptOfCodePoint(0x2d)).toBeUndefined() // hyphen: common
    expect(scriptOfCodePoint(-1)).toBeUndefined()
  })

  it('reports every script present in a label', () => {
    expect(scriptsOfLabel('münchen')).toEqual(['latin'])
    expect(scriptsOfLabel('пример')).toEqual(['cyrillic'])
    expect(scriptsOfLabel('日本語です')).toEqual(['han', 'kana'])
    expect(scriptsOfLabel('한국어')).toEqual(['hangul'])
  })

  it('flags mixed-script labels and allows only the natural Japanese/Korean mixes', () => {
    expect(isMixedScriptLabel('münchen')).toBe(false)
    expect(isMixedScriptLabel('日本語です')).toBe(false) // han + kana
    expect(isMixedScriptLabel('日本한국')).toBe(false) // han + hangul
    expect(isMixedScriptLabel('pаypal')).toBe(true) // latin + cyrillic
    expect(isMixedScriptLabel('аpple')).toBe(true)
    expect(isMixedScriptLabel('plain')).toBe(false)
  })
})

describe('confusables', () => {
  it('maps foreign twins onto a latin skeleton', () => {
    expect(skeletonOf('аpple')).toBe('apple') // Cyrillic а
    expect(skeletonOf('ρaypal')).toBe('paypal') // Greek ρ
    expect(skeletonOf('münchen')).toBe('münchen') // ü is not a confusable
  })

  it('reports the ASCII word a non-ASCII label impersonates', () => {
    expect(confusableAsciiOf('аpple')).toBe('apple')
    expect(confusableAsciiOf('ρaypal')).toBe('paypal')
    expect(confusableAsciiOf('münchen')).toBeUndefined() // genuinely non-latin skeleton
    expect(confusableAsciiOf('apple')).toBeUndefined() // already ASCII
    expect(confusableAsciiOf('日本語')).toBeUndefined()
  })

  it('computes exact bounded edit distance', () => {
    expect(levenshtein('kitten', 'sitting')).toBe(3)
    expect(levenshtein('same', 'same')).toBe(0)
    expect(levenshtein('', 'abc')).toBe(3)
    expect(levenshtein('abc', '')).toBe(3)
    expect(levenshtein('a'.repeat(300), 'b', 256)).toBeUndefined() // bounded
  })
})

describe('host canonicalization', () => {
  it('decodes punycode labels and keeps the ASCII form the parser produced', () => {
    const host = canonicalizeHost('XN--MNCHEN-3YA.de.')
    expect(host).toMatchObject({
      ascii: 'xn--mnchen-3ya.de',
      unicode: 'münchen.de',
      labels: ['münchen', 'de'],
      sawIdn: true
    })
    expect(canonicalizeHost('example.com')).toMatchObject({
      ascii: 'example.com',
      unicode: 'example.com',
      labels: ['example', 'com'],
      sawIdn: false
    })
  })

  it('refuses ambiguous or oversized hosts', () => {
    expect(canonicalizeHost('')).toBeUndefined()
    expect(canonicalizeHost('a..b')).toBeUndefined()
    expect(canonicalizeHost('xn--')).toBeUndefined()
    expect(canonicalizeHost(`${'a'.repeat(MAX_HOST_LABEL_LENGTH + 1)}.com`)).toBeUndefined()
    expect(canonicalizeHost(`${'a'.repeat(64)}.${'b'.repeat(64)}.${'c'.repeat(64)}.${'d'.repeat(64)}`)).toBeUndefined()
  })

  it('normalizes for pin equality without ever refusing', () => {
    expect(normalizeHostForPin('APP.example.com.')).toBe('app.example.com')
    expect(normalizeHostForPin('xn--mnchen-3ya.de')).toBe('münchen.de')
    expect(normalizeHostForPin('münchen.de')).toBe('münchen.de')
    // garbage collapses to the empty string, which equals no healthy host
    expect(normalizeHostForPin('a..b')).toBe('')
    expect(normalizeHostForPin('')).toBe('')
  })
})

describe('brand placement', () => {
  it('accepts a brand at its own registrable position', () => {
    expect(hostChainViolation(['accounts', 'google', 'com'])).toBeUndefined()
    expect(hostChainViolation(['google', 'com'])).toBeUndefined()
    expect(hostChainViolation(['google', 'co', 'uk'])).toBeUndefined()
  })

  it('refuses brands outside their own domain and hyphenated impersonation chains', () => {
    expect(hostChainViolation(['google', 'evil', 'com'])).toMatch(/registrable/)
    expect(hostChainViolation(['accounts-google', 'evil', 'com'])).toMatch(/brand embedded/)
    expect(hostChainViolation(['com-accounts', 'evil', 'com'])).toMatch(/suffix word chained/)
    expect(hostChainViolation(['wellsfargo', 'com', 'accounts', 'evil', 'com'])).toMatch(/registrable/)
  })

  it('honours a caller-supplied brand set', () => {
    const custom = new Set(['acme'])
    expect(hostChainViolation(['acme', 'evil', 'com'], custom)).toMatch(/registrable/)
    expect(hostChainViolation(['google', 'evil', 'com'], custom)).toBeUndefined()
    expect(PROTECTED_LOGIN_BRANDS.has('google')).toBe(true)
  })
})
