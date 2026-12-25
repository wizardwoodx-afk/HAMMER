/**
 * The bridge between engine events and the shared systems runtime.
 *
 * Pinned here: the one genuine event-to-operation mapping, the two ways a
 * bridge can fail without reaching the renderer, and that events with no
 * usable fields are ignored rather than guessed into a request.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RunEventEnvelope } from '@co-think/contracts'
import { COTHINK_IPC } from '@shared/cothink'
import { observeCoThinkEvent } from './liveBridge'
import { handleCoThinkEngineEvent, setCoThinkEventTarget } from './service'

const SUMMARY = 'the build finished with a clean result'

function observationEvent(summary: string = SUMMARY): RunEventEnvelope<'observation.recorded'> {
  return {
    eventId: 'evt_observation_1',
    runId: 'run_1',
    seq: 7,
    type: 'observation.recorded',
    schemaVersion: 1,
    recordedAt: '2026-11-20T10:00:00.000Z',
    payload: {
      invocationId: 'inv_1',
      actionId: 'act_1',
      trustClass: 'tool-observation',
      summary,
      truncated: false,
      evidenceDigests: []
    }
  }
}

afterEach(() => {
  setCoThinkEventTarget(null)
  vi.restoreAllMocks()
})

describe('observeCoThinkEvent', () => {
  it('forwards a recorded observation as a bounded surface fact', async () => {
    const run = vi.fn().mockResolvedValue({ ok: true })
    await observeCoThinkEvent(observationEvent(), { run })

    expect(run).toHaveBeenCalledTimes(1)
    expect(run).toHaveBeenCalledWith({
      op: 'surfaces.write',
      input: { kind: 'fact', statement: SUMMARY, source: 'capture' }
    })
  })

  it('bounds an overlong statement instead of inventing or dropping it', async () => {
    const run = vi.fn().mockResolvedValue({ ok: true })
    const long = `  ${'x'.repeat(2_050)}  `
    await observeCoThinkEvent(observationEvent(long), { run })

    const request = run.mock.calls[0]![0] as { input: { statement: string } }
    expect(request.input.statement).toHaveLength(2_000)
    expect(request.input.statement).toBe('x'.repeat(2_000))
  })

  it('contains a synchronous runtime failure with a fixed warning', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const run = vi.fn(() => { throw new Error('runtime down') })

    await expect(observeCoThinkEvent(observationEvent(), { run })).resolves.toBeUndefined()
    expect(warn).toHaveBeenCalledWith('[cothink] systems observation failed for surfaces.write')
    expect(JSON.stringify(warn.mock.calls)).not.toContain(SUMMARY)
  })

  it('contains a rejected runtime call with a fixed warning', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const run = vi.fn().mockRejectedValue(new Error('runtime down'))

    await expect(observeCoThinkEvent(observationEvent(), { run })).resolves.toBeUndefined()
    expect(warn).toHaveBeenCalled()
    expect(JSON.stringify(warn.mock.calls)).not.toContain(SUMMARY)
  })

  it('ignores events whose fields map to no operation', async () => {
    const run = vi.fn().mockResolvedValue({ ok: true })
    const unrelated: RunEventEnvelope = {
      eventId: 'evt_skill_1',
      runId: 'run_1',
      seq: 8,
      type: 'skill.loaded',
      schemaVersion: 1,
      recordedAt: '2026-11-20T10:00:00.000Z',
      payload: {
        skillId: 'skill_1',
        name: 'a skill',
        contentHash: 'hash_1',
        source: 'builtin',
        trustNote: 'a note'
      }
    }
    await observeCoThinkEvent(unrelated, { run })
    await observeCoThinkEvent({ type: 'not-an-event', payload: {} } as never, { run })
    await observeCoThinkEvent(observationEvent('   '), { run })

    expect(run).not.toHaveBeenCalled()
  })
})

describe('engine event push', () => {
  it('a bridge failure does not stop the renderer push', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const send = vi.fn()
    setCoThinkEventTarget({ isDestroyed: () => false, send } as never)

    expect(() => handleCoThinkEngineEvent(observationEvent(), () => {
      throw new Error('bridge down')
    })).not.toThrow()

    expect(send).toHaveBeenCalledTimes(1)
    expect(send).toHaveBeenCalledWith(
      COTHINK_IPC.event,
      expect.objectContaining({ kind: 'run-event', runId: 'run_1' })
    )
    expect(warn).toHaveBeenCalledWith('[cothink] systems bridge failed')
    expect(JSON.stringify(warn.mock.calls)).not.toContain(SUMMARY)
  })

  it('contains an async bridge rejection instead of leaking an unhandled rejection', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const send = vi.fn()
    setCoThinkEventTarget({ isDestroyed: () => false, send } as never)
    const unhandled: unknown[] = []
    const onUnhandled = (reason: unknown): void => {
      unhandled.push(reason)
    }
    process.on('unhandledRejection', onUnhandled)
    try {
      handleCoThinkEngineEvent(observationEvent(), () => Promise.reject(new Error('async bridge down')))
      await new Promise((resolve) => setTimeout(resolve, 10))
      expect(unhandled).toHaveLength(0)
      expect(warn).toHaveBeenCalledWith('[cothink] systems bridge failed')
      expect(send).toHaveBeenCalledTimes(1)
    } finally {
      process.off('unhandledRejection', onUnhandled)
    }
  })

  it('a renderer push failure does not escape the event handler', () => {
    setCoThinkEventTarget({
      isDestroyed: () => false,
      send: () => {
        throw new Error('webContents destroyed mid-send')
      }
    } as never)
    expect(() => handleCoThinkEngineEvent(observationEvent(), () => {})).not.toThrow()
  })
})
