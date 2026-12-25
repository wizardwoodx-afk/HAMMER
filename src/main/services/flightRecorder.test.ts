/**
 * Flight Recorder + Cost Guard contract: hash-chain sealing and
 * verification, tamper detection (edit / delete / reorder) in the live
 * recorder and in exported auditor bundles, bundle tip/count fields,
 * deterministic replay order (including the broken-chain decision),
 * maxEvents fail-loud behaviour, detail truncation marking, input
 * validation, and every Cost Guard rule — per-limit breaches, equality
 * at a limit, sticky breaches, the pure checkStep gate, non-mutating
 * wouldExceed previews, reset, and invalid limits/inputs. Fully
 * deterministic through an injected clock; nothing touches disk.
 */
import { describe, expect, it } from 'vitest'
import {
  CostGuard,
  DEFAULT_COST_LIMITS,
  FLIGHT_RECORDER_FORMAT,
  FlightRecorder,
  FlightRecorderError,
  type FlightBundle,
  type FlightRecord
} from './flightRecorder'

const BASE_MS = Date.parse('2026-01-01T00:00:00.000Z')

function makeRecorder(opts?: { maxEvents?: number; maxDetailChars?: number }): FlightRecorder {
  let tick = 0
  return new FlightRecorder({
    now: () => new Date(BASE_MS + tick++ * 1000),
    ...opts
  })
}

function seed(recorder: FlightRecorder): FlightRecord[] {
  return [
    recorder.record({
      kind: 'run',
      name: 'run-started',
      taskId: 'task-1',
      runId: 'run-1',
      status: 'started'
    }),
    recorder.record({
      kind: 'step',
      name: 'plan',
      taskId: 'task-1',
      runId: 'run-1',
      status: 'completed',
      detail: 'three steps planned'
    }),
    recorder.record({
      kind: 'model',
      name: 'draft',
      taskId: 'task-1',
      runId: 'run-1',
      status: 'completed',
      costUsd: 0.5,
      tokens: 1200
    }),
    recorder.record({ kind: 'note', name: 'other-task-note', taskId: 'task-2' })
  ]
}

/** Reach into the sealed store to simulate in-memory tampering. */
function internalRecords(recorder: FlightRecorder): FlightRecord[] {
  return (recorder as unknown as { records: FlightRecord[] }).records
}

