/**
 * SelfImpulse — behavioral tests for `@main/durable/replay`.
 *
 * Replay is the determinism rule of the durable stack, so the tests pin its
 * exact disciplines: watermark skipping (idempotent re-application), open
 * transaction groups (multi-event seqs), idempotency-key dedupe across seqs,
 * typed failures for unknown/malformed events, and digest-verified
 * snapshot round-trips (including byte payloads).
 */

import { describe, expect, it } from 'vitest'
import { isSelfImpulseError, SelfImpulseError } from '@shared/sovereign'
import type { JournalFrame } from '@shared/sovereign'
import {
  applyEvent,
  applyEvents,
  framesToEvents,
  idempotencyKeyOfFrame,
  newReplayState,
  replayFrames,
  resumeFrom,
  restore,
  snapshot
} from './replay'
import type { EventHandler, ReplayEvent, ReplayRegistry } from './replay'

function frame(seq: number, kind: string, body: unknown): JournalFrame {
  return { seq, runId: 'srun_abcdefghijk', coworkerId: null, kind: kind as JournalFrame['kind'], at: '2026-01-01T00:00:00.000Z', bodyDigest: '0'.repeat(64), body, crc32: 0 }
}

function counterRegistry(): ReplayRegistry {
  const handler: EventHandler<{ by: number }> = {
    validate(raw) {
      if (typeof raw !== 'object' || raw === null || typeof (raw as { by?: unknown }).by !== 'number') {
        throw new SelfImpulseError('INVALID_INPUT', 'counter needs a numeric by')
      }
      return raw as { by: number }
    },
    apply(state, data) {
      const current = (state.data.get('count') as number | undefined) ?? 0
      state.data.set('count', current + data.by)
    }
  }
  return { increment: handler as EventHandler<never> }
}

function event(seq: number, by = 1, extra: Partial<ReplayEvent> = {}): ReplayEvent {
  return { seq, at: '2026-01-01T00:00:00.000Z', kind: 'increment', data: { by }, ...extra }
}

describe('applyEvent', () => {
  it('applies fresh events and skips replayed ones at or below the watermark', () => {
    const state = newReplayState()
    const registry = counterRegistry()
    expect(applyEvent(state, event(1), registry).status).toBe('applied')
    expect(applyEvent(state, event(1), registry).status).toBe('skipped-watermark')
    expect(applyEvent(state, event(2, 5), registry).status).toBe('applied')
    expect(state.data.get('count')).toBe(6)
    expect(state.watermark).toBe(2)
    expect(resumeFrom(state)).toBe(3)
  })

  it('applies every event of an open transaction group sharing one seq', () => {
    const state = newReplayState()
    const registry = counterRegistry()
    state.openSeq(1)
    expect(applyEvent(state, event(1, 2), registry).status).toBe('applied')
    // Second event of the same group: seq == watermark but the group is open.
    expect(applyEvent(state, event(1, 3), registry).status).toBe('applied')
    state.closeSeq()
    // Closed group replays skip.
    expect(applyEvent(state, event(1, 4), registry).status).toBe('skipped-watermark')
    expect(state.data.get('count')).toBe(5)
  })

  it('dedupes by idempotency key even under a different seq', () => {
    const state = newReplayState()
    const registry = counterRegistry()
    applyEvent(state, event(1, 1, { idempotencyKey: 'effect-1' }), registry)
    const result = applyEvent(state, event(2, 10, { idempotencyKey: 'effect-1' }), registry)
    expect(result.status).toBe('skipped-idempotency-key')
    expect(state.data.get('count')).toBe(1)
    expect(state.watermark).toBe(1)
  })

  it('bounds remembered idempotency keys, evicting the oldest', () => {
    const state = newReplayState(0, 2)
    const registry = counterRegistry()
    applyEvent(state, event(1, 1, { idempotencyKey: 'a' }), registry)
    applyEvent(state, event(2, 1, { idempotencyKey: 'b' }), registry)
    applyEvent(state, event(3, 1, { idempotencyKey: 'c' }), registry)
    expect([...state.idempotencyKeys].sort()).toEqual(['b', 'c'])
  })

  it('fails typed on unknown kinds and rejected payloads, before mutating state', () => {
    const state = newReplayState()
    const registry = counterRegistry()
    for (const bad of [
      { ...event(1), kind: 'nope' },
      { ...event(1), data: { by: 'many' } },
      { ...event(0) },
      { ...event(1), kind: '' }
    ]) {
      try {
        applyEvent(state, bad as ReplayEvent, registry)
        expect.unreachable('should have thrown')
      } catch (e) {
        expect(isSelfImpulseError(e)).toBe(true)
      }
    }
    expect(state.watermark).toBe(0)
    expect(state.data.size).toBe(0)
  })
})

describe('applyEvents', () => {
  it('applies a transaction group and skips a replay of it', () => {
    const state = newReplayState()
    const registry = counterRegistry()
    const group = [event(1, 1), event(1, 2), event(2, 3)]
    const first = applyEvents(state, group, registry)
    expect(first).toEqual({ applied: 3, skipped: 0, lastSeq: 2 })
    const again = applyEvents(state, group, registry)
    expect(again.applied).toBe(0)
    expect(again.skipped).toBe(3)
    expect(state.data.get('count')).toBe(6)
  })
})

describe('journal frames', () => {
  it('projects frames to events and derives idempotency keys from record bodies', () => {
    const frames = [frame(1, 'tool_call', { tool: 'x' }), frame(2, 'tool_result', { idempotencyKey: 'k-2' })]
    expect(idempotencyKeyOfFrame(frames[0])).toBeUndefined()
    const events = framesToEvents(frames)
    expect(events.map((e) => e.seq)).toEqual([1, 2])
    expect(events[1].idempotencyKey).toBe('k-2')
    expect(events[0].kind).toBe('tool_call')
  })

  it('replays a run into state, resumable from a watermark', () => {
    const frames = [frame(1, 'increment', { by: 2 }), frame(2, 'increment', { by: 3 })]
    const registry = counterRegistry()
    const first = replayFrames(frames, registry)
    expect(first.state.data.get('count')).toBe(5)
    const replay = replayFrames(frames, registry, { state: first.state })
    expect(replay.applied).toBe(0)
    expect(replay.skipped).toBe(2)
    expect(first.state.data.get('count')).toBe(5)
  })
})

describe('snapshots', () => {
  it('round-trips state including byte values, with a verified digest', () => {
    const state = newReplayState()
    state.data.set('text', 'hello')
    state.data.set('bytes', new Uint8Array([0, 1, 2, 255]))
    state.data.set('nested', { list: [1, { deep: true }] })
    state.watermark = 9
    state.noteIdempotencyKey('k')
    const snap = snapshot(state)
    expect(snap.digest).toMatch(/^[0-9a-f]{64}$/)
    const restored = restore(snap)
    expect(restored.watermark).toBe(9)
    expect(restored.data.get('text')).toBe('hello')
    expect([...(restored.data.get('bytes') as Uint8Array)]).toEqual([0, 1, 2, 255])
    expect(restored.data.get('nested')).toEqual({ list: [1, { deep: true }] })
    expect([...restored.idempotencyKeys]).toEqual(['k'])
  })

  it('rejects a tampered snapshot instead of trusting it', () => {
    const state = newReplayState()
    state.data.set('a', 1)
    const snap = snapshot(state)
    const tampered = { ...snap, data: { ...snap.data, a: 2 } }
    expect(() => restore(tampered)).toThrow(/digest mismatch/)
  })
})
