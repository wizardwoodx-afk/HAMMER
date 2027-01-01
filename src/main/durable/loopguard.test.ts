/**
 * SelfImpulse — behavioral tests for `@main/durable/loopguard`.
 *
 * The loop guard stops an agent that keeps doing the same thing, so the
 * tests pin both signals and the stateful wrapper:
 *
 * - the pure primitives: n-gram extraction, Jaccard similarity bounds
 *   (identical/disjoint/ratio), consecutive tail repetition counting for
 *   bigrams and trigrams;
 * - `analyzeLoopWindow` thresholds: a repetition trip at exactly the
 *   threshold, similarity strikes accumulating across windows and
 *   resetting on a fresh window, no analysis below the half-window size;
 * - `LoopGuardCore`: trips once and resets its window (one pattern cannot
 *   re-fire on every subsequent observation); restore validates the
 *   window bound;
 * - `LoopGuard`: persists the observation window, strikes and alerts to
 *   disk — a fresh guard over the same store resumes the window and the
 *   alert history; the configured policy action (halted / deescalated /
 *   flagged) is stamped on the alert.
 */

import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { isSelfImpulseError, newId, SelfImpulseError } from '@shared/sovereign'
import type { RunId } from '@shared/sovereign'
import {
  analyzeLoopWindow,
  countTailRepetitions,
  DEFAULT_LOOP_GUARD_CONFIG,
  extractNgrams,
  jaccardSimilarity,
  LoopGuard,
  LoopGuardCore,
  loopGuardFileFor,
  validateLoopGuardConfig
} from './loopguard'
import type { ActionObservation, LoopGuardConfig } from './loopguard'

let dir: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'si-loop-'))
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

async function expectSiError(
  code: string,
  fn: () => unknown | Promise<unknown>,
  messagePattern?: RegExp
): Promise<SelfImpulseError> {
  let thrown: unknown = undefined
  try {
    await fn()
  } catch (e) {
    thrown = e
  }
  expect(thrown).toBeInstanceOf(SelfImpulseError)
  expect(isSelfImpulseError(thrown)).toBe(true)
  const error = thrown as SelfImpulseError
  expect(error.code).toBe(code)
  if (messagePattern !== undefined) expect(error.message).toMatch(messagePattern)
  return error
}

/** One observation of an action, with a digest of its normalized arguments. */
function obs(actionName: string, digestSuffix = 'd1'): ActionObservation {
  return { actionName, signatureDigest: `${actionName}-${digestSuffix}`, at: '2026-01-01T00:00:00.000Z' }
}

/** A small config so similarity windows engage at 8 observations. */
function compactConfig(overrides: Partial<LoopGuardConfig> = {}): LoopGuardConfig {
  return validateLoopGuardConfig({
    windowSize: 8,
    repetitionThreshold: 4,
    similarityThreshold: 0.92,
    similarityStrikes: 2,
    action: 'halted',
    ...overrides
  })
}

// ---------------------------------------------------------------------------
// extractNgrams
// ---------------------------------------------------------------------------

describe('extractNgrams', () => {
  it('extracts consecutive bigrams in order', () => {
    expect(extractNgrams(['a', 'b', 'c'], 2)).toEqual([
      ['a', 'b'],
      ['b', 'c']
    ])
  })

  it('extracts consecutive trigrams in order', () => {
    expect(extractNgrams(['a', 'b', 'c', 'd'], 3)).toEqual([
      ['a', 'b', 'c'],
      ['b', 'c', 'd']
    ])
  })

  it('returns [] when there are fewer than n tokens', () => {
    expect(extractNgrams(['a'], 2)).toEqual([])
    expect(extractNgrams(['a', 'b'], 3)).toEqual([])
    expect(extractNgrams([], 2)).toEqual([])
  })

  it('rejects any n other than 2 or 3', async () => {
    await expectSiError('INVALID_INPUT', () => extractNgrams(['a'], 1 as 2), /n must be 2 or 3/)
    await expectSiError('INVALID_INPUT', () => extractNgrams(['a'], 4 as 3), /n must be 2 or 3/)
  })

  it('slices windows, not permutations: order is preserved exactly', () => {
    expect(extractNgrams(['x', 'y'], 2)).toEqual([['x', 'y']])
    expect(extractNgrams(['y', 'x'], 2)).toEqual([['y', 'x']])
  })
})