describe('hash chain sealing', () => {
  it('seals events from seq 0 with genesis prevHash, links, and hashes that verify', () => {
    const recorder = makeRecorder()
    const events = seed(recorder)

    expect(events.map((event) => event.seq)).toEqual([0, 1, 2, 3])
    expect(events[0]?.prevHash).toBe('')
    expect(events[1]?.prevHash).toBe(events[0]?.hash)
    expect(events[2]?.prevHash).toBe(events[1]?.hash)
    expect(events[3]?.hash).toMatch(/^[0-9a-f]{64}$/)
    // Deterministic injected clock: one-second ticks from the base instant.
    expect(events[0]?.at).toBe('2026-01-01T00:00:00.000Z')
    expect(events[1]?.at).toBe('2026-01-01T00:00:01.000Z')
    expect(events[2]).toMatchObject({ costUsd: 0.5, tokens: 1200 })

    expect(recorder.verify()).toEqual({ ok: true })
    expect(recorder.events()).toHaveLength(4)
  })

  it('returns copies: mutating a returned record or listed event cannot forge the trail', () => {
    const recorder = makeRecorder()
    const record = recorder.record({ kind: 'note', name: 'original', detail: 'keep me' })
    record.detail = 'forged'
    const listed = recorder.events()
    const firstListed = listed[0]
    if (firstListed) firstListed.detail = 'also forged'

    expect(recorder.events()[0]?.detail).toBe('keep me')
    expect(recorder.verify()).toEqual({ ok: true })
  })

  it('filters the timeline by taskId and returns everything without one', () => {
    const recorder = makeRecorder()
    seed(recorder)

    expect(recorder.timeline().map((event) => event.seq)).toEqual([0, 1, 2, 3])
    expect(recorder.timeline('task-1').map((event) => event.seq)).toEqual([0, 1, 2])
    expect(recorder.timeline('task-2').map((event) => event.seq)).toEqual([3])
    expect(recorder.timeline('task-404')).toEqual([])
  })

  it('validates name, kind, status, and spend fields loudly', () => {
    const recorder = makeRecorder()
    expect(() => recorder.record({ kind: 'note', name: '' })).toThrow(FlightRecorderError)
    expect(() => recorder.record({ kind: 'note', name: '   ' })).toThrow(FlightRecorderError)
    expect(() =>
      recorder.record({ kind: 'note', name: 'x', costUsd: -1 })
    ).toThrow(FlightRecorderError)
    expect(() =>
      recorder.record({ kind: 'note', name: 'x', costUsd: Number.NaN })
    ).toThrow(FlightRecorderError)
    expect(() =>
      recorder.record({ kind: 'note', name: 'x', tokens: Number.POSITIVE_INFINITY })
    ).toThrow(FlightRecorderError)
    expect(() =>
      recorder.record({ kind: 'note', name: 'x', tokens: -0.5 })
    ).toThrow(FlightRecorderError)
    expect(() =>
      recorder.record({ kind: 'bogus' as never, name: 'x' })
    ).toThrow(FlightRecorderError)
    expect(() =>
      recorder.record({ kind: 'note', name: 'x', status: 'paused' as never })
    ).toThrow(FlightRecorderError)
    // Zero spend is valid, and no rejected event was sealed.
    expect(recorder.record({ kind: 'note', name: 'free', costUsd: 0, tokens: 0 })).toMatchObject({
      costUsd: 0,
      tokens: 0
    })
    expect(recorder.events()).toHaveLength(1)
    expect(recorder.verify()).toEqual({ ok: true })
  })

  it('throws beyond maxEvents and never silently drops the trail', () => {
    const recorder = makeRecorder({ maxEvents: 2 })
    recorder.record({ kind: 'run', name: 'a' })
    recorder.record({ kind: 'step', name: 'b' })
    expect(() => recorder.record({ kind: 'step', name: 'c' })).toThrow(FlightRecorderError)

    expect(recorder.events().map((event) => event.name)).toEqual(['a', 'b'])
    expect(recorder.verify()).toEqual({ ok: true })
  })

  it('rejects invalid recorder options at construction', () => {
    expect(() => new FlightRecorder({ maxEvents: -1 })).toThrow(FlightRecorderError)
    expect(() => new FlightRecorder({ maxEvents: 1.5 })).toThrow(FlightRecorderError)
    expect(() => new FlightRecorder({ maxDetailChars: Number.NaN })).toThrow(FlightRecorderError)
  })

  it('truncates over-long detail with a visible marker, and leaves short detail intact', () => {
    const recorder = makeRecorder({ maxDetailChars: 10 })
    const long = recorder.record({ kind: 'tool', name: 'chatty', detail: 'x'.repeat(30) })
    expect(long.detail).toBe(`${'x'.repeat(10)}...[truncated]`)
    expect(long.detail).toContain('[truncated]')

    const short = recorder.record({ kind: 'tool', name: 'quiet', detail: 'short' })
    expect(short.detail).toBe('short')
    expect(recorder.verify()).toEqual({ ok: true })
  })

  it('bounds detail at the default 2000 characters', () => {
    const recorder = makeRecorder()
    const record = recorder.record({ kind: 'note', name: 'huge', detail: 'y'.repeat(2001) })
    expect(record.detail?.startsWith('y'.repeat(2000))).toBe(true)
    expect(record.detail).toContain('[truncated]')
  })
})

