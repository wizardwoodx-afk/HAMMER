import { describe, expect, it } from 'vitest'
import { ManualClock } from './clock'
import { AnomalyDetector, EwmaBaseline, METRIC_KINDS } from './anomaly'

describe('EwmaBaseline', () => {
  it('converges on a stable stream and scores a spike high', () => {
    const baseline = new EwmaBaseline({ alpha: 0.3, warmup: 5 })
    for (let i = 0; i < 100; i++) baseline.observe(10)
    expect(baseline.mean).toBeCloseTo(10, 6)
    // A flat stream has ~zero variance; the floor keeps z finite and huge.
    expect(baseline.zScore(11)).toBeGreaterThan(100)
    expect(baseline.zScore(10)).toBe(0)
  })

  it('returns z 0 during warmup', () => {
    const baseline = new EwmaBaseline({ warmup: 10 })
    expect(baseline.observe(1)).toBe(0)
    expect(baseline.zScore(100)).toBe(0)
    for (let i = 0; i < 9; i++) baseline.observe(1)
    expect(baseline.zScore(100)).toBeGreaterThan(0)
  })

  it('tracks variance and can be reset', () => {
    const baseline = new EwmaBaseline({ alpha: 1, warmup: 1 })
    baseline.observe(5)
    baseline.observe(9)
    expect(baseline.mean).toBe(9) // alpha 1 has no memory
    expect(baseline.count).toBe(2)
    baseline.reset()
    expect(baseline.count).toBe(0)
    expect(baseline.mean).toBe(0)
  })

  it('rejects invalid inputs', () => {
    expect(() => new EwmaBaseline({ alpha: 0 })).toThrow(/alpha/)
    expect(() => new EwmaBaseline({ warmup: 0 })).toThrow(/warmup/)
    expect(() => new EwmaBaseline().observe(Number.NaN)).toThrow(/finite/)
  })
})

describe('AnomalyDetector', () => {
  it('stays normal on a stable series, then flags a spike', () => {
    const detector = new AnomalyDetector({ warmup: 8, clock: new ManualClock(0) })
    let score = detector.observe('run:1', 'token-consumption', 100)
    for (let i = 0; i < 40; i++) score = detector.observe('run:1', 'token-consumption', 100)
    expect(score.level).toBe('normal')
    const spike = detector.observe('run:1', 'token-consumption', 10_000)
    expect(['warning', 'critical']).toContain(spike.level)
    expect(spike.zScore).toBeGreaterThan(3)
  })

  it('keeps metrics and subjects independent', () => {
    const detector = new AnomalyDetector({ clock: new ManualClock(0) })
    for (let i = 0; i < 20; i++) detector.observe('run:1', 'request-rate', 5)
    detector.observe('run:1', 'tool-call-frequency', 5)
    expect(detector.trackedSubjects()).toBe(1)
    expect(detector.status('run:1', 'request-rate')?.observations).toBe(20)
    expect(detector.status('run:2', 'request-rate')).toBeNull()
  })

  it('expires idle subjects after the TTL', () => {
    const clock = new ManualClock(0)
    const detector = new AnomalyDetector({ subjectTtlMs: 1000, clock })
    detector.observe('run:1', 'error-rate', 1)
    clock.advance(1001)
    expect(detector.status('run:1', 'error-rate')).toBeNull()
    expect(detector.sweep()).toBe(1)
  })

  it('rejects unknown metrics and non-finite values', () => {
    const detector = new AnomalyDetector()
    expect(() => detector.observe('run:1', 'nope' as never, 1)).toThrow(/unknown metric/)
    expect(() => detector.observe('run:1', METRIC_KINDS[0], Number.POSITIVE_INFINITY)).toThrow(/finite/)
    expect(() => detector.observe('', 'error-rate', 1)).toThrow(/subject/)
  })

  it('rejects unordered thresholds', () => {
    expect(() => new AnomalyDetector({ elevatedZ: 5, warningZ: 3 })).toThrow(/thresholds/)
  })
})