// ---------------------------------------------------------------------------
// jaccardSimilarity
// ---------------------------------------------------------------------------

describe('jaccardSimilarity', () => {
  it('identical sets score 1, disjoint sets score 0', () => {
    expect(jaccardSimilarity(new Set(['a', 'b']), new Set(['a', 'b']))).toBe(1)
    expect(jaccardSimilarity(new Set(['a']), new Set(['b']))).toBe(0)
  })

  it('two empty sets are identical (1); one empty set shares nothing (0)', () => {
    expect(jaccardSimilarity(new Set<string>(), new Set<string>())).toBe(1)
    expect(jaccardSimilarity(new Set<string>(), new Set(['a']))).toBe(0)
  })

  it('computes the exact ratio |A ∩ B| / |A ∪ B|', () => {
    // {a,b,c} vs {b,c,d}: intersection 2, union 4 → 0.5
    expect(jaccardSimilarity(new Set(['a', 'b', 'c']), new Set(['b', 'c', 'd']))).toBe(0.5)
    // {a,b} vs {a,b,c}: intersection 2, union 3 → 2/3
    expect(jaccardSimilarity(new Set(['a', 'b']), new Set(['a', 'b', 'c']))).toBeCloseTo(2 / 3, 12)
  })

  it('is symmetric', () => {
    const a = new Set(['click', 'type', 'scroll'])
    const b = new Set(['type', 'scroll', 'read'])
    expect(jaccardSimilarity(a, b)).toBe(jaccardSimilarity(b, a))
  })

  it('stays within [0, 1] for any inputs', () => {
    for (const [a, b] of [
      [new Set(['x']), new Set(['x', 'y', 'z', 'w'])],
      [new Set<string>(['1', '2', '3', '4', '5']), new Set(['3'])]
    ] as const) {
      const score = jaccardSimilarity(a, b)
      expect(score).toBeGreaterThanOrEqual(0)
      expect(score).toBeLessThanOrEqual(1)
    }
  })
})

// ---------------------------------------------------------------------------
// countTailRepetitions
// ---------------------------------------------------------------------------

describe('countTailRepetitions', () => {
  it('counts k consecutive copies of the trailing bigram', () => {
    expect(countTailRepetitions(['a', 'b', 'a', 'b', 'a', 'b', 'a', 'b'], 2)).toEqual({
      pattern: ['a', 'b'],
      repetitions: 4
    })
    expect(countTailRepetitions(['x', 'a', 'b', 'a', 'b'], 2)).toEqual({ pattern: ['a', 'b'], repetitions: 2 })
    expect(countTailRepetitions(['a', 'b', 'c'], 2)).toEqual({ pattern: ['b', 'c'], repetitions: 1 })
  })

  it('counts k consecutive copies of the trailing trigram', () => {
    expect(countTailRepetitions(['a', 'b', 'c', 'a', 'b', 'c', 'a', 'b', 'c'], 3)).toEqual({
      pattern: ['a', 'b', 'c'],
      repetitions: 3
    })
    expect(countTailRepetitions(['a', 'b', 'c'], 3)).toEqual({ pattern: ['a', 'b', 'c'], repetitions: 1 })
  })

  it('a single action repeated 8 times is the bigram [a,a] four times', () => {
    expect(countTailRepetitions(Array(8).fill('a'), 2)).toEqual({ pattern: ['a', 'a'], repetitions: 4 })
  })

  it('counts only the tail run: a break earlier in the stream does not extend it', () => {
    // The trailing [a,b] run is 2 long; the earlier [a,b] pair is separated by z.
    expect(countTailRepetitions(['a', 'b', 'a', 'b', 'z', 'a', 'b', 'a', 'b'], 2)).toEqual({
      pattern: ['a', 'b'],
      repetitions: 2
    })
    // With the break at the head, the whole tail is one run.
    expect(countTailRepetitions(['z', 'a', 'b', 'a', 'b', 'a', 'b', 'a', 'b'], 2)).toEqual({
      pattern: ['a', 'b'],
      repetitions: 4
    })
  })

  it('returns null when there are fewer than n tokens', () => {
    expect(countTailRepetitions(['a'], 2)).toBeNull()
    expect(countTailRepetitions(['a', 'b'], 3)).toBeNull()
  })
})

