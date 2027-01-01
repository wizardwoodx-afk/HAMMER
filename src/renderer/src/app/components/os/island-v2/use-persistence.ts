/**
 * SelfImpulse — Dynamic Island persistence hook + tests.
 *
 * `useIslandPersistence` restores settings + device on mount and
 * writes them through on every change (debounced by the render
 * cycle — settings change rarely). The hook is storage-agnostic and
 * defaults to a memory adapter where localStorage is absent (SSR).
 */

import { useEffect, useMemo, useRef } from 'react'
import { useIslandSurfaceStore } from './IslandProvider'
import {
  ISLAND_STORAGE_KEY,
  browserStorage,
  persistFrom,
  restoreInto,
  type IslandStorage
} from './persistence'

export interface UseIslandPersistenceOptions {
  /** Storage adapter override (tests). Default: localStorage, memory fallback. */
  storage?: IslandStorage
  /** Storage key override. */
  key?: string
  /** Restore on mount (default true). */
  restore?: boolean
}

/**
 * Persist the island surface's settings + device. Mount inside a
 * provider (or standalone — the singleton persists the same way).
 */
export function useIslandPersistence(options: UseIslandPersistenceOptions = {}): void {
  const { storage, key = ISLAND_STORAGE_KEY, restore = true } = options
  const store = useIslandSurfaceStore()
  const storageRef = useMemo<IslandStorage>((): IslandStorage => storage ?? browserStorage(), [storage])
  const restored = useRef(false)

  useEffect((): void => {
    if (!restore || restored.current) return
    restored.current = true
    restoreInto(store.getState(), storageRef, key)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect((): (() => void) => {
    let writeScheduled = false
    const unsubscribe = store.subscribe((state): void => {
      if (writeScheduled) return
      writeScheduled = true
      // Defer the write so bursts of setting changes coalesce.
      Promise.resolve().then((): void => {
        writeScheduled = false
        persistFrom({ settings: state.settings, device: state.device }, storageRef, key)
      })
    })
    return (): void => {
      unsubscribe()
    }
  }, [store, storageRef, key])
}
