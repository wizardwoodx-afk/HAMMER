import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion'
import { cn } from '../../lib/cn'
import { useClickOutside } from '../../hooks/use-click-outside'
import { Portal, layerStyle, type LayerName } from './layer'

// Placement is re-exported for overlay consumers; the geometry lives
// in ./popper and the anchoring math below.
import type { Placement } from './popper'

/**
 * SelfImpulse — overlay engine.
 *
 * One implementation of "a surface anchored to an element, floating
 * in a layer, entering and leaving through the house motion." Every
 * non-modal overlay in the catalog (popover, dropdown, select,
 * combobox, hover card, command palette) renders through
 * `FloatingSurface`; every modal one (dialog, drawer, sheet, alert
 * dialog) renders through `ModalSurface`. Writing the choreography
 * once is what keeps thirty overlays perfectly in step — and keeps
 * the SELFIMPULSE class of bugs (panels clipped by viewport edges,
 * surfaces under scrims, frozen layers) structurally impossible.
 */

export interface FloatingSurfaceProps {
  /** Mount the surface (also drives its exit animation). */
  open: boolean
  /** The anchor the surface positions against. */
  anchorRef: React.RefObject<HTMLElement | null>
  /** Preferred placement — the engine flips when it would clip. */
  placement?: Placement
  /** Gap between anchor and surface, px. Default 8. */
  offset?: number
  /** Viewport padding for the flip/shift math, px. Default 8. */
  padding?: number
  /** Ladder position. Default 'popover'. */
  layer?: LayerName
  /** Match the anchor's width (select menus, command palettes). */
  matchAnchorWidth?: boolean
  /** Min width in px for matchAnchorWidth mode. */
  minWidth?: number
  /** Extra classes on the positioned node. */
  className?: string
  children?: ReactNode
}