// ---------------------------------------------------------------------------
// analyzeLoopWindow
// ---------------------------------------------------------------------------

describe('analyzeLoopWindow', () => {
  const config = compactConfig()

  it('trips on repetition once the tail repeats at the threshold', () => {
    const window = [obs('a'), obs('b'), obs('a'), obs('b'), obs('a'), obs('b'), obs('a'), obs('b')]
    const analysis = analyzeLoopWindow(window, 0, config)
    expect(analysis.signal).not.toBeNull()
    expect(analysis.signal?.reason).toBe('repetition')
    expect(analysis.signal?.repetitions).toBe(4)
    expect(analysis.signal?.pattern).toEqual(['a', 'b'])
    expect(analysis.signal?.detail).toMatch(/repeated 4 times consecutively/)
  })

  it('does NOT trip below the repetition threshold', () => {
    const window = [obs('a'), obs('b'), obs('a'), 'x' as unknown as ActionObservation].slice(0, 3)
    const below = [obs('a'), obs('b'), obs('a'), obs('b'), obs('a'), obs('b')] // 3 < 4
    expect(analyzeLoopWindow(below, 0, config).signal).toBeNull()
    expect(analyzeLoopWindow(window, 0, config).signal).toBeNull()
  })

  it('earns one similarity strike per high-similarity window', () => {
    // Two consecutive identical halves → similarity 1, but only strike 1 of 2.
    const first = [obs('a'), obs('b'), obs('c'), obs('d'), obs('a'), obs('b'), obs('c'), obs('d')]
    const analysis = analyzeLoopWindow(first, 0, config)
    expect(analysis.signal).toBeNull()
    expect(analysis.similarity).toBe(1)
    expect(analysis.strikes).toBe(1)
  })

  it('trips on similarity after the configured consecutive strikes', () => {
    const first = [obs('a'), obs('b'), obs('c'), obs('d'), obs('a'), obs('b'), obs('c'), obs('d')]
    const strikeOne = analyzeLoopWindow(first, 0, config)
    expect(strikeOne.strikes).toBe(1)
    // The next observation keeps the halves identical → strike 2 → trip.
    const second = analyzeLoopWindow([...first, obs('a')], strikeOne.strikes, config)
    expect(second.signal?.reason).toBe('similarity')
    expect(second.strikes).toBe(2)
    expect(second.signal?.similarity).toBe(1)
    expect(second.signal?.detail).toMatch(/100\.0% similar for 2 observation/)
  })

  it('resets the strikes when a window pair falls below the threshold', () => {
    const first = [obs('a'), obs('b'), obs('c'), obs('d'), obs('a'), obs('b'), obs('c'), obs('d')]
    const strikeOne = analyzeLoopWindow(first, 0, config)
    expect(strikeOne.strikes).toBe(1)
    // A fresh action breaks the pattern: similarity drops, strikes reset.
    const broken = analyzeLoopWindow([...first, obs('z')], strikeOne.strikes, config)
    expect(broken.signal).toBeNull()
    expect(broken.strikes).toBe(0)
    expect((broken.similarity ?? 0)).toBeLessThan(config.similarityThreshold)
  })

  it('reports similarity null while the window is too short to halve', () => {
    const short = [obs('a'), obs('b'), obs('c')]
    const analysis = analyzeLoopWindow(short, 0, config)
    expect(analysis.signal).toBeNull()
    expect(analysis.similarity).toBeNull()
    expect(analysis.strikes).toBe(0)
  })

  it('carries incoming strikes through unchanged when no similarity is computed', () => {
    const short = [obs('a'), obs('b')]
    expect(analyzeLoopWindow(short, 3, config)).toEqual({ signal: null, similarity: null, strikes: 3 })
  })

  it('repetition wins over similarity when both signals fire', () => {
    // 8 identical observations: bigram tail repeats 4× (trip) AND halves match.
    const spam = Array.from({ length: 8 }, () => obs('a'))
    const analysis = analyzeLoopWindow(spam, 0, config)
    expect(analysis.signal?.reason).toBe('repetition')
  })
})

