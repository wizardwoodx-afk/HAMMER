/**
 * SelfImpulse — anchor positioning engine.
 *
 * One geometry engine shared by popovers, dropdown menus, hover
 * cards, tooltips, select menus and the command palette. It positions
 * a floating layer against an anchor rect, flips it when there is no
 * room, shifts it to stay inside the viewport, clamps sizes, and
 * computes the arrow tip. Because every floating surface shares this
 * module, edge-case fixes (tiny viewports, nested flips, fractional
 * device pixels) happen once for the whole app.
 */

import { useCallback, useLayoutEffect, useRef, useState } from 'react'

export type Placement =
  | 'top'
  | 'top-start'
  | 'top-end'
  | 'bottom'
  | 'bottom-start'
  | 'bottom-end'
  | 'left'
  | 'left-start'
  | 'left-end'
  | 'right'
  | 'right-start'
  | 'right-end'

const SIDE_TO_PLACEMENTS: Record<string, Placement[]> = {
  top: ['top', 'top-start', 'top-end'],
  bottom: ['bottom', 'bottom-start', 'bottom-end'],
  left: ['left', 'left-start', 'left-end'],
  right: ['right', 'right-start', 'right-end']
}

export interface PopperMargins {
  /** Distance from the anchor to the floating layer, px. */
  offset: number
  /** Minimum gap to the viewport edge, px. */
  padding: number
  /** Viewport width override for tests. */
  viewportWidth?: number
  /** Viewport height override for tests. */
  viewportHeight?: number
}

export interface PopperGeometry {
  /** Translated position for the layer's top-left corner. */
  x: number
  y: number
  /** Placement after flip (may differ from the requested one). */
  placement: Placement
  /** Arrow tip coordinates relative to the layer box, if requested. */
  arrow: { x: number; y: number } | null
  /** Sides that ran out of room (drives flip on the next pass). */
  overflow: { top: boolean; right: boolean; bottom: boolean; left: boolean }
}

export interface PopperInput extends PopperMargins {
  /** Anchor rect (viewport-relative). */
  anchor: { x: number; y: number; width: number; height: number }
  /** Floating layer rect (already rendered once, measured). */
  floating: { width: number; height: number }
  placement: Placement
}

function sideOf(placement: Placement): 'top' | 'bottom' | 'left' | 'right' {
  return placement.split('-')[0] as 'top' | 'bottom' | 'left' | 'right'
}

function axisOf(placement: Placement): 'x' | 'y' {
  const side = sideOf(placement)
  return side === 'top' || side === 'bottom' ? 'y' : 'x'
}

function flipPlacement(placement: Placement): Placement | null {
  const side = sideOf(placement)
  const group = SIDE_TO_PLACEMENTS[side]
  const index = group.indexOf(placement)
  const opposite =
    side === 'top'
      ? 'bottom'
      : side === 'bottom'
        ? 'top'
        : side === 'left'
          ? 'right'
          : 'left'
  const oppositeGroup = SIDE_TO_PLACEMENTS[opposite]
  return oppositeGroup[index] ?? oppositeGroup[0]
}

/**
 * Pure placement math. No DOM — fully unit-testable, and the React
 * binding below is a thin re-render loop around it.
 */
export function computePopper(input: PopperInput): PopperGeometry {
  const { anchor, floating, placement: requested } = input
  const offset = input.offset
  const padding = input.padding
  const viewportWidth =
    input.viewportWidth ?? (typeof window === 'undefined' ? 1280 : window.innerWidth)
  const viewportHeight =
    input.viewportHeight ?? (typeof window === 'undefined' ? 800 : window.innerHeight)

  let placement = requested
  let overflow: PopperGeometry['overflow'] = { top: false, right: false, bottom: false, left: false }

  const compute = (
    forPlacement: Placement
  ): { x: number; y: number; overflow: PopperGeometry['overflow'] } => {
    const side = sideOf(forPlacement)
    const align = forPlacement.split('-')[1] ?? ''
    let x = anchor.x
    let y = anchor.y

    if (side === 'top' || side === 'bottom') {
      y = side === 'top' ? anchor.y - floating.height - offset : anchor.y + anchor.height + offset
      if (align === 'start') x = anchor.x
      else if (align === 'end') x = anchor.x + anchor.width - floating.width
      else x = anchor.x + anchor.width / 2 - floating.width / 2
    } else {
      x = side === 'left' ? anchor.x - floating.width - offset : anchor.x + anchor.width + offset
      if (align === 'start') y = anchor.y
      else if (align === 'end') y = anchor.y + anchor.height - floating.height
      else y = anchor.y + anchor.height / 2 - floating.height / 2
    }

    const ov = {
      top: y < padding,
      right: x + floating.width > viewportWidth - padding,
      bottom: y + floating.height > viewportHeight - padding,
      left: x < padding
    }
    return { x, y, overflow: ov }
  }

  let result = compute(placement)
  overflow = result.overflow

  // Flip once when the preferred side ran out of room.
  const mainSide = sideOf(placement)
  if ((mainSide === 'bottom' && overflow.bottom) || (mainSide === 'top' && overflow.top)) {
    const flip = flipPlacement(placement)
    if (flip !== null) {
      placement = flip
      result = compute(placement)
      overflow = result.overflow
    }
  }

  // Shift along the main axis to stay in the viewport.
  let { x, y } = result
  if (axisOf(placement) === 'y') {
    if (x < padding) x = padding
    if (x + floating.width > viewportWidth - padding) {
      x = Math.max(padding, viewportWidth - padding - floating.width)
    }
  } else {
    if (y < padding) y = padding
    if (y + floating.height > viewportHeight - padding) {
      y = Math.max(padding, viewportHeight - padding - floating.height)
    }
  }

  // Arrow tip — clamped to the layer box.
  let arrow: PopperGeometry['arrow'] = null
  const resolvedSide = sideOf(placement)
  if (placement === requested || placement === flipPlacement(requested)) {
    const cx = anchor.x + anchor.width / 2
    const cy = anchor.y + anchor.height / 2
    const tipX = Math.max(Math.min(cx, x + floating.width - 8), x + 8)
    const tipY = Math.max(Math.min(cy, y + floating.height - 8), y + 8)
    if (resolvedSide === 'top' || resolvedSide === 'bottom') {
      arrow = { x: tipX - x, y: resolvedSide === 'top' ? floating.height : 0 }
    } else {
      arrow = { x: resolvedSide === 'left' ? floating.width : 0, y: tipY - y }
    }
  }

  return { x, y, placement, arrow, overflow }
}

