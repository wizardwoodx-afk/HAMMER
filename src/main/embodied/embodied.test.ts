/**
 * The composed embodied agent: gate + instant table + loop wired together,
 * with the session surface (mode, kill switch, audit trail, idle) exposed to
 * the composition root.
 */
import { describe, expect, it } from 'vitest'
import { EmbodiedAgent } from './embodied'
import { ScriptedDecider, ScriptedPlannerProvider } from './providers'
import { RecordingSink, manualClock, memoryFs } from './testSupport'

function agent(): { a: EmbodiedAgent; sink: RecordingSink } {
  const sink = new RecordingSink()
  const a = new EmbodiedAgent({
    fs: memoryFs(),
    sessionDir: 'session',
    provider: new ScriptedPlannerProvider(['click 1 1\n']),
    decider: new ScriptedDecider([{ score: 1 }]),
    sink,
    appKind: () => 'editor',
    appName: () => 'Editor',
    clock: manualClock(),
  })
  return { a, sink }
}

describe('EmbodiedAgent', () => {
  it('composes the gate, instant table and loop', async () => {
    const { a, sink } = agent()
    expect(await a.setMode('drive')).toEqual({ ok: true, value: 'drive' })
    expect(a.sessionSnapshot().mode).toBe('drive')
    expect(a.instantMatch('scroll down', 'editor')?.kind).toBe('lines')

    const res = await a.submitUtterance({ text: 'scroll down', spoken: false, now: 1 })
    expect(res.ok).toBe(true)
    expect(sink.calls[0]?.name).toBe('scroll')
    expect(await a.auditTrail()).toHaveLength(1)
    await a.whenIdle()
  })

  it('freezes acting on emergency stop until cleared', async () => {
    const { a, sink } = agent()
    await a.setMode('drive')
    await a.emergencyStop(10)
    const refused = await a.submitUtterance({ text: 'scroll down', spoken: false, now: 11 })
    expect(refused.ok).toBe(false)
    if (refused.ok === false) expect(refused.code).toBe('EMBODIED_STOPPED')
    expect(sink.calls).toHaveLength(0)

    await a.clearEmergencyStop(12)
    const resumed = await a.submitUtterance({ text: 'scroll down', spoken: false, now: 13 })
    expect(resumed.ok).toBe(true)
    expect(sink.calls).toHaveLength(1)
  })

  it('reports a fresh session as not corrupt', () => {
    const { a } = agent()
    expect(a.sessionWasCorruptOnLoad()).toBe(false)
  })
})
