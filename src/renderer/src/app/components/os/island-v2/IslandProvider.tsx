/**
 * SelfImpulse — Dynamic Island provider.
 *
 * Owns one island store for a React surface and hands it down via
 * context. The island is a *singleton surface* by design — like iOS
 * there is exactly one island per screen — but the provider keeps it
 * instantiable so docs, tests and the playground can each hold their
 * own island without cross-talk.
 *
 * Also owns the ambient sweep interval: every 15s the engine sweeps
 * staleness so dimming happens even when nothing else is happening.
 */

import { createContext, useContext, useEffect, useMemo, useRef, type ReactNode } from 'react'
import { useStore } from 'zustand'
import { createIslandStore, useIslandStore, type IslandStore } from './store'
import type { IslandClock } from './types'

export interface IslandProviderProps {
  children: ReactNode
  /** Injectable clock — tests pass a fake; production uses wall time. */
  clock?: IslandClock
  /** Sweep interval ms (default 15000). Pass 0 to disable. */
  sweepMs?: number
}

export interface IslandContextValue {
  store: ReturnType<typeof createIslandStore>
}

const IslandContext = createContext<IslandContextValue | null>(null)

/**
 * Mount the island surface. Render `<Island />` (or `IslandDevice`)
 * beneath it; use `useIsland()` for commands.
 */
export function IslandProvider({ children, clock, sweepMs = 15000 }: IslandProviderProps): React.ReactElement {
  const storeRef = useRef<ReturnType<typeof createIslandStore> | null>(null)
  if (storeRef.current === null) {
    storeRef.current = createIslandStore(clock)
  }
  const store = storeRef.current

  useEffect((): (() => void) => {
    if (sweepMs <= 0) return (): void => undefined
    const interval = setInterval((): void => {
      store.getState().sync()
    }, sweepMs)
    return (): void => {
      clearInterval(interval)
    }
  }, [store, sweepMs])

  const value = useMemo<IslandContextValue>((): IslandContextValue => ({ store }), [store])

  return <IslandContext.Provider value={value}>{children}</IslandContext.Provider>
}

/**
 * The store of the *current* surface: the provider's store when
 * inside one, the module singleton otherwise. Every hook and the
 * shell read commands through this so provider islands and the
 * default island never fork.
 */
export function useIslandSurfaceStore(): ReturnType<typeof createIslandStore> {
  const ctx = useContext(IslandContext)
  return ctx !== null ? ctx.store : useIslandStore
}

/** Access the island surface's imperative + reactive API. */
export function useIsland(): IslandStore {
  return useStore(useIslandSurfaceStore(), (s): IslandStore => s)
}

/** Reactive selector over the island store (provider's, else singleton). */
export function useIslandSelector<T>(selector: (state: IslandStore) => T): T {
  const ctx = useContext(IslandContext)
  return useStore(ctx !== null ? ctx.store : useIslandStore, selector)
}

/** True when rendering inside a provider (the shell asserts this). */
export function hasIslandContext(): boolean {
  return useContext(IslandContext) !== null
}
