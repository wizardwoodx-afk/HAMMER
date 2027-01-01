import { describe, expect, it } from 'vitest'
import {
  ManualClock,
  ManualScheduler,
  RESILIENCE_VERSION,
  ResilienceRegistry,
  manualResilience
} from '@co-think/resilience'

describe('ResilienceRegistry', () => {
  it('boots empty and reports a clean diagnostic snapshot', () => {
    const { registry, clock } = manualResilience()
    const diagnostics = registry.diagnostics()
    expect(clock.now()).toBe(0)
    expect(diagnostics).toEqual({
      version: RESILIENCE_VERSION,
      at: 0,
      health: { probes: 0, healthy: 0, flaky: 0, failing: 0, worst: 'healthy' },
      breakers: { breakers: 0, closed: 0, open: 0, halfOpen: 0, anyOpen: false },
      ladders: { ladders: 0, atFull: 0, degraded: 0, worst: null },
      slos: { objectives: 0, samples: 0, burning: 0 },
      watchdog: { guards: 0, timeouts: 0, aborts: 0, stalls: 0, interventions: 0 },
      timeline: { records: 0, capacity: 500 }
    })
  })

  it('snapshots every family member as state accumulates', () => {
    const { registry, clock } = manualResilience()
    registry.health.register({ id: 'heartbeat', name: 'Heartbeat', target: 'runtime.heartbeat', cadenceMs: 10, timeoutMs: 5 })
    registry.health.run('heartbeat', 0, () => true)

    const breaker = registry.breakers.create('provider', { failureThreshold: 1 })
    breaker.record(false, 0)

    const ladder = registry.ladders.create('provider', [
      { mode: 'full', note: 'live' },
      { mode: 'cached', note: 'cached' }
    ])
    ladder.descend(0)

    registry.slos.register({ id: 'screen', objective: 'sentinel.inbound', targetPct: 99, windowMs: 1000 })
    registry.slos.record('screen', false, 0)

    registry.stalls.watch({ id: 'executor', stallTimeoutMs: 10, action: 'kill' }, 0)
    registry.stalls.sweep(11)

    registry.timeline.record('outage-record', { startAt: 0 }, 0)

    clock.advance(25)
    const diagnostics = registry.diagnostics()
    expect(diagnostics.at).toBe(25)
    expect(diagnostics.health).toEqual({ probes: 1, healthy: 1, flaky: 0, failing: 0, worst: 'healthy' })
    expect(diagnostics.breakers).toEqual({ breakers: 1, closed: 0, open: 1, halfOpen: 0, anyOpen: true })
    expect(diagnostics.ladders).toEqual({ ladders: 1, atFull: 0, degraded: 1, worst: 'provider' })
    expect(diagnostics.slos).toEqual({ objectives: 1, samples: 1, burning: 1 })
    expect(diagnostics.watchdog).toEqual({ guards: 0, timeouts: 0, aborts: 0, stalls: 1, interventions: 1 })
    expect(diagnostics.timeline).toEqual({ records: 1, capacity: 500 })
  })

  it('takes an explicit snapshot time', () => {
    const { registry } = manualResilience()
    expect(registry.diagnostics(1234).at).toBe(1234)
  })

  it('honors construction options', () => {
    const { registry } = manualResilience({ timelineCapacity: 3, watchdogDeadlineMs: 250 })
    expect(registry.timeline.capacityOf()).toBe(3)
    expect(registry.diagnostics().timeline.capacity).toBe(3)
  })

  it('defaults to the system clock and scheduler', () => {
    const registry = new ResilienceRegistry()
    const before = Date.now()
    expect(registry.diagnostics().at).toBeGreaterThanOrEqual(before - 5_000)
  })

  it('lets a caller supply its own clock and scheduler directly', () => {
    const clock = new ManualClock(500)
    const scheduler = new ManualScheduler(clock)
    const registry = new ResilienceRegistry({ clock, scheduler })
    expect(registry.clock).toBe(clock)
    expect(registry.diagnostics().at).toBe(500)
  })
})
