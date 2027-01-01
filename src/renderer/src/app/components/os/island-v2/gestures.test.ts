/**
 * Dynamic Island gesture tests.
 *
 * The recognizer is driven with synthetic PointerEvents at exactly
 * the threshold values: the feel constants (slop, long-press window,
 * swipe distances, flick velocity) are pinned so the island never
 * drifts from iOS feel.
 */

import { describe, expect, test, vi, beforeEach, afterEach } from 'vitest'
/* eslint-disable @typescript-eslint/no-unused-vars */
import {
  DRAG_RANGE,
  LONG_PRESS_MS,
  RUBBER_BAND_MAX,
  SWIPE_UP_THRESHOLD,
  SWIPE_VELOCITY,
  SWIPE_X_THRESHOLD,
  TAP_MAX_MS,
  TAP_SLOP,
  classifyGesture,
  commitsSwipe,
  createIslandGestures,
  dragProgress,
  rubberBand,
  rubberBandInvert,
  velocityBetween
} from './gestures'
/** Make a synthetic pointer event at (x, y) — timestamps come from the event clock. */
function pointer(x: number, y: number): PointerEvent {
  return new PointerEvent('pointerdown', {
    clientX: x,
    clientY: y,
    bubbles: true
  }) as PointerEvent & { timeStamp: number; clientX: number; clientY: number }
}

/** A recognizer with spy handlers. */
function rigged(): { recognizer: ReturnType<typeof createIslandGestures>; handlers: Record<string, ReturnType<typeof vi.fn>> } {
  const handlers = {
    onActivate: vi.fn(),
    onLongPress: vi.fn(),
    onSwipeLeft: vi.fn(),
    onSwipeRight: vi.fn(),
    onSwipeUp: vi.fn(),
    onDragProgress: vi.fn()
  }
  return { recognizer: createIslandGestures(handlers), handlers }
}

describe('feel constants', (): void => {
  test('the iOS thresholds are pinned', (): void => {
    expect(TAP_SLOP).toBe(8)
    expect(LONG_PRESS_MS).toBe(450)
    expect(TAP_MAX_MS).toBe(220)
    expect(SWIPE_X_THRESHOLD).toBe(48)
    expect(SWIPE_UP_THRESHOLD).toBe(56)
    expect(SWIPE_VELOCITY).toBe(220)
    expect(DRAG_RANGE).toBe(96)
    expect(RUBBER_BAND_MAX).toBe(0.55)
  })
})

describe('rubber-banding', (): void => {
  test('zero displacement stays zero', (): void => {
    expect(rubberBand(0, DRAG_RANGE)).toBe(0)
  })

  test('small displacements keep most of their magnitude', (): void => {
    const raw = 10
    const damped = rubberBand(raw, DRAG_RANGE)
    expect(damped).toBeGreaterThan(raw * 0.4)
    expect(damped).toBeLessThanOrEqual(raw)
  })

  test('the curve saturates toward the range and never exceeds it', (): void => {
    const far = rubberBand(1000, DRAG_RANGE)
    expect(far).toBeLessThan(DRAG_RANGE)
    expect(far).toBeGreaterThan(DRAG_RANGE * 0.8)
  })

  test('sign is preserved for negative displacement', (): void => {
    expect(rubberBand(-20, DRAG_RANGE)).toBeLessThan(0)
  })

  test('the inverse recovers the raw displacement', (): void => {
    const raw = 33
    const damped = rubberBand(raw, DRAG_RANGE)
    expect(rubberBandInvert(damped, DRAG_RANGE)).toBeCloseTo(raw, 4)
  })

  test('dragProgress maps downward pull to 0..1 and caps', (): void => {
    expect(dragProgress(0)).toBe(0)
    expect(dragProgress(-40)).toBe(0)
    const mid = dragProgress(40)
    expect(mid).toBeGreaterThan(0)
    expect(mid).toBeLessThan(1)
    expect(dragProgress(10_000)).toBeGreaterThan(0.95)
  })

  test('velocityBetween derives px/s from two samples', (): void => {
    const v = velocityBetween({ x: 0, y: 0, t: 0 }, { x: 100, y: 0, t: 1000 })
    expect(v.vx).toBeCloseTo(100, 5)
    expect(v.vy).toBeCloseTo(0, 5)
  })
})

describe('gesture classification', (): void => {
  test('a still short press is a tap', (): void => {
    expect(classifyGesture(0, 0, 120, false)).toBe('tap')
  })

  test('a still long hold is a long-press', (): void => {
    expect(classifyGesture(0, 0, 600, false)).toBe('long-press')
  })

  test('horizontal travel commits left and right swipes', (): void => {
    expect(classifyGesture(-60, 0, 300, true)).toBe('swipe-left')
    expect(classifyGesture(60, 0, 300, true)).toBe('swipe-right')
  })

  test('upward travel collapses', (): void => {
    expect(classifyGesture(0, -70, 300, true)).toBe('swipe-up')
  })

  test('downward travel is a drag toward maximal', (): void => {
    expect(classifyGesture(0, 40, 300, true)).toBe('drag')
  })

  test('commitsSwipe honors distance and flick velocity', (): void => {
    expect(commitsSwipe(80, 1000)).toBe(true)
    expect(commitsSwipe(50, 100)).toBe(true) // pure velocity flick
    expect(commitsSwipe(20, 200)).toBe(false)
  })
})

