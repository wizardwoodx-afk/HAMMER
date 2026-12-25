/**
 * Keepalive tests: interval negotiation, RTT EWMA on a fake clock, jitter
 * tolerance and exactly-once dead-peer detection with re-arming.
 */

import { describe, expect, it } from 'vitest'
import { isSelfImpulseError } from '@shared/sovereign'
import { HeartbeatMonitor, negotiateHeartbeatInterval, type DeadPeerInfo } from './heartbeat'

function expectCode(fn: () => unknown, code: string): void {
  let caught: unknown = null
  try {
    fn()
  } catch (error) {
    caught = error
  }
  expect(caught, 'expected the call to throw').not.toBeNull()
  expect(isSelfImpulseError(caught)).toBe(true)
  expect((caught as { code: string }).code).toBe(code)
}

function fakeClock(start = 1000): { now: () => number; advance: (ms: number) => void } {
  let t = start
  return { now: () => t, advance: (ms) => (t += ms) }
}

describe('negotiateHeartbeatInterval', () => {
  it('picks the conservative (lower) interval', () => {
    expect(negotiateHeartbeatInterval(5000, 2000)).toBe(2000)
    expect(negotiateHeartbeatInterval(1000, 1000)).toBe(1000)
  })

  it('validates both offers', () => {
    expectCode(() => negotiateHeartbeatInterval(0, 1000), 'INVALID_INPUT')
    expectCode(() => negotiateHeartbeatInterval(1000, -1), 'INVALID_INPUT')
    expectCode(() => negotiateHeartbeatInterval(1000.5, 1000), 'INVALID_INPUT')
  })
})

describe('HeartbeatMonitor', () => {
  it('measures RTT and smooths it with the TCP EWMA', () => {
    const clock = fakeClock()
    const monitor = new HeartbeatMonitor({ intervalMs: 100, now: clock.now })
    const ping1 = monitor.sendPing()
    clock.advance(40)
    expect(monitor.handlePong(ping1)).toBe(true)
    expect(monitor.rttEstimateMs()).toBe(40)
    const ping2 = monitor.sendPing()
    clock.advance(80)
    expect(monitor.handlePong(ping2)).toBe(true)
    // 0.125 * 80 + 0.875 * 40 = 45
    expect(monitor.rttEstimateMs()).toBe(45)
    expect(monitor.matchedPongCount()).toBe(2)
    expect(monitor.outstandingCount()).toBe(0)
  })

  it('schedules the next ping one interval ahead', () => {
    const clock = fakeClock(500)
    const monitor = new HeartbeatMonitor({ intervalMs: 200, now: clock.now })
    expect(monitor.nextPingDue()).toBe(500)
    monitor.sendPing()
    expect(monitor.nextPingDue()).toBe(700)
  })

  it('discards malformed, unknown and too-late pongs without corrupting RTT', () => {
    const clock = fakeClock()
    const monitor = new HeartbeatMonitor({ intervalMs: 100, timeoutMs: 300, jitterToleranceMs: 25, now: clock.now })
    expect(monitor.handlePong(Uint8Array.of(0, 0, 0, 0))).toBe(false) // id 0 reserved
    expect(monitor.handlePong(Uint8Array.of(1))).toBe(false) // wrong length
    expect(monitor.handlePong(Uint8Array.of(0, 0, 0, 9))).toBe(false) // unknown
    const ping = monitor.sendPing()
    clock.advance(400) // beyond timeout + jitter
    expect(monitor.handlePong(ping)).toBe(false)
    expect(monitor.rttEstimateMs()).toBeNull()
    expect(monitor.droppedPongCount()).toBe(4)
  })

  it('fires the dead-peer callback exactly once and re-arms after a pong', () => {
    const clock = fakeClock()
    const verdicts: DeadPeerInfo[] = []
    const monitor = new HeartbeatMonitor(
      { intervalMs: 100, timeoutMs: 300, jitterToleranceMs: 25, now: clock.now },
      (info) => verdicts.push(info)
    )
    monitor.sendPing()
    clock.advance(200)
    expect(monitor.tick()).toBe('healthy')
    clock.advance(200) // 400 > 325
    expect(monitor.tick()).toBe('dead')
    expect(verdicts).toHaveLength(1)
    expect(verdicts[0]!.outstandingPings).toBe(1)
    clock.advance(1000)
    expect(monitor.tick()).toBe('dead')
    expect(verdicts).toHaveLength(1) // no duplicate callback

    // recovery: a fresh ping answered quickly re-arms detection
    const ping = monitor.sendPing()
    clock.advance(10)
    expect(monitor.handlePong(ping)).toBe(true)
    expect(monitor.tick()).toBe('healthy')
    monitor.sendPing()
    clock.advance(400)
    expect(monitor.tick()).toBe('dead')
    expect(verdicts).toHaveLength(2)
  })

  it('stays healthy with nothing outstanding', () => {
    const clock = fakeClock()
    const monitor = new HeartbeatMonitor({ intervalMs: 100, now: clock.now })
    clock.advance(10_000)
    expect(monitor.tick()).toBe('healthy')
  })

  it('echoes ping ids in pongs', () => {
    const monitor = new HeartbeatMonitor({ intervalMs: 100 })
    const ping = monitor.sendPing()
    expect([...monitor.pongFor(ping)!]).toEqual([...ping])
    expect(monitor.pongFor(Uint8Array.of(1, 2))).toBeNull()
  })

  it('validates its configuration', () => {
    expectCode(() => new HeartbeatMonitor({ intervalMs: 0 }), 'INVALID_INPUT')
    expectCode(() => new HeartbeatMonitor({ intervalMs: 100, timeoutMs: 100 }), 'INVALID_INPUT')
    expectCode(() => new HeartbeatMonitor({ intervalMs: 100, ewmaAlpha: 0 }), 'INVALID_INPUT')
    expectCode(() => new HeartbeatMonitor({ intervalMs: 100, ewmaAlpha: 1.5 }), 'INVALID_INPUT')
    expectCode(() => new HeartbeatMonitor({ intervalMs: 100, jitterToleranceMs: -1 }), 'INVALID_INPUT')
  })
})
