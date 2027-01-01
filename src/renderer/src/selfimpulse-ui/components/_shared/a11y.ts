/**
 * SelfImpulse — accessibility engine.
 *
 * Hand-built focus management used by every overlay component:
 * traps (dialog, drawer), restores focus to the trigger, roving
 * tabindex lists (menus, toolbars), and menu typeahead. Writing this
 * once — correctly — is what lets thirty overlay components all
 * behave the same under a keyboard and screen reader.
 */

import { useCallback, useEffect, useRef, useState } from 'react'

/* ------------------------------------------------------------- focus ---- */

const FOCUSABLE = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
  '[contenteditable="true"]'
].join(',')

/** Every element inside `container` that can receive keyboard focus. */
export function focusableIn(container: HTMLElement): HTMLElement[] {
  const nodes = Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE))
  return nodes.filter(
    (node) =>
      node.offsetParent !== null ||
      node === document.activeElement ||
      node.closest('[data-si-layer-root]') !== null
  )
}

/**
 * Move focus into `container` and cycle Tab inside it. Returns the
 * detach function. This is a real trap — screen readers and keyboard
 * users cannot fall out the bottom of a dialog into the page behind.
 */
export function trapFocus(container: HTMLElement, onEscape?: () => void): () => void {
  const previouslyFocused =
    document.activeElement instanceof HTMLElement ? document.activeElement : null

  const focusFirst = (): void => {
    const target =
      container.querySelector<HTMLElement>('[data-autofocus]') ?? focusableIn(container)[0] ?? container
    target.focus({ preventScroll: true })
  }
  // Focus on the next frame so the layer has been laid out.
  const raf = requestAnimationFrame(focusFirst)

  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === 'Escape') {
      // Only swallow Escape when this trap owns it; otherwise let it
      // bubble so document-level dismissals (useEscapeKey) still fire.
      if (onEscape !== undefined) {
        event.stopPropagation()
        onEscape()
      }
      return
    }
    if (event.key !== 'Tab') return

    const focusables = focusableIn(container)
    if (focusables.length === 0) {
      event.preventDefault()
      return
    }
    const first = focusables[0]
    const last = focusables[focusables.length - 1]
    const active = document.activeElement

    if (!event.shiftKey && (active === last || active === container || active === null)) {
      event.preventDefault()
      first.focus({ preventScroll: true })
    } else if (event.shiftKey && (active === first || active === container || active === null)) {
      event.preventDefault()
      last.focus({ preventScroll: true })
    } else if (!container.contains(active)) {
      event.preventDefault()
      first.focus({ preventScroll: true })
    }
  }

  container.addEventListener('keydown', onKeyDown)
  return () => {
    cancelAnimationFrame(raf)
    container.removeEventListener('keydown', onKeyDown)
    if (previouslyFocused !== null && previouslyFocused.isConnected) {
      previouslyFocused.focus({ preventScroll: true })
    }
  }
}

/** React binding of `trapFocus` for the lifetime of `active`. */
export function useFocusTrap(
  ref: React.RefObject<HTMLElement | null>,
  active: boolean,
  onEscape?: () => void
): void {
  const escapeRef = useRef(onEscape)
  escapeRef.current = onEscape

  // Panels portal into the layer root and mount one render pass AFTER
  // `active` flips, so reading the ref synchronously in the effect
  // below would find null and bail forever. Track the node in state
  // and re-check it on the next frame — the portal's mount effect has
  // re-rendered by then and the ref is populated.
  const [node, setNode] = useState<HTMLElement | null>(null)
  useEffect(() => {
    if (!active) {
      setNode(null)
      return
    }
    if (ref.current !== null) {
      setNode(ref.current)
      return
    }
    const frame = requestAnimationFrame(() => setNode(ref.current))
    return () => cancelAnimationFrame(frame)
  }, [ref, active])

  const escape = onEscape !== undefined ? (): void => escapeRef.current?.() : undefined
  useEffect(() => {
    if (!active || node === null) return
    return trapFocus(node, escape)
  }, [node, active, escape])
}

/* -------------------------------------------------------- typeahead ----- */

/**
 * Menu typeahead matching: given the items' labels and the keys typed
 * so far, find the index of the item to jump to (WAI-ARIA menu
 * keyboard behavior — repeated characters cycle through matches).
 */
export function matchTypeahead(labels: readonly string[], query: string): number {
  if (query.length === 0) return -1
  const lower = query.toLowerCase()
  for (let i = 0; i < labels.length; i += 1) {
    if (labels[i]?.toLowerCase().startsWith(lower) === true) return i
  }
  if (query.length === 1) {
    for (let i = 0; i < labels.length; i += 1) {
      if (labels[i]?.toLowerCase().includes(lower) === true) return i
    }
  }
  return -1
}

