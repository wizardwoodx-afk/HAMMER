/**
 * Routine Bridge contract: a real `TeammateRoutines` on a temp root, driven
 * by an injected clock. One schedule firing produces exactly one `system`
 * handoff with the routine's identity in its payload; the once-per-minute
 * dedupe inside `dueRoutines` means a second poll in the same minute fires
 * nothing and the next minute fires again; manual and event routines are
 * never due; listener and diary failures never lose a created handoff;
 * and the interval timer polls (and survives failed polls) until stopped.
 * Tmp-dir backed; no profile touched.
 */
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  RoutineBridge,
  RoutineBridgeError,
  createRoutineBridge,
  type RoutineBridgeDeps,
  type RoutineFired
} from './routineBridge'
import { TeammateRoutines } from './teammateRoutines'

afterEach(() => {
  vi.restoreAllMocks()
})

function makeHarness(
  deps?: Pick<RoutineBridgeDeps, 'logWork' | 'onFire'>,
  opts?: { intervalMs?: number }
) {
  const dir = mkdtempSync(join(tmpdir(), 'si-routine-bridge-'))
  let current = new Date(2026, 0, 5, 12, 0, 0)
  const routines = new TeammateRoutines({ rootDir: dir })
  const bridge = new RoutineBridge(
    {
      routines,
      ...(deps?.logWork ? { logWork: deps.logWork } : {}),
      ...(deps?.onFire ? { onFire: deps.onFire } : {}),
      now: () => new Date(current.getTime())
    },
    opts
  )
  return {
    dir,
    routines,
    bridge,
    advance(ms: number) {
      current = new Date(current.getTime() + ms)
    }
  }
}

async function scheduleRoutine(
  routines: TeammateRoutines,
  teammateId: string,
  name: string
) {
  return routines.createRoutine({
    teammateId,
    name,
    trigger: { kind: 'schedule', cron: '* * * * *', timezone: '' }
  })
}

async function waitFor(predicate: () => boolean, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!predicate()) {
    if (Date.now() > deadline) {
      throw new Error(`Timed out after ${timeoutMs}ms waiting for the condition.`)
    }
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

describe('RoutineBridge.checkNow', () => {
  it('fires one system handoff per due schedule routine, with the routine payload', async () => {
    const { routines, bridge } = makeHarness()
    const routine = await scheduleRoutine(routines, 'mate-1', 'Morning Check')

    const fired = await bridge.checkNow()

    expect(fired).toHaveLength(1)
    expect(fired[0]!.routine.id).toBe(routine.id)
    expect(fired[0]!.handoff).toMatchObject({
      fromTeammateId: 'system',
      toTeammateId: 'mate-1',
      task: 'Routine due: Morning Check',
      status: 'pending',
      payload: {
        routineId: routine.id,
        routineName: 'Morning Check',
        trigger: { kind: 'schedule', cron: '* * * * *', timezone: '' }
      }
    })

    const pending = await routines.pendingHandoffs('mate-1')
    expect(pending).toHaveLength(1)
    expect(pending[0]!.id).toBe(fired[0]!.handoff.id)
  })

  it('fires nothing twice in the same minute, then fires again the next minute', async () => {
    const { routines, bridge, advance } = makeHarness()
    await scheduleRoutine(routines, 'mate-1', 'Morning Check')

    expect(await bridge.checkNow()).toHaveLength(1)
    expect(await bridge.checkNow()).toEqual([])
    expect(await routines.pendingHandoffs('mate-1')).toHaveLength(1)

    advance(61_000)
    const refired = await bridge.checkNow()
    expect(refired).toHaveLength(1)
    expect(refired[0]!.routine.name).toBe('Morning Check')
    expect(await routines.pendingHandoffs('mate-1')).toHaveLength(2)
  })

  it('never fires manual or event routines', async () => {
    const { routines, bridge } = makeHarness()
    await routines.createRoutine({
      teammateId: 'mate-manual',
      name: 'Manual Kickoff',
      trigger: { kind: 'manual' }
    })
    await routines.createRoutine({
      teammateId: 'mate-event',
      name: 'Inbox Watch',
      trigger: { kind: 'event', event: 'inbox.arrived' }
    })
    await scheduleRoutine(routines, 'mate-sched', 'Hourly Sweep')

    const fired = await bridge.checkNow()

    expect(fired).toHaveLength(1)
    expect(fired[0]!.routine.teammateId).toBe('mate-sched')
    expect(await routines.pendingHandoffs('mate-manual')).toEqual([])
    expect(await routines.pendingHandoffs('mate-event')).toEqual([])
    expect(await routines.pendingHandoffs('mate-sched')).toHaveLength(1)
  })

  it('invokes onFire once per fired routine, with the routine and its handoff', async () => {
    const seen: RoutineFired[] = []
    const { routines, bridge } = makeHarness({
      onFire: (fired) => {
        seen.push(fired)
      }
    })
    const routine = await scheduleRoutine(routines, 'mate-1', 'Morning Check')

    const fired = await bridge.checkNow()

    expect(seen).toHaveLength(1)
    expect(seen[0]).toBe(fired[0])
    expect(seen[0]!.routine.id).toBe(routine.id)
    expect(seen[0]!.handoff.toTeammateId).toBe('mate-1')
    expect(seen[0]!.handoff.task).toBe('Routine due: Morning Check')
  })

  it('invokes logWork best-effort: a throwing diary never fails the check', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const logWork = vi.fn(async () => {
      throw new Error('diary unavailable')
    })
    const { routines, bridge } = makeHarness({ logWork })
    await scheduleRoutine(routines, 'mate-1', 'Morning Check')

    const fired = await bridge.checkNow()

    expect(fired).toHaveLength(1)
    expect(logWork).toHaveBeenCalledTimes(1)
    expect(logWork).toHaveBeenCalledWith('mate-1', 'Routine fired: Morning Check')
    expect(warn).toHaveBeenCalled()
    expect(await routines.pendingHandoffs('mate-1')).toHaveLength(1)
  })

  it('records the diary entry when logWork succeeds', async () => {
    const logWork = vi.fn()
    const { routines, bridge } = makeHarness({ logWork })
    await scheduleRoutine(routines, 'mate-1', 'Morning Check')

    const fired = await bridge.checkNow()

    expect(fired).toHaveLength(1)
    expect(logWork).toHaveBeenCalledWith('mate-1', 'Routine fired: Morning Check')
  })

  it('a handoff failure for one routine is logged and does not stop the others', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const { routines, bridge } = makeHarness()
    await scheduleRoutine(routines, 'mate-a', 'First Routine')
    await scheduleRoutine(routines, 'mate-b', 'Second Routine')
    const realHandoff = routines.handoff.bind(routines)
    vi.spyOn(routines, 'handoff').mockImplementation(async (input) => {
      if (input.toTeammateId === 'mate-a') throw new Error('handoff store unavailable')
      return realHandoff(input)
    })

    const fired = await bridge.checkNow()

    expect(fired).toHaveLength(1)
    expect(fired[0]!.routine.teammateId).toBe('mate-b')
    expect(warn).toHaveBeenCalled()
    expect(await routines.pendingHandoffs('mate-a')).toEqual([])
    expect(await routines.pendingHandoffs('mate-b')).toHaveLength(1)
  })

  it('validates its dependencies and interval, and the factory builds a stopped bridge', () => {
    const { routines } = makeHarness()

    const made = createRoutineBridge({ routines })
    expect(made).toBeInstanceOf(RoutineBridge)
    expect(made.running).toBe(false)

    expect(() => new RoutineBridge({} as unknown as RoutineBridgeDeps)).toThrow(
      RoutineBridgeError
    )
    expect(() => new RoutineBridge({ routines }, { intervalMs: 0 })).toThrow(
      RoutineBridgeError
    )
    expect(() => new RoutineBridge({ routines }, { intervalMs: Number.NaN })).toThrow(
      RoutineBridgeError
    )
  })
})