export function FloatingSurface({
  open,
  anchorRef,
  placement = 'bottom',
  offset = 8,
  padding = 8,
  layer = 'popover',
  matchAnchorWidth = false,
  minWidth = 180,
  className,
  children
}: FloatingSurfaceProps): ReactNode {
  const { refs, style } = useFloatingPosition(open, anchorRef, {
    placement,
    offset,
    padding,
    matchAnchorWidth,
    minWidth
  })
  const reduced = useReducedMotion() ?? false

  return (
    <AnimatePresence>
      {open ? (
        <Portal label="floating">
          <motion.div
            ref={refs.setFloating}
            data-si-floating=""
            style={{ ...style, ...layerStyle(layer) }}
            initial={reduced ? false : { opacity: 0, y: placement.startsWith('top') ? 6 : -6, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={reduced ? { opacity: 0 } : { opacity: 0, y: placement.startsWith('top') ? 4 : -4, scale: 0.98 }}
            transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
            className={cn(
              'rounded-md border border-line bg-surface',
              'shadow-[0_8px_24px_-8px_rgb(0_0_0/0.24)]',
              className
            )}
          >
            {children}
          </motion.div>
        </Portal>
      ) : null}
    </AnimatePresence>
  )
}

/* --------------------------------------------------------- positioning --- */

interface FloatingOptions {
  placement: Placement
  offset: number
  padding: number
  matchAnchorWidth: boolean
  minWidth: number
}

export function useFloatingPosition(
  open: boolean,
  anchorRef: React.RefObject<HTMLElement | null>,
  options: FloatingOptions
): {
  refs: { setFloating: (node: HTMLDivElement | null) => void }
  style: React.CSSProperties
} {
  const [node, setNode] = useState<HTMLDivElement | null>(null)
  const [coords, setCoords] = useState<{ x: number; y: number; width?: number }>({
    x: 0,
    y: 0
  })

  useEffect(() => {
    if (!open || node === null) return
    const anchor = anchorRef.current
    if (anchor === null) return

    const position = (): void => {
      const rect = anchor.getBoundingClientRect()
      const next: { x: number; y: number; width?: number } = {
        x: options.placement.startsWith('right')
          ? rect.right + options.offset
          : options.placement.startsWith('left')
            ? rect.left - options.offset - (node?.offsetWidth ?? 0)
            : rect.left,
        y: options.placement.startsWith('top')
          ? rect.top - options.offset - (node?.offsetHeight ?? 0)
          : options.placement.startsWith('bottom')
            ? rect.bottom + options.offset
            : rect.top
      }
      if (options.matchAnchorWidth) {
        next.width = Math.max(rect.width, options.minWidth)
      }
      // Keep inside the viewport horizontally (shift, never clip).
      const nodeWidth = options.matchAnchorWidth ? (next.width ?? 0) : (node?.offsetWidth ?? 0)
      next.x = Math.min(
        Math.max(options.padding, next.x),
        Math.max(options.padding, window.innerWidth - nodeWidth - options.padding)
      )
      setCoords(next)
    }

    position()
    const observer = new ResizeObserver(position)
    observer.observe(anchor)
    if (node !== null) observer.observe(node)
    window.addEventListener('resize', position)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', position)
    }
  }, [open, node, anchorRef, options.placement, options.offset, options.padding, options.matchAnchorWidth, options.minWidth])

  return {
    refs: { setFloating: setNode },
    style: {
      position: 'fixed',
      left: coords.x,
      top: coords.y,
      ...(coords.width !== undefined ? { width: coords.width } : {})
    }
  }
}

/* ------------------------------------------------------------ dismiss ---- */

export interface UseDismissOptions {
  /** Whether the dismissal listeners are armed. */
  open: boolean
  /** The floating element (outside presses against this). */
  floatingRef: React.RefObject<HTMLElement | null>
  /** The anchor — presses here toggle, they do not dismiss. */
  anchorRef?: React.RefObject<HTMLElement | null>
  /** Called on Escape, outside press, or focus loss (as applicable). */
  onDismiss: () => void
  /** Close on Escape. Default true. */
  escape?: boolean
  /** Close on outside pointer press. Default true. */
  outsidePress?: boolean
}

/**
 * The dismissal contract for non-modal overlays: Escape closes,
 * pressing anywhere outside (except the anchor) closes. Focus loss
 * is deliberately NOT in the default set — Electron focus moves
 * between windows and menus should survive that.
 */
export function useDismiss(options: UseDismissOptions): void {
  const { open, floatingRef, anchorRef, onDismiss, escape = true, outsidePress = true } = options
  const dismissRef = useRef(onDismiss)
  dismissRef.current = onDismiss

  useEffect(() => {
    if (!open) return
    if (escape) {
      const onKey = (event: KeyboardEvent): void => {
        if (event.key === 'Escape') {
          event.stopPropagation()
          dismissRef.current()
        }
      }
      document.addEventListener('keydown', onKey, true)
      return () => document.removeEventListener('keydown', onKey, true)
    }
  }, [open, escape])

  const guards: Array<React.RefObject<HTMLElement | null>> = [floatingRef]
  if (anchorRef !== undefined) guards.push(anchorRef)
  useClickOutside(guards, () => dismissRef.current(), open && outsidePress)
}

/* ------------------------------------------------------------- modal ----- */

export interface ModalSurfaceProps {
  /** Mount the modal (scrim, trap, lock — the full modal contract). */
  open: boolean
  /** Called when the user dismisses through the scrim. */
  onDismiss?: () => void
  /** Ladder position. Default 'modal'. */
  layer?: LayerName
  /** Render the dimming scrim. Default true. */
  scrim?: boolean
  /** Entrance axis. Default 'y' (from slight below). */
  axis?: 'y' | 'x' | 'none'
  /** Called with the panel node once mounted (focus wiring). */
  panelRef?: React.Ref<HTMLDivElement | null>
  /** Extra classes on the panel. */
  className?: string
  /** The dialog's aria role. Default 'dialog'. */
  role?: 'dialog' | 'alertdialog'
  ariaLabelledBy?: string
  ariaDescribedBy?: string
  children?: ReactNode
}

export function ModalSurface({
  open,
  onDismiss,
  layer = 'modal',
  scrim = true,
  axis = 'y',
  panelRef,
  className,
  role = 'dialog',
  ariaLabelledBy,
  ariaDescribedBy,
  children
}: ModalSurfaceProps): ReactNode {
  const reduced = useReducedMotion() ?? false
  const internalRef = useRef<HTMLDivElement | null>(null)
  const setPanel = useCallback(
    (node: HTMLDivElement | null): void => {
      internalRef.current = node
      if (panelRef !== undefined) {
        if (typeof panelRef === 'function') panelRef(node)
        else (panelRef as React.MutableRefObject<HTMLDivElement | null>).current = node
      }
    },
    [panelRef]
  )

  const initial =
    reduced || axis === 'none'
      ? { opacity: 0 }
      : axis === 'x'
        ? { opacity: 0, x: 24 }
        : { opacity: 0, y: 16 }
  const animateIn = { opacity: 1, x: 0, y: 0 }

  return (
    <AnimatePresence>
      {open ? (
        <Portal label="modal">
          <div
            data-si-modal=""
            style={layerStyle(layer)}
            className="fixed inset-0 flex items-center justify-center p-4 sm:p-6"
          >
            {scrim ? (
              <motion.div
                data-testid="scrim"
                aria-hidden="true"
                className="absolute inset-0 bg-scrim"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: reduced ? 0 : 0.2, ease: [0.32, 0, 0.2, 1] }}
                onClick={onDismiss}
              />
            ) : (
              <div
                data-testid="scrim"
                aria-hidden="true"
                className="absolute inset-0"
                onClick={onDismiss}
              />
            )}
            <motion.div
              ref={setPanel}
              role={role}
              aria-modal="true"
              aria-labelledby={ariaLabelledBy}
              aria-describedby={ariaDescribedBy}
              data-si-modal-panel=""
              initial={initial}
              animate={animateIn}
              exit={reduced ? { opacity: 0 } : { opacity: 0, y: 10, transition: { duration: 0.16 } }}
              transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
              className={cn(
                'relative w-full max-w-md rounded-lg border border-line bg-surface',
                'shadow-[0_24px_64px_-16px_rgb(0_0_0/0.4)]',
                className
              )}
            >
              {children}
            </motion.div>
          </div>
        </Portal>
      ) : null}
    </AnimatePresence>
  )
}

