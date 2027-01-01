import { useEffect, useRef, useState } from 'react'
import type { RefObject } from 'react'

/**
 * SelfImpulse — hover intent.
 *
 * Delays pointer-enter/leave callbacks so quick pointer passes never
 * trigger overlay churn. `enterDelay` requires the pointer to actually
 * rest on the element before `onEnter` fires; leaving cancels a pending
 * enter and (once entered) schedules `onLeave`. Re-entering during the
 * leave window retracts the dismissal — the tooltip "grace" behavior.
 */

export interface UseHoverIntentHandlers {
  /** Fires `enterDelay` ms after the pointer rests on the element. */
  onEnter?: () => void
  /** Fires `leaveDelay` ms after the pointer leaves (if it had entered). */
  onLeave?: () => void
}

export interface UseHoverIntentOptions {
  /** Rest time required before `onEnter` fires. Default: `100`. */
  enterDelay?: number
  /** Grace period before `onLeave` fires. Default: `0`. */
  leaveDelay?: number
}

export interface UseHoverIntentResult<T extends Element> {
  /** Attach to the watched element. */
  ref: RefObject<T | null>
  /** Whether the pointer is considered on the element (delay applied). */
  hovered: boolean
}

export function useHoverIntent<T extends Element>(
  handlers: UseHoverIntentHandlers,
  options: UseHoverIntentOptions = {}
): UseHoverIntentResult<T> {
  const { onEnter, onLeave } = handlers
  const { enterDelay = 100, leaveDelay = 0 } = options

  const ref = useRef<T | null>(null)
  const [hovered, setHovered] = useState(false)
  const enteredRef = useRef(false)
  const enterTimer = useRef<number | null>(null)
  const leaveTimer = useRef<number | null>(null)

  // Latest-value boxes: timers always fire the freshest callbacks and
  // read the freshest delays, without rebinding native listeners.
  const liveRef = useRef({ onEnter, onLeave, enterDelay, leaveDelay })
  useEffect(() => {
    liveRef.current = { onEnter, onLeave, enterDelay, leaveDelay }
  })

  useEffect(() => {
    const node = ref.current
    if (node === null || typeof window === 'undefined') return

    const clearEnter = (): void => {
      if (enterTimer.current !== null) {
        window.clearTimeout(enterTimer.current)
        enterTimer.current = null
      }
    }
    const clearLeave = (): void => {
      if (leaveTimer.current !== null) {
        window.clearTimeout(leaveTimer.current)
        leaveTimer.current = null
      }
    }

    const onPointerEnter = (): void => {
      clearLeave()
      if (enteredRef.current) return
      clearEnter()
      enterTimer.current = window.setTimeout((): void => {
        enterTimer.current = null
        enteredRef.current = true
        setHovered(true)
        liveRef.current.onEnter?.()
      }, Math.max(liveRef.current.enterDelay, 0))
    }

    const onPointerLeave = (): void => {
      clearEnter()
      if (!enteredRef.current) return
      clearLeave()
      leaveTimer.current = window.setTimeout((): void => {
        leaveTimer.current = null
        enteredRef.current = false
        setHovered(false)
        liveRef.current.onLeave?.()
      }, Math.max(liveRef.current.leaveDelay, 0))
    }

    node.addEventListener('pointerenter', onPointerEnter)
    node.addEventListener('pointerleave', onPointerLeave)
    return () => {
      clearEnter()
      clearLeave()
      node.removeEventListener('pointerenter', onPointerEnter)
      node.removeEventListener('pointerleave', onPointerLeave)
    }
  }, [])

  return { ref, hovered }
}
