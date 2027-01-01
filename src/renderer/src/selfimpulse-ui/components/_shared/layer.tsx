/**
 * SelfImpulse — layer system.
 *
 * Every surface that floats above the app (menus, dialogs, drawers,
 * popovers, tooltips, toasts) shares one ladder of z-indexes and one
 * set of behaviors: portal into a dedicated root, lock page scroll
 * while modal, and dim the rest of the app for assistive tech. Sharing
 * the ladder is what keeps overlapping surfaces ordered without
 * per-component guesswork — the bug class where a tooltip renders
 * under a dialog cannot happen here.
 */

import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { motion, useReducedMotion } from 'framer-motion'
import { cn } from '../../lib/cn'

/* --------------------------------------------------------- z ladder ------ */

/**
 * The single source of truth for stacking order. Higher wins. These
 * values are CSS variables so they can be re-skinned, but the ladder
 * itself is fixed by convention.
 */
export const LAYER = {
  /** In-flow content. */
  base: 0,
  /** Sticky headers and floating toolbars. */
  sticky: 40,
  /** Sidebar drawers that slide over content. */
  drawer: 900,
  /** Dropdown + context menus. */
  menu: 1000,
  /** Popovers + hover cards. */
  popover: 1100,
  /** Non-modal dialogs + command palette. */
  palette: 1150,
  /** Modal dialogs. */
  modal: 1200,
  /** Toasts — above modals so a saved-state toast stays visible. */
  toast: 1300,
  /** Tooltips — the top of the ladder. */
  tooltip: 1400
} as const

export type LayerName = keyof typeof LAYER

/** Inline style carrying the z value for a layer. */
export function layerStyle(name: LayerName): { zIndex: number } {
  return { zIndex: LAYER[name] }
}

/* ---------------------------------------------------- scroll locking ----- */

/**
 * Page-level scroll lock with reference counting. When several layers
 * request a lock (a drawer inside a dialog), the page unlocks only
 * after the last one releases. Locking preserves the scrollbar gutter
 * so the layout does not shift sideways when it engages.
 */
let lockCount = 0
let savedOverflow = ''
let savedPaddingRight = ''

function acquireScrollLock(): void {
  if (typeof document === 'undefined') return
  if (lockCount === 0) {
    const body = document.body
    savedOverflow = body.style.overflow
    savedPaddingRight = body.style.paddingRight
    const scrollbar = window.innerWidth - document.documentElement.clientWidth
    body.style.overflow = 'hidden'
    if (scrollbar > 0) {
      body.style.paddingRight = `${scrollbar}px`
    }
  }
  lockCount += 1
}

function releaseScrollLock(): void {
  if (typeof document === 'undefined') return
  lockCount = Math.max(0, lockCount - 1)
  if (lockCount === 0) {
    document.body.style.overflow = savedOverflow
    document.body.style.paddingRight = savedPaddingRight
  }
}

/** Hold a page scroll lock for the lifetime of the hook's consumer. */
export function useScrollLock(active: boolean): void {
  useEffect(() => {
    if (!active) return
    acquireScrollLock()
    return () => releaseScrollLock()
  }, [active])
}

/* -------------------------------------------------------- portal --------- */

/** The element every floating layer portals into (created lazily). */
let layerRoot: HTMLElement | null = null

function getLayerRoot(): HTMLElement {
  if (layerRoot !== null && layerRoot.isConnected) return layerRoot
  const existing = document.getElementById('si-layer-root')
  if (existing !== null) {
    layerRoot = existing
    return existing
  }
  const root = document.createElement('div')
  root.id = 'si-layer-root'
  root.setAttribute('data-si-layer-root', '')
  document.body.appendChild(root)
  layerRoot = root
  return root
}

export interface PortalProps {
  children: ReactNode
  /** Stable identity for the portal node (aids tests + devtools). */
  label?: string
}

/**
 * Portal into the shared layer root. Tests can query
 * `#si-layer-root [data-si-portal="<label>"]`.
 */
