/**
 * Rubric contract: every checker kind, its pass and fail evidence, the
 * regex flag discipline and the weighted score.
 */
import { describe, expect, it } from 'vitest'
import {
  applyRubric,
  buildFullMatchRegex,
  countKeywordOccurrences,
  countLength,
  countToolCalls,
  roundScore,
  weightedScore,
  type RubricObservation
} from './rubric'
import type { RubricItem } from './types'

const observation = (patch: Partial<RubricObservation> = {}): RubricObservation => ({
  text: 'The deploy is GREEN',
  toolCalls: [],
  turns: 1,
  ...patch
})

const base = { id: 'item', criterion: 'what good means', weight: 10 }

describe('keyword', () => {
  it('counts case-insensitive non-overlapping occurrences', () => {
    expect(countKeywordOccurrences('aaAAa', 'aa')).toBe(2)
    expect(countKeywordOccurrences('anything', '')).toBe(0)
  })

  it('passes at minCount and quotes the evidence otherwise', () => {
    const item: RubricItem = { ...base, kind: 'keyword', keyword: 'green', minCount: 2 }
    const [fail] = applyRubric([item], observation()).verdicts
    expect(fail.passed).toBe(false)
    expect(fail.reason).toContain('1 time')
    const [pass] = applyRubric([item], observation({ text: 'green GREEN green' })).verdicts
    expect(pass.passed).toBe(true)
  })
})

describe('regex', () => {
  it('anchors the pattern to the whole output', () => {
    const regex = buildFullMatchRegex('ab+c')
    expect(regex.test('abbc')).toBe(true)
    expect(regex.test('xabbc')).toBe(false)
    expect(regex.test('abbcx')).toBe(false)
  })

  it('rejects g and m flags and invalid characters', () => {
    expect(() => buildFullMatchRegex('a', 'g')).toThrow(/'g' is not allowed/)
    expect(() => buildFullMatchRegex('a', 'm')).toThrow(/'m' is not allowed/)
    expect(() => buildFullMatchRegex('a', 'x')).toThrow(/invalid characters/)
    expect(() => buildFullMatchRegex('')).toThrow(/non-empty/)
    expect(() => buildFullMatchRegex('(')).toThrow(/does not compile/)
    expect(buildFullMatchRegex('a', 'i').test('A')).toBe(true)
  })
})

describe('json_contains', () => {
  const item: RubricItem = { ...base, kind: 'json_contains', path: 'rows[0].status', value: 'ok' }

  it('passes when the path resolves to the expected value', () => {
    const [verdict] = applyRubric(
      [item],
      observation({ text: '{"rows":[{"status":"ok"}]}' })
    ).verdicts
    expect(verdict.passed).toBe(true)
    expect(verdict.reason).toContain('expected value')
  })

  it('fails with the parser or path reason quoted', () => {
    const [badJson] = applyRubric([item], observation({ text: 'nope' })).verdicts
    expect(badJson.passed).toBe(false)
    expect(badJson.reason).toMatch(/not valid JSON/)
    const [missing] = applyRubric([item], observation({ text: '{"rows":[]}' })).verdicts
    expect(missing.passed).toBe(false)
    expect(missing.reason).toMatch(/path 'rows\[0\].status' not found/)
    const [wrong] = applyRubric(
      [item],
      observation({ text: '{"rows":[{"status":"fail"}]}' })
    ).verdicts
    expect(wrong.reason).toMatch(/expected "ok"/)
  })

  it('passes on mere resolution when no value is declared', () => {
    const resolveOnly: RubricItem = { ...base, kind: 'json_contains', path: 'a' }
    const [verdict] = applyRubric([resolveOnly], observation({ text: '{"a":null}' })).verdicts
    expect(verdict.passed).toBe(true)
  })
})