// ---------------------------------------------------------------------------
// validateLoopGuardConfig
// ---------------------------------------------------------------------------

describe('validateLoopGuardConfig', () => {
  it('fills unspecified members from the production defaults', () => {
    expect(validateLoopGuardConfig({})).toEqual(DEFAULT_LOOP_GUARD_CONFIG)
    expect(validateLoopGuardConfig({ windowSize: 16 })).toEqual({ ...DEFAULT_LOOP_GUARD_CONFIG, windowSize: 16 })
  })

  it('bounds windowSize to 8..256', async () => {
    await expectSiError('INVALID_INPUT', () => validateLoopGuardConfig({ windowSize: 7 }), /8\.\.256/)
    await expectSiError('INVALID_INPUT', () => validateLoopGuardConfig({ windowSize: 257 }), /8\.\.256/)
    await expectSiError('INVALID_INPUT', () => validateLoopGuardConfig({ windowSize: 12.5 }), /8\.\.256/)
  })

  it('requires repetitionThreshold ≥ 2 and similarityStrikes ≥ 1', async () => {
    await expectSiError('INVALID_INPUT', () => validateLoopGuardConfig({ repetitionThreshold: 1 }), /≥ 2/)
    await expectSiError('INVALID_INPUT', () => validateLoopGuardConfig({ similarityStrikes: 0 }), /≥ 1/)
  })

  it('bounds similarityThreshold to 0..1 and validates the action', async () => {
    await expectSiError('INVALID_INPUT', () => validateLoopGuardConfig({ similarityThreshold: 1.5 }), /0\.\.1/)
    await expectSiError('INVALID_INPUT', () => validateLoopGuardConfig({ similarityThreshold: -0.1 }), /0\.\.1/)
    await expectSiError('INVALID_INPUT', () => validateLoopGuardConfig({ action: 'explode' as 'halted' }), /halted, deescalated or flagged/)
  })

  it('accepts the boundary values', () => {
    expect(validateLoopGuardConfig({ similarityThreshold: 0 }).similarityThreshold).toBe(0)
    expect(validateLoopGuardConfig({ similarityThreshold: 1 }).similarityThreshold).toBe(1)
    expect(validateLoopGuardConfig({ windowSize: 8 }).windowSize).toBe(8)
    expect(validateLoopGuardConfig({ windowSize: 256 }).windowSize).toBe(256)
  })
})

// ---------------------------------------------------------------------------
// LoopGuardCore
// ---------------------------------------------------------------------------

