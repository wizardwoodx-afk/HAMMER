import { useEffect, useRef } from 'react'
import type { RefObject } from 'react'

/**
 * SelfImpulse — click outside.
 *
 * Notifies when a pointer press lands outside the guarded element(s)
 * — the dismiss primitive behind popovers, menus and inline editors.
 * Binds one passive `pointerdown` on the document and always invokes
 * the latest handler, so overlays re-render freely without listener
 * churn. Disabled when `enabled` is false (layer-stacking coordination).
 */

/** A live element ref — React's or a plain mutable box. */
export type OutsideRef<T extends Element> = RefObject<T | null> | { current: T | null }

export function useClickOutside<T extends Element>(
  refs: OutsideRef<T> | OutsideRef<T>[],
  onOutside: (event: Event) => void,
  enabled: boolean = true
): void {
  const refsRef = useRef<Array<OutsideRef<T>>>(Array.isArray(refs) ? refs : [refs])
  const handlerRef = useRef(onOutside)

  // Keep the live box fresh after every commit so the document listener
  // always reads the latest refs and handler without rebinding.
  useEffect(() => {
    refsRef.current = Array.isArray(refs) ? refs : [refs]
    handlerRef.current = onOutside
  })

  useEffect(() => {
    if (!enabled || typeof document === 'undefined') return

    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target
      if (!(target instanceof Node)) return
      const inside = refsRef.current.some((ref): boolean => {
        const node = ref.current
        return node !== null && node.contains(target)
      })
      if (inside) return
      handlerRef.current(event)
    }

    document.addEventListener('pointerdown', onPointerDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
    }
  }, [enabled])
}
