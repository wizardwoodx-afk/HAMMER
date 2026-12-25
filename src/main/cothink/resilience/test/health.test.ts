import { describe, expect, it } from 'vitest'
import {
  FLAKY_PASS_RATE,
  HEALTHY_PASS_RATE,
  HealthRegistry,
  PROBE_HISTORY_LIMIT,
  ResilienceArgumentError,
  UnknownIdError,
  healthRollup,
  probeStatusFor,
  type ProbeReport,
  type ProbeSpec
} from '@co-think/resilience'

const spec: ProbeSpec = { id: 'heartbeat', name: 'Heartbeat', target: 'runtime.heartbeat', cadenceMs: 10, timeoutMs: 5 }

function registryWithOne(): HealthRegistry {
  const registry = new HealthRegistry()
  registry.register(spec)
  return registry
}

describe('probeStatusFor', () => {
  it('maps pass rates onto the three-value vocabulary at the documented boundaries', () => {
    expect(probeStatusFor(1)).toBe('healthy')
    expect(probeStatusFor(HEALTHY_PASS_RATE)).toBe('healthy')
    expect(probeStatusFor(0.79)).toBe('flaky')
    expect(probeStatusFor(FLAKY_PASS_RATE)).toBe('flaky')
    expect(probeStatusFor(0.49)).toBe('failing')
    expect(probeStatusFor(0)).toBe('failing')
  })
})

describe('healthRollup', () => {
  const report = (probeId: string, status: ProbeReport['status']): ProbeReport => ({
    probeId,
    target: 'x',
    status,
    latencyMs: 0,
    at: 0
  })

  it('counts an empty set as healthy-with-nothing', () => {
    expect(healthRollup([])).toEqual({ healthy: 0, flaky: 0, failing: 0, worst: 'healthy' })
  })

  it('names the worst status present', () => {
    expect(healthRollup([report('a', 'healthy'), report('b', 'flaky')]).worst).toBe('flaky')
    expect(healthRollup([report('a', 'healthy'), report('b', 'flaky'), report('c', 'failing')]).worst).toBe('failing')
    expect(healthRollup([report('a', 'healthy')]).worst).toBe('healthy')
  })
})

describe('HealthRegistry registration', () => {
  it('registers once and refuses duplicates and bad specs', () => {
    const registry = registryWithOne()
    expect(registry.ids()).toEqual(['heartbeat'])
    expect(registry.has('heartbeat')).toBe(true)
    expect(registry.spec('heartbeat')).toEqual(spec)
    expect(() => registry.register(spec)).toThrow(ResilienceArgumentError)
    expect(() => registry.register({ ...spec, id: 'bad-cadence', cadenceMs: 0 })).toThrow(ResilienceArgumentError)
    expect(() => registry.register({ ...spec, id: 'bad-timeout', timeoutMs: -1 })).toThrow(ResilienceArgumentError)
    expect(() => registry.register({ ...spec, id: '  ' })).toThrow(ResilienceArgumentError)
  })

  it('refuses unknown probes by id', () => {
    const registry = registryWithOne()
    expect(() => registry.run('nope', 0, () => true)).toThrow(UnknownIdError)
    expect(() => registry.due('nope', 0)).toThrow(UnknownIdError)
    expect(() => registry.history('nope')).toThrow(UnknownIdError)
  })
})

describe('HealthRegistry runs', () => {
  it('records a passing run and reports it healthy', () => {
    const registry = registryWithOne()
    const report = registry.run('heartbeat', 100, () => true)
    expect(report).toEqual({ probeId: 'heartbeat', target: 'runtime.heartbeat', status: 'healthy', latencyMs: 0, at: 100 })
    expect(registry.lastReport('heartbeat')).toEqual(report)
    expect(registry.reports()).toEqual([report])
    expect(registry.stats('heartbeat')).toEqual({ runs: 1, passRate: 1, lastLatencyMs: 0 })
  })

  it('honors cadence for due checks', () => {
    const registry = registryWithOne()
    expect(registry.due('heartbeat', 0)).toBe(true)
    registry.run('heartbeat', 100, () => true)
    expect(registry.due('heartbeat', 105)).toBe(false)
    expect(registry.due('heartbeat', 110)).toBe(true)
  })

  it('rolls the last five runs into the status', () => {
    const registry = registryWithOne()
    const outcomes = [true, true, true, true, false]
    outcomes.forEach((ok) => registry.run('heartbeat', 0, () => ok))
    // 4 of 5 -> exactly 0.8 -> healthy
    expect(registry.lastReport('heartbeat')?.status).toBe('healthy')
    registry.run('heartbeat', 0, () => false)
    // last five: T T T F F -> 0.6 -> flaky
    expect(registry.lastReport('heartbeat')?.status).toBe('flaky')
    registry.run('heartbeat', 0, () => false)
    registry.run('heartbeat', 0, () => false)
    // last five: T T F F F -> 0.4 -> failing
    expect(registry.lastReport('heartbeat')?.status).toBe('failing')
    expect(registry.worst()).toBe('failing')
  })

  it('keeps only the newest history entries', () => {
    const registry = registryWithOne()
    for (let i = 0; i < PROBE_HISTORY_LIMIT + 3; i++) registry.run('heartbeat', i, () => true)
    expect(registry.history('heartbeat')).toHaveLength(PROBE_HISTORY_LIMIT)
  })

  it('turns a throwing check into a failing probe with its error kept', () => {
    const registry = registryWithOne()
    const report = registry.run('heartbeat', 10, () => {
      throw new Error('probe exploded')
    })
    expect(report.status).toBe('failing')
    expect(registry.lastError('heartbeat')).toBe('probe exploded')
    registry.run('heartbeat', 11, () => true)
    expect(registry.lastError('heartbeat')).toBeNull()
  })

  it('keeps a valid latency from an object result and ignores an invalid one', () => {
    const registry = registryWithOne()
    expect(registry.run('heartbeat', 0, () => ({ ok: true, latencyMs: 42 })).latencyMs).toBe(42)
    expect(registry.run('heartbeat', 0, () => ({ ok: true, latencyMs: -1 })).latencyMs).toBe(0)
    expect(registry.run('heartbeat', 0, () => ({ ok: true, latencyMs: Number.NaN })).latencyMs).toBe(0)
  })

  it('reports only probes that have run', () => {
    const registry = registryWithOne()
    registry.register({ ...spec, id: 'second' })
    registry.run('second', 0, () => false)
    expect(registry.reports().map((report) => report.probeId)).toEqual(['second'])
    expect(registry.rollup()).toEqual({ healthy: 0, flaky: 0, failing: 1, worst: 'failing' })
  })

  it('rejects a non-finite run time', () => {
    const registry = registryWithOne()
    expect(() => registry.run('heartbeat', Number.NaN, () => true)).toThrow(ResilienceArgumentError)
  })
})
