/**
 * SelfImpulse — Dynamic Island store.
 *
 * The zustand mirror of the engine: components subscribe to this
 * store and never talk to the engine directly. The store owns the
 * island *presentation* state machine:
 *
 *   idle ─┬─→ compact ──→ expanded ──→ maximal ─┐
 *         └─→ minimal ──────────────────────────┘
 *         ←────────── collapse ──────────────────┘
 *
 * plus which activity owns the current presentation (selection), the
 * ambient mode (bright / dim always-on), settings, and the pulse
 * (haptic) channel. Every transition is *legal-through-a-single-
 * function* — no component ever sets `state` by hand, which is what
 * keeps the five states from forking into twenty.
 */

import { create } from 'zustand'
import {
  ActivityEngine,
  defaultPriorityFor,
  systemClock
} from './engine'
import type {
  ActivityEvent,
  ActivityKind,
  ActivityPayload,
  ActivityRecord,
  IslandAmbient,
  IslandClock,
  IslandDeviceClass,
  IslandHaptic,
  IslandSettings,
  IslandState
} from './types'

/* -------------------------------------------------------- defaults ---- */

export const DEFAULT_ISLAND_SETTINGS: IslandSettings = {
  autoExpand: false,
  haptics: true,
  sounds: false,
  sideClock: true,
  maxBubbles: 2
}

/** Legal presentation transitions (everything else is refused). */
const LEGAL_TRANSITIONS: Readonly<Record<IslandState, readonly IslandState[]>> = {
  idle: ['compact', 'minimal'],
  minimal: ['compact', 'idle'],
  compact: ['expanded', 'maximal', 'idle', 'minimal'],
  expanded: ['compact', 'maximal', 'idle'],
  maximal: ['compact', 'expanded', 'idle']
}

/* -------------------------------------------------------- state shape -- */

export interface IslandStore {
  /** The live engine (imperative API: start/update/end activities). */
  engine: ActivityEngine
  /** Mirrored record list, pill-ordered, non-ended only. */
  activities: ActivityRecord[]
  /** Mirrored ended records (dismissal animations + history). */
  ended: ActivityRecord[]
  /** Current presentation. */
  state: IslandState
  /** Which activity owns the presentation (attached slot when idle). */
  selectedId: string | null
  /** Which activity the expanded/maximal card is showing. */
  expandedId: string | null
  /** True when the user pinned selection (cycling); false = follow head. */
  selectionPinned: boolean
  /** Device class the geometry engine computes against. */
  device: IslandDeviceClass
  /** Ambient render mode (always-on display dimming). */
  ambient: IslandAmbient
  /** Settings. */
  settings: IslandSettings
  /** Last haptic pulse + monotonic counter (pulse rings key off it). */
  pulse: { kind: IslandHaptic; sequence: number } | null

  /* ---- lifecycle passthroughs ---- */
  startActivity: <P extends ActivityKind>(
    descriptor: { id: string; kind: P; priority?: ActivityRecord['priority']; group?: string; staleDate?: number; relevanceScore?: number },
    payload: ActivityPayload<P>
  ) => ActivityRecord | undefined
  updateActivity: <P extends ActivityKind>(id: string, payload: ActivityPayload<P>) => ActivityRecord | undefined
  updateActivityState: <P extends ActivityKind>(id: string, payload: ActivityPayload<P>) => ActivityRecord | undefined
  endActivity: (id: string, disposition?: 'default' | 'pinned' | 'dismissed') => void
  endAllActivities: () => void

  /* ---- presentation machine ---- */
  /** Long-press behaviour: grow to the expanded card. */
  expand: (id?: string) => void
  /** Grow further to the lock-screen maximal banner. */
  maximize: () => void
  /** Collapse expanded/maximal back to resting. */
  collapse: () => void
  /** Cycle the selected (attached) activity to the next in stack. */
  cycleSelection: (direction?: 1 | -1) => void
  /** Select a specific activity as primary (reorders the stack). */
  select: (id: string) => void
  /** Swipe-away dismissal of one activity. */
  dismiss: (id: string) => void

  /* ---- environment ---- */
  setDevice: (device: IslandDeviceClass) => void
  setAmbient: (ambient: IslandAmbient) => void
  patchSettings: (patch: Partial<IslandSettings>) => void
  /** Fire a visual haptic pulse. */
  pulseHaptic: (kind: IslandHaptic) => void

  /* ---- internal ---- */
  /** Re-mirror engine state into the store (called on every event). */
  sync: () => void
}

