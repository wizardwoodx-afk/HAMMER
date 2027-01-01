import { describe, expect, it } from 'vitest'
import { TriggerBus } from './bus'
import type { TriggerEvent } from './types'

/** Deterministic fake clock: time only moves when the test moves it. */
function fakeClock(startMs = 1_762_180_000_000) {
  let t = startMs
  return {
    now: () => t,
    advance: (ms: number) => {
      t += ms
    },
    set: (ms: number) => {
      t = ms
    }
  }
}

function seqIds() {
  let n = 0
  return () => `trg_${(n += 1)}`
}

describe('proactive TriggerBus', () => {
  it('delivers a published wake to subscribers of its kind only', () => {
    const clock = fakeClock()
    const bus = new TriggerBus({ now: clock.now, idFactory: seqIds() })
    const heartbeats: TriggerEvent[] = []
    const everything: TriggerEvent[] = []
    bus.subscribe('heartbeat', (event) => heartbeats.push(event))
    bus.subscribe(undefined, (event) => everything.push(event))

    const event = bus.publish({ kind: 'heartbeat' })
    expect(event).not.toBeNull()
    expect(heartbeats).toHaveLength(1)
    expect(everything).toHaveLength(1)

    bus.publish({ kind: 'file_change', workspacePath: 'C:/work/a' })
    expect(heartbeats).toHaveLength(1)
    expect(everything).toHaveLength(2)
  })

  it('swallows a wake with the same key inside its cooldown and counts the drop', () => {
    const clock = fakeClock()
    const bus = new TriggerBus({ now: clock.now, idFactory: seqIds() })
    let seen = 0
    bus.subscribe('heartbeat', () => {
      seen += 1
    })

    expect(bus.publish({ kind: 'heartbeat', key: 'beat', cooldownMs: 5_000 })).not.toBeNull()
    clock.advance(2_000)
    expect(bus.publish({ kind: 'heartbeat', key: 'beat', cooldownMs: 5_000 })).toBeNull()
    expect(seen).toBe(1)
    expect(bus.droppedCount()).toBe(1)

    clock.advance(4_000) // now 6s after the first
    expect(bus.publish({ kind: 'heartbeat', key: 'beat', cooldownMs: 5_000 })).not.toBeNull()
    expect(seen).toBe(2)
  })

  it('derives distinct default keys per task/folder so one storm does not silence all wakes', () => {
    const clock = fakeClock()
    const bus = new TriggerBus({ now: clock.now, idFactory: seqIds() })
    const seen: TriggerEvent[] = []
    bus.subscribe('task_event', (event) => seen.push(event))

    expect(bus.publish({ kind: 'task_event', taskId: 'task_a', cooldownMs: 60_000 })).not.toBeNull()
    expect(bus.publish({ kind: 'task_event', taskId: 'task_b', cooldownMs: 60_000 })).not.toBeNull()
    expect(bus.publish({ kind: 'task_event', taskId: 'task_a', cooldownMs: 60_000 })).toBeNull()
    expect(seen).toHaveLength(2)
  })

  it('unsubscribe detaches exactly one handler', () => {
    const clock = fakeClock()
    const bus = new TriggerBus({ now: clock.now, idFactory: seqIds() })
    let a = 0
    let b = 0
    const offA = bus.subscribe('schedule_tick', () => {
      a += 1
    })
    bus.subscribe('schedule_tick', () => {
      b += 1
    })
    offA()
    bus.publish({ kind: 'schedule_tick', key: `k${b}` })
    expect(a).toBe(0)
    expect(b).toBe(1)
  })

  it('a throwing handler does not stop the other handlers', () => {
    const clock = fakeClock()
    const bus = new TriggerBus({ now: clock.now, idFactory: seqIds() })
    let survivors = 0
    bus.subscribe('file_change', () => {
      throw new Error('handler blew up')
    })
    bus.subscribe('file_change', () => {
      survivors += 1
    })
    expect(() => bus.publish({ kind: 'file_change', workspacePath: 'C:/x' })).not.toThrow()
    expect(survivors).toBe(1)
  })

  it('evicts the oldest debounce keys past the cap instead of growing forever', () => {
    const clock = fakeClock()
    const bus = new TriggerBus({ now: clock.now, idFactory: seqIds(), maxKeys: 4 })
    for (let i = 0; i < 10; i += 1) {
      bus.publish({ kind: 'file_change', key: `k${i}`, cooldownMs: 60_000 })
    }
    // k0 was evicted, so it is a fresh wake again despite the cooldown.
    expect(bus.publish({ kind: 'file_change', key: 'k0', cooldownMs: 60_000 })).not.toBeNull()
    // k9 was the last written, so it is still inside its cooldown.
    expect(bus.publish({ kind: 'file_change', key: 'k9', cooldownMs: 60_000 })).toBeNull()
  })
})
