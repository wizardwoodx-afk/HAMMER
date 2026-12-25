/**
 * Behavioral tests for `@main/security/hashing`.
 *
 * Correctness anchors are the published vectors: FIPS 180-4 for SHA-256
 * and RFC 4231 for HMAC-SHA-256. Everything else is round-trip and
 * contract behavior (input validation, error codes).
 */
import { describe, it, expect } from 'vitest'
import {
  canonicalHash,
  constantTimeEqual,
  fromHex,
  hmacSha256,
  sha256,
  sha256Hex,
  toHex,
  utf8Bytes
} from './hashing'
import { SelfImpulseError, canonicalJson } from '@shared/contracts'

/** Run a (possibly async) function and require a SelfImpulseError code. */
async function expectErrorCode(fn: () => unknown, code: string): Promise<void> {
  let thrown: unknown
  try {
    await fn()
  } catch (e) {
    thrown = e
  }
  expect(thrown).toBeInstanceOf(SelfImpulseError)
  expect((thrown as SelfImpulseError).code).toBe(code)
}

describe('sha256Hex', () => {
  it('matches the FIPS 180-4 vectors', () => {
    expect(sha256Hex('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855')
    expect(sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
    expect(sha256Hex('The quick brown fox jumps over the lazy dog')).toBe(
      'd7a8fbb307d7809469ca9abcb0082e4f8d5651e46d3cdb762d02d0bf37c9e592'
    )
  })

  it('hashes multi-byte UTF-8 exactly like its encoded byte form', () => {
    const text = 'naïve café — 日本語 🦀'
    expect(sha256Hex(text)).toBe(sha256Hex(utf8Bytes(text)))
  })

  it('accepts Uint8Array and Buffer inputs identically', () => {
    const bytes = utf8Bytes('same bytes')
    const asBuffer = Buffer.from(bytes)
    expect(sha256Hex(bytes)).toBe(sha256Hex(asBuffer))
  })

  it('rejects non-string, non-typed-array inputs', async () => {
    await expectErrorCode(() => sha256Hex(42 as unknown as string), 'INVALID_INPUT')
    await expectErrorCode(() => sha256Hex(null as unknown as string), 'INVALID_INPUT')
    await expectErrorCode(() => sha256Hex({} as unknown as Uint8Array), 'INVALID_INPUT')
  })

  it('produces different digests for different inputs of equal length', () => {
    expect(sha256Hex('aaaa')).not.toBe(sha256Hex('aaab'))
  })
})

describe('canonicalHash', () => {
  it('is independent of key insertion order', () => {
    const a = { b: 1, a: 'x', c: [1, 2, { z: true, y: null }] }
    const b = { c: [1, 2, { y: null, z: true }], a: 'x', b: 1 }
    expect(canonicalHash(a)).toBe(canonicalHash(b))
  })

  it('is stable across deeply nested shuffles', () => {
    const a = { list: [{ q: 1, p: 2 }, { q: 3, p: 4 }], meta: { when: '2024-01-01T00:00:00.000Z' } }
    const b = { meta: { when: '2024-01-01T00:00:00.000Z' }, list: [{ p: 2, q: 1 }, { p: 4, q: 3 }] }
    expect(canonicalHash(a)).toBe(canonicalHash(b))
  })

  it('equals sha256Hex of canonicalJson for the same value', () => {
    const value = { z: 'last', a: 1 }
    expect(canonicalHash(value)).toBe(sha256Hex(canonicalJson(value)))
  })

  it('distinguishes values that differ only in a nested value', () => {
    expect(canonicalHash({ a: { b: 1 } })).not.toBe(canonicalHash({ a: { b: 2 } }))
  })

  it('rejects values canonicalJson cannot serialize', async () => {
    await expectErrorCode(() => canonicalHash(() => 'nope'), 'INVALID_INPUT')
    await expectErrorCode(() => canonicalHash(Symbol('nope')), 'INVALID_INPUT')
    await expectErrorCode(() => canonicalHash(Number.NaN), 'INVALID_INPUT')
    await expectErrorCode(() => canonicalHash(Number.POSITIVE_INFINITY), 'INVALID_INPUT')
  })

  it('hashes Uint8Array members through their canonical hex form', () => {
    const withBytes = { data: new Uint8Array([1, 2, 255]) }
    const withEqualBytes = { data: new Uint8Array([1, 2, 255]) }
    const withOtherBytes = { data: new Uint8Array([1, 2, 254]) }
    expect(canonicalHash(withBytes)).toBe(canonicalHash(withEqualBytes))
    expect(canonicalHash(withBytes)).not.toBe(canonicalHash(withOtherBytes))
  })
})

describe('hmacSha256', () => {
  it('matches RFC 4231 test case 1 (20-byte 0x0b key)', () => {
    const key = new Uint8Array(20).fill(0x0b)
    const mac = hmacSha256(key, utf8Bytes('Hi There'))
    expect(toHex(mac)).toBe('b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7')
  })

  it('matches RFC 4231 test case 2 (Jefe / what do ya want for nothing?)', () => {
    const mac = hmacSha256(utf8Bytes('Jefe'), utf8Bytes('what do ya want for nothing?'))
    expect(toHex(mac)).toBe('5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843')
  })

  it('is deterministic for identical inputs', () => {
    const key = utf8Bytes('k'.repeat(32))
    const first = hmacSha256(key, utf8Bytes('payload'))
    const second = hmacSha256(new Uint8Array(key), utf8Bytes('payload'))
    expect(toHex(first)).toBe(toHex(second))
  })

  it('changes completely with either input', () => {
    const a = hmacSha256(utf8Bytes('key-one'), utf8Bytes('data'))
    const b = hmacSha256(utf8Bytes('key-two'), utf8Bytes('data'))
    const c = hmacSha256(utf8Bytes('key-one'), utf8Bytes('data2'))
    expect(toHex(a)).not.toBe(toHex(b))
    expect(toHex(a)).not.toBe(toHex(c))
  })

  it('returns a fresh 32-byte buffer and does not mutate its inputs', () => {
    const key = utf8Bytes('stable-key')
    const data = utf8Bytes('stable-data')
    const before = Buffer.from(data).toString('hex')
    const mac = hmacSha256(key, data)
    expect(mac).toHaveLength(32)
    expect(Buffer.from(data).toString('hex')).toBe(before)
    // Mutating the returned buffer must not alias anything else.
    mac[0] ^= 0xff
    expect(toHex(hmacSha256(key, data))).not.toBe(toHex(mac))
  })

  it('supports the zero-length key edge case deterministically', () => {
    const first = hmacSha256(new Uint8Array(0), utf8Bytes('x'))
    const second = hmacSha256(new Uint8Array(0), utf8Bytes('x'))
    expect(toHex(first)).toBe(toHex(second))
  })

  it('rejects invalid inputs', async () => {
    await expectErrorCode(() => hmacSha256(utf8Bytes('k'), 7 as unknown as Uint8Array), 'INVALID_INPUT')
    await expectErrorCode(() => hmacSha256(utf8Bytes('k'), null as unknown as Uint8Array), 'INVALID_INPUT')
  })

  it('normalizes string inputs to their UTF-8 bytes (documented toBytes behavior)', () => {
    // hmacSha256's runtime accepts strings and UTF-8-encodes them — the
    // shared normalizer `toBytes` documents this — so a string key produces
    // exactly the MAC of the same key passed as bytes.
    const keyText = 'not-bytes'
    expect(toHex(hmacSha256(utf8Bytes(keyText), utf8Bytes('x')))).toBe(
      toHex(hmacSha256(keyText as unknown as Uint8Array, utf8Bytes('x')))
    )
  })
})

describe('byte helpers', () => {
  it('toHex/fromHex round-trip arbitrary bytes', () => {
    for (const length of [1, 2, 16, 32, 64, 100]) {
      const bytes = new Uint8Array(length)
      for (let i = 0; i < length; i++) bytes[i] = (i * 37 + 11) % 256
      expect(fromHex(toHex(bytes))).toEqual(bytes)
    }
  })

  it('toHex is lowercase and sha256 returns raw bytes matching sha256Hex', () => {
    const digest = sha256(utf8Bytes('raw'))
    expect(toHex(digest)).toBe(sha256Hex('raw'))
    expect(toHex(digest)).toMatch(/^[0-9a-f]{64}$/)
  })

  it('fromHex rejects odd, empty and non-hex strings', async () => {
    await expectErrorCode(() => fromHex('abc'), 'INVALID_INPUT')
    await expectErrorCode(() => fromHex(''), 'INVALID_INPUT')
    await expectErrorCode(() => fromHex('zz'), 'INVALID_INPUT')
    await expectErrorCode(() => fromHex('0g'), 'INVALID_INPUT')
  })

  it('fromHex accepts upper and lower case', () => {
    expect(fromHex('DEADBEEF')).toEqual(new Uint8Array([0xde, 0xad, 0xbe, 0xef]))
    expect(fromHex('deadbeef')).toEqual(new Uint8Array([0xde, 0xad, 0xbe, 0xef]))
  })
})

describe('constantTimeEqual', () => {
  it('returns true only for identical byte sequences', () => {
    expect(constantTimeEqual(utf8Bytes('abcd'), utf8Bytes('abcd'))).toBe(true)
    expect(constantTimeEqual(utf8Bytes('abcd'), utf8Bytes('abce'))).toBe(false)
    expect(constantTimeEqual(new Uint8Array(0), new Uint8Array(0))).toBe(true)
  })

  it('returns false for different lengths without throwing', () => {
    expect(constantTimeEqual(utf8Bytes('abc'), utf8Bytes('abcd'))).toBe(false)
  })

  it('rejects non-typed-array inputs', async () => {
    await expectErrorCode(() => constantTimeEqual('a' as unknown as Uint8Array, utf8Bytes('a')), 'INVALID_INPUT')
    await expectErrorCode(() => constantTimeEqual(utf8Bytes('a'), null as unknown as Uint8Array), 'INVALID_INPUT')
  })
})