/* ------------------------------------------------------ react binding --- */

export interface UsePopperOptions extends PopperMargins {
  /** Is the layer currently open (drives listeners + measurement). */
  open: boolean
  /** Preferred placement. Default 'bottom-start'. */
  placement?: Placement
  /** Re-run when these deps change (selection size changes etc). */
  deps?: ReadonlyArray<unknown>
}

export interface PopperState {
  style: React.CSSProperties
  arrowStyle: React.CSSProperties | null
  placement: Placement
  /** Set on the layer once it has been measured (no flash at 0,0). */
  ready: boolean
  measureRef: (node: HTMLElement | null) => void
  update: () => void
}

/**
 * Position a floating layer against `anchorRef` while `open`. The
 * hook returns the style for the layer (already carrying the ladder
 * z-index for its `layer`) and for the optional arrow. Re-measures on
 * scroll (capture phase — catches scrolls in any container), window
 * resize, and content mutation.
 */
export function usePopper(
  anchorRef: React.RefObject<HTMLElement | null>,
  options: UsePopperOptions
): PopperState {
  const { open, placement = 'bottom-start', offset = 8, padding = 8, deps = [] } = options
  const floatingRef = useRef<HTMLElement | null>(null)
  const [geometry, setGeometry] = useState<PopperGeometry | null>(null)
  const [ready, setReady] = useState(false)

  const measure = useCallback(() => {
    const anchor = anchorRef.current
    const floating = floatingRef.current
    if (anchor === null || floating === null) return
    const anchorRect = anchor.getBoundingClientRect()
    const floatingRect = floating.getBoundingClientRect()
    setGeometry(
      computePopper({
        anchor: { x: anchorRect.x, y: anchorRect.y, width: anchorRect.width, height: anchorRect.height },
        floating: { width: floatingRect.width, height: floatingRect.height },
        placement,
        offset,
        padding
      })
    )
    setReady(true)
  }, [anchorRef, placement, offset, padding])

  const measureRef = useCallback(
    (node: HTMLElement | null) => {
      floatingRef.current = node
      if (node !== null && open) measure()
    },
    [open, measure]
  )

  useLayoutEffect(() => {
    if (!open) {
      setGeometry(null)
      setReady(false)
      return
    }
    measure()
    const observer = new ResizeObserver(measure)
    if (floatingRef.current !== null) observer.observe(floatingRef.current)
    if (anchorRef.current !== null) observer.observe(anchorRef.current)

    const onScroll = (): void => measure()
    window.addEventListener('scroll', onScroll, true)
    window.addEventListener('resize', onScroll)
    const mutation = new MutationObserver(measure)
    if (floatingRef.current !== null) {
      mutation.observe(floatingRef.current, { childList: true, subtree: true })
    }

    return () => {
      observer.disconnect()
      mutation.disconnect()
      window.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('resize', onScroll)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, measure, anchorRef, ...deps])

  const style: React.CSSProperties =
    geometry === null
      ? { position: 'fixed', top: 0, left: 0, visibility: 'hidden' }
      : {
          position: 'fixed',
          top: 0,
          left: 0,
          transform: `translate3d(${Math.round(geometry.x * 10) / 10}px, ${Math.round(geometry.y * 10) / 10}px, 0)`,
          visibility: ready ? 'visible' : 'hidden'
        }

  const arrowStyle: React.CSSProperties | null =
    geometry?.arrow === null || geometry === null
      ? null
      : {
          position: 'absolute',
          top: geometry.arrow.y,
          left: geometry.arrow.x,
          transform: 'translate(-50%, -50%) rotate(45deg)'
        }

  return { style, arrowStyle, placement: geometry?.placement ?? placement, ready, measureRef, update: measure }
}
