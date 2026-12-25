/**
 * Canonical JSON regressions.
 *
 * Canonical text is what gets signed (receipts) and digested (journal
 * frames), so two different values must never share canonical text. Lone
 * surrogates were the one collision: emitted raw, they encode to U+FFFD,
 * making a signed payload swappable with a different string. They are
 * escaped now, and real astral characters still round-trip as themselves.
 */
import { describe, expect, it } from 'vitest'
import { canonicalJson, canonicalString, stableStringify } from './json'

describe('canonicalString', () => {
  it('escapes a lone surrogate so it cannot collide with U+FFFD', () => {
    const loneHigh = '\ud800'
    const loneLow = 'a\udc00b'
    expect(canonicalString(loneHigh)).toBe('"\\ud800"')
    expect(canonicalString(loneLow)).toBe('"a\\udc00b"')
    // The collision this prevents: both encode to the same UTF-8 bytes.
    expect(Buffer.from(loneHigh, 'utf8').equals(Buffer.from('\ufffd', 'utf8'))).toBe(true)
    expect(canonicalString(loneHigh)).not.toBe(canonicalString('\ufffd'))
  })

  it('keeps a valid surrogate pair as the real character', () => {
    const emoji = '\u{1f600}'
    expect(canonicalString(emoji)).toBe(`"${emoji}"`)
    expect(JSON.parse(canonicalString(emoji))).toBe(emoji)
  })

  it('still escapes quotes, backslashes and control characters', () => {
    expect(canonicalString('a"b\\c\n')).toBe('"a\\"b\\\\c\\n"')
  })
})

describe('canonicalJson', () => {
  it('gives distinct text to distinct strings that encode to the same bytes', () => {
    const withSurrogate = canonicalJson({ text: '\ud800' })
    const withReplacement = canonicalJson({ text: '\ufffd' })
    expect(withSurrogate).not.toBe(withReplacement)
  })

  it('sorts keys and drops undefined members', () => {
    expect(canonicalJson({ b: 1, a: undefined, c: [2, undefined] })).toBe('{"b":1,"c":[2,null]}')
  })
})

describe('stableStringify', () => {
  it('keeps nested key order deterministic', () => {
    expect(stableStringify({ b: { d: 1, c: 2 }, a: 3 })).toBe('{"a":3,"b":{"c":2,"d":1}}')
  })
})
