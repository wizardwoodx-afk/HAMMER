import { useEffect, useRef, useState } from 'react'
import type { RefObject } from 'react'

/**
 * SelfImpulse — scroll info.
 *
 * Directional scroll telemetry for the guarded element: position,
 * `atTop`/`atBottom` edges and travel direction. The feed for sticky
 * headers, edge-fade hints and "load more" loaders. Measured once on
 * mount and on every `scroll` event; edge detection allows a 1px
 * threshold for fractional-pixel scrolling.
 */

export type ScrollDirection = 'up' | 'down' | null

export interface ScrollInfo {
  /** Current `scrollLeft` in px. */
  x: number
  /** Current `scrollTop` in px. */
  y: number
  /** Whether the top edge is reached (`y <= threshold`). */
  atTop: boolean
  /** Whether the bottom edge is reached (within `threshold`). */
  atBottom: boolean
  /** Travel direction since the previous scroll event. */
  direction: ScrollDirection
}

export interface UseScrollInfoResult<T extends HTMLElement> {
  /** Attach to the scrollable element. */
  ref: RefObject<T | null>
  /** Latest scroll telemetry. */
  info: ScrollInfo
}

const INITIAL_INFO: ScrollInfo = { x: 0, y: 0, atTop: true, atBottom: true, direction: null }

export function useScrollInfo<T extends HTMLElement>(threshold: number = 1): UseScrollInfoResult<T> {
  const ref = useRef<T | null>(null)
  const [info, setInfo] = useState<ScrollInfo>(INITIAL_INFO)

  useEffect(() => {
    const node = ref.current
    if (node === null || typeof window === 'undefined') return

    const measure = (previous: ScrollInfo): ScrollInfo => {
      const x = node.scrollLeft
      const y = node.scrollTop
      const atTop = y <= threshold
      const atBottom = y + node.clientHeight >= node.scrollHeight - threshold
      const direction: ScrollDirection = previous.y === y ? previous.direction : y > previous.y ? 'down' : 'up'
      if (
        previous.x === x &&
        previous.y === y &&
        previous.atTop === atTop &&
        previous.atBottom === atBottom &&
        previous.direction === direction
      ) {
        return previous
      }
      return { x, y, atTop, atBottom, direction }
    }

    setInfo((previous: ScrollInfo): ScrollInfo => measure(previous))

    const onScroll = (): void => {
      setInfo((previous: ScrollInfo): ScrollInfo => measure(previous))
    }

    node.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      node.removeEventListener('scroll', onScroll)
    }
  }, [threshold])

  return { ref, info }
}
