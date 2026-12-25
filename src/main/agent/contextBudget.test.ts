import { describe, expect, it } from 'vitest'
import type { ModelMessage } from '../backend/core/types'
import {
  applyArchivePlan,
  computeContextLimits,
  planToolResultArchiving,
  type ArchivePlan,
  type ArchivePlanOptions,
  type ContextLimits
} from './contextBudget'

describe('computeContextLimits', () => {
  it('matches the worked example: C=131072, O=16384', () => {
    const limits = computeContextLimits({ contextWindow: 131_072, outputCap: 16_384 })
    expect(limits).toEqual({
      inputLimit: 112_640,
      compactionThreshold: 98_304,
      outputEffective: 16_384
    })
  })

  it('uses the same defaults as explicit reserve and safety margin', () => {
    const implicit = computeContextLimits({ contextWindow: 131_072, outputCap: 16_384 })
    const explicit = computeContextLimits({
      contextWindow: 131_072,
      outputCap: 16_384,
      reserve: 16_384,
      safetyMargin: 2_048
    })
    expect(implicit).toEqual(explicit)
  })

  it('keeps a huge output cap from starving the input', () => {
    const huge = computeContextLimits({ contextWindow: 131_072, outputCap: 1_000_000_000 })
    const normal = computeContextLimits({ contextWindow: 131_072, outputCap: 16_384 })
    expect(huge).toEqual(normal)
    expect(huge.outputEffective).toBe(16_384)
  })

  it('clamps an output cap above the window to the window', () => {
    expect(computeContextLimits({ contextWindow: 1_000, outputCap: 5_000 })).toEqual(
      computeContextLimits({ contextWindow: 1_000, outputCap: 1_000 })
    )
    const limits = computeContextLimits({ contextWindow: 1_000, outputCap: 5_000 })
    expect(limits.outputEffective).toBeLessThanOrEqual(1_000)
  })

  it('collapses a tiny window to the documented floor of 1', () => {
    const limits = computeContextLimits({ contextWindow: 100, outputCap: 16_384 })
    expect(limits.inputLimit).toBe(1)
    expect(limits.compactionThreshold).toBe(1)
  })

  it('handles a zero reserve: the trigger cannot exceed the input limit', () => {
    const limits = computeContextLimits({
      contextWindow: 131_072,
      outputCap: 16_384,
      reserve: 0,
      safetyMargin: 2_048
    })
    expect(limits.inputLimit).toBe(112_640)
    expect(limits.compactionThreshold).toBe(112_640)
  })

  it('handles a zero safety margin', () => {
    const limits = computeContextLimits({
      contextWindow: 131_072,
      outputCap: 16_384,
      reserve: 16_384,
      safetyMargin: 0
    })
    expect(limits.inputLimit).toBe(114_688)
    expect(limits.compactionThreshold).toBe(98_304)
  })

  it('rejects non-finite or non-positive windows with a named RangeError', () => {
    for (const contextWindow of [Number.NaN, Number.POSITIVE_INFINITY, 0, -1]) {
      expect(() => computeContextLimits({ contextWindow, outputCap: 16_384 })).toThrowError(
        /contextWindow/
      )
      expect(() => computeContextLimits({ contextWindow, outputCap: 16_384 })).toThrow(RangeError)
    }
  })

  it('rejects a non-finite or negative output cap', () => {
    for (const outputCap of [Number.NaN, Number.POSITIVE_INFINITY, -1]) {
      expect(() => computeContextLimits({ contextWindow: 131_072, outputCap })).toThrowError(
        /outputCap/
      )
    }
  })

  it('rejects a negative or non-finite reserve or safety margin', () => {
    for (const reserve of [-1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() =>
        computeContextLimits({ contextWindow: 131_072, outputCap: 16_384, reserve })
      ).toThrowError(/reserve/)
    }
    for (const safetyMargin of [-1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() =>
        computeContextLimits({ contextWindow: 131_072, outputCap: 16_384, safetyMargin })
      ).toThrowError(/safetyMargin/)
    }
  })

  it('never lowers a limit for a bigger window while the output cap fits the reserve', () => {
    let previous: ContextLimits | undefined
    for (let contextWindow = 512; contextWindow <= 300_000; contextWindow += 512) {
      const limits = computeContextLimits({ contextWindow, outputCap: 16_384 })
      if (previous) {
        expect(limits.inputLimit).toBeGreaterThanOrEqual(previous.inputLimit)
        expect(limits.compactionThreshold).toBeGreaterThanOrEqual(previous.compactionThreshold)
      }
      previous = limits
    }
  })

  it('stays monotone for a small output cap too', () => {
    let previous: ContextLimits | undefined
    for (let contextWindow = 512; contextWindow <= 200_000; contextWindow += 512) {
      const limits = computeContextLimits({ contextWindow, outputCap: 4_096 })
      if (previous) {
        expect(limits.inputLimit).toBeGreaterThanOrEqual(previous.inputLimit)
        expect(limits.compactionThreshold).toBeGreaterThanOrEqual(previous.compactionThreshold)
      }
      previous = limits
    }
  })

  it('documents the effective-output switch when the cap exceeds the reserve', () => {
    // C - O - S crosses R between these two windows, so the reserved output
    // jumps from min(O, R) to O and the input limit steps down once. This is
    // the reference formula's behavior; the monotonicity guarantee above only
    // covers O <= R.
    const reserve = 16_384
    const safetyMargin = 2_048
    const outputCap = 20_000
    const before = computeContextLimits({
      contextWindow: outputCap + safetyMargin + reserve - 1,
      outputCap
    })
    const after = computeContextLimits({
      contextWindow: outputCap + safetyMargin + reserve,
      outputCap
    })
    expect(before.outputEffective).toBe(reserve)
    expect(after.outputEffective).toBe(outputCap)
    expect(after.inputLimit).toBeLessThan(before.inputLimit)
  })

  it('always returns integers with 1 <= threshold <= inputLimit', () => {
    for (const [contextWindow, outputCap] of [
      [1, 1],
      [100, 50],
      [8_192, 4_096],
      [131_072, 16_384],
      [200_000, 128_000],
      [1_000_000, 32_000]
    ]) {
      const limits = computeContextLimits({ contextWindow, outputCap })
      expect(Number.isInteger(limits.inputLimit)).toBe(true)
      expect(Number.isInteger(limits.compactionThreshold)).toBe(true)
      expect(Number.isInteger(limits.outputEffective)).toBe(true)
      expect(limits.inputLimit).toBeGreaterThanOrEqual(1)
      expect(limits.compactionThreshold).toBeGreaterThanOrEqual(1)
      expect(limits.compactionThreshold).toBeLessThanOrEqual(limits.inputLimit)
    }
  })
})

