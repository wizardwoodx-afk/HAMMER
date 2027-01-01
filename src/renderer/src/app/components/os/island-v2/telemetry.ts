/**
 * SelfImpulse — Dynamic Island telemetry.
 *
 * The analytics layer: every island interaction an enterprise app
 * wants to count — impressions (activities rendered), expands,
 * collapses, control usage, dismissals, ends — captured as structured
 * events on a ring buffer. The layer subscribes to the engine's
 * lifecycle channel plus the store's presentation channel and never
 * touches render: attach it, read the stream.
 *
 * Events are plain data (no functions), so they serialize cleanly
 * into any sink — console, SSE, an ingest endpoint.
 */

import { useEffect, useMemo, useRef, useState } from 'react'
import { useIslandSurfaceStore } from './IslandProvider'
import type { ActivityKind, IslandHaptic, IslandState } from './types'

/** Every telemetry event shape — discriminated by `type`. */
export type IslandTelemetryEvent =
  | { type: 'impression'; kind: ActivityKind; id: string; at: number }
  | { type: 'expand'; kind: ActivityKind; id: string; at: number }
  | { type: 'collapse'; kind: ActivityKind | null; id: string | null; at: number; from: IslandState }
  | { type: 'maximize'; kind: ActivityKind | null; id: string | null; at: number }
  | { type: 'control'; kind: ActivityKind; id: string; control: string; at: number }
  | { type: 'dismiss'; kind: ActivityKind; id: string; at: number }
  | { type: 'started'; kind: ActivityKind; id: string; at: number }
  | { type: 'updated'; kind: ActivityKind; id: string; at: number }
  | { type: 'state'; kind: ActivityKind; id: string; at: number }
  | { type: 'stale'; kind: ActivityKind; id: string; at: number }
  | { type: 'ended'; kind: ActivityKind; id: string; at: number }
  | { type: 'haptic'; haptic: IslandHaptic; at: number }
  | { type: 'ambient'; ambient: 'bright' | 'dim' | 'off'; at: number }
  | { type: 'device'; device: string; at: number }

/** How many events the ring keeps (the tail is the freshest). */
export const TELEMETRY_BUFFER = 200

/**
 * The telemetry engine — pure event capture on a ring buffer.
 * Framework-free so tests and node tooling can drive it directly.
 */
export class IslandTelemetry {
  private buffer: IslandTelemetryEvent[] = []
  private listeners: Set<(event: IslandTelemetryEvent) => void> = new Set()
  private seenImpressions = new Set<string>()

  /** Record an event (drops impressions past first sight). */
  record(event: IslandTelemetryEvent): void {
    if (event.type === 'impression') {
      if (this.seenImpressions.has(event.id)) return
      this.seenImpressions.add(event.id)
    }
    this.buffer.push(event)
    if (this.buffer.length > TELEMETRY_BUFFER) {
      this.buffer.splice(0, this.buffer.length - TELEMETRY_BUFFER)
    }
    for (const listener of [...this.listeners]) {
      listener(event)
    }
  }

  /** The current buffer (fresh events last). */
  events(): ReadonlyArray<IslandTelemetryEvent> {
    return [...this.buffer]
  }

  /** Subscribe to the live stream. */
  subscribe(listener: (event: IslandTelemetryEvent) => void): () => void {
    this.listeners.add(listener)
    return (): void => {
      this.listeners.delete(listener)
    }
  }

  /** Counts by type — the dashboard's first question. */
  counts(): Record<string, number> {
    const counts: Record<string, number> = {}
    for (const event of this.buffer) {
      counts[event.type] = (counts[event.type] ?? 0) + 1
    }
    return counts
  }

  /** Events for one activity id. */
  forId(id: string): IslandTelemetryEvent[] {
    return this.buffer.filter((e): boolean => 'id' in e && e.id === id)
  }

  /** Forget an impression so a re-launched activity re-counts. */
  forget(id: string): void {
    this.seenImpressions.delete(id)
  }

  /** Wipe the buffer + impression memory. */
  reset(): void {
    this.buffer = []
    this.seenImpressions.clear()
  }
}

/**
 * The React layer: mounts the telemetry against the surface's store
 * and returns the live event list. The returned array re-renders on
 * each event; components that only need aggregates should read
 * `counts()` from the ref via the second tuple element.
 */
export function useIslandTelemetry(): {
  events: ReadonlyArray<IslandTelemetryEvent>
  telemetry: IslandTelemetry
} {
  const store = useIslandSurfaceStore()
  const telemetryRef = useRef<IslandTelemetry | null>(null)
  if (telemetryRef.current === null) {
    telemetryRef.current = new IslandTelemetry()
  }
  const telemetry = telemetryRef.current
  const [events, setEvents] = useState<IslandTelemetryEvent[]>((): IslandTelemetryEvent[] => [...telemetry.events()])

  useEffect((): (() => void) => {
    const offStream = telemetry.subscribe((): void => {
      setEvents([...telemetry.events()])
    })

    const state = store.getState()
    // Engine lifecycle → telemetry.
    const offEngine = state.engine.subscribe((event): void => {
      telemetry.record({ type: event.type === 'started' ? 'started' : event.type, kind: event.kind, id: event.id, at: event.at } as IslandTelemetryEvent)
    })

    // Store presentation transitions → telemetry.
    let previous: IslandState = state.state
    const offStore = store.subscribe((next): void => {
      if (next.state !== previous) {
        const head = next.activities[0]
        if (next.state === 'expanded' && head !== undefined) {
          telemetry.record({ type: 'expand', kind: head.kind, id: head.id, at: Date.now() })
        } else {
          telemetry.record({ type: 'collapse', kind: head?.kind ?? null, id: head?.id ?? null, at: Date.now(), from: previous })
        }
        previous = next.state
      }
      for (const activity of next.activities) {
        telemetry.record({ type: 'impression', kind: activity.kind, id: activity.id, at: Date.now() })
      }
      if (next.pulse !== null) {
        telemetry.record({ type: 'haptic', haptic: next.pulse.kind, at: Date.now() })
      }
    })

    return (): void => {
      offStream()
      offEngine()
      offStore()
    }
  }, [store, telemetry])

  const result = useMemo((): { events: ReadonlyArray<IslandTelemetryEvent>; telemetry: IslandTelemetry } => ({
    events,
    telemetry
  }), [events, telemetry])

  return result
}

/** Format an event for a console/debug list row. */
export function describeTelemetryEvent(event: IslandTelemetryEvent): string {
  switch (event.type) {
    case 'impression':
      return `saw ${event.kind} (${event.id})`
    case 'expand':
      return `expanded ${event.kind}`
    case 'collapse':
      return `collapsed from ${event.from}`
    case 'control':
      return `${event.control} on ${event.kind}`
    case 'started':
      return `started ${event.kind}`
    case 'updated':
      return `updated ${event.kind}`
    case 'state':
      return `state change on ${event.kind}`
    case 'dismiss':
      return `dismissed ${event.kind}`
    case 'stale':
      return `${event.kind} went stale`
    case 'ended':
      return `${event.kind} ended`
    case 'haptic':
      return `haptic ${event.haptic}`
    case 'ambient':
      return `ambient → ${event.ambient}`
    case 'device':
      return `device → ${event.device}`
    case 'maximize':
      return `maximized ${event.kind ?? 'island'}`
  }
}