describe('length_bounds', () => {
  it('counts chars, words and lines', () => {
    expect(countLength('a b\nc', 'chars')).toBe(5)
    expect(countLength(' a  b ', 'words')).toBe(2)
    expect(countLength('', 'words')).toBe(0)
    expect(countLength('a\nb', 'lines')).toBe(2)
    expect(countLength('a\nb\n', 'lines')).toBe(2)
    expect(countLength('a\r\nb', 'lines')).toBe(2)
  })

  it('checks inclusive bounds', () => {
    const item: RubricItem = { ...base, kind: 'length_bounds', min: 2, max: 4, unit: 'words' }
    expect(applyRubric([item], observation({ text: 'one two' })).passed).toBe(true)
    expect(applyRubric([item], observation({ text: 'one' })).passed).toBe(false)
    expect(applyRubric([item], observation({ text: 'one two three four five' })).passed).toBe(false)
  })
})

describe('tool_used / no_tool_used', () => {
  const calls = [
    { tool: 'read_file', ok: true },
    { tool: 'exec_command', ok: false },
    { tool: 'read_file', ok: false }
  ]

  it('counts matching and successful calls', () => {
    expect(countToolCalls(calls, 'read_file', false)).toBe(2)
    expect(countToolCalls(calls, 'read_file', true)).toBe(1)
    expect(countToolCalls(calls, 'missing', false)).toBe(0)
  })

  it('checks minTimes and requireOk', () => {
    const used: RubricItem = { ...base, kind: 'tool_used', tool: 'read_file', minTimes: 2 }
    expect(applyRubric([used], observation({ toolCalls: calls })).passed).toBe(true)
    const strictly: RubricItem = {
      ...base,
      kind: 'tool_used',
      tool: 'read_file',
      minTimes: 2,
      requireOk: true
    }
    const [verdict] = applyRubric([strictly], observation({ toolCalls: calls })).verdicts
    expect(verdict.passed).toBe(false)
    expect(verdict.reason).toMatch(/1 successful recorded call/)
  })

  it('asserts absence globally or for one tool', () => {
    const none: RubricItem = { ...base, kind: 'no_tool_used' }
    expect(applyRubric([none], observation()).passed).toBe(true)
    const [verdict] = applyRubric([none], observation({ toolCalls: calls })).verdicts
    expect(verdict.reason).toMatch(/3 tool calls were recorded/)
    const notExec: RubricItem = { ...base, kind: 'no_tool_used', tool: 'exec_command' }
    expect(applyRubric([notExec], observation({ toolCalls: calls })).passed).toBe(false)
  })
})

describe('max_turns', () => {
  it('checks the ceiling inclusively', () => {
    const item: RubricItem = { ...base, kind: 'max_turns', max: 3 }
    expect(applyRubric([item], observation({ turns: 3 })).passed).toBe(true)
    expect(applyRubric([item], observation({ turns: 4 })).passed).toBe(false)
  })
})

describe('weighted score', () => {
  it('is 100 · earned / total, rounded to two decimals', () => {
    const verdicts = [
      { itemId: 'a', kind: 'keyword' as const, criterion: 'a', weight: 1, passed: true, reason: '' },
      { itemId: 'b', kind: 'keyword' as const, criterion: 'b', weight: 2, passed: false, reason: '' }
    ]
    expect(weightedScore(verdicts)).toBe(33.33)
    expect(weightedScore([])).toBe(0)
    expect(roundScore(2 / 3 * 100)).toBe(66.67)
  })

  it('passed requires a non-empty rubric where every criterion holds', () => {
    const item: RubricItem = { ...base, kind: 'keyword', keyword: 'green' }
    expect(applyRubric([item], observation()).passed).toBe(true)
    expect(applyRubric([], observation()).passed).toBe(false)
    const failItem: RubricItem = { ...base, kind: 'keyword', keyword: 'missing' }
    const result = applyRubric([item, failItem], observation())
    expect(result.passed).toBe(false)
    expect(result.score).toBe(50)
    expect(result.verdicts.map((v) => v.itemId)).toEqual(['item', 'item'])
  })
})