describe('RoutineBridge start/stop', () => {
  it('polls on the interval until stopped, and start/stop are idempotent', async () => {
    const seen: RoutineFired[] = []
    const { routines, bridge, advance } = makeHarness(
      {
        onFire: (fired) => {
          seen.push(fired)
        }
      },
      { intervalMs: 20 }
    )
    await scheduleRoutine(routines, 'mate-1', 'Morning Check')

    try {
      bridge.start()
      bridge.start()
      expect(bridge.running).toBe(true)

      await waitFor(() => seen.length === 1)
      expect(await routines.pendingHandoffs('mate-1')).toHaveLength(1)

      advance(61_000)
      await waitFor(() => seen.length === 2)
      expect(await routines.pendingHandoffs('mate-1')).toHaveLength(2)

      bridge.stop()
      bridge.stop()
      expect(bridge.running).toBe(false)

      advance(61_000)
      await new Promise((resolve) => setTimeout(resolve, 150))
      expect(seen).toHaveLength(2)
      expect(await routines.pendingHandoffs('mate-1')).toHaveLength(2)
    } finally {
      bridge.stop()
    }
  })

  it('logs a failed poll and keeps the timer alive for the next one', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const seen: RoutineFired[] = []
    const { routines } = makeHarness()
    await scheduleRoutine(routines, 'mate-1', 'Morning Check')
    const realDue = routines.dueRoutines.bind(routines)
    let attempts = 0
    vi.spyOn(routines, 'dueRoutines').mockImplementation(async (at) => {
      attempts += 1
      if (attempts === 1) throw new Error('routine store unavailable')
      return realDue(at)
    })
    const polling = new RoutineBridge(
      {
        routines,
        onFire: (fired) => {
          seen.push(fired)
        },
        now: () => new Date(2026, 0, 5, 12, 0, 0)
      },
      { intervalMs: 20 }
    )

    try {
      polling.start()
      await waitFor(() => seen.length === 1)
      expect(polling.running).toBe(true)
      expect(attempts).toBeGreaterThan(1)
      expect(warn).toHaveBeenCalled()
      expect(await routines.pendingHandoffs('mate-1')).toHaveLength(1)
    } finally {
      polling.stop()
    }
  })
})
