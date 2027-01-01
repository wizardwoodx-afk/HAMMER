/**
 * SelfImpulse — Dynamic Island persistence.
 *
 * Activities are ephemeral by nature (a call that survives a reload
 * is a lie), but the island's *settings* and the notification
 * *history* deserve to survive. This module owns the schema, the
 * serializer and the storage adapter so:
 *
 *   - SSR is safe (no window reads at module scope),
 *   - corrupt storage degrades to defaults instead of crashing,
 *   - tests run against an in-memory adapter — zero localStorage.
 */

import type { IslandDeviceClass, IslandSettings } from './types'
import { DEFAULT_ISLAND_SETTINGS } from './store'

/** What survives a reload. */
export interface PersistedIslandState {
  settings: IslandSettings
  device: IslandDeviceClass
  /** The last wall clock the island ran (analytics, not behavior). */
  savedAt: number
}

/** The storage contract — localStorage in the app, a Map in tests. */
export interface IslandStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

/** In-memory storage adapter (tests + SSR). */
export function memoryStorage(): IslandStorage {
  const map = new Map<string, string>()
  return {
    getItem(key: string): string | null {
      return map.get(key) ?? null
    },
    setItem(key: string, value: string): void {
      map.set(key, value)
    },
    removeItem(key: string): void {
      map.delete(key)
    }
  }
}

/** The browser storage adapter — falls back to memory when absent. */
export function browserStorage(): IslandStorage {
  if (typeof window === 'undefined') {
    return memoryStorage()
  }
  try {
    if (window.localStorage === undefined) return memoryStorage()
    const probe = '__selfimpulse_island_probe__'
    window.localStorage.setItem(probe, probe)
    window.localStorage.removeItem(probe)
    return window.localStorage
  } catch {
    // Private mode, permission denied, or a throwing getter — the
    // island degrades to memory rather than crash on boot.
    return memoryStorage()
  }
}

/** The persistence key. */
export const ISLAND_STORAGE_KEY = 'selfimpulse:island'

/** Validate and read persisted state; defaults on anything invalid. */
export function readPersistedIsland(raw: string | null): PersistedIslandState | null {
  if (raw === null) return null
  try {
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed !== 'object' || parsed === null) return null
    const record = parsed as Record<string, unknown>
    const settings = { ...DEFAULT_ISLAND_SETTINGS }
    if (typeof record.settings === 'object' && record.settings !== null) {
      const stored = record.settings as Record<string, unknown>
      if (typeof stored.autoExpand === 'boolean') settings.autoExpand = stored.autoExpand
      if (typeof stored.haptics === 'boolean') settings.haptics = stored.haptics
      if (typeof stored.sounds === 'boolean') settings.sounds = stored.sounds
      if (typeof stored.sideClock === 'boolean') settings.sideClock = stored.sideClock
      if (stored.maxBubbles === 1 || stored.maxBubbles === 2) settings.maxBubbles = stored.maxBubbles
    }
    const devices: IslandDeviceClass[] = ['standard', 'wide', 'narrow', 'edge']
    const device = devices.includes(record.device as IslandDeviceClass)
      ? (record.device as IslandDeviceClass)
      : 'standard'
    const savedAt = typeof record.savedAt === 'number' ? record.savedAt : 0
    return { settings, device, savedAt }
  } catch {
    return null
  }
}

/** Serialize state for storage. */
export function writePersistedIsland(state: PersistedIslandState): string {
  return JSON.stringify(state)
}

/**
 * Restore a store's settings + device from storage. Returns what was
 * applied (null when nothing was stored).
 */
export function restoreInto(
  apply: { patchSettings(p: Partial<IslandSettings>): void; setDevice(d: IslandDeviceClass): void },
  storage: IslandStorage,
  key = ISLAND_STORAGE_KEY
): PersistedIslandState | null {
  const persisted = readPersistedIsland(storage.getItem(key))
  if (persisted === null) return null
  apply.patchSettings(persisted.settings)
  apply.setDevice(persisted.device)
  return persisted
}

/** Persist the current settings + device. */
export function persistFrom(
  state: { settings: IslandSettings; device: IslandDeviceClass },
  storage: IslandStorage,
  key = ISLAND_STORAGE_KEY
): void {
  storage.setItem(key, writePersistedIsland({ ...state, savedAt: Date.now() }))
}

/** Clear persisted island state (the reset affordance). */
export function clearPersisted(storage: IslandStorage, key = ISLAND_STORAGE_KEY): void {
  storage.removeItem(key)
}

/**
 * Merge persisted settings over defaults — exported for the hook so
 * `patchSettings` never receives a partial shape it cannot validate.
 */
export function mergeSettings(stored: Partial<IslandSettings> | undefined): IslandSettings {
  if (stored === undefined) return { ...DEFAULT_ISLAND_SETTINGS }
  return {
    autoExpand: typeof stored.autoExpand === 'boolean' ? stored.autoExpand : DEFAULT_ISLAND_SETTINGS.autoExpand,
    haptics: typeof stored.haptics === 'boolean' ? stored.haptics : DEFAULT_ISLAND_SETTINGS.haptics,
    sounds: typeof stored.sounds === 'boolean' ? stored.sounds : DEFAULT_ISLAND_SETTINGS.sounds,
    sideClock: typeof stored.sideClock === 'boolean' ? stored.sideClock : DEFAULT_ISLAND_SETTINGS.sideClock,
    maxBubbles: stored.maxBubbles === 1 || stored.maxBubbles === 2 ? stored.maxBubbles : DEFAULT_ISLAND_SETTINGS.maxBubbles
  }
}