describe('LoopGuardCore', () => {
  it('exposes its effective configuration', () => {
    const core = new LoopGuardCore({ windowSize: 16, action: 'flagged' })
    expect(core.configuration()).toEqual({ ...DEFAULT_LOOP_GUARD_CONFIG, windowSize: 16, action: 'flagged' })
  })

  it('rejects malformed observations', async () => {
    await expectSiError('INVALID_INPUT', () => new LoopGuardCore().observe({ actionName: '', signatureDigest: 'd', at: 'x' }))
    await expectSiError(
      'INVALID_INPUT',
      () => new LoopGuardCore().observe(null as unknown as ActionObservation)
    )
  })

  it('trips on exact tail repetition after the threshold count', () => {
    const core = new LoopGuardCore({ windowSize: 8, repetitionThreshold: 4 })
    let trip = null
    for (let i = 0; i < 8; i++) {
      trip = core.observe(obs('a'))
    }
    expect(trip?.signal?.reason).toBe('repetition')
    expect(core.trips()).toBe(1)
  })

  it('a trip resets the window: the same pattern must rebuild before re-firing', () => {
    const core = new LoopGuardCore({ windowSize: 8, repetitionThreshold: 4 })
    for (let i = 0; i < 8; i++) core.observe(obs('a')) // trip
    expect(core.currentWindow()).toEqual([])
    expect(core.currentStrikes()).toBe(0)
    // One more observation of the same action does not re-trip.
    const after = core.observe(obs('a'))
    expect(after.signal).toBeNull()
    expect(core.trips()).toBe(1)
    expect(core.currentWindow()).toHaveLength(1)
  })

  it('keeps the window bounded at windowSize (sliding)', () => {
    const core = new LoopGuardCore({ windowSize: 8 })
    for (let i = 0; i < 40; i++) {
      core.observe(obs(`action-${i % 5 === 0 ? 'e' : 'f'}-${i}`))
    }
    expect(core.currentWindow().length).toBe(8)
  })

  it('restore validates the window bound', async () => {
    const core = new LoopGuardCore({ windowSize: 8 })
    core.restore([obs('a')], 1, 0)
    expect(core.currentWindow()).toEqual([obs('a')])
    expect(core.currentStrikes()).toBe(1)
    await expectSiError(
      'INVALID_INPUT',
      () => core.restore(Array(9).fill(obs('a')), 0, 0),
      /exceeds the configured window size/
    )
  })

  it('accumulates similarity strikes across observations and trips', () => {
    const core = new LoopGuardCore({ windowSize: 8, similarityThreshold: 0.5, similarityStrikes: 2 })
    // A 4-pattern whose halves repeat: strike 1 after 8 observations, no
    // repetition (bigram/trigram tails occur only once).
    for (const name of ['a', 'b', 'c', 'd', 'a', 'b', 'c', 'd']) {
      expect(core.observe(obs(name)).signal).toBeNull()
    }
    expect(core.currentStrikes()).toBe(1)
    // The 9th observation keeps the sliding halves identical → strike 2 → trip.
    const trip = core.observe(obs('a'))
    expect(trip.signal?.reason).toBe('similarity')
    expect(trip.strikes).toBe(2)
    expect(core.trips()).toBe(1)
  })
})

// ---------------------------------------------------------------------------
// LoopGuard — persisted wrapper
// ---------------------------------------------------------------------------

