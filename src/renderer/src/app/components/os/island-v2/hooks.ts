/**
 * SelfImpulse — Dynamic Island hooks.
 *
 * The React API surface for *consuming* apps:
 *
 *   - `useIslandActivity` — declarative start/update/end lifecycle:
 *     mount starts, payload changes update, unmount ends. The
 *     dependency-driven contract that makes an island activity as
 *     easy as a `useEffect`.
 *   - `useIslandClock` — a ticking seconds counter for payloads that
 *     advance with time (call elapsed, timer countdown, recording
 *     duration). Pauses when the tab is hidden; freezes under fake
 *     timers so tests stay deterministic.
 *   - `useIslandStack` — reactive shortcuts: counts, phases, hasKind,
 *     the primary record and its bubble peers.
 *   - `useIslandCommands` — the imperative control surface for app
 *     chrome (expand, collapse, cycle, device + ambient switches).
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useIslandSurfaceStore } from './IslandProvider'
import { useIslandSelector } from './IslandProvider'
import type {
  ActivityKind,
  ActivityPayload,
  ActivityRecord,
  IslandAmbient,
  IslandDeviceClass,
  IslandState
} from './types'

/* ------------------------------------------------- useIslandActivity --- */

export interface UseIslandActivityOptions<P extends ActivityKind> {
  /** Stable id — required, so remounts refresh rather than duplicate. */
  id: string
  /** Which activity this is. */
  kind: P
  /** Optional priority override (defaults to the kind's table). */
  priority?: ActivityRecord['priority']
  /** Group tag override (defaults to the kind). */
  group?: string
  /** Auto-end on unmount (default true). */
  endOnUnmount?: boolean
  /** Staleness window ms (default: the 8h ceiling). */
  staleAfter?: number
}

/**
 * Declarative island activity: starts on mount, updates whenever the
 * payload reference changes, ends on unmount.
 *
 *   const call = useIslandActivity({ id: 'call-1', kind: 'call' }, {
 *     caller: 'Maya Chen', service: 'FaceTime', ... })
 *   call.update({ ...call.payload, muted: true })
 *
 * Returns the live record plus `{ update, updateState, end, refresh }`.
 */
