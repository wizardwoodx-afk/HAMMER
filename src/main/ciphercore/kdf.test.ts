import { describe, expect, it } from 'vitest'
import {
  hkdfSha256,
  passphraseStrength,
  deriveSubkey,
  scryptDerive,
  pbkdf2Derive
} from './kdf'

describe('hkdf (RFC 5869 test case 1, SHA-256)', () => {
  it('matches the RFC vector', () => {
    const ikm = new Uint8Array(22).fill(0x0b)
    const salt = fromHex('000102030405060708090a0b0c')
    const info = fromHex('f0f1f2f3f4f5f6f7f8f9')
    const okm = hkdfSha256(ikm, salt, info, 42)
    expect(toHex(okm)).toBe(
      '3cb25f25faacd57a90434f64d0362f2a2d2d0a90cf1a5a4c5db02d56ecc4c5bf34007208d5b887185865'
    )
  })
})

describe('domain separation', () => {
  it('produces different keys for different labels', () => {
    const master = new Uint8Array(32).fill(9)
    const a = deriveSubkey(master, 'dek')
    const b = deriveSubkey(master, 'blindIndex')
    expect(toHex(a)).not.toBe(toHex(b))
  })

  it('is stable for the same label', () => {
    const master = new Uint8Array(32).fill(9)
    expect(toHex(deriveSubkey(master, 'dek'))).toBe(toHex(deriveSubkey(master, 'dek')))
  })
})

describe('scrypt', () => {
  it('derives deterministically for the same inputs', () => {
    const salt = new Uint8Array(16).fill(1)
    const a = scryptDerive('correct horse battery staple', salt, 32, { n: 16384, r: 8, p: 1 })
    const b = scryptDerive('correct horse battery staple', salt, 32, { n: 16384, r: 8, p: 1 })
    expect(toHex(a)).toBe(toHex(b))
    const c = scryptDerive('wrong passphrase', salt, 32, { n: 16384, r: 8, p: 1 })
    expect(toHex(a)).not.toBe(toHex(c))
  })

  it('refuses weak cost parameters', () => {
    expect(() => scryptDerive('pw', new Uint8Array(16), 32, { n: 1024, r: 8, p: 1 })).toThrow()
  })
})

describe('pbkdf2 floor', () => {
  it('refuses iterations below the floor', () => {
    expect(() => pbkdf2Derive('pw', new Uint8Array(16), 1000, 32)).toThrow()
  })
})

describe('passphraseStrength', () => {
  it('rejects breached passwords outright', () => {
    expect(passphraseStrength('password').score).toBe(0)
    expect(passphraseStrength('123456').score).toBe(0)
  })

  it('rejects short passwords', () => {
    expect(passphraseStrength('short').score).toBeLessThanOrEqual(1)
  })

  it('scores long passphrases well', () => {
    expect(passphraseStrength('quartz juror fosters auburn beacon quietly').score).toBeGreaterThanOrEqual(3)
  })

  it('penalizes keyboard walks', () => {
    const verdict = passphraseStrength('qwertyuiop asdfghjkl')
    expect(verdict.score).toBeLessThan(4)
  })
})

import { fromHex, toHex } from './bytes'
