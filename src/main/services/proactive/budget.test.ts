import { describe, expect, it } from 'vitest'
import {
  canSpendLlmCall,
  dayKeyOf,
  decideSurface,
  ensureDay,
  inQuietHours,
  LEVEL_SURFACE_BUDGET,
  LLM_CALLS_PER_DAY,
  spendLlmCall,
  spendSurface,
  surfaceBudget
} from './budget'
import { defaultState } from './persist'
import type { EngineState } from './types'

const NOON = Date.parse('2026-11-03T12:00:00') // local clock, so getHours() is 12 on a plain local parse

function stateAt(level: EngineState['level']): EngineState {
  const state = defaultState(NOON)
  state.level = level
  return state
}

describe('proactive interruption budget', () => {
  it('gives each level a real daily allowance and honours an explicit override', () => {
    expect(LEVEL_SURFACE_BUDGET.off).toBe(0)
    expect(surfaceBudget(stateAt('balanced'))).toBe(3)
    expect(surfaceBudget(stateAt('high'))).toBe(8)
    const state = stateAt('balanced')
    state.budgetPerDay = 1
    expect(surfaceBudget(state)).toBe(1)
  })

  it('rolls the day window at local midnight and resets the counters', () => {
    const state = stateAt('balanced')
    spendSurface(state, NOON)
    spendLlmCall(state, NOON)
    expect(state.spentDay).toBe(1)
    expect(state.llmCallsDay).toBe(1)
    const nextDay = NOON + 24 * 60 * 60_000 + 1
    ensureDay(state, nextDay)
    expect(state.dayKey).toBe(dayKeyOf(nextDay))
    expect(state.spentDay).toBe(0)
    expect(state.llmCallsDay).toBe(0)
  })

  it('surfaces until the allowance is spent, then only queues', () => {
    const state = stateAt('balanced')
    expect(decideSurface(state, NOON)).toBe('surface')
    spendSurface(state, NOON)
    spendSurface(state, NOON)
    spendSurface(state, NOON)
    expect(decideSurface(state, NOON)).toBe('queue_budget')
    expect(state.spentDay).toBe(3)
  })

  it('an off engine cannot surface at all', () => {
    const state = stateAt('off')
    expect(decideSurface(state, NOON)).toBe('queue_budget')
  })

  it('quiet hours win over spare budget', () => {
    const state = stateAt('high')
    const quiet = { start: 11, end: 13 }
    state.quietHours = quiet
    expect(decideSurface(state, NOON)).toBe('queue_quiet')
    expect(decideSurface(state, Date.parse('2026-11-03T14:00:00'))).toBe('surface')
  })
})

describe('proactive quiet hours', () => {
  it('handles a plain window and a midnight-wrap window', () => {
    expect(inQuietHours(Date.parse('2026-11-03T12:00:00'), { start: 9, end: 17 })).toBe(true)
    expect(inQuietHours(Date.parse('2026-11-03T20:00:00'), { start: 9, end: 17 })).toBe(false)
    // 22 -> 7 wraps: quiet at 23:00 and 06:00, loud at 12:00.
    expect(inQuietHours(Date.parse('2026-11-03T23:00:00'), { start: 22, end: 7 })).toBe(true)
    expect(inQuietHours(Date.parse('2026-11-03T06:00:00'), { start: 22, end: 7 })).toBe(true)
    expect(inQuietHours(Date.parse('2026-11-03T12:00:00'), { start: 22, end: 7 })).toBe(false)
  })

  it('null and degenerate windows mean "no quiet", never "silence all day"', () => {
    expect(inQuietHours(NOON, null)).toBe(false)
    expect(inQuietHours(NOON, { start: 12, end: 12 })).toBe(false)
  })
})

describe('mode surface budget precedence', () => {
  it('an explicit personal budget always wins over the mode default', () => {
    const state = stateAt('balanced')
    state.budgetPerDay = 1
    expect(surfaceBudget(state, 5)).toBe(1)
    state.budgetPerDay = 0
    expect(surfaceBudget(state, 5)).toBe(0)
    expect(decideSurface(state, NOON, 5)).toBe('queue_budget')
  })

  it('the mode budget applies only when the person has set nothing', () => {
    const state = stateAt('high') // level preset would be 8
    expect(surfaceBudget(state, 3)).toBe(3)
    expect(surfaceBudget(state)).toBe(8)
    state.spentDay = 3
    expect(decideSurface(state, NOON, 3)).toBe('queue_budget')
    expect(decideSurface(state, NOON)).toBe('surface')
  })

  it('a malformed mode budget is ignored, never guessed', () => {
    const state = stateAt('balanced')
    expect(surfaceBudget(state, Number.NaN)).toBe(3)
    expect(surfaceBudget(state, -2)).toBe(3)
    expect(surfaceBudget(state, 4.6)).toBe(5)
  })
})

describe('proactive LLM call budget', () => {
  it('stops allowing scoring calls at the daily wall', () => {
    const state = stateAt('high')
    for (let i = 0; i < LLM_CALLS_PER_DAY; i += 1) {
      expect(canSpendLlmCall(state, NOON)).toBe(true)
      spendLlmCall(state, NOON)
    }
    expect(canSpendLlmCall(state, NOON)).toBe(false)
    expect(state.llmCallsDay).toBe(LLM_CALLS_PER_DAY)
    ensureDay(state, NOON + 24 * 60 * 60_000 + 1)
    expect(canSpendLlmCall(state, NOON)).toBe(true)
  })
})