describe('verify, replay, and tamper detection', () => {
  it('detects an edited detail at the right seq', () => {
    const recorder = makeRecorder()
    seed(recorder)
    const stored = internalRecords(recorder)
    const target = stored[1]
    if (target) target.detail = 'quietly rewritten'

    const verdict = recorder.verify()
    expect(verdict.ok).toBe(false)
    expect(verdict.brokenAtSeq).toBe(1)
    expect(verdict.reason).toContain('hash mismatch at seq 1')
  })

  it('detects a deleted middle event with brokenAtSeq', () => {
    const recorder = makeRecorder()
    seed(recorder)
    internalRecords(recorder).splice(1, 1)

    const verdict = recorder.verify()
    expect(verdict.ok).toBe(false)
    // Position 1 now holds the event sealed as seq 2 — first divergence.
    expect(verdict.brokenAtSeq).toBe(2)
  })

  it('detects reordered events', () => {
    const recorder = makeRecorder()
    seed(recorder)
    const stored = internalRecords(recorder)
    const first = stored[1]
    const second = stored[2]
    if (first && second) {
      stored[1] = second
      stored[2] = first
    }

    const verdict = recorder.verify()
    expect(verdict.ok).toBe(false)
    expect(verdict.brokenAtSeq).toBe(2)
  })

  it('replay returns events in seq order and reports a broken chain without truncating', () => {
    const recorder = makeRecorder()
    seed(recorder)

    const clean = recorder.replay()
    expect(clean.verified).toBe(true)
    expect(clean.brokenAtSeq).toBeUndefined()
    expect(clean.events.map((event) => event.seq)).toEqual([0, 1, 2, 3])

    const stored = internalRecords(recorder)
    const target = stored[2]
    if (target) target.detail = 'tampered after sealing'
    const broken = recorder.replay()
    expect(broken.verified).toBe(false)
    expect(broken.brokenAtSeq).toBe(2)
    // Auditor decision: all events come back, divergence marked, nothing hidden.
    expect(broken.events.map((event) => event.seq)).toEqual([0, 1, 2, 3])
    expect(broken.events[2]?.detail).toBe('tampered after sealing')
  })

  it('exports an empty bundle with empty tipHash that verifies offline', () => {
    const recorder = makeRecorder()
    expect(recorder.verify()).toEqual({ ok: true })

    const bundle = recorder.exportBundle()
    expect(bundle).toMatchObject({
      format: FLIGHT_RECORDER_FORMAT,
      version: 1,
      eventCount: 0,
      tipHash: '',
      verified: true,
      events: []
    })
    expect(FlightRecorder.verifyBundle(bundle)).toEqual({ ok: true })
    expect(recorder.replay()).toEqual({ events: [], verified: true })
  })

  it('marks an exported bundle unverified when the live chain is broken', () => {
    const recorder = makeRecorder()
    seed(recorder)
    const target = internalRecords(recorder)[0]
    if (target) target.name = 'renamed run'

    const bundle = recorder.exportBundle()
    expect(bundle.verified).toBe(false)
    expect(FlightRecorder.verifyBundle(bundle).ok).toBe(false)
  })
})