/* --------------------------------------------------------- side sheet ---- */

export type SheetSide = 'left' | 'right' | 'top' | 'bottom'

const SHEET_AXIS: Record<SheetSide, { x: number; y: number }> = {
  left: { x: -24, y: 0 },
  right: { x: 24, y: 0 },
  top: { x: 0, y: -24 },
  bottom: { x: 0, y: 24 }
}

export interface SheetSurfaceProps extends Omit<ModalSurfaceProps, 'axis'> {
  side?: SheetSide
  className?: string
}

/**
 * A surface that slides from an edge and hugs it. `scrim: false`
 * renders the non-modal flavor: a transparent backdrop that neither
 * dims nor closes on press (composer tool trays), the panel keeps
 * `role="dialog"` but drops `aria-modal`.
 */
export function SheetSurface({ side = 'right', className, ...rest }: SheetSurfaceProps): ReactNode {
  const reduced = useReducedMotion() ?? false
  const initialOffset = SHEET_AXIS[side]
  const positionClass: Record<SheetSide, string> = {
    left: 'left-0 top-0 h-full max-w-[min(420px,88vw)] rounded-r-lg',
    right: 'right-0 top-0 h-full max-w-[min(420px,88vw)] rounded-l-lg',
    top: 'top-0 left-0 w-full max-h-[min(420px,88vh)] rounded-b-lg',
    bottom: 'bottom-0 left-0 w-full max-h-[min(420px,88vh)] rounded-t-lg'
  }

  // Wire the declared (inherited) panelRef so drawer/sheet consumers
  // can own the focus trap — same merge pattern as ModalSurface.
  const internalRef = useRef<HTMLDivElement | null>(null)
  const setPanel = useCallback(
    (node: HTMLDivElement | null): void => {
      internalRef.current = node
      if (rest.panelRef !== undefined) {
        if (typeof rest.panelRef === 'function') rest.panelRef(node)
        else (rest.panelRef as React.MutableRefObject<HTMLDivElement | null>).current = node
      }
    },
    [rest.panelRef]
  )

  const modal = rest.scrim !== false

  return (
    <AnimatePresence>
      {rest.open ? (
        <Portal label="sheet">
          <div
            data-si-sheet=""
            style={layerStyle(rest.layer ?? 'drawer')}
            className="fixed inset-0"
          >
            {modal ? (
              <motion.div
                data-testid="scrim"
                aria-hidden="true"
                className="absolute inset-0 bg-scrim"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: reduced ? 0 : 0.2, ease: [0.32, 0, 0.2, 1] }}
                onClick={rest.onDismiss}
              />
            ) : (
              <div data-testid="scrim" aria-hidden="true" className="absolute inset-0" />
            )}
            <motion.div
              ref={setPanel}
              role={rest.role ?? 'dialog'}
              aria-modal={modal ? 'true' : undefined}
              aria-labelledby={rest.ariaLabelledBy}
              aria-describedby={rest.ariaDescribedBy}
              data-si-sheet-panel=""
              initial={reduced ? { opacity: 0 } : { opacity: 0, ...initialOffset }}
              animate={reduced ? { opacity: 1 } : { opacity: 1, x: 0, y: 0 }}
              exit={reduced ? { opacity: 0 } : { opacity: 0, ...initialOffset }}
              transition={{ duration: 0.26, ease: [0.16, 1, 0.3, 1] }}
              className={cn(
                'absolute border border-line bg-surface',
                'shadow-[0_24px_64px_-16px_rgb(0_0_0/0.4)]',
                positionClass[side],
                className
              )}
            >
              {rest.children}
            </motion.div>
          </div>
        </Portal>
      ) : null}
    </AnimatePresence>
  )
}