/**
 * Accumulate keystrokes into a query that resets after a pause — the
 * standard typeahead buffer. Returns the live query; a timer clears
 * it 500ms after the last keypress.
 */
export function useTypeahead(enabled: boolean): {
  push: (key: string) => string
  reset: () => void
  query: () => string
} {
  const buffer = useRef('')
  const timer = useRef<number | null>(null)
  const push = useCallback(
    (key: string) => {
      if (!enabled) return ''
      buffer.current += key
      if (timer.current !== null) window.clearTimeout(timer.current)
      timer.current = window.setTimeout(() => {
        buffer.current = ''
      }, 500)
      return buffer.current
    },
    [enabled]
  )
  const reset = useCallback(() => {
    buffer.current = ''
    if (timer.current !== null) window.clearTimeout(timer.current)
  }, [])
  const query = useCallback(() => buffer.current, [])
  useEffect(() => () => reset(), [reset])
  return { push, reset, query }
}

/* ---------------------------------------------------- roving tabindex --- */

export interface RovingOptions {
  /** Total items in the list. */
  count: number
  /** Currently active index. */
  active: number
  /** Change the active index. */
  setActive: (index: number) => void
  /** Loop from last to first on arrow. Default true. */
  loop?: boolean
  /** Treat the list as a grid row (`left/right` also move). Default true. */
  horizontal?: boolean
}

/**
 * WAI-ARIA roving tabindex keyboard handler. Attach the returned
 * `onKeyDown` to the list container; children carry `tabIndex={i ===
 * active ? 0 : -1}`. Home/End, Arrows and (optionally) wrapping are
 * all handled.
 */
export function useRovingTabIndex(options: RovingOptions): {
  onKeyDown: (event: React.KeyboardEvent<HTMLElement>) => void
} {
  const { count, active, setActive, loop = true, horizontal = true } = options

  const onKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLElement>): void => {
      if (count === 0) return
      const clamp = (index: number): number => {
        if (loop) return (index + count) % count
        return Math.max(0, Math.min(count - 1, index))
      }
      let handled = true
      switch (event.key) {
        case 'ArrowDown':
          setActive(clamp(active + 1))
          break
        case 'ArrowUp':
          setActive(clamp(active - 1))
          break
        case 'ArrowRight':
          if (!horizontal) {
            handled = false
            break
          }
          setActive(clamp(active + 1))
          break
        case 'ArrowLeft':
          if (!horizontal) {
            handled = false
            break
          }
          setActive(clamp(active - 1))
          break
        case 'Home':
          setActive(0)
          break
        case 'End':
          setActive(count - 1)
          break
        default:
          handled = false
      }
      if (handled) {
        event.preventDefault()
        event.stopPropagation()
      }
    },
    [count, active, setActive, loop, horizontal]
  )

  return { onKeyDown }
}

/* ------------------------------------------------------- announcements - */

/**
 * Polite live region channel. Returns `announce(text)`; the region
 * persists in the layer root so repeated announcements reuse one node
 * and screen readers announce each change exactly once.
 */
export function liveRegion(): { announce: (text: string) => void; dispose: () => void } {
  if (typeof document === 'undefined') {
    return { announce: () => undefined, dispose: () => undefined }
  }
  const host =
    document.getElementById('si-live-region') ??
    (() => {
      const node = document.createElement('div')
      node.id = 'si-live-region'
      node.setAttribute('aria-live', 'polite')
      node.setAttribute('role', 'status')
      node.style.position = 'absolute'
      node.style.width = '1px'
      node.style.height = '1px'
      node.style.overflow = 'hidden'
      node.style.clipPath = 'inset(50%)'
      document.body.appendChild(node)
      return node
    })()
  let sequence = 0
  return {
    announce: (text: string) => {
      sequence += 1
      // Toggle text so identical consecutive messages re-announce.
      host.textContent = sequence % 2 === 0 ? `${text} ` : text
    },
    dispose: () => {
      host.textContent = ''
    }
  }
}

/**
 * Merge refs from the wild — `ref={mergeRefs(a, b)}` — used by overlay
 * wrappers that own a DOM node while forwarding the consumer's ref.
 */
export function mergeRefs<T>(...refs: Array<React.Ref<T> | undefined>): (node: T | null) => void {
  return (node) => {
    for (const ref of refs) {
      if (typeof ref === 'function') ref(node)
      else if (ref !== null && ref !== undefined) {
        ;(ref as React.MutableRefObject<T | null>).current = node
      }
    }
  }
}