describe('export bundle + offline verifyBundle', () => {
  it('exports format, count, tipHash, and a copy that fans verify offline', () => {
    const recorder = makeRecorder()
    const events = seed(recorder)
    const bundle = recorder.exportBundle()

    expect(bundle.format).toBe('flight-recorder-bundle')
    expect(bundle.version).toBe(1)
    expect(bundle.eventCount).toBe(4)
    expect(bundle.tipHash).toBe(events[3]?.hash)
    expect(bundle.verified).toBe(true)
    expect(bundle.events.map((event) => event.seq)).toEqual([0, 1, 2, 3])
    expect(FlightRecorder.verifyBundle(bundle)).toEqual({ ok: true })

    // The exported copy is independent of the live recorder.
    const exportedFirst = bundle.events[0]
    if (exportedFirst) exportedFirst.detail = 'export-only edit'
    expect(recorder.events()[0]?.detail).toBeUndefined()
    expect(recorder.verify()).toEqual({ ok: true })
  })

  it('rejects a bundle whose detail was tampered after export', () => {
    const recorder = makeRecorder()
    seed(recorder)
    const bundle = recorder.exportBundle()
    const target = bundle.events[1]
    if (target) target.detail = 'forged after export'

    const verdict = FlightRecorder.verifyBundle(bundle)
    expect(verdict.ok).toBe(false)
    expect(verdict.reason).toContain('seq 1')
  })

  it('rejects a bundle with a deleted middle event even when eventCount is corrected', () => {
    const recorder = makeRecorder()
    seed(recorder)
    const bundle = recorder.exportBundle()
    bundle.events.splice(1, 1)
    bundle.eventCount = bundle.events.length

    const verdict = FlightRecorder.verifyBundle(bundle)
    expect(verdict.ok).toBe(false)
    expect(verdict.reason).toContain('seq')
  })

  it('rejects reordered bundle events', () => {
    const recorder = makeRecorder()
    seed(recorder)
    const bundle = recorder.exportBundle()
    const first = bundle.events[0]
    const second = bundle.events[1]
    if (first && second) {
      bundle.events[0] = second
      bundle.events[1] = first
    }

    expect(FlightRecorder.verifyBundle(bundle).ok).toBe(false)
  })

  it('rejects wrong format, wrong version, wrong eventCount, and wrong tipHash', () => {
    const recorder = makeRecorder()
    seed(recorder)
    const bundle = recorder.exportBundle()

    const wrongFormat: FlightBundle = {
      ...bundle,
      format: 'something-else' as FlightBundle['format']
    }
    expect(FlightRecorder.verifyBundle(wrongFormat).ok).toBe(false)
    expect(FlightRecorder.verifyBundle(wrongFormat).reason).toContain('format')

    const wrongVersion = { ...bundle, version: 2 as never }
    expect(FlightRecorder.verifyBundle(wrongVersion).ok).toBe(false)

    const wrongCount: FlightBundle = { ...bundle, eventCount: bundle.eventCount + 1 }
    const countVerdict = FlightRecorder.verifyBundle(wrongCount)
    expect(countVerdict.ok).toBe(false)
    expect(countVerdict.reason).toContain('eventCount')

    const wrongTip: FlightBundle = { ...bundle, tipHash: '0'.repeat(64) }
    const tipVerdict = FlightRecorder.verifyBundle(wrongTip)
    expect(tipVerdict.ok).toBe(false)
    expect(tipVerdict.reason).toContain('tipHash')
  })

  it('reports malformed bundles instead of throwing', () => {
    expect(FlightRecorder.verifyBundle(null as never).ok).toBe(false)
    expect(FlightRecorder.verifyBundle({} as FlightBundle).ok).toBe(false)
    expect(
      FlightRecorder.verifyBundle({ ...makeRecorder().exportBundle(), events: 'nope' as never }).ok
    ).toBe(false)
  })
})

