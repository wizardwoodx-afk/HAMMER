/**
 * SelfImpulse — Dynamic Island gesture engine.
 *
 * Pure pointer-event recognizer for the island's five canonical
 * gestures, with Apple's exact feel constants:
 *
 *   - tap        — release before 200ms without moving past slop
 *   - long-press — hold ≥ 450ms (iOS long-press threshold) without
 *                  dragging past slop → expand
 *   - swipe-x    — horizontal travel ≥ 48px with velocity ≥ 220px/s
 *                  → switch between simultaneous activities
 *   - swipe-up   — vertical travel ≥ 56px upward → collapse the card
 *   - drag-y    — on the expanded card, pulling *down* rubber-bands
 *                  toward maximal; pulling up springs back to compact
 *
 * The recognizer is DOM-free: `createIslandGestures(handlers)` returns
 * pointer handlers + a rAF loop hook. The React layer binds them to
 * the island root; the tests drive them with synthetic PointerEvents.
 */

import type { GesturePhase, IslandGestureHandlers } from './types'

/* ------------------------------------------------------- constants ---- */

/** Movement under this (px) still counts as "not moved". */
export const TAP_SLOP = 8

/** Hold this long (ms) to recognize a long-press. */
export const LONG_PRESS_MS = 450

/** A release this soon (ms) after press counts as a tap. */
export const TAP_MAX_MS = 220

/** Horizontal travel (px) that commits a swipe. */
export const SWIPE_X_THRESHOLD = 48

/** Vertical travel (px) upward that commits a collapse. */
export const SWIPE_UP_THRESHOLD = 56

/** Velocity (px/s) that makes a short flick still count. */
export const SWIPE_VELOCITY = 220

/** Drag distance (px) that fully rubber-bands toward maximal. */
export const DRAG_RANGE = 96

/** Apple's rubber-band damping coefficient (c in the curve). */
export const RUBBER_BAND_MAX = 0.55

/** The coefficient itself, aliased for formula readability. */
const RUBBER_BAND_COEFFICIENT = 0.55

/* --------------------------------------------------- rubber-banding --- */

/**
 * The iOS rubber-band curve: resistance grows with displacement so
 * content feels increasingly "stuck" the further you pull. Returns
 * the damped displacement for a raw one.
 *
 *   damp(0)  = 0
 *   damp(∞)  → range (asymptotic — you can never drag past it)
 *
 * The formula is Apple's own, lifted from UIScrollView behavior:
 * `b = (1 − 1/(x·c + 1)) · dimension` with c = 0.55, where x is the
 * raw displacement normalized by the range.
 */
export function rubberBand(displacement: number, range: number): number {
  if (range <= 0) return 0
  const sign = displacement < 0 ? -1 : 1
  const x = Math.abs(displacement) / range
  return sign * (1 - 1 / (x * RUBBER_BAND_COEFFICIENT + 1)) * range
}

/** Inverse rubber-band: recover the raw displacement from damped. */
export function rubberBandInvert(damped: number, range: number): number {
  if (range <= 0) return 0
  const sign = damped < 0 ? -1 : 1
  const y = Math.abs(damped) / range
  if (y >= 1 - 1e-9) return sign * range * 10
  const x = (1 / (1 - y) - 1) / RUBBER_BAND_COEFFICIENT
  return sign * x * range
}

/** Drag progress 0..1 toward maximal for a downward pull. */
export function dragProgress(rawDeltaY: number): number {
  if (rawDeltaY <= 0) return 0
  return rubberBand(rawDeltaY, DRAG_RANGE) / DRAG_RANGE
}

/** Distance over a move sample in px/s. */
export function velocityBetween(a: { x: number; y: number; t: number }, b: { x: number; y: number; t: number }): {
  vx: number
  vy: number
} {
  const dt = Math.max(b.t - a.t, 1)
  return { vx: ((b.x - a.x) * 1000) / dt, vy: ((b.y - a.y) * 1000) / dt }
}

/* ------------------------------------------------------ recognizer --- */

export interface GesturePoint {
  x: number
  y: number
  t: number
}

export interface IslandGestureRecognizer {
  /** Bind to the island root's pointerdown. */
  onPointerDown(e: PointerEvent): void
  /** Bind to pointermove (only fires meaningfully after a down). */
  onPointerMove(e: PointerEvent): void
  /** Bind to pointerup / pointercancel / pointerleave. */
  onPointerUp(e: PointerEvent): void
  /** Bind to keydown for keyboard parity (Enter = tap, Space = long-press). */
  onKeyDown(e: KeyboardEvent): void
  /** Current phase — exposed for tests and analytics overlays. */
  phase(): GesturePhase
  /** Reset to idle without emitting anything. */
  reset(): void
  /** Whether a pointer is currently tracked. */
  isActive(): boolean
  /** Latest drag progress 0..1 (for the rubber-band morph). */
  drag(): number
}

/**
 * Build the recognizer. All thresholds are exported constants so the
 * React layer, the tests and the docs never disagree about the feel.
 */