/** Create the engine-backed island store. Injectable clock for tests. */
export function createIslandStore(clock?: IslandClock) {
  const engine = new ActivityEngine(clock ?? systemClock)

  const store = create<IslandStore>((set, get) => {
    /** Mirror engine → store after any mutation. */
    const resync = (): void => {
      const all = engine.includingEnded()
      const activities = all.filter((r): boolean => r.phase !== 'ended')
      const ended = all.filter((r): boolean => r.phase === 'ended')
      const state = get()
      const headId = activities.length > 0 ? activities[0].id : null
      // Selection: sticky while the user pinned it AND the target
      // still lives; otherwise it follows the stack head — a new
      // higher-priority arrival takes over the pill, exactly as an
      // incoming call interrupts whatever the island was showing.
      const pinnedSurvives =
        state.selectionPinned &&
        state.selectedId !== null &&
        activities.some((r): boolean => r.id === state.selectedId)
      const nextSelected = pinnedSurvives ? state.selectedId : headId
      const currentState = state.state
      const nextExpanded =
        state.expandedId !== null && activities.some((r): boolean => r.id === state.expandedId)
          ? state.expandedId
          : null
      const resting: IslandState =
        activities.length === 0
          ? 'idle'
          : activities.length === 1 && needsMinimal(activities[0])
            ? 'minimal'
            : 'compact'
      // Presentation: an expanded card whose activity died must
      // collapse; otherwise keep the current shape when meaningful.
      let nextState: IslandState
      if (nextExpanded !== null) {
        nextState = currentState === 'idle' || currentState === 'minimal' ? 'compact' : currentState
      } else if (currentState === 'expanded' || currentState === 'maximal') {
        // The expanded target is gone → collapse toward resting.
        nextState = activities.length === 0 ? 'idle' : resting
      } else if (currentState === 'compact' && activities.length === 0) {
        nextState = 'idle'
      } else if ((currentState === 'idle' || currentState === 'minimal') && activities.length > 0) {
        nextState = resting
      } else {
        nextState = currentState
      }
      set({
        activities,
        ended,
        selectedId: nextSelected,
        expandedId: nextExpanded,
        state: nextState
      })
    }

    const onEngineEvent = (event: ActivityEvent): void => {
      // A dismissal that ends the expanded activity must collapse.
      if (event.type === 'ended') {
        const { expandedId } = get()
        if (expandedId === event.id) {
          set({ expandedId: null })
        }
      }
      resync()
    }

    engine.subscribe(onEngineEvent)

    const canTransition = (from: IslandState, to: IslandState): boolean =>
      LEGAL_TRANSITIONS[from].includes(to)

    return {
      engine,
      activities: [],
      ended: [],
      state: 'idle',
      selectedId: null,
      selectionPinned: false,
      expandedId: null,
      device: 'standard',
      ambient: 'bright',
      settings: DEFAULT_ISLAND_SETTINGS,
      pulse: null,

      startActivity: (descriptor, payload) => {
        const priority = descriptor.priority ?? defaultPriorityFor(descriptor.kind)
        try {
          const record = engine.start({ ...descriptor, priority }, payload)
          // A fresh arrival owns the pill: unpin selection so resync
          // follows the (possibly reordered) stack head.
          set({ selectionPinned: false })
          resync()
          // Auto-expand is opt-in (arrival focus), default off like iOS.
          if (get().settings.autoExpand) {
            get().expand(record.id)
          }
          return record
        } catch {
          return undefined
        }
      },

      updateActivity: (id, payload) => {
        const record = engine.update(id, payload)
        resync()
        return record
      },

      updateActivityState: (id, payload) => {
        const record = engine.updateState(id, payload)
        resync()
        return record
      },

      endActivity: (id, disposition) => {
        engine.end(id, { disposition })
        resync()
      },

      endAllActivities: () => {
        engine.endAll()
        resync()
      },

      expand: (id) => {
        const { activities, state } = get()
        if (activities.length === 0) return
        const targetId = id ?? activities[0].id
        const target = activities.find((r): boolean => r.id === targetId)
        if (target === undefined) return
        if (!canTransition(state, 'expanded') && state !== 'expanded') {
          // From minimal the legal path is via compact; allow it.
          if (state !== 'minimal') return
        }
        set({ state: 'expanded', expandedId: targetId, selectedId: targetId })
        if (get().settings.haptics) {
          get().pulseHaptic('medium')
        }
      },

      maximize: () => {
        const { state, expandedId } = get()
        if (expandedId === null) return
        if (!canTransition(state, 'maximal') && state !== 'maximal') {
          if (state !== 'expanded' && state !== 'compact') return
        }
        set({ state: 'maximal' })
      },

      collapse: () => {
        const { activities, state } = get()
        const resting: IslandState =
          activities.length === 0
            ? 'idle'
            : activities.length === 1 && needsMinimal(activities[0])
              ? 'minimal'
              : 'compact'
        if (state === resting) {
          set({ expandedId: null })
          return
        }
        set({ state: resting, expandedId: null })
      },

      cycleSelection: (direction = 1) => {
        const { activities, selectedId } = get()
        if (activities.length < 2) return
        const index = activities.findIndex((r): boolean => r.id === selectedId)
        const next = (index + direction + activities.length) % activities.length
        set({ selectedId: activities[next].id, selectionPinned: true })
        if (get().settings.haptics) get().pulseHaptic('light')
      },

      select: (id) => {
        const { activities } = get()
        if (!activities.some((r): boolean => r.id === id)) return
        set({ selectedId: id, selectionPinned: true })
      },

      dismiss: (id) => {
        const { expandedId } = get()
        engine.end(id, { disposition: 'dismissed' })
        if (expandedId === id) set({ expandedId: null })
        resync()
      },

      setDevice: (device) => set({ device }),
      setAmbient: (ambient) => set({ ambient }),
      patchSettings: (patch) =>
        set((s): { settings: IslandSettings } => ({ settings: { ...s.settings, ...patch } })),
      pulseHaptic: (kind) =>
        set((s): { pulse: { kind: IslandHaptic; sequence: number } } => ({
          pulse: { kind, sequence: (s.pulse?.sequence ?? 0) + 1 }
        })),

      sync: resync
    }
  })

  return store
}

/** Whether a lone activity should rest at minimal (glyph-only) size. */
export function needsMinimal(record: ActivityRecord): boolean {
  return record.kind === 'flashlight' || record.kind === 'silent' || record.kind === 'privacy'
}

/** The shared singleton store — the default island surface. */
export const useIslandStore = createIslandStore()