/** One assistant tool call followed by its result, per entry. */
function history(toolResultChars: number[]): ModelMessage[] {
  const items: ModelMessage[] = [{ role: 'system', content: 'You are the agent.' }]
  toolResultChars.forEach((chars, index) => {
    items.push({
      role: 'assistant',
      content: `reading ${index}`,
      toolCalls: [{ id: `call_${index}`, name: 'read_file', args: { path: `src/${index}.ts` } }]
    })
    items.push({ role: 'tool', content: 'x'.repeat(chars), toolCallId: `call_${index}` })
  })
  return items
}

const LIMITS = { compactionThreshold: 1_000 }

function planFor(items: ModelMessage[], overrides: ArchivePlanOptions = {}) {
  return planToolResultArchiving(items, LIMITS, {
    protectRecentTurns: 2,
    minCandidateTokens: 100,
    targetTokens: 1_000,
    ...overrides
  })
}

describe('planToolResultArchiving', () => {
  it('plans nothing while the history fits under the watermark', () => {
    const items = history([4_000, 4_000])
    const plan = planToolResultArchiving(items, { compactionThreshold: 1_000_000 })
    expect(plan.entries).toEqual([])
    expect(plan.tokensSaved).toBe(0)
    expect(plan.projectedTokens).toBe(plan.totalTokens)
  })

  it('plans nothing for an empty history', () => {
    const plan = planFor([])
    expect(plan.entries).toEqual([])
    expect(plan.totalTokens).toBe(0)
  })

  it('keeps the recent turns verbatim', () => {
    const items = history([4_000, 4_000, 4_000, 4_000])
    const plan = planFor(items)
    const newestResult = items.length - 1
    expect(plan.entries.length).toBeGreaterThan(0)
    for (const entry of plan.entries) expect(entry.index).toBeLessThan(newestResult)
    // The protected tail may still be reached when protection is disabled.
    for (const entry of planFor(items, { protectRecentTurns: 0 }).entries) {
      expect(entry.index).toBeLessThanOrEqual(newestResult)
    }
  })

  it('only archives candidates with positive expected gain', () => {
    const items = history([4_000, 4_000, 4_000])
    const plan = planFor(items)
    expect(plan.entries.length).toBeGreaterThan(0)
    for (const entry of plan.entries) {
      expect(entry.tokensSaved).toBeGreaterThan(0)
      expect(entry.bytesSaved).toBeGreaterThan(0)
      expect(entry.replacement.length).toBeLessThan(entry.tokens * 4 + 4)
    }
    // Small results below the candidate size are left alone.
    const small = planFor(items, { minCandidateTokens: 10_000 })
    expect(small.entries).toEqual([])
  })

  it('orders entries by expected savings, largest first', () => {
    const items = history([1_200, 20_000, 4_000, 400])
    const plan = planFor(items, { protectRecentTurns: 1, targetTokens: 0, maxCandidates: 10 })
    const savings = plan.entries.map((entry) => entry.tokensSaved)
    expect(savings).toEqual([...savings].sort((left, right) => right - left))
    expect(plan.entries[0]?.bytes).toBe(20_000)
  })

  it('reports savings that reconcile with the projection', () => {
    const items = history([4_000, 4_000, 4_000, 4_000])
    const plan = planFor(items)
    const summed = plan.entries.reduce((sum, entry) => sum + entry.tokensSaved, 0)
    expect(plan.tokensSaved).toBe(summed)
    expect(plan.projectedTokens).toBe(plan.totalTokens - summed)
  })

  it('stops once the target is reached', () => {
    const items = history([4_000, 4_000, 4_000, 4_000])
    const one = planFor(items, { targetTokens: planFor(items).totalTokens - 1 })
    expect(one.entries.length).toBe(1)
  })

  it('honors the candidate cap', () => {
    const items = history([4_000, 4_000, 4_000, 4_000])
    expect(planFor(items, { maxCandidates: 2 }).entries.length).toBe(2)
    expect(planFor(items, { maxCandidates: 0 }).entries).toEqual([])
  })

  it('protects everything when the whole history is recent', () => {
    const items = history([4_000, 4_000])
    expect(planFor(items, { protectRecentTurns: 1_000 }).entries).toEqual([])
  })

  it('never plans an already archived result twice', () => {
    const items = history([4_000, 4_000])
    const first = planFor(items)
    const { items: archived } = applyArchivePlan(items, first)
    expect(planFor(archived).entries).toEqual([])
  })

  it('rejects invalid planning inputs', () => {
    const items = history([4_000])
    expect(() => planFor(items, { watermarkTokens: Number.NaN })).toThrow(RangeError)
    expect(() => planFor(items, { watermarkTokens: 0 })).toThrow(RangeError)
    expect(() => planFor(items, { targetTokens: -1 })).toThrow(RangeError)
    expect(() => planFor(items, { protectRecentTurns: 1.5 })).toThrow(RangeError)
    expect(() => planFor(items, { minCandidateTokens: -1 })).toThrow(RangeError)
    expect(() => planFor(items, { maxCandidates: -1 })).toThrow(RangeError)
  })
})

