import { describe, expect, it } from 'vitest'
import { ResilienceArgumentError, Timeline, TIMELINE_CAPACITY, timelineValueText } from '@co-think/resilience'

describe('timelineValueText', () => {
  it('renders every value shape honestly', () => {
    expect(timelineValueText(undefined)).toBe('unknown')
    expect(timelineValueText(null)).toBe('null')
    expect(timelineValueText('cached')).toBe('cached')
    expect(timelineValueText(42)).toBe('42')
    expect(timelineValueText(false)).toBe('false')
  })
})

describe('Timeline construction', () => {
  it('defaults to the family capacity and validates overrides', () => {
    const timeline = new Timeline()
    expect(timeline.capacityOf()).toBe(TIMELINE_CAPACITY)
    expect(() => new Timeline({ capacity: 0 })).toThrow(ResilienceArgumentError)
    expect(() => new Timeline({ capacity: 1.5 })).toThrow(ResilienceArgumentError)
  })
})

describe('Timeline record types', () => {
  it('declares a kind once and validates its fields', () => {
    const timeline = new Timeline()
    timeline.defineRecordType('trip-record', ['trippedAt', 'cause'])
    expect(() => timeline.defineRecordType('trip-record', ['other'])).toThrow(ResilienceArgumentError)
    expect(() => timeline.defineRecordType(' ', ['a'])).toThrow(ResilienceArgumentError)
    expect(() => timeline.defineRecordType('empty', [])).toThrow(ResilienceArgumentError)
    expect(() => timeline.defineRecordType('dupes', ['a', 'a'])).toThrow(ResilienceArgumentError)
    expect(() => timeline.defineRecordType('blank', [' '])).toThrow(ResilienceArgumentError)
  })

  it('renders declared fields in order with unknown for missing values', () => {
    const timeline = new Timeline()
    timeline.defineRecordType('trip-record', ['trippedAt', 'cause', 'openedMs'])
    const record = timeline.record('trip-record', { cause: 'provider', trippedAt: 1000 }, 1000)
    expect(record.line).toBe('trippedAt=1000 | cause=provider | openedMs=unknown')
    expect(record.kind).toBe('trip-record')
    expect(record.at).toBe(1000)
    expect(record.recordId).toBe('trip-record-1000-1')
  })

  it('renders undeclared kinds from their own keys', () => {
    const timeline = new Timeline()
    const record = timeline.record('custom', { b: 2, a: 'one', missing: undefined }, 5)
    expect(record.line).toBe('b=2 | a=one | missing=unknown')
  })

  it('keeps record ids unique even for the same kind and time', () => {
    const timeline = new Timeline()
    const first = timeline.record('trip-record', {}, 10)
    const second = timeline.record('trip-record', {}, 10)
    expect(first.recordId).not.toBe(second.recordId)
  })

  it('rejects a non-finite time', () => {
    const timeline = new Timeline()
    expect(() => timeline.record('trip-record', {}, Number.NaN)).toThrow(ResilienceArgumentError)
  })
})

describe('Timeline retention and queries', () => {
  it('keeps the newest records up to capacity', () => {
    const timeline = new Timeline({ capacity: 2 })
    timeline.record('a', {}, 0)
    timeline.record('b', {}, 1)
    timeline.record('c', {}, 2)
    expect(timeline.size()).toBe(2)
    expect(timeline.all().map((record) => record.kind)).toEqual(['b', 'c'])
  })

  it('returns the newest records, oldest first, with honest limits', () => {
    const timeline = new Timeline()
    for (let i = 0; i < 5; i++) timeline.record('tick', { i }, i)
    expect(timeline.recent(2).map((record) => record.at)).toEqual([3, 4])
    expect(timeline.recent(0)).toEqual([])
    expect(timeline.recent(50)).toHaveLength(5)
    expect(() => timeline.recent(-1)).toThrow(ResilienceArgumentError)
  })

  it('filters by kind and by time range inclusively', () => {
    const timeline = new Timeline()
    timeline.record('a', {}, 10)
    timeline.record('b', {}, 20)
    timeline.record('a', {}, 30)
    expect(timeline.byKind('a').map((record) => record.at)).toEqual([10, 30])
    expect(timeline.between(10, 20).map((record) => record.kind)).toEqual(['a', 'b'])
    expect(timeline.between(11, 19)).toEqual([])
    expect(timeline.between(30, 10)).toEqual([])
    expect(() => timeline.between(Number.NaN, 10)).toThrow(ResilienceArgumentError)
  })

  it('hands out a copy and can be cleared', () => {
    const timeline = new Timeline()
    timeline.record('a', {}, 0)
    const copy = timeline.all() as unknown as unknown[]
    copy.push('junk')
    expect(timeline.size()).toBe(1)
    timeline.clear()
    expect(timeline.size()).toBe(0)
    // Record types survive a clear.
    timeline.defineRecordType('kept', ['x'])
    timeline.clear()
    expect(timeline.record('kept', { x: 1 }, 0).line).toBe('x=1')
  })
})
