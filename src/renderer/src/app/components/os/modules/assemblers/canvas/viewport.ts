/* ============================================================================
   ASSEMBLERS CANVAS — viewport math
   ----------------------------------------------------------------------------
   Pure screen ↔ world conversion for the assembler canvas. A viewport is the
   canvas transform: world points are scaled by `zoom` and then translated by
   `x`/`y` (screen pixels). Nothing here touches the DOM or the graph model, so
   every rule is unit-testable in isolation.

   Screen space is measured relative to the canvas element's top-left corner.
   World space is the infinite plane the nodes live on.
   ========================================================================= */

export interface Point {
  x: number
  y: number
}

export interface Size {
  width: number
  height: number
}

/** An axis-aligned rectangle in world space. */
export interface Rect extends Point, Size {}

/** The canvas transform: world → screen is `world * zoom + offset`. */
export interface Viewport {
  x: number
  y: number
  zoom: number
}

export const MIN_ZOOM = 0.5
export const MAX_ZOOM = 2
export const DEFAULT_ZOOM = 1
/** Space between the content and the canvas edge when fitting. */
export const FIT_PADDING = 48

/** Clamp a zoom factor into the supported range (non-finite values fall to the minimum). */
export function clampZoom(zoom: number, min: number = MIN_ZOOM, max: number = MAX_ZOOM): number {
  // NaN has no sensible side to fall on; infinities clamp to their own end.
  if (Number.isNaN(zoom)) return min
  return Math.min(max, Math.max(min, zoom))
}

/** Convert a screen-space point into world space. */
export function screenToWorld(point: Point, viewport: Viewport): Point {
  return {
    x: (point.x - viewport.x) / viewport.zoom,
    y: (point.y - viewport.y) / viewport.zoom
  }
}

/** Convert a world-space point into screen space. */
export function worldToScreen(point: Point, viewport: Viewport): Point {
  return {
    x: point.x * viewport.zoom + viewport.x,
    y: point.y * viewport.zoom + viewport.y
  }
}

/** Pan by a screen-space delta. */
export function panBy(viewport: Viewport, delta: Point): Viewport {
  return { ...viewport, x: viewport.x + delta.x, y: viewport.y + delta.y }
}

/**
 * Zoom to `nextZoom` while keeping the world point under `anchor` (screen
 * space) exactly where it is. The zoom is clamped, so zooming past a limit
 * still anchors correctly at the limit.
 */
export function zoomAt(viewport: Viewport, anchor: Point, nextZoom: number): Viewport {
  const zoom = clampZoom(nextZoom)
  if (zoom === viewport.zoom) return viewport
  const world = screenToWorld(anchor, viewport)
  return {
    zoom,
    x: anchor.x - world.x * zoom,
    y: anchor.y - world.y * zoom
  }
}

/** The smallest rectangle containing every rect, or null for an empty list. */
export function boundsOf(rects: readonly Rect[]): Rect | null {
  if (rects.length === 0) return null
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const rect of rects) {
    minX = Math.min(minX, rect.x)
    minY = Math.min(minY, rect.y)
    maxX = Math.max(maxX, rect.x + rect.width)
    maxY = Math.max(maxY, rect.y + rect.height)
  }
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY }
}

/**
 * The viewport that centres `content` inside a canvas of `size` with a padding
 * margin, zoom clamped to the supported range. Content larger than the canvas
 * fits at MIN_ZOOM; tiny content is capped at MAX_ZOOM instead of ballooning.
 */
export function fitViewport(
  content: Rect,
  size: Size,
  padding: number = FIT_PADDING
): Viewport {
  const availableWidth = Math.max(1, size.width - padding * 2)
  const availableHeight = Math.max(1, size.height - padding * 2)
  const zoom = clampZoom(
    Math.min(
      availableWidth / Math.max(1, content.width),
      availableHeight / Math.max(1, content.height)
    )
  )
  return {
    zoom,
    x: (size.width - content.width * zoom) / 2 - content.x * zoom,
    y: (size.height - content.height * zoom) / 2 - content.y * zoom
  }
}

/** Round a world coordinate to the nearest step (the node drag grid). */
export function snap(value: number, step: number = 8): number {
  if (!Number.isFinite(value) || step <= 0) return value
  return Math.round(value / step) * step
}
