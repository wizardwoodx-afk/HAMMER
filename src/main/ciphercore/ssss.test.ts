import { describe, expect, it } from 'vitest'
import { combineShares, formatShare, gfSelfCheck, parseShare, splitSecret } from './ssss'
import { fromHex, toHex } from './bytes'

const SECRET = fromHex('00112233445566778899aabbccddeeff0123456789abcdef0123456789abcdef')

describe('GF(256) tables', () => {
  it('passes the algebraic self-check', () => {
    expect(gfSelfCheck()).toBe(true)
  })
})

describe('shamir 2-of-3', () => {
  it('reconstructs from any two shares', () => {
    const shares = splitSecret(SECRET, 3, 2)
    expect(combineShares([shares[0]!, shares[1]!])).toEqual(SECRET)
    expect(combineShares([shares[0]!, shares[2]!])).toEqual(SECRET)
    expect(combineShares([shares[1]!, shares[2]!])).toEqual(SECRET)
  })

  it('a single share reveals nothing (fails to reconstruct)', () => {
    const shares = splitSecret(SECRET, 3, 2)
    expect(() => combineShares([shares[0]!])).toThrow()
  })

  it('rejects shares from different kits', () => {
    const a = splitSecret(SECRET, 3, 2)
    const b = splitSecret(fromHex('ff'.repeat(32)), 3, 2)
    expect(() => combineShares([a[0]!, b[1]!])).toThrow()
  })

  it('round-trips through the printed format', () => {
    const shares = splitSecret(SECRET, 3, 2)
    const parsed = shares.map((s) => parseShare(formatShare(s)))
    expect(combineShares(parsed)).toEqual(SECRET)
  })

  it('rejects duplicate share indices', () => {
    const shares = splitSecret(SECRET, 3, 2)
    expect(() => combineShares([shares[0]!, shares[0]!])).toThrow()
  })

  it('refuses invalid total/threshold', () => {
    expect(() => splitSecret(SECRET, 1, 1)).toThrow()
    expect(() => splitSecret(SECRET, 3, 4)).toThrow()
    expect(() => splitSecret(SECRET, 3, 1)).toThrow()
  })
})