describe('CostGuard limits and breaches', () => {
  it('ships the documented default limits', () => {
    expect(DEFAULT_COST_LIMITS).toEqual({
      maxSteps: 200,
      maxWallMs: 30 * 60 * 1000,
      maxCostUsd: 25,
      maxTokens: 2_000_000
    })
    expect(new CostGuard().snapshot().limits).toEqual(DEFAULT_COST_LIMITS)
  })

  it('breaches steps only when the step count exceeds the limit', () => {
    const guard = new CostGuard({ maxSteps: 2 })
    expect(guard.observe({}).allowed).toBe(true)
    const atLimit = guard.observe({})
    expect(atLimit.allowed).toBe(true)
    expect(atLimit.spent.steps).toBe(2)

    const over = guard.observe({})
    expect(over.allowed).toBe(false)
    expect(over.breach).toBe('steps')
    expect(over.reason).toContain('steps')
    expect(over.spent.steps).toBe(3)
  })

  it('breaches time when cumulative wall time exceeds the limit', () => {
    const guard = new CostGuard({ maxWallMs: 1000 })
    expect(guard.observe({ elapsedMs: 600 }).allowed).toBe(true)
    // Exactly at the limit is still allowed.
    expect(guard.observe({ elapsedMs: 400 }).allowed).toBe(true)

    const over = guard.observe({ elapsedMs: 1 })
    expect(over.allowed).toBe(false)
    expect(over.breach).toBe('time')
    expect(over.reason).toContain('time')
    expect(over.spent.elapsedMs).toBe(1001)
  })

  it('breaches cost when cumulative simulated dollars exceed the limit', () => {
    const guard = new CostGuard({ maxCostUsd: 10 })
    expect(guard.observe({ costUsd: 10 }).allowed).toBe(true)

    const over = guard.observe({ costUsd: 0.01 })
    expect(over.allowed).toBe(false)
    expect(over.breach).toBe('cost')
    expect(over.reason).toContain('cost')
  })

  it('breaches tokens when cumulative tokens exceed the limit', () => {
    const guard = new CostGuard({ maxTokens: 100 })
    expect(guard.observe({ tokens: 100 }).allowed).toBe(true)

    const over = guard.observe({ tokens: 1 })
    expect(over.allowed).toBe(false)
    expect(over.breach).toBe('tokens')
    expect(over.reason).toContain('tokens')
  })

  it('keeps the first breach sticky across later observes and checkStep calls', () => {
    const guard = new CostGuard({ maxCostUsd: 5, maxTokens: 10 })
    const first = guard.observe({ costUsd: 6 })
    expect(first.breach).toBe('cost')

    const later = guard.observe({ tokens: 9999 })
    expect(later.allowed).toBe(false)
    expect(later.breach).toBe('cost')
    expect(later.reason).toContain(first.reason)
    expect(later.reason).toContain('sticky')

    const gated = guard.checkStep(1)
    expect(gated.allowed).toBe(false)
    expect(gated.breach).toBe('cost')
    expect(guard.snapshot().breached).toBe('cost')
  })

  it('gates checkStep on the next 1-based step without accumulating or sticking', () => {
    const guard = new CostGuard({ maxSteps: 3 })
    guard.observe({})

    const atLimit = guard.checkStep(3)
    expect(atLimit.allowed).toBe(true)
    expect(atLimit.breach).toBeUndefined()

    const over = guard.checkStep(4)
    expect(over.allowed).toBe(false)
    expect(over.breach).toBe('steps')

    // Pure: nothing accumulated, and the transient steps verdict did not stick.
    expect(guard.checkStep(3).allowed).toBe(true)
    expect(guard.snapshot()).toMatchObject({
      spent: { steps: 1, elapsedMs: 0, costUsd: 0, tokens: 0 },
      breached: null
    })
  })

  it('previews wouldExceed against remaining budget without mutating', () => {
    const guard = new CostGuard({ maxCostUsd: 10, maxTokens: 100 })
    guard.observe({ costUsd: 6, tokens: 50 })
    const before = guard.snapshot()

    expect(guard.wouldExceed({ costUsd: 4 })).toBe(false)
    expect(guard.wouldExceed({ costUsd: 4.01 })).toBe(true)
    expect(guard.wouldExceed({ tokens: 50 })).toBe(false)
    expect(guard.wouldExceed({ tokens: 51 })).toBe(true)
    expect(guard.wouldExceed({})).toBe(false)
    expect(guard.snapshot()).toEqual(before)
  })

  it('reset clears accumulators and the sticky breach for a new task', () => {
    const guard = new CostGuard({ maxCostUsd: 1 })
    expect(guard.observe({ costUsd: 2 }).allowed).toBe(false)

    guard.reset()
    expect(guard.snapshot()).toMatchObject({
      spent: { steps: 0, elapsedMs: 0, costUsd: 0, tokens: 0 },
      breached: null
    })
    const fresh = guard.observe({ costUsd: 0.5 })
    expect(fresh.allowed).toBe(true)
    expect(fresh.spent).toEqual({ steps: 1, elapsedMs: 0, costUsd: 0.5, tokens: 0 })
  })

  it('merges partial limits over the defaults', () => {
    const guard = new CostGuard({ maxSteps: 7 })
    expect(guard.snapshot().limits).toEqual({ ...DEFAULT_COST_LIMITS, maxSteps: 7 })
  })

  it('returns verdict and snapshot copies that cannot rewrite guard state', () => {
    const guard = new CostGuard({ maxCostUsd: 10 })
    const verdict = guard.observe({ costUsd: 3 })
    verdict.spent.costUsd = 9999
    verdict.limits.maxCostUsd = 0.0001
    const snapshot = guard.snapshot()
    snapshot.spent.steps = 9999

    expect(guard.snapshot().spent).toEqual({ steps: 1, elapsedMs: 0, costUsd: 3, tokens: 0 })
    expect(guard.snapshot().limits.maxCostUsd).toBe(10)
    expect(guard.observe({ costUsd: 1 }).allowed).toBe(true)
  })
})

