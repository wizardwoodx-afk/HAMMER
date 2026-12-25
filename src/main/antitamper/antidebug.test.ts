import { describe, expect, it } from 'vitest'
import { SelfImpulseError } from '@shared/contracts'
import {
  IntegrityPolicy,
  StackDepthMonitor,
  TimingDetector,
  detectInspectorFlags,
  detectNodeOptions,
  detectRunAsNode,
  scanEnvironment,
  createAntidebugRuntime
} from './antidebug'

describe('environment detectors', () => {
  it('finds inspector flags in argv', () => {
    expect(detectInspectorFlags(['app.exe', '--inspect'])).toHaveLength(1)
    expect(detectInspectorFlags(['app.exe', '--inspect-brk=9229'])).toHaveLength(1)
    expect(detectInspectorFlags(['app.exe', '--remote-debugging-port=9222'])).toHaveLength(1)
    expect(detectInspectorFlags(['app.exe', '--enable-logging'])).toHaveLength(0)
    expect(detectInspectorFlags(['--inspect'])[0]?.confidence).toBe(0.95)
  })

  it('finds inspector flags smuggled through NODE_OPTIONS', () => {
    expect(detectNodeOptions('--max-old-space-size=4096 --inspect-brk')).toHaveLength(1)
    expect(detectNodeOptions('--enable-source-maps')).toHaveLength(0)
    expect(detectNodeOptions(undefined)).toHaveLength(0)
  })

  it('detects ELECTRON_RUN_AS_NODE with the documented exceptions', () => {
    expect(detectRunAsNode({ ELECTRON_RUN_AS_NODE: '1' })).toHaveLength(1)
    expect(detectRunAsNode({ ELECTRON_RUN_AS_NODE: '' })[0]?.confidence).toBe(0.5)
    expect(detectRunAsNode({ ELECTRON_RUN_AS_NODE: '1' }, { allowRunAsNode: true })).toHaveLength(0)
    expect(detectRunAsNode({})).toHaveLength(0)
  })

  it('sweeps an injected environment in one call', () => {
    const findings = scanEnvironment({
      getArgv: () => ['app.exe', '--inspect'],
      getEnv: () => ({ NODE_OPTIONS: '--inspect-brk', ELECTRON_RUN_AS_NODE: '1' })
    })
    expect(findings.map((finding) => finding.kind).sort()).toEqual([
      'inspector-flag',
      'node-options',
      'run-as-node'
    ])
  })
})

describe('TimingDetector', () => {
  it('flags a spike against a calibrated baseline', () => {
    const ticks = [0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1000]
    let cursor = 0
    const detector = new TimingDetector({
      now: () => ticks[cursor++] ?? 1001,
      work: () => {},
      calibrateSamples: 4,
      warmup: 2
    })
    const finding = detector.check()
    expect(finding?.kind).toBe('timing-erratic')
    expect(finding?.confidence).toBeGreaterThanOrEqual(0.7)
    expect(finding?.detail).toContain('1000.00ms')
  })

  it('stays quiet on steady samples', () => {
    let value = 0
    const detector = new TimingDetector({
      now: () => value,
      work: () => {
        value += 1
      },
      calibrateSamples: 4,
      warmup: 1
    })
    expect(detector.check()).toBeNull()
  })

  it('rejects out-of-range configuration', () => {
    expect(() => new TimingDetector({ calibrateSamples: -1 })).toThrow(SelfImpulseError)
    expect(() => new TimingDetector({ alpha: 0 })).toThrow(SelfImpulseError)
  })
})

describe('StackDepthMonitor', () => {
  it('flags drift past the threshold and stays quiet inside it', () => {
    const depths = [100, 100, 100, 110, 200]
    let cursor = 0
    const monitor = new StackDepthMonitor({ probe: () => depths[cursor++] ?? 200 })
    expect(monitor.check()).toBeNull()
    const finding = monitor.check()
    expect(finding?.kind).toBe('stack-depth-anomaly')
    expect(finding?.confidence).toBeGreaterThan(0.5)
  })
})

describe('IntegrityPolicy', () => {
  it('maps confidence to actions and trips the canary', () => {
    const trips: Array<{ id: string; context?: Readonly<Record<string, unknown>> }> = []
    const lockdowns: string[] = []
    const policy = new IntegrityPolicy({
      tripCanary: (id, context) => trips.push({ id, context }),
      onLockdown: (finding) => lockdowns.push(finding.kind)
    })
    const base = { detail: 'probe', at: new Date().toISOString() }
    expect(policy.report({ ...base, kind: 'inspector-flag', confidence: 0.4 })).toBe('report')
    expect(policy.report({ ...base, kind: 'inspector-flag', confidence: 0.8 })).toBe('trip')
    expect(policy.report({ ...base, kind: 'node-options', confidence: 0.95 })).toBe('lockdown')
    expect(trips.map((trip) => trip.id)).toEqual(['can_watchdog_debugger', 'can_watchdog_debugger'])
    expect(lockdowns).toEqual(['node-options'])
  })

  it('escalates repeated sub-threshold findings of one kind', () => {
    const policy = new IntegrityPolicy({ tripConfidence: 0.7, repeatsToEscalate: 3 })
    const base = { kind: 'timing-erratic', detail: 'jitter', at: new Date().toISOString() } as const
    expect(policy.report({ ...base, confidence: 0.5 })).toBe('report')
    expect(policy.report({ ...base, confidence: 0.5 })).toBe('report')
    // 3rd repeat: one bump -> 0.65, still below the trip line.
    expect(policy.report({ ...base, confidence: 0.5 })).toBe('report')
    // 4th repeat: two bumps -> 0.8 -> trip.
    expect(policy.report({ ...base, confidence: 0.5 })).toBe('trip')
    // 5th repeat: three bumps -> 0.95 -> lockdown.
    expect(policy.report({ ...base, confidence: 0.5 })).toBe('lockdown')
    expect(policy.kindRepeatCount('timing-erratic')).toBe(5)
  })

  it('rejects a lockdown threshold below the trip threshold', () => {
    expect(() => new IntegrityPolicy({ tripConfidence: 0.9, lockdownConfidence: 0.5 })).toThrow(
      SelfImpulseError
    )
  })

  it('reports environment findings through the policy', () => {
    const policy = new IntegrityPolicy()
    const actions = policy.reportEnvironment({
      getArgv: () => ['--inspect'],
      getEnv: () => ({})
    })
    expect(actions).toEqual(['lockdown'])
  })
})

describe('runtime', () => {
  it('sweeps detectors and routes findings through the policy', () => {
    const runtime = createAntidebugRuntime({
      envScan: { getArgv: () => ['--inspect'], getEnv: () => ({}) },
      runInitialScan: true,
      timing: {
        now: (() => {
          const ticks = [0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1000]
          let cursor = 0
          return () => ticks[cursor++] ?? 1001
        })(),
        work: () => {},
        calibrateSamples: 4,
        warmup: 2
      },
      stack: { probe: (() => {
        let calls = 0
        return () => (calls++ < 3 ? 100 : 100)
      })() }
    })
    const findings = runtime.sweep()
    expect(findings.map((finding) => finding.kind)).toContain('inspector-flag')
    expect(findings.map((finding) => finding.kind)).toContain('timing-erratic')
    expect(runtime.policy.findings().length).toBeGreaterThanOrEqual(2)
  })
})