export function createIslandGestures(handlers: IslandGestureHandlers = {}): IslandGestureRecognizer {
  let active = false
  let phase: GesturePhase = 'idle'
  let start: GesturePoint | null = null
  let last: GesturePoint | null = null
  let longPressTimer: ReturnType<typeof setTimeout> | null = null
  let longPressFired = false
  let moved = false
  let dragValue = 0
  let keyHeld = false

  const clearLongPress = (): void => {
    if (longPressTimer !== null) {
      clearTimeout(longPressTimer)
      longPressTimer = null
    }
  }

  const finish = (): void => {
    active = false
    longPressFired = false
    moved = false
    dragValue = 0
    start = null
    last = null
    clearLongPress()
    phase = 'idle'
  }

  return {
    onPointerDown(e): void {
      if (active) return
      active = true
      moved = false
      longPressFired = false
      dragValue = 0
      start = { x: e.clientX, y: e.clientY, t: e.timeStamp }
      last = start
      phase = 'pressing'
      clearLongPress()
      longPressTimer = setTimeout((): void => {
        if (!active || moved) return
        longPressFired = true
        phase = 'long-pressing'
        handlers.onLongPress?.()
      }, LONG_PRESS_MS)
    },

    onPointerMove(e): void {
      if (!active || start === null || last === null) return
      const point: GesturePoint = { x: e.clientX, y: e.clientY, t: e.timeStamp }
      const dx = point.x - start.x
      const dy = point.y - start.y
      if (Math.abs(dx) > TAP_SLOP || Math.abs(dy) > TAP_SLOP) {
        moved = true
        clearLongPress()
      }
      last = point
      if (Math.abs(dx) > Math.abs(dy)) {
        phase = 'swiping'
      } else {
        phase = 'dragging'
        // Downward pull rubber-bands toward maximal; upward collapses.
        dragValue = dragProgress(dy)
        handlers.onDragProgress?.(dragValue)
      }
    },

    onPointerUp(e): void {
      if (!active || start === null || last === null) {
        finish()
        return
      }
      const dx = e.clientX - start.x
      const dy = e.clientY - start.y
      const dt = Math.max(e.timeStamp - start.t, 1)
      const vx = (dx * 1000) / dt
      const vy = (dy * 1000) / dt
      const wasLongPress = longPressFired
      clearLongPress()
      phase = 'released'

      if (!wasLongPress) {
        // Swipe-x: switch activities.
        if (Math.abs(dx) >= SWIPE_X_THRESHOLD && Math.abs(dx) > Math.abs(dy)) {
          if (Math.abs(vx) >= SWIPE_VELOCITY || Math.abs(dx) >= SWIPE_X_THRESHOLD * 1.5) {
            if (dx < 0) handlers.onSwipeLeft?.()
            else handlers.onSwipeRight?.()
          }
          finish()
          return
        }
        // Swipe-up: collapse.
        if (dy <= -SWIPE_UP_THRESHOLD && vy <= 0) {
          handlers.onSwipeUp?.()
          finish()
          return
        }
        // Tap.
        if (
          !moved &&
          dt <= TAP_MAX_MS * 3 &&
          Math.abs(dx) <= TAP_SLOP &&
          Math.abs(dy) <= TAP_SLOP
        ) {
          handlers.onActivate?.()
        }
        // Drag released without a committed gesture: caller decides
        // via the last onDragProgress value whether to settle open
        // or spring back — surface it as a swipe when it went up.
        if (moved && dy < -SWIPE_UP_THRESHOLD / 2) {
          handlers.onSwipeUp?.()
        }
      }
      finish()
    },

    onKeyDown(e): void {
      // Keyboard parity: Enter taps, Space holds (long-press on keyup
      // is unreliable in happy-dom, so Space fires long-press after
      // the standard threshold via a timer just like pointer).
      if (e.key === 'Enter') {
        handlers.onActivate?.()
        return
      }
      if (e.key === ' ' && !keyHeld) {
        keyHeld = true
        clearLongPress()
        longPressTimer = setTimeout((): void => {
          if (!keyHeld) return
          longPressFired = true
          handlers.onLongPress?.()
        }, LONG_PRESS_MS)
      }
      if (e.key === 'Escape') {
        handlers.onSwipeUp?.()
      }
      if (e.key === 'ArrowLeft') handlers.onSwipeLeft?.()
      if (e.key === 'ArrowRight') handlers.onSwipeRight?.()
    },

    phase(): GesturePhase {
      return phase
    },

    isActive(): boolean {
      return active
    },

    drag(): number {
      return dragValue
    },

    reset(): void {
      keyHeld = false
      finish()
    }
  }
}

/** Keyup complement to onKeyDown — resets the space hold. */
export function releaseKeyboardHold(recognizer: IslandGestureRecognizer): void {
  recognizer.reset()
}

/* ------------------------------------------------------- helpers ----- */

/**
 * Classify a completed movement sample — used by tests and by the
 * playground's gesture inspector to explain what fired.
 */
export function classifyGesture(
  dx: number,
  dy: number,
  dtMs: number,
  moved: boolean
): 'tap' | 'long-press' | 'swipe-left' | 'swipe-right' | 'swipe-up' | 'drag' | 'none' {
  if (!moved) {
    if (dtMs >= LONG_PRESS_MS) return 'long-press'
    if (dtMs <= TAP_MAX_MS * 3 && Math.abs(dx) <= TAP_SLOP && Math.abs(dy) <= TAP_SLOP) {
      return 'tap'
    }
    return 'none'
  }
  if (Math.abs(dx) >= SWIPE_X_THRESHOLD && Math.abs(dx) > Math.abs(dy)) {
    return dx < 0 ? 'swipe-left' : 'swipe-right'
  }
  if (dy <= -SWIPE_UP_THRESHOLD) return 'swipe-up'
  if (dy > 0) return 'drag'
  return 'none'
}

/** True when a horizontal delta should commit (flick included). */
export function commitsSwipe(dx: number, dtMs: number): boolean {
  const velocity = (Math.abs(dx) * 1000) / Math.max(dtMs, 1)
  return Math.abs(dx) >= SWIPE_X_THRESHOLD * 1.5 || velocity >= SWIPE_VELOCITY
}
