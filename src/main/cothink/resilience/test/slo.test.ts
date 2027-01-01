import { describe, expect, it } from 'vitest'
import {
  ResilienceArgumentError,
  SloBudgetExhaustedError,
  SloTracker,
  UnknownIdError,
  type SloObjective
} from '@co-think/resilience'

const objective: SloObjective = {
  id: 'screen-latency',
  objective: 'sentinel.inbound',
  targetPct: 99,
  windowMs: 1000
}

function trackerWithOne(): SloTracker {
  const tracker = new SloTracker()
  tracker.register(objective)
  return tracker
}

/** Record `bad` failures among `total` events at time 0. */
function recordMix(tracker: SloTracker, total: number, bad: number, at = 0): void {
  for (let i = 0; i < total; i++) tracker.record('screen-latency', i >= bad, at)
}

describe('SloTracker registration', () => {
  it('registers once and validates the objective', () => {
    const tracker = trackerWithOne()
    expect(tracker.ids()).toEqual(['screen-latency'])
    expect(tracker.objective('screen-latency')).toEqual(objective)
    expect(() => tracker.register(objective)).toThrow(ResilienceArgumentError)
    expect(() => tracker.register({ ...objective, id: 'zero', targetPct: 0 })).toThrow(ResilienceArgumentError)
    expect(() => tracker.register({ ...objective, id: 'over', targetPct: 101 })).toThrow(ResilienceArgumentError)
    expect(() => tracker.register({ ...objective, id: 'nowindow', windowMs: 0 })).toThrow(ResilienceArgumentError)
    expect(() => tracker.register({ ...objective, id: 'unnamed', objective: ' ' })).toThrow(ResilienceArgumentError)
    expect(() => tracker.register({ ...objective, id: ' ' })).toThrow(ResilienceArgumentError)
  })

  it('refuses unknown objectives by id', () => {
    const tracker = trackerWithOne()
    expect(() => tracker.window('nope', 0)).toThrow(UnknownIdError)
    expect(() => tracker.record('nope', true, 0)).toThrow(UnknownIdError)
    expect(() => tracker.reset('nope')).toThrow(UnknownIdError)
  })

  it('validates the sample cap', () => {
    expect(() => new SloTracker({ maxSamplesPerObjective: 0 })).toThrow(ResilienceArgumentError)
  })
})

describe('SloTracker windows', () => {
  it('reports an empty window as perfect but unproven', () => {
    const window = trackerWithOne().window('screen-latency', 0)
    expect(window).toMatchObject({
      sloId: 'screen-latency',
      targetPct: 99,
      samples: 0,
      good: 0,
      bad: 0,
      attainmentPct: 100,
      errorBudgetPct: 100,
      burnRate: 0,
      burning: false,
      windowStartAt: null,
      windowEndAt: null
    })
  })

  it('spends the error budget exactly on pace at the target', () => {
    const tracker = trackerWithOne()
    recordMix(tracker, 100, 1)
    const window = tracker.window('screen-latency', 0)
    expect(window.attainmentPct).toBe(99)
    expect(window.burnRate).toBe(1)
    expect(window.burning).toBe(false)
    expect(window.errorBudgetPct).toBe(0)
  })

  it('burns when failures exceed what the target allows', () => {
    const tracker = trackerWithOne()
    recordMix(tracker, 100, 2)
    const window = tracker.window('screen-latency', 0)
    expect(window.burnRate).toBe(2)
    expect(window.burning).toBe(true)
    expect(window.errorBudgetPct).toBe(0)
    expect(tracker.burning(0)).toEqual(['screen-latency'])
  })

  it('keeps a healthy budget below the target failure share', () => {
    const tracker = trackerWithOne()
    tracker.register({ id: 'loose', objective: 'cadence', targetPct: 90, windowMs: 1000 })
    for (let i = 0; i < 100; i++) tracker.record('loose', i >= 5, 0)
    const window = tracker.window('loose', 0)
    expect(window.attainmentPct).toBe(95)
    expect(window.burnRate).toBe(0.5)
    expect(window.errorBudgetPct).toBe(50)
    expect(window.burning).toBe(false)
  })

  it('rounds attainment and burn honestly', () => {
    const tracker = trackerWithOne()
    tracker.record('screen-latency', true, 0)
    tracker.record('screen-latency', false, 0)
    tracker.record('screen-latency', false, 0)
    const window = tracker.window('screen-latency', 0)
    expect(window.attainmentPct).toBe(33.33)
    expect(window.burnRate).toBe(66.667)
  })

  it('drops events that leave the rolling window', () => {
    const tracker = trackerWithOne()
    tracker.record('screen-latency', false, 0)
    tracker.record('screen-latency', true, 900)
    expect(tracker.window('screen-latency', 999).samples).toBe(2)
    expect(tracker.window('screen-latency', 1001).samples).toBe(1)
    expect(tracker.window('screen-latency', 1001).bad).toBe(0)
  })

  it('prunes old samples as new ones arrive', () => {
    const tracker = trackerWithOne()
    tracker.record('screen-latency', true, 0)
    tracker.record('screen-latency', true, 2000)
    expect(tracker.stats()).toEqual({ objectives: 1, samples: 1 })
  })

  it('excludes samples stamped in the future of the query', () => {
    const tracker = trackerWithOne()
    tracker.record('screen-latency', false, 5000)
    expect(tracker.window('screen-latency', 1000).samples).toBe(0)
    expect(tracker.window('screen-latency', 5000).samples).toBe(1)
  })

  it('treats a 100 percent target as zero tolerance', () => {
    const tracker = new SloTracker()
    tracker.register({ id: 'vault', objective: 'sentinel.secrets', targetPct: 100, windowMs: 1000 })
    expect(tracker.window('vault', 0).errorBudgetPct).toBe(100)
    tracker.record('vault', false, 0)
    const window = tracker.window('vault', 0)
    expect(window.burnRate).toBe(Number.POSITIVE_INFINITY)
    expect(window.errorBudgetPct).toBe(0)
    expect(window.burning).toBe(true)
  })

  it('bounds stored samples by the configured cap', () => {
    const tracker = new SloTracker({ maxSamplesPerObjective: 3 })
    tracker.register({ ...objective, windowMs: 1_000_000 })
    for (let i = 0; i < 10; i++) tracker.record('screen-latency', true, i)
    expect(tracker.stats()).toEqual({ objectives: 1, samples: 3 })
  })

  it('rejects a non-finite event time', () => {
    const tracker = trackerWithOne()
    expect(() => tracker.record('screen-latency', true, Number.NaN)).toThrow(ResilienceArgumentError)
    expect(() => tracker.window('screen-latency', Number.NaN)).toThrow(ResilienceArgumentError)
  })
})

describe('SloTracker gates and rollups', () => {
  it('passes the budget gate while budget remains and fails closed once spent', () => {
    const tracker = trackerWithOne()
    expect(tracker.assertWithinBudget('screen-latency', 0).samples).toBe(0)
    recordMix(tracker, 100, 2)
    expect(() => tracker.assertWithinBudget('screen-latency', 0)).toThrow(SloBudgetExhaustedError)
  })

  it('rolls up every objective and resets a period', () => {
    const tracker = trackerWithOne()
    tracker.register({ id: 'second', objective: 'cadence', targetPct: 90, windowMs: 1000 })
    recordMix(tracker, 100, 1)
    tracker.record('second', true, 0)
    expect(tracker.rollup(0)).toHaveLength(2)
    expect(tracker.burning(0)).toEqual([])
    tracker.reset('screen-latency')
    expect(tracker.window('screen-latency', 0).samples).toBe(0)
  })
})
