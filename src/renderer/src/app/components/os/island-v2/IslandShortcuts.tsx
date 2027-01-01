/**
 * SelfImpulse — <IslandShortcuts /> + the shortcut layer.
 *
 * Global keyboard control for the island surface, mirroring the
 * gesture contract key-for-key, plus the cheat-sheet overlay that
 * lists every binding. The layer binds a document-level keydown:
 *
 *   i     — expand / collapse the island (the long-press key)
 *   j / k — cycle the selection left / right (swipe parity)
 *   m     — maximize to the lock-screen banner
 *   Esc   — collapse (the swipe-up key)
 *
 * The cheat sheet mounts with `open` and renders as an island-styled
 * card; the hook returns the handler for apps that prefer to bind
 * their own surface.
 */

import { useCallback, useEffect, useMemo, useState } from 'react'
import { ISLAND_COLORS, ISLAND_FONT_STACK } from './morph'
import { useIslandSurfaceStore } from './IslandProvider'
import type { ActivityRecord, IslandState } from './types'

/** The binding table — one row per key, exported for docs + tests. */
export const ISLAND_SHORTCUTS: ReadonlyArray<{
  key: string
  label: string
  fires: string
}> = [
  { key: 'i', label: 'Expand / collapse', fires: 'the long-press, from the keyboard' },
  { key: 'j', label: 'Cycle back', fires: 'swipe-right parity: previous activity' },
  { key: 'k', label: 'Cycle forward', fires: 'swipe-left parity: next activity' },
  { key: 'm', label: 'Maximize', fires: 'grow the expanded card to the lock banner' },
  { key: 'Escape', label: 'Collapse', fires: 'swipe-up parity: back to resting' }
]

/** The keys the layer listens for. */
export const SHORTCUT_KEYS: ReadonlySet<string> = new Set(ISLAND_SHORTCUTS.map((s): string => s.key))

export interface UseIslandShortcutsOptions {
  /** Enable the global listener (default true). */
  enabled?: boolean
  /** Extra guard — e.g. ignore when typing in inputs (default: skips text fields). */
  guard?: (event: KeyboardEvent) => boolean
}

/**
 * The keyboard layer. Binds document-level keys, returns nothing —
 * the effects are the store transitions. Skips events from text
 * fields so typing "i" in a search box never expands the island.
 */
export function useIslandShortcuts(options: UseIslandShortcutsOptions = {}): void {
  const { enabled = true, guard } = options
  const store = useIslandSurfaceStore()

  useEffect((): (() => void) => {
    if (!enabled) return (): void => undefined
    const onKeyDown = (event: KeyboardEvent): void => {
      const target = event.target as HTMLElement | null
      const tag = target?.tagName ?? ''
      const typing =
        tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable === true
      if (typing) return
      if (guard !== undefined && !guard(event)) return
      if (event.metaKey || event.ctrlKey || event.altKey) return
      const s = store.getState()
      switch (event.key.toLowerCase()) {
        case 'i': {
          event.preventDefault()
          const head: ActivityRecord | undefined = s.activities[0]
          if (head === undefined) return
          if (s.state === 'expanded' || s.state === 'maximal') s.collapse()
          else s.expand(head.id)
          break
        }
        case 'j':
          event.preventDefault()
          s.cycleSelection(-1)
          break
        case 'k':
          event.preventDefault()
          s.cycleSelection(1)
          break
        case 'm':
          event.preventDefault()
          s.maximize()
          break
        case 'escape':
          s.collapse()
          break
        default:
          break
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return (): void => {
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [store, enabled, guard])
}

export interface IslandCheatSheetProps {
  /** Which bindings to show (default all). */
  keys?: readonly string[]
  'data-testid'?: string
}

/**
 * The cheat-sheet card — the shortcut list in island chrome styling.
 * Docs pages and the playground mount it under a "?" affordance.
 */
export function IslandCheatSheet({ keys, 'data-testid': testId = 'island-cheat-sheet' }: IslandCheatSheetProps): React.ReactElement {
  const rows = useMemo(
    (): typeof ISLAND_SHORTCUTS =>
      ISLAND_SHORTCUTS.filter((s): boolean => keys === undefined || keys.includes(s.key)),
    [keys]
  )
  return (
    <div
      data-testid={testId}
      style={{
        display: 'inline-flex',
        flexDirection: 'column',
        gap: 8,
        padding: '14px 16px',
        borderRadius: 22,
        background: ISLAND_COLORS.chrome,
        fontFamily: ISLAND_FONT_STACK,
        color: ISLAND_COLORS.ink,
        minWidth: 260
      }}
    >
      {rows.map((row): React.ReactElement => (
        <div key={row.key} style={{ display: 'flex', alignItems: 'baseline', gap: 10 }}>
          <kbd
            data-cheat-key={row.key}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              minWidth: 26,
              height: 22,
              padding: '0 6px',
              borderRadius: 6,
              background: 'rgba(255,255,255,0.12)',
              fontSize: 11,
              fontWeight: 700
            }}
          >
            {row.key === 'Escape' ? 'esc' : row.key}
          </kbd>
          <span style={{ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0 }}>
            <span style={{ fontSize: 12.5, fontWeight: 600 }}>{row.label}</span>
            <span style={{ fontSize: 10.5, color: ISLAND_COLORS.inkTertiary }}>{row.fires}</span>
          </span>
        </div>
      ))}
    </div>
  )
}

/** Interactive wrapper: a "?" toggle that opens the cheat sheet. */
export function IslandShortcutsHelp({ initial = false }: { initial?: boolean }): React.ReactElement {
  const [open, setOpen] = useState<boolean>(initial)
  const toggle = useCallback((): void => {
    setOpen((o): boolean => !o)
  }, [])
  return (
    <div data-island-shortcuts-help="" style={{ display: 'inline-flex', flexDirection: 'column', gap: 8, alignItems: 'flex-start' }}>
      <button
        type="button"
        onClick={toggle}
        aria-expanded={open}
        aria-label="Keyboard shortcuts"
        data-cheat-toggle=""
        style={{
          width: 26,
          height: 26,
          borderRadius: 13,
          border: '1px solid rgba(255,255,255,0.14)',
          background: 'rgba(255,255,255,0.06)',
          color: 'rgba(255,255,255,0.8)',
          fontSize: 13,
          cursor: 'pointer'
        }}
      >
        ?
      </button>
      {open ? <IslandCheatSheet /> : null}
    </div>
  )
}

/** Re-exported type helper: the island state alias for consumers. */
export type { IslandState }
