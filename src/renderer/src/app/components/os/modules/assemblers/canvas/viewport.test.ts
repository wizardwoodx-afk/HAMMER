import { describe, expect, it } from 'vitest'
import {
  MAX_ZOOM,
  MIN_ZOOM,
  boundsOf,
  clampZoom,
  fitViewport,
  panBy,
  screenToWorld,
  snap,
  worldToScreen,
  zoomAt,
  type Viewport
} from './viewport'

const identity: Viewport = { x: 0, y: 0, zoom: 1 }
const shifted: Viewport = { x: 140, y: -60, zoom: 1.5 }

describe('screenToWorld / worldToScreen', () => {
  it('is the identity at the default viewport', () => {
    expect(screenToWorld({ x: 32, y: 48 }, identity)).toEqual({ x: 32, y: 48 })
    expect(worldToScreen({ x: 32, y: 48 }, identity)).toEqual({ x: 32, y: 48 })
  })

  it('applies the offset before the scale', () => {
    // (200 - 140) / 1.5 = 40 ; (90 + 60) / 1.5 = 100
    expect(screenToWorld({ x: 200, y: 90 }, shifted)).toEqual({ x: 40, y: 100 })
    expect(worldToScreen({ x: 40, y: 100 }, shifted)).toEqual({ x: 200, y: 90 })
  })

  it('round-trips arbitrary points', () => {
    const viewport: Viewport = { x: -317.25, y: 88.5, zoom: 0.73 }
    for (const point of [
      { x: 0, y: 0 },
      { x: 12.5, y: -400 },
      { x: 987, y: 654 }
    ]) {
      const roundTrip = worldToScreen(screenToWorld(point, viewport), viewport)
      expect(roundTrip.x).toBeCloseTo(point.x, 10)
      expect(roundTrip.y).toBeCloseTo(point.y, 10)
    }
  })
})

describe('clampZoom', () => {
  it('keeps values inside the supported range', () => {
    expect(clampZoom(1)).toBe(1)
    expect(clampZoom(MIN_ZOOM)).toBe(MIN_ZOOM)
    expect(clampZoom(MAX_ZOOM)).toBe(MAX_ZOOM)
  })

  it('clamps past either limit', () => {
    expect(clampZoom(0.1)).toBe(MIN_ZOOM)
    expect(clampZoom(9)).toBe(MAX_ZOOM)
    expect(clampZoom(-2)).toBe(MIN_ZOOM)
  })

  it('falls back to the minimum for non-finite input', () => {
    expect(clampZoom(Number.NaN)).toBe(MIN_ZOOM)
    expect(clampZoom(Number.POSITIVE_INFINITY)).toBe(MAX_ZOOM)
  })

  it('honours custom limits', () => {
    expect(clampZoom(10, 0.25, 4)).toBe(4)
    expect(clampZoom(0.1, 0.25, 4)).toBe(0.25)
  })
})

describe('zoomAt', () => {
  it('keeps the world point under the anchor fixed', () => {
    const anchor = { x: 320, y: 210 }
    const before = screenToWorld(anchor, shifted)
    const zoomed = zoomAt(shifted, anchor, 2)
    const after = screenToWorld(anchor, zoomed)
    expect(after.x).toBeCloseTo(before.x, 10)
    expect(after.y).toBeCloseTo(before.y, 10)
    expect(zoomed.zoom).toBe(2)
  })

  it('anchors correctly even when the requested zoom is clamped', () => {
    const anchor = { x: 100, y: 60 }
    const before = screenToWorld(anchor, shifted)
    const zoomed = zoomAt(shifted, anchor, 99)
    const after = screenToWorld(anchor, zoomed)
    expect(zoomed.zoom).toBe(MAX_ZOOM)
    expect(after.x).toBeCloseTo(before.x, 10)
    expect(after.y).toBeCloseTo(before.y, 10)
  })

  it('returns the same viewport when the zoom would not change', () => {
    expect(zoomAt(shifted, { x: 10, y: 10 }, shifted.zoom)).toBe(shifted)
  })
})

describe('panBy', () => {
  it('translates without touching the zoom', () => {
    expect(panBy(shifted, { x: 10, y: -5 })).toEqual({ x: 150, y: -65, zoom: 1.5 })
  })
})

describe('boundsOf', () => {
  it('is null for no rects', () => {
    expect(boundsOf([])).toBeNull()
  })

  it('wraps every rect', () => {
    expect(
      boundsOf([
        { x: 40, y: 80, width: 220, height: 72 },
        { x: -20, y: 30, width: 220, height: 72 }
      ])
    ).toEqual({ x: -20, y: 30, width: 280, height: 122 })
  })
})

describe('fitViewport', () => {
  it('centres the content in the canvas', () => {
    const content = { x: 100, y: 100, width: 200, height: 100 }
    const size = { width: 1000, height: 600 }
    const viewport = fitViewport(content, size, 48)
    const centre = worldToScreen({ x: 200, y: 150 }, viewport)
    expect(centre.x).toBeCloseTo(500, 10)
    expect(centre.y).toBeCloseTo(300, 10)
  })

  it('caps a tiny graph at MAX_ZOOM instead of ballooning', () => {
    const viewport = fitViewport({ x: 0, y: 0, width: 10, height: 10 }, { width: 2000, height: 1200 })
    expect(viewport.zoom).toBe(MAX_ZOOM)
  })

  it('floors a huge graph at MIN_ZOOM', () => {
    const viewport = fitViewport({ x: 0, y: 0, width: 100000, height: 100000 }, { width: 800, height: 600 })
    expect(viewport.zoom).toBe(MIN_ZOOM)
  })

  it('leaves the padding margin on the tight axis', () => {
    const content = { x: 0, y: 0, width: 400, height: 200 }
    const size = { width: 1000, height: 600 }
    const viewport = fitViewport(content, size, 50)
    // Width is the tight axis: (1000 - 100) / 400 = 2.25 → capped at 2.
    expect(viewport.zoom).toBe(MAX_ZOOM)
    const narrow = fitViewport(content, { width: 500, height: 600 }, 50)
    // (500 - 100) / 400 = 1 exactly.
    expect(narrow.zoom).toBe(1)
  })

  it('is stable on an empty canvas size', () => {
    const viewport = fitViewport({ x: 0, y: 0, width: 220, height: 72 }, { width: 0, height: 0 })
    expect(Number.isFinite(viewport.x)).toBe(true)
    expect(Number.isFinite(viewport.y)).toBe(true)
    expect(viewport.zoom).toBe(MIN_ZOOM)
  })
})

describe('snap', () => {
  it('rounds to the nearest step', () => {
    expect(snap(0)).toBe(0)
    expect(snap(3)).toBe(0)
    expect(snap(5)).toBe(8)
    expect(snap(12)).toBe(16)
    expect(snap(-5)).toBe(-8)
  })

  it('can be disabled with a zero step and passes non-finite values through', () => {
    expect(snap(13.7, 0)).toBe(13.7)
    expect(snap(Number.POSITIVE_INFINITY)).toBe(Number.POSITIVE_INFINITY)
  })
})
