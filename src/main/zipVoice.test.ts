import { describe, expect, it } from 'vitest'
import { scoreVoice } from './zipVoice'

describe('activated merged voice classifier', () => {
  it('returns every guarded dimension on a bounded scale', () => {
    const score = scoreVoice('I checked the file and the result is verified.')
    expect(score.overall).toBeGreaterThanOrEqual(0)
    expect(score.overall).toBeLessThanOrEqual(100)
    expect(score.toneConsistency).toBeGreaterThanOrEqual(0)
    expect(score.toneConsistency).toBeLessThanOrEqual(100)
    expect(score.valueAdherence).toBeGreaterThanOrEqual(0)
    expect(score.valueAdherence).toBeLessThanOrEqual(100)
    expect(score.personaStability).toBeGreaterThanOrEqual(0)
    expect(score.personaStability).toBeLessThanOrEqual(100)
    expect(Array.isArray(score.evidence)).toBe(true)
  })

  it('is deterministic for the same text', () => {
    const text = 'The measurement is reproducible; here are the raw numbers.'
    expect(scoreVoice(text)).toEqual(scoreVoice(text))
  })

  it('handles empty and non-string input without throwing', () => {
    expect(() => scoreVoice('')).not.toThrow()
    expect(() => scoreVoice(undefined as unknown as string)).not.toThrow()
  })

  it('lets the caller supply identity files', () => {
    const files = { style: 'calm, precise\nnever: hype, magic' }
    expect(() => scoreVoice('A verified, concrete result.', files)).not.toThrow()
  })
})