describe('LoopGuard', () => {
  it('requires an srun_ run id and rejects blank inputs', async () => {
    await expectSiError('INVALID_INPUT', () => new LoopGuard(dir, 'nope' as RunId))
    const guard = new LoopGuard(dir, newId<RunId>('srun'))
    await expectSiError('INVALID_INPUT', () => guard.observe('', 'digest'))
    await expectSiError('INVALID_INPUT', () => guard.observe('act', ''))
  })

  it('returns null while the pattern builds, then the alert with the policy action', async () => {
    const runId = newId<RunId>('srun')
    const guard = new LoopGuard(dir, runId, { windowSize: 8, repetitionThreshold: 4, action: 'halted' })
    let alert = null
    for (let i = 0; i < 7; i++) {
      alert = await guard.observe('click-login', 'same-args')
      expect(alert).toBeNull()
    }
    alert = await guard.observe('click-login', 'same-args')
    expect(alert).not.toBeNull()
    expect(alert?.runId).toBe(runId)
    expect(alert?.id).toMatch(/^lop_/)
    expect(alert?.action).toBe('halted')
    expect(alert?.pattern).toEqual(['click-login', 'click-login'])
    expect(alert?.repetitions).toBe(4)
    expect(alert?.at).toMatch(/^\d{4}-\d{2}-\d{2}T/)
    expect((await guard.alerts()).length).toBe(1)
  })

  it('the deescalate policy stamps deescalated on the alert', async () => {
    const runId = newId<RunId>('srun')
    const guard = new LoopGuard(dir, runId, {
      windowSize: 8,
      repetitionThreshold: 4,
      action: 'deescalated'
    })
    let alert = null
    for (let i = 0; i < 8; i++) alert = await guard.observe('retry-call', 'x')
    expect(alert?.action).toBe('deescalated')
  })

  it('the flag policy keeps the run going but records the alert', async () => {
    const runId = newId<RunId>('srun')
    const guard = new LoopGuard(dir, runId, { windowSize: 8, repetitionThreshold: 4, action: 'flagged' })
    let alert = null
    for (let i = 0; i < 8; i++) alert = await guard.observe('run-search', 'q')
    expect(alert?.action).toBe('flagged')
    // The guard keeps observing after a flagged trip (window reset).
    expect(await guard.observe('run-search', 'q')).toBeNull()
  })

  it('persists and reloads the window: a fresh guard resumes the pattern', async () => {
    const runId = newId<RunId>('srun')
    const first = new LoopGuard(dir, runId, { windowSize: 8, repetitionThreshold: 4 })
    for (let i = 0; i < 6; i++) await first.observe('run-tool', 'identical') // 3 bigram reps: no trip
    const midWindow = first.window()
    expect(midWindow).toHaveLength(6)

    // Simulate a restart: a new guard over the same store.
    const reborn = new LoopGuard(dir, runId, { windowSize: 8, repetitionThreshold: 4 })
    expect((await reborn.observe('run-tool', 'identical'))).toBeNull()
    expect(reborn.window()).toHaveLength(7)
    const alert = await reborn.observe('run-tool', 'identical') // 4th bigram rep: trip
    expect(alert).not.toBeNull()
    expect(alert?.repetitions).toBe(4)
    expect(alert?.action).toBe('halted')

    // The alert history is durable: yet another instance sees it.
    const third = new LoopGuard(dir, runId, { windowSize: 8, repetitionThreshold: 4 })
    expect((await third.alerts()).length).toBe(1)
    expect((await third.alerts())[0]?.runId).toBe(runId)
  })

  it('a reloaded guard keeps accumulating strikes across the restart', async () => {
    const runId = newId<RunId>('srun')
    const config = { windowSize: 8, similarityThreshold: 0.5, similarityStrikes: 2 }
    const first = new LoopGuard(dir, runId, config)
    // Build a strike-1 state: halves repeat, no repetition trip.
    for (const name of ['a', 'b', 'c', 'd', 'a', 'b', 'c', 'd']) {
      expect(await first.observe(name, 'digest')).toBeNull()
    }

    // Restart: the new guard reloads window and strikes, then the next
    // observation earns the second strike and trips.
    const reborn = new LoopGuard(dir, runId, config)
    const alert = await reborn.observe('a', 'digest')
    expect(alert).not.toBeNull()
    expect(alert?.action).toBe('halted')
    expect(alert?.repetitions).toBe(1)
  })

  it('guards of different runs keep independent state files', async () => {
    const runA = newId<RunId>('srun')
    const runB = newId<RunId>('srun')
    const guardA = new LoopGuard(dir, runA, { windowSize: 8, repetitionThreshold: 4 })
    const guardB = new LoopGuard(dir, runB, { windowSize: 8, repetitionThreshold: 4 })
    for (let i = 0; i < 6; i++) await guardA.observe('act', 'x')
    for (let i = 0; i < 8; i++) await guardB.observe('act', 'x')
    expect((await guardA.alerts())).toEqual([])
    expect((await guardB.alerts())).toHaveLength(1)
  })

  it('loopGuardFileFor places state under the loopguard subdirectory', () => {
    expect(loopGuardFileFor('/store', 'srun_abc123def456' as RunId)).toBe(
      join('/store', 'loopguard', 'srun_abc123def456.json')
    )
  })
})