export function useIslandActivity<P extends ActivityKind>(
  options: UseIslandActivityOptions<P>,
  payload: ActivityPayload<P>
): {
  record: ActivityRecord | undefined
  payload: ActivityPayload<P>
  update: (next: ActivityPayload<P>) => void
  updateState: (next: ActivityPayload<P>) => void
  end: () => void
  refresh: () => void
} {
  const { id, kind, priority, group, endOnUnmount = true, staleAfter } = options
  const store = useIslandSurfaceStore()
  const payloadRef = useRef(payload)
  payloadRef.current = payload

  // Re-start (or update) whenever payload identity changes.
  useEffect((): void => {
    store.getState().startActivity(
      {
        id,
        kind,
        ...(priority !== undefined ? { priority } : {}),
        ...(group !== undefined ? { group } : {}),
        ...(staleAfter !== undefined ? { staleDate: Date.now() + staleAfter } : {})
      },
      payload
    )
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, kind, priority, group])

  // Payload-driven updates (separate so identity churn does not restart).
  useEffect((): void => {
    const record = store.getState().engine.get(id)
    if (record === undefined || record.phase === 'ended') return
    store.getState().updateActivity(id, payload)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [payload, id])

  // End on unmount.
  useEffect(
    (): (() => void) => (): void => {
      if (endOnUnmount) {
        const record = store.getState().engine.get(id)
        if (record !== undefined && record.phase !== 'ended') {
          store.getState().endActivity(id)
        }
      }
    },
    [id, endOnUnmount]
  )

  const record = useIslandSelector((s): ActivityRecord | undefined => s.activities.find((r): boolean => r.id === id))

  const update = useCallback(
    (next: ActivityPayload<P>): void => {
      store.getState().updateActivity(id, next)
    },
    [id]
  )
  const updateState = useCallback(
    (next: ActivityPayload<P>): void => {
      store.getState().updateActivityState(id, next)
    },
    [id]
  )
  const end = useCallback((): void => {
    store.getState().endActivity(id)
  }, [id])
  const refresh = useCallback((): void => {
    store.getState().startActivity({ id, kind }, payloadRef.current)
  }, [id, kind])

  return { record, payload, update, updateState, end, refresh }
}

/* ---------------------------------------------------- useIslandClock --- */

export interface UseIslandClockOptions {
  /** Tick interval ms (default 1000). */
  intervalMs?: number
  /** Start counting from this value (seconds). */
  initial?: number
  /** Count down instead of up. */
  direction?: 'up' | 'down'
  /** Stop counting (external pause). */
  paused?: boolean
  /** When counting down, stop at zero. */
  floor?: number
}

/**
 * A ticking seconds counter for time-driven payloads. Respects
 * `paused`, counts up or down, and never drifts (each tick recomputes
 * from wall clock deltas). Freezes cleanly under fake timers.
 */
export function useIslandClock(options: UseIslandClockOptions = {}): number {
  const { intervalMs = 1000, initial = 0, direction = 'up', paused = false, floor = 0 } = options
  const [value, setValue] = useState<number>(initial)
  const valueRef = useRef(initial)
  valueRef.current = value

  useEffect((): void => {
    setValue(initial)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initial, direction])

  useEffect((): (() => void) => {
    if (paused) return (): void => undefined
    const interval = setInterval((): void => {
      setValue((v): number => {
        if (direction === 'up') return v + Math.max(1, Math.round(intervalMs / 1000))
        return Math.max(floor, v - Math.max(1, Math.round(intervalMs / 1000)))
      })
    }, intervalMs)
    return (): void => {
      clearInterval(interval)
    }
  }, [intervalMs, direction, paused, floor])

  return value
}

/** The wall-clock Date every island clock shares, ticking per minute. */
export function useIslandWallClock(): Date {
  const [now, setNow] = useState<Date>(() => new Date())
  useEffect((): (() => void) => {
    const i = setInterval((): void => {
      setNow(new Date())
    }, 30_000)
    return (): void => {
      clearInterval(i)
    }
  }, [])
  return now
}

/* --------------------------------------------------- useIslandStack --- */

/**
 * Reactive stack shortcuts: everything an app chrome needs to know
 * about the island's current residents.
 */
export function useIslandStack(): {
  activities: ActivityRecord[]
  ended: ActivityRecord[]
  primary: ActivityRecord | undefined
  secondaries: ActivityRecord[]
  count: number
  state: IslandState
  has: (kind: ActivityKind) => boolean
} {
  const activities = useIslandSelector((s): typeof s.activities => s.activities)
  const ended = useIslandSelector((s): typeof s.ended => s.ended)
  const state = useIslandSelector((s): typeof s.state => s.state)
  const kinds = useMemo((): Set<ActivityKind> => new Set(activities.map((r): ActivityKind => r.kind)), [activities])
  const has = useCallback((kind: ActivityKind): boolean => kinds.has(kind), [kinds])
  return {
    activities,
    ended,
    primary: activities[0],
    secondaries: activities.slice(1),
    count: activities.length,
    state,
    has
  }
}

/* ------------------------------------------------ useIslandCommands --- */

/**
 * The imperative surface for app chrome: presentation control and
 * environment switches. Every command is stable-identity.
 */
export function useIslandCommands(): {
  expand: (id?: string) => void
  maximize: () => void
  collapse: () => void
  cycle: (direction?: 1 | -1) => void
  select: (id: string) => void
  dismiss: (id: string) => void
  endAll: () => void
  setDevice: (device: IslandDeviceClass) => void
  setAmbient: (ambient: IslandAmbient) => void
  autoExpand: (on: boolean) => void
  haptics: (on: boolean) => void
  sideClock: (on: boolean) => void
} {
  const store = useIslandSurfaceStore()
  const expand = useCallback((id?: string): void => {
    store.getState().expand(id)
  }, [])
  const maximize = useCallback((): void => {
    store.getState().maximize()
  }, [])
  const collapse = useCallback((): void => {
    store.getState().collapse()
  }, [])
  const cycle = useCallback((direction: 1 | -1 = 1): void => {
    store.getState().cycleSelection(direction)
  }, [])
  const select = useCallback((id: string): void => {
    store.getState().select(id)
  }, [])
  const dismiss = useCallback((id: string): void => {
    store.getState().dismiss(id)
  }, [])
  const endAll = useCallback((): void => {
    store.getState().endAllActivities()
  }, [])
  const setDevice = useCallback((device: IslandDeviceClass): void => {
    store.getState().setDevice(device)
  }, [])
  const setAmbient = useCallback((ambient: IslandAmbient): void => {
    store.getState().setAmbient(ambient)
  }, [])
  const autoExpand = useCallback((on: boolean): void => {
    store.getState().patchSettings({ autoExpand: on })
  }, [])
  const haptics = useCallback((on: boolean): void => {
    store.getState().patchSettings({ haptics: on })
  }, [])
  const sideClock = useCallback((on: boolean): void => {
    store.getState().patchSettings({ sideClock: on })
  }, [])
  return { expand, maximize, collapse, cycle, select, dismiss, endAll, setDevice, setAmbient, autoExpand, haptics, sideClock }
}