describe('CostGuard validation', () => {
  it('rejects non-positive or non-finite limits', () => {
    expect(() => new CostGuard({ maxSteps: 0 })).toThrow(FlightRecorderError)
    expect(() => new CostGuard({ maxWallMs: -1 })).toThrow(FlightRecorderError)
    expect(() => new CostGuard({ maxCostUsd: Number.NaN })).toThrow(FlightRecorderError)
    expect(() => new CostGuard({ maxTokens: Number.POSITIVE_INFINITY })).toThrow(
      FlightRecorderError
    )
  })

  it('rejects negative or non-finite observe inputs before mutating', () => {
    const guard = new CostGuard()
    guard.observe({ costUsd: 1 })
    const before = guard.snapshot()

    expect(() => guard.observe({ costUsd: -1 })).toThrow(FlightRecorderError)
    expect(() => guard.observe({ tokens: Number.NaN })).toThrow(FlightRecorderError)
    expect(() => guard.observe({ elapsedMs: Number.POSITIVE_INFINITY })).toThrow(
      FlightRecorderError
    )
    expect(guard.snapshot()).toEqual(before)
  })

  it('rejects invalid checkStep and wouldExceed inputs', () => {
    const guard = new CostGuard()
    expect(() => guard.checkStep(-1)).toThrow(FlightRecorderError)
    expect(() => guard.checkStep(Number.NaN)).toThrow(FlightRecorderError)
    expect(() => guard.wouldExceed({ costUsd: -0.01 })).toThrow(FlightRecorderError)
    expect(() => guard.wouldExceed({ tokens: Number.POSITIVE_INFINITY })).toThrow(
      FlightRecorderError
    )
    expect(guard.snapshot().spent.steps).toBe(0)
  })
})

describe('recorder + guard together', () => {
  it('seals a budget breach verdict into the trail as written', () => {
    const recorder = makeRecorder()
    const guard = new CostGuard({ maxCostUsd: 1 })
    recorder.record({ kind: 'run', name: 'spendy-run', taskId: 'task-9', status: 'started' })
    recorder.record({
      kind: 'model',
      name: 'expensive-call',
      taskId: 'task-9',
      status: 'completed',
      costUsd: 1.5,
      tokens: 4000
    })

    const verdict = guard.observe({ costUsd: 1.5, tokens: 4000 })
    expect(verdict.allowed).toBe(false)
    recorder.record({
      kind: 'budget',
      name: 'cost-guard-halt',
      taskId: 'task-9',
      status: 'failed',
      detail: verdict.reason,
      costUsd: 1.5,
      tokens: 4000
    })

    expect(recorder.verify()).toEqual({ ok: true })
    expect(recorder.timeline('task-9').map((event) => event.kind)).toEqual([
      'run',
      'model',
      'budget'
    ])
    expect(FlightRecorder.verifyBundle(recorder.exportBundle())).toEqual({ ok: true })
  })

  it('truncates detail on a code-point boundary without splitting a surrogate pair', () => {
    const recorder = makeRecorder({ maxDetailChars: 2 })
    const record = recorder.record({ kind: 'note', name: 'emoji-detail', detail: 'a😀b' })
    expect(record.detail).toBe('a😀...[truncated]')
    expect(recorder.verify()).toEqual({ ok: true })
  })
})
