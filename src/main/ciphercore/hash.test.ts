import { describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import {
  DOMAIN_TAG,
  createIncremental,
  domainHash,
  domainHash256,
  hashBytes,
  hmacSha256,
  keyFingerprint,
  safetyNumber
} from './hash'
import { concat, fromHex, toHex, u32le, utf8 } from './bytes'

describe('hashBytes', () => {
  it('matches the published SHA-256 vector for "abc"', () => {
    expect(toHex(hashBytes('sha256', utf8('abc')))).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
    )
  })

  it('rejects unknown algorithms and non-byte input', () => {
    expect(() => hashBytes('md5' as never, utf8('x'))).toThrow()
    expect(() => hashBytes('sha256', 'x' as never)).toThrow()
  })
})

describe('domainHash', () => {
  it('matches an independent construction of the length-prefixed encoding', () => {
    const a = utf8('first part')
    const b = fromHex('00ff10')
    const manual = new Uint8Array(
      createHash('sha256')
        .update(
          concat(utf8(DOMAIN_TAG), utf8('test/domain'), u32le(a.length), a, u32le(b.length), b)
        )
        .digest()
    )
    expect(toHex(domainHash256('test/domain', a, b))).toBe(toHex(manual))
  })

  it('separates by domain', () => {
    const data = utf8('same data')
    expect(toHex(domainHash256('one', data))).not.toBe(toHex(domainHash256('two', data)))
  })

  it('is collision-free across part boundaries', () => {
    expect(toHex(domainHash256('d', utf8('ab'), utf8('c')))).not.toBe(
      toHex(domainHash256('d', utf8('a'), utf8('bc')))
    )
  })

  it('refuses an empty domain or a non-byte part', () => {
    expect(() => domainHash256('', utf8('x'))).toThrow()
    expect(() => domainHash('sha256', 'd', 'x' as never)).toThrow()
  })
})

describe('hmacSha256 (RFC 4231 test case 2)', () => {
  it('matches the vector', () => {
    const mac = hmacSha256(utf8('Jefe'), utf8('what do ya want for nothing?'))
    expect(toHex(mac)).toBe('5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843')
  })

  it('refuses an empty key', () => {
    expect(() => hmacSha256(new Uint8Array(0), utf8('x'))).toThrow()
  })
})

describe('keyFingerprint', () => {
  it('is stable, grouped hex', () => {
    const key = fromHex('deadbeef'.repeat(8))
    const fp = keyFingerprint(key)
    expect(fp).toMatch(/^[0-9a-f]{4}(\.[0-9a-f]{4}){3}$/)
    expect(keyFingerprint(key)).toBe(fp)
    expect(keyFingerprint(fromHex('00'.repeat(32)))).not.toBe(fp)
  })

  it('refuses an empty key', () => {
    expect(() => keyFingerprint(new Uint8Array(0))).toThrow()
  })
})

describe('safetyNumber', () => {
  const a = fromHex('11'.repeat(32))
  const b = fromHex('22'.repeat(32))

  it('is symmetric in its arguments', () => {
    expect(safetyNumber(a, b)).toBe(safetyNumber(b, a))
  })

  it('renders sixty digits in twelve groups of five', () => {
    const number = safetyNumber(a, b)
    const groups = number.split(' ')
    expect(groups).toHaveLength(12)
    for (const group of groups) expect(group).toMatch(/^\d{5}$/)
  })

  it('differs when a key differs', () => {
    expect(safetyNumber(a, b)).not.toBe(safetyNumber(a, fromHex('33'.repeat(32))))
  })
})

describe('createIncremental', () => {
  it('equals the one-shot hash across chunk boundaries', () => {
    const data = fromHex('0102030405060708090a0b0c0d0e0f10')
    const inc = createIncremental('sha256')
    inc.update(data.subarray(0, 3)).update(data.subarray(3, 11)).update(data.subarray(11))
    expect(toHex(inc.digest())).toBe(toHex(hashBytes('sha256', data)))
  })

  it('refuses non-byte updates', () => {
    expect(() => createIncremental('sha256').update('x' as never)).toThrow()
  })
})