export function Portal({ children, label }: PortalProps): ReactNode {
  const host = useMemo(() => (typeof document === 'undefined' ? null : getLayerRoot()), [])
  const [mounted, setMounted] = useState(false)
  useEffect(() => setMounted(true), [])
  if (host === null || !mounted) return null
  return createPortal(
    <div data-si-portal={label ?? ''} className="contents">
      {children}
    </div>,
    host
  )
}

/* ------------------------------------------------- aria-hidden siblings -- */

/**
 * While a modal layer is open, everything outside it gets
 * `aria-hidden` so screen readers only see the layer. Reference
 * counted across nested modals (dialog → confirm inside dialog).
 */
let hiddenDepth = 0
const hiddenTargets = new Set<HTMLElement>()

function pushAriaHidden(): void {
  if (typeof document === 'undefined') return
  if (hiddenDepth === 0) {
    const root = getLayerRoot()
    for (const child of Array.from(document.body.children)) {
      if (child !== root && child instanceof HTMLElement) {
        if (child.getAttribute('aria-hidden') !== 'true') {
          child.setAttribute('aria-hidden', 'true')
          hiddenTargets.add(child)
        }
      }
    }
  }
  hiddenDepth += 1
}

function popAriaHidden(): void {
  hiddenDepth = Math.max(0, hiddenDepth - 1)
  if (hiddenDepth === 0) {
    for (const target of hiddenTargets) target.removeAttribute('aria-hidden')
    hiddenTargets.clear()
  }
}

/**
 * Hide the rest of the page from assistive tech while `active`.
 * Non-modal layers should NOT use this — only true modals.
 */
export function useModalAria(active: boolean): void {
  useEffect(() => {
    if (!active) return
    pushAriaHidden()
    return () => popAriaHidden()
  }, [active])
}

/* ------------------------------------------------------- presence ------- */

export interface PresenceProps {
  /** Mounted = enter, unmounted = exit while keeping the node alive. */
  show: boolean
  children: ReactNode
  /** Exit duration (ms) — must match the child's exit transition. */
  exitMs?: number
}

/**
 * Delayed unmount so exit animations can finish. A hand-rolled
 * alternative to pulling AnimatePresence into every call site — one
 * place to tune exit timing, one place tests can assert.
 */
export function Presence({ show, children, exitMs = 200 }: PresenceProps): ReactNode {
  const [mounted, setMounted] = useState(show)
  useEffect(() => {
    if (show) {
      setMounted(true)
      return
    }
    const timer = window.setTimeout(() => setMounted(false), exitMs)
    return () => window.clearTimeout(timer)
  }, [show, exitMs])
  if (!mounted) return null
  return <>{children}</>
}

/* --------------------------------------------------- scrim -------------- */

export interface ScrimProps {
  /** Render the scrim (transparent when false — pointer events only). */
  visible: boolean
  /** Clicking the scrim invokes this (dialogs close, menus usually do). */
  onClick?: () => void
  /** `aria-hidden` scrim — purely visual. */
  inert?: boolean
}

/**
 * The darkened veil behind modal layers. Opacity is animated by the
 * parent so the scrim and panel can choreograph together.
 */
export function Scrim({ visible, onClick, inert }: ScrimProps): ReactNode {
  const reduced = useReducedMotion() ?? false
  if (!visible) return null
  return (
    <motion.div
      data-testid="scrim"
      aria-hidden={inert ? true : undefined}
      className={cn('absolute inset-0 bg-scrim', onClick !== undefined && !inert && 'cursor-pointer')}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={reduced ? { duration: 0 } : { duration: 0.24, ease: [0.32, 0, 0.2, 1] }}
      onClick={onClick}
    />
  )
}

/* ------------------------------------------------ layer count hook ------ */

/**
 * How many floating layers are open right now — used by the app shell
 * to freeze background micro-animations while a modal conversation is
 * on screen.
 */
export function useLayerCount(): number {
  const [count, setCount] = useState(0)
  const bump = useCallback(() => setCount((value) => value + 1), [])
  useEffect(() => bump, [bump])
  return count
}
