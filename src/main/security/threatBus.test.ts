import { describe, expect, it } from 'vitest'
import { ManualClock } from './clock'
import { CorrelationEngine, ThreatBus, type SecurityEvent } from './threatBus'

describe('ThreatBus', () => {
  it('dispatches to matching subscribers only', () => {
    const bus = new ThreatBus({ clock: new ManualClock(1000) })
    const all: SecurityEvent[] = []
    const serious: SecurityEvent[] = []
    bus.subscribe({}, (event) => all.push(event))
    bus.subscribe({ kinds: ['tamper'], minSeverity: 50 }, (event) => serious.push(event))
    bus.publish({ kind: 'rate-limited', severity: 30, subject: 'ip:1' })
    bus.publish({ kind: 'tamper', severity: 20, subject: 'host:1' })
    bus.publish({ kind: 'tamper', severity: 90, subject: 'host:1' })
    expect(all.map((event) => event.kind)).toEqual(['rate-limited', 'tamper', 'tamper'])
    expect(serious).toHaveLength(1)
    expect(serious[0]?.severity).toBe(90)
    expect(serious[0]?.at).toBe(1000)
    expect(bus.published).toBe(3)
  })

  it('redacts secret-shaped evidence before dispatch', () => {
    const bus = new ThreatBus()
    const seen: SecurityEvent[] = []
    bus.subscribe({}, (event) => seen.push(event))
    bus.publish({
      kind: 'secret-detected',
      severity: 80,
      subject: 'tool:web_fetch',
      evidence: 'leaked key sk-ant-api03-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA and bearer abcdefghijklmnopqrstuvwxyz123456'
    })
    expect(seen[0]?.evidence).not.toContain('sk-ant-api03-AAAA')
    expect(seen[0]?.evidence).toContain('[REDACTED')
  })

  it('applies an extra redactor after the built-in pass', () => {
    const bus = new ThreatBus({ redactor: (text) => text.replace(/customer-\d+/g, '[customer]') })
    let evidence = ''
    bus.subscribe({}, (event) => {
      evidence = event.evidence
    })
    bus.publish({ kind: 'custom', severity: 1, subject: 's', evidence: 'customer-42 said hi' })
    expect(evidence).toBe('[customer] said hi')
  })

  it('isolates listener and sink failures', async () => {
    const errors: Array<{ source: string; message: string }> = []
    const bus = new ThreatBus({
      auditSink: {
        write: async () => {
          throw new Error('sink down')
        }
      },
      onError: (error, source) => errors.push({ source, message: (error as Error).message })
    })
    bus.subscribe({}, () => {
      throw new Error('listener broke')
    })
    bus.publish({ kind: 'anomaly', severity: 10, subject: 'run:1' })
    await Promise.resolve()
    await Promise.resolve()
    expect(errors).toEqual([
      { source: 'listener', message: 'listener broke' },
      { source: 'sink', message: 'sink down' }
    ])
  })

  it('clamps severity and rejects malformed events', () => {
    const bus = new ThreatBus()
    expect(bus.publish({ kind: 'custom', severity: 250, subject: 's' }).severity).toBe(100)
    expect(bus.publish({ kind: 'custom', severity: -5, subject: 's' }).severity).toBe(0)
    expect(() => bus.publish({ kind: 'custom', severity: 1, subject: '' })).toThrow(/subject/)
    expect(() => bus.publish({ severity: 1, subject: 's' } as never)).toThrow(/kind/)
    expect(() => bus.publish({ kind: 'custom', severity: Number.NaN, subject: 's' })).toThrow(/severity/)
    expect(() => bus.subscribe({}, 42 as never)).toThrow(/listener/)
  })
})

describe('CorrelationEngine', () => {
  const rule = {
    id: 'auth-burst',
    kinds: ['auth-flood'] as const,
    windowMs: 1000,
    threshold: 3,
    action: 'escalate'
  }

  function event(kind: SecurityEvent['kind'], subject: string, at: number): SecurityEvent {
    return { id: `e${at}`, kind, severity: 50, subject, at, evidence: '' }
  }

  it('fires when a threshold is reached inside the window and re-arms', () => {
    const clock = new ManualClock(0)
    const engine = new CorrelationEngine([{ ...rule, kinds: [...rule.kinds] }], { clock })
    const fired: string[] = []
    engine.onTrigger((trigger) => fired.push(trigger.ruleId))
    expect(engine.observe(event('auth-flood', 'ip:1', 0))).toHaveLength(0)
    expect(engine.observe(event('auth-flood', 'ip:1', 100))).toHaveLength(0)
    const triggers = engine.observe(event('auth-flood', 'ip:1', 200))
    expect(triggers).toHaveLength(1)
    expect(triggers[0]).toMatchObject({ ruleId: 'auth-burst', subject: 'ip:1', count: 3, action: 'escalate' })
    expect(fired).toEqual(['auth-burst'])
    // Re-armed: one more event is not a trigger.
    expect(engine.observe(event('auth-flood', 'ip:1', 300))).toHaveLength(0)
  })

  it('expires old stamps outside the window', () => {
    const engine = new CorrelationEngine([{ ...rule, kinds: [...rule.kinds] }], { clock: new ManualClock(0) })
    engine.observe(event('auth-flood', 'ip:1', 0))
    engine.observe(event('auth-flood', 'ip:1', 100))
    expect(engine.observe(event('auth-flood', 'ip:1', 2000))).toHaveLength(0)
  })

  it('separates windows per subject and honors a subject filter', () => {
    const engine = new CorrelationEngine(
      [{ id: 'one-subject', kinds: ['tamper'], subject: 'host:a', windowMs: 100, threshold: 2 }],
      { clock: new ManualClock(0) }
    )
    engine.observe(event('tamper', 'host:b', 0))
    engine.observe(event('tamper', 'host:b', 1))
    expect(engine.countFor('one-subject', 'host:b')).toBe(0)
    engine.observe(event('tamper', 'host:a', 2))
    expect(engine.observe(event('tamper', 'host:a', 3))).toHaveLength(1)
  })

  it('sweeps idle windows', () => {
    const clock = new ManualClock(0)
    const engine = new CorrelationEngine([{ ...rule, kinds: [...rule.kinds] }], { clock, ttlMs: 500 })
    engine.observe(event('auth-flood', 'ip:1', 0))
    expect(engine.trackedWindows()).toBe(1)
    clock.advance(501)
    expect(engine.sweep()).toBe(1)
    expect(engine.trackedWindows()).toBe(0)
  })

  it('rejects malformed rule sets', () => {
    expect(() => new CorrelationEngine([])).toThrow(/non-empty/)
    expect(() => new CorrelationEngine([{ ...rule, kinds: [...rule.kinds] }, { ...rule, kinds: [...rule.kinds] }])).toThrow(/unique/)
    expect(() => new CorrelationEngine([{ ...rule, kinds: [] }])).toThrow(/kind/)
    expect(() => new CorrelationEngine([{ ...rule, kinds: [...rule.kinds], windowMs: 0 }])).toThrow(/windowMs/)
    expect(() => new CorrelationEngine([{ ...rule, kinds: [...rule.kinds], threshold: 0 }])).toThrow(/threshold/)
  })
})