describe('applyArchivePlan', () => {
  it('is immutable: new array, new archived rows, untouched rows keep identity', () => {
    const items = history([4_000, 4_000, 4_000, 4_000])
    const plan = planFor(items)
    const snapshot = items.map((item) => item.content)
    items.forEach((item) => Object.freeze(item))
    Object.freeze(items)

    const applied = applyArchivePlan(items, plan)

    expect(applied.items).not.toBe(items)
    expect(applied.items.length).toBe(items.length)
    expect(items.map((item) => item.content)).toEqual(snapshot)
    expect(applied.handles.length).toBe(plan.entries.length)
    for (const entry of plan.entries) {
      const before = items[entry.index]
      const after = applied.items[entry.index]
      expect(after).not.toBe(before)
      expect(after.role).toBe(before.role)
      expect(after.toolCallId).toBe(before.toolCallId)
      expect(after.content).toBe(entry.replacement)
    }
    // Rows outside the plan are the very same objects.
    const planned = new Set(plan.entries.map((entry) => entry.index))
    applied.items.forEach((item, index) => {
      if (!planned.has(index)) expect(item).toBe(items[index])
    })
  })

  it('hands back a deterministic handle per archived row', () => {
    const items = history([4_000, 4_000])
    const plan = planFor(items, { protectRecentTurns: 0 })
    const applied = applyArchivePlan(items, plan)
    expect(applied.handles[0]?.handle).toMatch(/^archive:\/\/tool-result\/call_0\/4000b$/)
    expect(applied.handles[0]?.toolCallId).toBe('call_0')
    expect(applied.items[2]?.content).toContain(applied.handles[0]?.handle ?? '')
    // Planning the same history again yields the same handles.
    expect(planFor(items, { protectRecentTurns: 0 }).entries.map((entry) => entry.handle)).toEqual(
      applied.handles.map((handle) => handle.handle)
    )
  })

  it('applies an empty plan as a copy', () => {
    const items = history([1_000])
    const empty: ArchivePlan = {
      totalTokens: 0,
      projectedTokens: 0,
      watermarkTokens: 1_000,
      targetTokens: 1_000,
      entries: [],
      tokensSaved: 0,
      bytesSaved: 0
    }
    const applied = applyArchivePlan(items, empty)
    expect(applied.items).toEqual(items)
    expect(applied.items).not.toBe(items)
    expect(applied.handles).toEqual([])
  })

  it('rejects a plan entry that is not in the history', () => {
    const items = history([4_000])
    const plan = planFor(items, { protectRecentTurns: 0 })
    const broken: ArchivePlan = {
      ...plan,
      entries: [{ ...plan.entries[0]!, index: 99 }]
    }
    expect(() => applyArchivePlan(items, broken)).toThrow(RangeError)
  })
})
