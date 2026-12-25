/**
 * Evals boundary contracts: scenario intake rejects unevaluable rubrics
 * before a turn is spent, run records round-trip, and minted ids keep the
 * shared sortable format.
 */
import { describe, expect, it } from 'vitest'
import {
  assertEvalRunId,
  assertScenarioId,
  isEvalRunId,
  mintEvalRunId,
  validateEvalRunRecord,
  validateEvalScenario,
  validateEvalsFileState
} from './validation'
import { validRun, validScenario } from './testkit'

describe('scenario intake', () => {
  /** The validation issues quoted in the thrown error's details. */
  function issuesOf(raw: unknown): string {
    try {
      validateEvalScenario(raw)
    } catch (e) {
      const details = (e as { details?: { issues?: string[] } }).details
      return (details?.issues ?? []).join(' | ')
    }
    return ''
  }

  it('accepts a well-formed scenario', () => {
    expect(validateEvalScenario(validScenario()).id).toBe('engineer-fix-test')
  })

  it('rejects duplicate rubric ids, unusable regexes and broken paths', () => {
    const duplicate = validScenario({
      rubric: [
        { id: 'same', kind: 'keyword', criterion: 'a', weight: 1, keyword: 'a' },
        { id: 'same', kind: 'keyword', criterion: 'b', weight: 1, keyword: 'b' }
      ]
    })
    expect(issuesOf(duplicate)).toMatch(/used more than once/)

    const badRegex = validScenario({
      rubric: [{ id: 'rx', kind: 'regex', criterion: 'a', weight: 1, pattern: '(' }]
    })
    expect(issuesOf(badRegex)).toMatch(/unusable regex/)

    const badPath = validScenario({
      rubric: [{ id: 'jp', kind: 'json_contains', criterion: 'a', weight: 1, path: 'a..b' }]
    })
    expect(issuesOf(badPath)).toMatch(/invalid JSON path/)
  })

  it('rejects structurally invalid scenarios', () => {
    expect(() => validateEvalScenario({})).toThrow(/failed validation/)
    expect(() => validateEvalScenario(validScenario({ rubric: [] }))).toThrow()
    expect(() => validateEvalScenario(validScenario({ timeoutMs: 10 }))).toThrow()
    expect(() =>
      validateEvalScenario(
        validScenario({
          rubric: [{ id: 'lb', kind: 'length_bounds', criterion: 'a', weight: 1 }]
        })
      )
    ).toThrow()
    expect(() =>
      validateEvalScenario(
        validScenario({
          rubric: [{ id: 'lb', kind: 'length_bounds', criterion: 'a', weight: 1, min: 5, max: 2 }]
        })
      )
    ).toThrow()
  })

  it('checks scenario id shape', () => {
    expect(() => assertScenarioId('engineer-fix-test')).not.toThrow()
    expect(() => assertScenarioId('Bad Id')).toThrow(/lowercase slug/)
  })
})

describe('run ids', () => {
  it('mints sortable well-formed ids from the injected clock', () => {
    const early = mintEvalRunId(1_700_000_000_000)
    const late = mintEvalRunId(1_700_000_100_000)
    expect(isEvalRunId(early)).toBe(true)
    expect(early).toMatch(/^eval_[0-9a-z]{24}$/)
    expect(early.slice(5, 15) < late.slice(5, 15)).toBe(true)
    expect(early).not.toBe(mintEvalRunId(1_700_000_000_000))
    expect(() => assertEvalRunId('nope')).toThrow(/eval_ id/)
  })
})

describe('run records', () => {
  it('accepts a valid record and rejects drift', () => {
    expect(validateEvalRunRecord(validRun()).id).toBe(validRun().id)
    expect(() => validateEvalRunRecord(validRun({ score: 101 }))).toThrow(/failed validation/)
    expect(() => validateEvalRunRecord(validRun({ coworkerId: 'not-an-id' }))).toThrow()
    expect(() => validateEvalRunRecord(validRun({ receiptId: 'bad' }))).toThrow()
  })

  it('validates the mirror document shape', () => {
    expect(validateEvalsFileState({ runs: {} })).toEqual({ runs: {} })
    expect(() => validateEvalsFileState({ runs: { x: 1 } })).toThrow(/failed validation/)
    expect(() => validateEvalsFileState(null)).toThrow()
  })
})