describe('recognizer', (): void => {
  beforeEach((): void => {
    vi.useFakeTimers()
  })

  afterEach((): void => {
    vi.useRealTimers()
  })

  test('a quick still press releases a tap', (): void => {
    const { recognizer, handlers } = rigged()
    recognizer.onPointerDown(pointer(100, 20))
    recognizer.onPointerUp(pointer(100, 20))
    expect(handlers.onActivate).toHaveBeenCalledTimes(1)
    expect(handlers.onLongPress).not.toHaveBeenCalled()
    expect(recognizer.phase()).toBe('idle')
  })

  test('holding past 450ms fires the long-press without release', (): void => {
    const { recognizer, handlers } = rigged()
    recognizer.onPointerDown(pointer(100, 20))
    vi.advanceTimersByTime(LONG_PRESS_MS + 10)
    expect(handlers.onLongPress).toHaveBeenCalledTimes(1)
    // The release after a long-press must NOT also tap.
    recognizer.onPointerUp(pointer(100, 20))
    expect(handlers.onActivate).not.toHaveBeenCalled()
  })

  test('moving past slop cancels the pending long-press', (): void => {
    const { recognizer, handlers } = rigged()
    recognizer.onPointerDown(pointer(100, 20))
    vi.advanceTimersByTime(200)
    recognizer.onPointerMove(pointer(100 + TAP_SLOP + 5, 20))
    vi.advanceTimersByTime(LONG_PRESS_MS)
    expect(handlers.onLongPress).not.toHaveBeenCalled()
  })

  test('a long horizontal left release switches activities', (): void => {
    const { recognizer, handlers } = rigged()
    recognizer.onPointerDown(pointer(200, 20))
    recognizer.onPointerUp(pointer(200 - SWIPE_X_THRESHOLD - 40, 20))
    expect(handlers.onSwipeLeft).toHaveBeenCalledTimes(1)
    expect(handlers.onSwipeRight).not.toHaveBeenCalled()
  })

  test('a rightward swipe fires the other direction', (): void => {
    const { recognizer, handlers } = rigged()
    recognizer.onPointerDown(pointer(100, 20))
    recognizer.onPointerUp(pointer(100 + SWIPE_X_THRESHOLD + 40, 20))
    expect(handlers.onSwipeRight).toHaveBeenCalledTimes(1)
  })

  test('an upward swipe past the threshold collapses', (): void => {
    const { recognizer, handlers } = rigged()
    recognizer.onPointerDown(pointer(100, 100))
    recognizer.onPointerUp(pointer(100, 100 - SWIPE_UP_THRESHOLD - 10))
    expect(handlers.onSwipeUp).toHaveBeenCalledTimes(1)
  })

  test('downward drag streams progress then a release settles', (): void => {
    const { recognizer, handlers } = rigged()
    recognizer.onPointerDown(pointer(100, 50))
    recognizer.onPointerMove(pointer(100, 90))
    recognizer.onPointerMove(pointer(100, 130))
    expect(handlers.onDragProgress).toHaveBeenCalled()
    expect(recognizer.drag()).toBeGreaterThan(0)
    recognizer.onPointerUp(pointer(100, 130))
    expect(recognizer.isActive()).toBe(false)
  })

  test('keyboard Enter activates; Escape collapses; arrows cycle', (): void => {
    const { recognizer, handlers } = rigged()
    recognizer.onKeyDown(new KeyboardEvent('keydown', { key: 'Enter' }))
    expect(handlers.onActivate).toHaveBeenCalledTimes(1)
    recognizer.onKeyDown(new KeyboardEvent('keydown', { key: 'Escape' }))
    expect(handlers.onSwipeUp).toHaveBeenCalledTimes(1)
    recognizer.onKeyDown(new KeyboardEvent('keydown', { key: 'ArrowLeft' }))
    expect(handlers.onSwipeLeft).toHaveBeenCalledTimes(1)
    recognizer.onKeyDown(new KeyboardEvent('keydown', { key: 'ArrowRight' }))
    expect(handlers.onSwipeRight).toHaveBeenCalledTimes(1)
  })

  test('reset clears an in-flight gesture without emitting', (): void => {
    const { recognizer, handlers } = rigged()
    recognizer.onPointerDown(pointer(100, 20))
    recognizer.reset()
    vi.advanceTimersByTime(LONG_PRESS_MS + 20)
    expect(handlers.onLongPress).not.toHaveBeenCalled()
    expect(recognizer.isActive()).toBe(false)
  })

  test('a second pointerdown while active is ignored', (): void => {
    const { recognizer, handlers } = rigged()
    recognizer.onPointerDown(pointer(100, 20))
    recognizer.onPointerDown(pointer(300, 20))
    recognizer.onPointerUp(pointer(100, 20))
    expect(handlers.onActivate).toHaveBeenCalledTimes(1)
  })
})
