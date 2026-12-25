import { describe, expect, it } from 'vitest'
import { fromB64Url, fromHex, isAllZero, startsWith, toB64Url, toHex } from './bytes'

describe('base64url', () => {
  it('round-trips every tail length', () => {
    for (let n = 1; n < 12; n++) {
      const data = new Uint8Array(n).map((_, i) => (i * 37 + n) & 0xff)
      expect(toHex(fromB64Url(toB64Url(data)))).toBe(toHex(data))
    }
  })

  it('accepts padded input and the standard alphabet', () => {
    expect(toHex(fromB64Url('AA=='))).toBe('00')
    expect(toHex(fromB64Url('+/8'))).toBe('fbff')
  })

  it('rejects non-canonical trailing bits', () => {
    // "AB" carries four leftover bits (B's low nibble = 1) that no encoder emits.
    expect(() => fromB64Url('AB')).toThrow()
    // "ABC" carries two leftover bits (C's low bits = 3).
    expect(() => fromB64Url('ABC')).toThrow()
    // Canonical forms of the same prefixes decode.
    expect(() => fromB64Url('AA')).not.toThrow()
    expect(() => fromB64Url('AAA')).not.toThrow()
  })

  it('rejects impossible lengths and bad characters', () => {
    expect(() => fromB64Url('A')).toThrow()
    expect(() => fromB64Url('!!!!')).toThrow()
    expect(() => fromB64Url('')).toThrow()
    expect(() => fromB64Url(42 as never)).toThrow()
  })
})

describe('startsWith', () => {
  it('compares prefixes byte-wise', () => {
    expect(startsWith(new Uint8Array([1, 2]), new Uint8Array([1, 2, 3]))).toBe(true)
    expect(startsWith(new Uint8Array([1, 3]), new Uint8Array([1, 2, 3]))).toBe(false)
    expect(startsWith(new Uint8Array([1, 2, 3, 4]), new Uint8Array([1, 2, 3]))).toBe(false)
    expect(startsWith(new Uint8Array(0), new Uint8Array(0))).toBe(true)
  })

  it('refuses non-byte input', () => {
    expect(() => startsWith('01' as never, new Uint8Array(1))).toThrow()
  })
})

describe('isAllZero', () => {
  it('detects zero content', () => {
    expect(isAllZero(new Uint8Array(0))).toBe(true)
    expect(isAllZero(new Uint8Array(4))).toBe(true)
    expect(isAllZero(fromHex('00000100'))).toBe(false)
  })

  it('refuses non-byte input', () => {
    expect(() => isAllZero([0, 0] as never)).toThrow()
  })
})
