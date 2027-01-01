import { describe, expect, it } from 'vitest'
import { calibrateIntuition, intuitionCalibrationCapability, INTUITION_DEFAULTS } from './intuitionCalibration'
import type { CapabilityContext, CapabilityOutcome } from '../capability'

const context: CapabilityContext = {
  mode: 'work',
  profile: 'business_operator',
  requestText: 'should I trust my gut on this pricing call',
  now: 1_700_000_000_000
}

function run(input: unknown, overrides: Partial<CapabilityContext> = {}): CapabilityOutcome {
  return intuitionCalibrationCapability.run({ ...context, ...overrides }, input) as CapabilityOutcome
}

describe('feat-intuition-calibration', () => {
  it('trusts intuition only in a regular domain with valid feedback and deep experience', () => {
    const result = calibrateIntuition({
      domain: 'pricing',
      regularity: 'high',
      feedback: 'immediate',
      experienceYears: 8,
      decisionsMade: 300,
      outcomeTracking: true
    })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.calibration.verdict).toBe('trust')
    expect(result.calibration.confidence).toBe(INTUITION_DEFAULTS.maximumConfidence)
    expect(result.calibration.missing).toEqual([])
  })

  it('defers in a low-regularity domain even after decades of experience', () => {
    const result = calibrateIntuition({
      domain: 'early-stage market timing',
      regularity: 'low',
      feedback: 'immediate',
      experienceYears: 25,
      decisionsMade: 500
    })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.calibration.verdict).toBe('defer')
    expect(result.calibration.reasons.some((reason) => reason.factor === 'domain-regularity' && reason.effect === 'undermines')).toBe(true)
  })

  it('defers when feedback is absent', () => {
    const result = calibrateIntuition({ domain: 'hiring', regularity: 'high', feedback: 'absent', experienceYears: 10 })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.calibration.verdict).toBe('defer')
  })

  it('verifies when feedback is delayed without outcome tracking', () => {
    const result = calibrateIntuition({
      domain: 'vendor negotiation',
      regularity: 'high',
      feedback: 'delayed',
      experienceYears: 10,
      decisionsMade: 200,
      outcomeTracking: false
    })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.calibration.verdict).toBe('verify')
  })

  it('verifies and lists missing conditions when the situation is unknown', () => {
    const result = calibrateIntuition({ domain: 'strategy', regularity: 'unknown', feedback: 'unknown' })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.calibration.verdict).toBe('verify')
    expect(result.calibration.missing).toEqual(['domain-regularity', 'feedback-quality', 'experience-depth', 'decision-volume'])
    expect(result.calibration.confidence).toBe(0)
  })

  it('never claims certainty', () => {
    const result = calibrateIntuition({ domain: 'x', regularity: 'high', feedback: 'immediate', experienceYears: 20, decisionsMade: 500 })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.calibration.confidence).toBeLessThanOrEqual(INTUITION_DEFAULTS.maximumConfidence)
    expect(result.calibration.caveat).toMatch(/not a guarantee/i)
  })

  it('rejects invalid conditions', () => {
    expect(calibrateIntuition(null).ok).toBe(false)
    expect(calibrateIntuition({ domain: '', regularity: 'high', feedback: 'immediate' }).ok).toBe(false)
    expect(calibrateIntuition({ domain: 'x', regularity: 'perfect', feedback: 'immediate' }).ok).toBe(false)
    expect(calibrateIntuition({ domain: 'x', regularity: 'high', feedback: 'sometimes' }).ok).toBe(false)
    expect(calibrateIntuition({ domain: 'x', regularity: 'high', feedback: 'immediate', experienceYears: -2 }).ok).toBe(false)
    expect(calibrateIntuition({ domain: 'x', regularity: 'high', feedback: 'immediate', decisionsMade: 1.5 }).ok).toBe(false)
  })

  it('runs through the capability with bounded confidence', () => {
    const outcome = run({ domain: 'pricing', regularity: 'high', feedback: 'immediate', experienceYears: 8 })
    expect(outcome.ok).toBe(true)
    expect(outcome.verification.find((entry) => entry.check === 'confidence-capped')?.ok).toBe(true)
  })

  it('fails closed outside the work mode', () => {
    const outcome = run({ domain: 'x', regularity: 'high', feedback: 'immediate' }, { mode: 'personal' })
    expect(outcome.ok).toBe(false)
    expect(outcome.verification[0]).toMatchObject({ check: 'mode-supported', ok: false })
  })

  it('declares its research provenance and implementation type', () => {
    expect(intuitionCalibrationCapability.id).toBe('feat-intuition-calibration')
    expect(intuitionCalibrationCapability.researchId).toBe('ev-intuitive-expertise-conditions')
    expect(intuitionCalibrationCapability.implementationType).toBe('decision-engine')
  })
})
