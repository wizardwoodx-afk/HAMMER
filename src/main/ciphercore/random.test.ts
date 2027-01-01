import { describe, expect, it } from 'vitest'
import { fromB64Url } from './bytes'
import { NONCE, randomBytes, randomChoice, randomId, randomInt, randomToken, shuffled, uuidV7 } from './random'

describe('randomBytes', () => {
  it('returns the requested length', () => {
    expect(randomBytes(0)).toHaveLength(0)
    expect(randomBytes(32)).toHaveLength(32)
  })

  it('refuses unreasonable lengths', () => {
    expect(() => randomBytes(-1)).toThrow()
    expect(() => randomBytes(1.5)).toThrow()
    expect(() => randomBytes(2 ** 21)).toThrow()
  })
})

describe('randomInt', () => {
  it('stays inside the inclusive range and covers it', () => {
    const seen = new Set<number>()
    for (let i = 0; i < 400; i++) {
      const value = randomInt(5, 9)
      expect(value).toBeGreaterThanOrEqual(5)
      expect(value).toBeLessThanOrEqual(9)
      expect(Number.isInteger(value)).toBe(true)
      seen.add(value)
    }
    expect(seen.size).toBe(5)
  })

  it('handles a single-value range and full 32-bit range', () => {
    expect(randomInt(7, 7)).toBe(7)
    const wide = randomInt(0, 0xffff_ffff)
    expect(wide).toBeGreaterThanOrEqual(0)
    expect(wide).toBeLessThanOrEqual(0xffff_ffff)
  })

  it('refuses bad bounds', () => {
    expect(() => randomInt(2, 1)).toThrow()
    expect(() => randomInt(0.5, 2)).toThrow()
    expect(() => randomInt(0, 0x1_0000_0000)).toThrow()
  })
})

describe('randomToken', () => {
  it('is base64url of the requested byte count', () => {
    const token = randomToken()
    expect(token).toMatch(/^[A-Za-z0-9_-]+$/)
    expect(fromB64Url(token)).toHaveLength(24)
    expect(fromB64Url(randomToken(16))).toHaveLength(16)
  })

  it('refuses silly lengths', () => {
    expect(() => randomToken(1)).toThrow()
    expect(() => randomToken(1024)).toThrow()
  })
})

describe('randomId', () => {
  it('is prefixed and sortable by time', () => {
    const id = randomId('ses')
    expect(id).toMatch(/^ses_[0-9a-z]+$/)
    expect(randomId('ses')).not.toBe(id)
  })

  it('refuses a bad prefix', () => {
    expect(() => randomId('')).toThrow()
    expect(() => randomId('Bad Prefix')).toThrow()
  })
})

describe('uuidV7', () => {
  it('embeds the timestamp in the first six bytes', () => {
    // Runs first: the monotonic clock state is module-wide, so this must not
    // depend on timestamps used by later cases.
    const id = uuidV7(0x0234_5678_9abc)
    expect(id.slice(0, 8)).toBe('02345678')
    expect(id.slice(9, 13)).toBe('9abc')
  })

  it('encodes version 7 and the RFC variant', () => {
    const id = uuidV7(1_700_000_000_000)
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
  })

  it('is monotonic, including within one millisecond and across a backwards clock', () => {
    const a = uuidV7(1_700_000_000_000)
    const b = uuidV7(1_700_000_000_000)
    const c = uuidV7(1_700_000_000_001)
    expect(a < b).toBe(true)
    expect(b < c).toBe(true)
    const backwards = uuidV7(1_699_999_999_999)
    expect(c < backwards).toBe(true)
  })

  it('refuses timestamps outside 48 bits', () => {
    expect(() => uuidV7(-1)).toThrow()
    expect(() => uuidV7(2 ** 48)).toThrow()
    expect(() => uuidV7(1.5)).toThrow()
  })
})

describe('array helpers', () => {
  it('shuffles a copy without mutating or losing items', () => {
    const input = [1, 2, 3, 4, 5, 6, 7, 8]
    const out = shuffled(input)
    expect(input).toEqual([1, 2, 3, 4, 5, 6, 7, 8])
    expect(out.slice().sort((a, b) => a - b)).toEqual(input)
  })

  it('choices come from the list; empty lists throw', () => {
    const items = ['a', 'b', 'c'] as const
    expect(items).toContain(randomChoice(items))
    expect(() => randomChoice([])).toThrow()
  })
})

describe('NONCE widths', () => {
  it('names the standard nonce sizes', () => {
    expect(NONCE.gcm12).toBe(12)
    expect(NONCE.xchacha24).toBe(24)
  })
})
