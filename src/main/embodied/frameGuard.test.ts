/**
 * FrameGuard: screen frame dedupe by exact content hash, geometry/byte size
 * caps, change detection and bounded latest-wins backpressure.
 */
import { describe, expect, it } from 'vitest'
import { FrameGuard, DEFAULT_MAX_FRAME_BYTES, DEFAULT_MAX_FRAME_DIMENSION } from './frameGuard'
import type { ScreenFrame } from './contracts'

function frame(over: Partial<ScreenFrame> = {}): ScreenFrame {
  return {
    seq: 1,
    at: 0,
    width: 100,
    height: 50,
    image: new Uint8Array([1, 2, 3]),
    ...over,
  }
}

describe('FrameGuard - dedupe and change detection', () => {
  it('accepts the first frame, dedupes identical frames and accepts changed ones', () => {
    const guard = new FrameGuard()
    expect(guard.consider(frame())).toEqual({ accepted: true, reason: 'initial' })
    expect(guard.consider(frame())).toEqual({ accepted: false, reason: 'unchanged' })
    const changed = guard.consider(frame({ image: new Uint8Array([9, 9]) }))
    expect(changed).toEqual({ accepted: true, reason: 'changed' })
    const report = guard.report()
    expect(report.seen).toBe(3)
    expect(report.accepted).toBe(2)
    expect(report.deduped).toBe(1)
  })

  it('treats a geometry change as a content change', () => {
    const guard = new FrameGuard()
    guard.consider(frame())
    expect(guard.consider(frame({ width: 101 })).accepted).toBe(true)
  })

  it('hashes deterministically', () => {
    const a = FrameGuard.hashFrame(frame())
    const b = FrameGuard.hashFrame(frame())
    const c = FrameGuard.hashFrame(frame({ image: new Uint8Array([9]) }))
    expect(a).toBe(b)
    expect(a).not.toBe(c)
  })
})

describe('FrameGuard - size caps', () => {
  it('refuses frames above the byte ceiling', () => {
    const guard = new FrameGuard({ maxFrameBytes: 2 })
    expect(guard.consider(frame())).toEqual({ accepted: false, reason: 'too-large' })
    expect(guard.report().refusedOversize).toBe(1)
  })

  it('refuses frames above the dimension ceiling or with invalid geometry', () => {
    const guard = new FrameGuard({ maxDimension: 10 })
    expect(guard.consider(frame()).reason).toBe('too-large')
    const other = new FrameGuard()
    expect(other.consider(frame({ width: 0 })).reason).toBe('too-large')
    expect(other.consider(frame({ height: Number.NaN })).reason).toBe('too-large')
  })

  it('ships safe defaults', () => {
    expect(DEFAULT_MAX_FRAME_BYTES).toBeGreaterThan(0)
    expect(DEFAULT_MAX_FRAME_DIMENSION).toBeGreaterThan(0)
    expect(() => new FrameGuard({ maxFrameBytes: 0 })).toThrow()
    expect(() => new FrameGuard({ minIntervalMs: -1 })).toThrow()
  })
})

describe('FrameGuard - backpressure', () => {
  it('throttles inside the interval and coalesces to the latest frame', () => {
    const guard = new FrameGuard({ minIntervalMs: 100 })
    expect(guard.consider(frame({ at: 0 })).accepted).toBe(true)
    const first = frame({ seq: 2, at: 50, image: new Uint8Array([4]) })
    expect(guard.consider(first)).toEqual({ accepted: false, reason: 'throttled' })
    const latest = frame({ seq: 3, at: 60, image: new Uint8Array([5]) })
    expect(guard.consider(latest)).toEqual({ accepted: false, reason: 'throttled' })
    const report = guard.report()
    expect(report.throttled).toBe(2)
    expect(report.coalesced).toBe(1)
    expect(report.pending).toBe(true)
    expect(guard.peekPending()).toBe(latest)

    // take() commits the pending frame so it can never be delivered twice.
    expect(guard.take()).toBe(latest)
    expect(guard.take()).toBeNull()
    expect(guard.consider(latest)).toEqual({ accepted: false, reason: 'unchanged' })
  })

  it('accepts a changed frame once the interval has elapsed', () => {
    const guard = new FrameGuard({ minIntervalMs: 100 })
    guard.consider(frame({ at: 0 }))
    expect(guard.consider(frame({ at: 150, image: new Uint8Array([7]) })).accepted).toBe(true)
  })

  it('resets all counters and state', () => {
    const guard = new FrameGuard()
    guard.consider(frame())
    guard.reset()
    expect(guard.report()).toMatchObject({ seen: 0, accepted: 0, pending: false })
    expect(guard.consider(frame())).toEqual({ accepted: true, reason: 'initial' })
  })
})
