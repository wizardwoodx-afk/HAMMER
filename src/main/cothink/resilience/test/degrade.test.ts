import { describe, expect, it } from 'vitest'
import {
  DegradationLadder,
  LadderRefusedError,
  LadderRegistry,
  ResilienceArgumentError,
  UnknownIdError,
  type LadderRung
} from '@co-think/resilience'

const rungs: readonly LadderRung[] = [
  { mode: 'full', note: 'Live calls.' },
  { mode: 'cached', note: 'Cached answers only.' },
  { mode: 'silent', note: 'No generation; record only.' }
]

describe('DegradationLadder construction', () => {
  it('validates subsystem and rungs', () => {
    expect(() => new DegradationLadder('', rungs)).toThrow(ResilienceArgumentError)
    expect(() => new DegradationLadder('provider', [])).toThrow(ResilienceArgumentError)
    expect(() => new DegradationLadder('provider', [{ mode: ' ', note: 'x' }])).toThrow(ResilienceArgumentError)
    expect(() => new DegradationLadder('provider', [{ mode: 'a', note: 'x' }, { mode: 'a', note: 'y' }])).toThrow(
      ResilienceArgumentError
    )
    expect(() => new DegradationLadder('provider', rungs, { historyLimit: 0 })).toThrow(ResilienceArgumentError)
  })

  it('starts at full service', () => {
    const ladder = new DegradationLadder('provider', rungs)
    expect(ladder.current()).toEqual({ subsystem: 'provider', mode: 'full', index: 0, rungs: 3 })
    expect(ladder.mode()).toBe('full')
    expect(ladder.note()).toBe('Live calls.')
    expect(ladder.atCeiling()).toBe(true)
    expect(ladder.atFloor()).toBe(false)
    expect(ladder.rungs()).toHaveLength(3)
  })
})

describe('DegradationLadder movement', () => {
  it('descends one rung at a time and records each move', () => {
    const ladder = new DegradationLadder('provider', rungs)
    expect(ladder.descend(100, 'provider brownout').mode).toBe('cached')
    expect(ladder.descend(200).mode).toBe('silent')
    expect(ladder.atFloor()).toBe(true)
    const history = ladder.history()
    expect(history).toHaveLength(2)
    expect(history[0]).toEqual({
      subsystem: 'provider',
      from: 'full',
      to: 'cached',
      direction: 'descend',
      reason: 'provider brownout',
      at: 100
    })
    expect(history[1]?.reason).toBe('capacity faded')
  })

  it('clamps at the floor without inventing a transition', () => {
    const ladder = new DegradationLadder('provider', rungs)
    ladder.descend(0)
    ladder.descend(0)
    expect(ladder.descend(0)).toEqual({ subsystem: 'provider', mode: 'silent', index: 2, rungs: 3 })
    expect(ladder.history()).toHaveLength(2)
  })

  it('ascends only on evidence', () => {
    const ladder = new DegradationLadder('provider', rungs)
    ladder.descend(0)
    expect(() => ladder.ascend(10, '')).toThrow(LadderRefusedError)
    expect(() => ladder.ascend(10, '   ')).toThrow(LadderRefusedError)
    expect(ladder.ascend(10, 'provider answered 20 calls cleanly').mode).toBe('full')
    expect(ladder.history().at(-1)).toMatchObject({ direction: 'ascend', reason: 'provider answered 20 calls cleanly' })
  })

  it('does nothing when ascending at the ceiling', () => {
    const ladder = new DegradationLadder('provider', rungs)
    expect(ladder.ascend(0, 'healthy').mode).toBe('full')
    expect(ladder.history()).toHaveLength(0)
  })

  it('resets to full service with a recorded reason', () => {
    const ladder = new DegradationLadder('provider', rungs)
    ladder.descend(0)
    ladder.descend(1)
    expect(ladder.reset(2, 'operator cleared the brownout').mode).toBe('full')
    expect(ladder.history().at(-1)).toMatchObject({ direction: 'reset', from: 'silent', to: 'full' })
    expect(() => ladder.reset(3, '')).toThrow(ResilienceArgumentError)
  })

  it('bounds and can empty its history', () => {
    const ladder = new DegradationLadder('provider', rungs, { historyLimit: 2 })
    ladder.descend(0)
    ladder.ascend(1, 'ok')
    ladder.descend(2)
    ladder.descend(3)
    expect(ladder.history()).toHaveLength(2)
    expect(ladder.history(0)).toEqual([])
    expect(() => ladder.history(-1)).toThrow(ResilienceArgumentError)
  })

  it('rejects non-finite times', () => {
    const ladder = new DegradationLadder('provider', rungs)
    expect(() => ladder.descend(Number.NaN)).toThrow(ResilienceArgumentError)
    expect(() => ladder.ascend(Number.NaN, 'ok')).toThrow(ResilienceArgumentError)
  })
})

describe('LadderRegistry', () => {
  it('tracks ladders by subsystem and refuses duplicates', () => {
    const registry = new LadderRegistry()
    const provider = registry.create('provider', rungs)
    registry.create('store', [
      { mode: 'read-write', note: 'normal' },
      { mode: 'read-only', note: 'writes queue' }
    ])
    expect(registry.ids()).toEqual(['provider', 'store'])
    expect(registry.get('provider')).toBe(provider)
    expect(() => registry.add(new DegradationLadder('provider', rungs))).toThrow(ResilienceArgumentError)
    expect(() => registry.require('nope')).toThrow(UnknownIdError)
  })

  it('rolls up how many ladders are degraded and which is worst', () => {
    const registry = new LadderRegistry()
    const provider = registry.create('provider', rungs)
    const store = registry.create('store', [
      { mode: 'read-write', note: 'normal' },
      { mode: 'read-only', note: 'writes queue' },
      { mode: 'snapshot', note: 'snapshot only' }
    ])
    expect(registry.rollup()).toMatchObject({ ladders: 2, atFull: 2, degraded: 0, worst: { subsystem: 'provider', index: 0 } })
    provider.descend(0)
    store.descend(0)
    store.descend(1)
    const rollup = registry.rollup()
    expect(rollup).toMatchObject({ ladders: 2, atFull: 0, degraded: 2 })
    expect(rollup.worst?.subsystem).toBe('store')
    expect(rollup.worst?.index).toBe(2)
    expect(registry.states()).toHaveLength(2)
  })
})
