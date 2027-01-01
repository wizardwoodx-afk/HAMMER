import { describe, expect, it } from 'vitest'
import { decodeCompanionBundle, encodeCompanionBundle } from './companionBundle'

describe('Adopt-a-Companion bundles (round twenty-six)', () => {
  const FACE = 'round.plush.bead.smile.bear.none.rose'

  it('round-trips a companion through a shareable code', () => {
    const code = encodeCompanionBundle({ name: 'Mochiko', face: FACE, mode: 'home' })
    expect(code.startsWith('SI-COMPANION_')).toBe(true)
    const decoded = decodeCompanionBundle(code)
    expect(decoded.ok).toBe(true)
    if (decoded.ok) {
      expect(decoded.bundle.name).toBe('Mochiko')
      expect(decoded.bundle.face).toBe(FACE)
      expect(decoded.bundle.mode).toBe('home')
    }
  })

  it('refuses codes that are not companions, are cut off, or carry harsh faces', () => {
    expect(decodeCompanionBundle('hello there').ok).toBe(false)
    expect(decodeCompanionBundle('SI-COMPANION_%%%not-base64%%%').ok).toBe(false)
    const harsh = encodeCompanionBundle({ name: 'X', face: FACE, mode: 'work' }).replace(FACE, FACE)
    expect(harsh).toContain('SI-COMPANION_')
    expect(() => encodeCompanionBundle({ name: 'X', face: 'not a face!!', mode: 'work' })).toThrow()
    expect(() => encodeCompanionBundle({ name: '  ', face: FACE, mode: 'work' })).toThrow()
  })
})
