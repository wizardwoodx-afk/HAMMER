import { describe, expect, it } from 'vitest'
import { scoreStructuredInterview, structuredInterviewScoreCapability } from './structuredInterviewScore'
import type { CapabilityContext, CapabilityOutcome } from '../capability'

const context: CapabilityContext = {
  mode: 'work',
  profile: 'professional_coworker',
  requestText: 'score this structured interview',
  now: 1_700_000_000_000
}

const anchors = ['Poor', 'Below bar', 'At bar', 'Above bar', 'Outstanding']

function question(id: string, competency: string, rating?: number) {
  return { id, competency, prompt: `Question ${id}`, anchors, ...(rating === undefined ? {} : { rating }) }
}

function run(input: unknown, overrides: Partial<CapabilityContext> = {}): CapabilityOutcome {
  return structuredInterviewScoreCapability.run({ ...context, ...overrides }, input) as CapabilityOutcome
}

describe('feat-structured-interview-score', () => {
  it('computes the weighted competency score and a 0-100 rescale', () => {
    const result = scoreStructuredInterview({
      role: 'Support lead',
      competencyWeights: { communication: 2, 'problem-solving': 1 },
      questions: [question('q1', 'communication', 4), question('q2', 'communication', 2), question('q3', 'problem-solving', 4)]
    })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.score.overall).toBe(3.33)
    expect(result.score.overall100).toBe(58.3)
    expect(result.score.competencies).toEqual([
      { competency: 'communication', weight: 2, normalizedWeight: 0.667, score: 3, ratedAnswers: 2 },
      { competency: 'problem-solving', weight: 1, normalizedWeight: 0.333, score: 4, ratedAnswers: 1 }
    ])
    expect(result.score.uncertainty.range95[0]).toBe(2.03)
    expect(result.score.uncertainty.range95[1]).toBe(4.64)
    expect(result.score.confidence).toBe('low')
  })

  it('is very low confidence with one answer and returns the whole scale as the range', () => {
    const result = scoreStructuredInterview({
      competencyWeights: { communication: 1 },
      questions: [question('q1', 'communication', 3), question('q2', 'communication')]
    })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.score.uncertainty.ratedAnswers).toBe(1)
    expect(result.score.uncertainty.range95).toEqual([1, 5])
    expect(result.score.uncertainty.standardError).toBeNull()
    expect(result.score.confidence).toBe('very-low')
    expect(result.score.coverage).toEqual({ rated: 1, total: 2, ratio: 0.5 })
    expect(result.score.decision).toBeNull()
    expect(result.score.decisionAuthority).toBe('human')
    expect(result.score.warnings.some((warning) => /single structured interview is weak evidence/i.test(warning))).toBe(true)
  })

  it('never labels a single interview as more than very-low confidence', () => {
    const result = scoreStructuredInterview({
      competencyWeights: { communication: 1 },
      questions: [question('q1', 'communication', 5)]
    })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.score.confidence).toBe('very-low')
  })

  it('refuses invalid ratings, anchors and weights', () => {
    expect(scoreStructuredInterview(null).ok).toBe(false)
    expect(scoreStructuredInterview({ competencyWeights: {}, questions: [] }).ok).toBe(false)
    expect(
      scoreStructuredInterview({ competencyWeights: { c: 1 }, questions: [question('q1', 'c', 6)] }).ok
    ).toBe(false)
    expect(
      scoreStructuredInterview({ competencyWeights: { c: 1 }, questions: [{ ...question('q1', 'c', 3), anchors: ['only one'] }] }).ok
    ).toBe(false)
    expect(
      scoreStructuredInterview({ competencyWeights: { c: -1 }, questions: [question('q1', 'c', 3)] }).ok
    ).toBe(false)
    expect(
      scoreStructuredInterview({ competencyWeights: { other: 1 }, questions: [question('q1', 'c', 3)] }).ok
    ).toBe(false)
    expect(
      scoreStructuredInterview({ competencyWeights: { c: 1 }, questions: [question('q1', 'c', 3), question('q1', 'c', 4)] }).ok
    ).toBe(false)
  })

  it('refuses an interview with no rated answers', () => {
    const result = scoreStructuredInterview({ competencyWeights: { c: 1 }, questions: [question('q1', 'c')] })
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.reasons.join(' ')).toMatch(/nothing to score/)
  })

  it('runs the capability without producing a hiring recommendation', () => {
    const outcome = run({
      competencyWeights: { communication: 1 },
      questions: [question('q1', 'communication', 3)]
    })
    expect(outcome.ok).toBe(true)
    const score = (outcome.outputs as { score: { decision: null; confidence: string } }).score
    expect(score.decision).toBeNull()
    expect(score.confidence).toBe('very-low')
    expect(JSON.stringify(outcome.outputs)).not.toMatch(/hire|reject|recommend/i)
    expect(outcome.verification.find((entry) => entry.check === 'no-hiring-decision')?.ok).toBe(true)
  })

  it('fails closed outside the work mode', () => {
    const outcome = run({ competencyWeights: { c: 1 }, questions: [question('q1', 'c', 3)] }, { mode: 'personal' })
    expect(outcome.ok).toBe(false)
    expect(outcome.verification[0]).toMatchObject({ check: 'mode-supported', ok: false })
  })

  it('declares its research provenance and implementation type', () => {
    expect(structuredInterviewScoreCapability.id).toBe('feat-structured-interview-score')
    expect(structuredInterviewScoreCapability.researchId).toBe('ev-personnel-selection-validity')
    expect(structuredInterviewScoreCapability.implementationType).toBe('deterministic-algorithm')
  })
})
