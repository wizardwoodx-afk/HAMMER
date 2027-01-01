/**
 * SelfImpulse — Dynamic Island geometry engine.
 *
 * The mathematical source of truth for every rectangle the island
 * renders. Apple publishes the point geometry of the iPhone 14 Pro
 * island and every article documenting Live Activities repeats it:
 * the sensor pill at rest is 125 × 37 with an 18.5 radius; minimal
 * presentations attach a 37pt circle to the pill (170pt total
 * footprint); compact grows the pill to 201 × 37 around the cutouts;
 * the long-press expanded card spans 371 × 132 with a 44 radius and
 * may grow its body between 84 and 160pt tall.
 *
 * This module encodes those constants per device class, derives the
 * split layouts (pill + detached bubbles for simultaneous Live
 * Activities), converts between Apple points and render pixels, and
 * exposes pure helpers the morph engine interpolates between. No
 * React, no DOM — fully unit-testable geometry.
 */

import type {
  DeviceSpec,
  IslandDeviceClass,
  IslandGeometry,
  IslandState,
  Rect
} from './types'

/* ------------------------------------------------------------- specs --- */

/**
 * Apple point specs per device class. The `standard` numbers are the
 * published iPhone 14 Pro / 15 / 16 figures; `wide` scales to the
 * Pro Max class (440pt logical) where the island keeps its physical
 * size but gets more breathing room; `narrow` is the iPhone 18 Pro
 * refresh where the TrueDepth array shrank and Apple narrowed the
 * pill to show more content; `edge` is the Duo foldable placement.
 */
export const DEVICE_SPECS: Readonly<Record<IslandDeviceClass, DeviceSpec>> = {
  standard: {
    screenWidth: 393,
    idleWidth: 125,
    idleHeight: 37,
    idleRadius: 18.5,
    cameraDotDiameter: 9.26,
    compactWidth: 201,
    expandedWidth: 371,
    expandedHeight: 132,
    expandedRadius: 44,
    bubbleSlots: 2
  },
  wide: {
    screenWidth: 440,
    idleWidth: 125,
    idleHeight: 37,
    idleRadius: 18.5,
    cameraDotDiameter: 9.26,
    compactWidth: 201,
    expandedWidth: 384,
    expandedHeight: 160,
    expandedRadius: 44,
    bubbleSlots: 2
  },
  narrow: {
    screenWidth: 402,
    idleWidth: 110,
    idleHeight: 35,
    idleRadius: 17.5,
    cameraDotDiameter: 8.4,
    compactWidth: 186,
    expandedWidth: 371,
    expandedHeight: 132,
    expandedRadius: 44,
    bubbleSlots: 3
  },
  edge: {
    screenWidth: 402,
    idleWidth: 110,
    idleHeight: 35,
    idleRadius: 17.5,
    cameraDotDiameter: 8.4,
    compactWidth: 186,
    expandedWidth: 340,
    expandedHeight: 132,
    expandedRadius: 44,
    bubbleSlots: 2
  }
}

/** The default device class when none is given. */
export const DEFAULT_DEVICE: IslandDeviceClass = 'standard'

/** How far a detached bubble sits from the pill edge (gap, points). */
export const BUBBLE_GAP = 4

/** Expanded card vertical breathing room below the sensor zone. */
export const EXPANDED_TOP_INSET = 0

/** Range the expanded card body may legally occupy (points). */
export const EXPANDED_BODY_MIN = 84
export const EXPANDED_BODY_MAX = 192

/** Extra height one row of interactive controls adds to expanded. */
export const EXPANDED_CONTROLS_ROW = 44

/* ------------------------------------------------------- utilities ---- */

/**
 * Clamp a value into [min, max]. Pure, allocation-free.
 */
export function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value
}

/**
 * Linear interpolation with an unclamped t (callers that need
 * clamping pass `clamp01` first).
 */
export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t
}

/** Clamp t into [0, 1] then lerp. */
export function lerpClamped(a: number, b: number, t: number): number {
  return lerp(a, b, clamp(t, 0, 1))
}

/**
 * Interpolate every field of two rects. Radius interpolates too — the
 * morph between idle (18.5) and expanded (44) is what makes the
 * island feel liquid rather than two snapped frames.
 */
export function lerpRect(from: Rect, to: Rect, t: number): Rect {
  return {
    x: lerp(from.x, to.x, t),
    y: lerp(from.y, to.y, t),
    width: lerp(from.width, to.width, t),
    height: lerp(from.height, to.height, t),
    radius: lerp(from.radius, to.radius, t)
  }
}

/**
 * True when two rects match on every field within epsilon (default
 * 0.01 — sub-pixel differences from float math are equal for UI).
 */
export function rectsEqual(a: Rect, b: Rect, epsilon = 0.01): boolean {
  return (
    Math.abs(a.x - b.x) <= epsilon &&
    Math.abs(a.y - b.y) <= epsilon &&
    Math.abs(a.width - b.width) <= epsilon &&
    Math.abs(a.height - b.height) <= epsilon &&
    Math.abs(a.radius - b.radius) <= epsilon
  )
}

/**
 * Center a rectangle of the given width inside the device screen.
 * The island is always horizontally centered — even the Duo edge
 * variant centers within its active display column.
 */
export function centerX(spec: DeviceSpec, width: number): number {
  return (spec.screenWidth - width) / 2
}

/* ------------------------------------------------------- idle/compact -- */

/**
 * The idle pill: the sensor cutout at rest. The TrueDepth pill sits
 * slightly left of center (Apple centers the *visual mass* of pill +
 * camera dot, so the pill box itself shifts left).
 *
 * Derived from teardown photography: the pill box occupies the left
 * portion, the round camera hole the right, and the perceived
 * silhouette is one continuous pill because the pixels between them
 * are turned off.
 */
export function idlePill(spec: DeviceSpec): Rect {
  const total = spec.idleWidth
  const pillWidth = total - spec.cameraDotDiameter - 6.5
  const silhouetteX = centerX(spec, total)
  return {
    x: silhouetteX,
    y: 0,
    width: pillWidth,
    height: spec.idleHeight,
    radius: spec.idleRadius
  }
}

/**
 * The camera dot position inside the idle silhouette — a circle of
 * `cameraDotDiameter` centered vertically with the pill.
 */
export function cameraDot(spec: DeviceSpec): Rect {
  const pill = idlePill(spec)
  const dotX = pill.x + pill.width + 6.5
  return {
    x: dotX,
    y: (spec.idleHeight - spec.cameraDotDiameter) / 2,
    width: spec.cameraDotDiameter,
    height: spec.cameraDotDiameter,
    radius: spec.cameraDotDiameter / 2
  }
}

/**
 * The *silhouette* — the union of pill + gap + camera dot as one
 * rounded rect. This is what the idle island actually paints black.
 */
export function idleSilhouette(spec: DeviceSpec): Rect {
  const pill = idlePill(spec)
  const dot = cameraDot(spec)
  return {
    x: pill.x,
    y: pill.y,
    width: dot.x + dot.width - pill.x,
    height: spec.idleHeight,
    radius: spec.idleRadius
  }
}

/**
 * Compact state: the pill stretches to hold a leading icon pair and a
 * trailing label pair, wrapping the sensor hardware. Height stays 37
 * (standard) — content vertically centers within.
 */
export function compactPill(spec: DeviceSpec): Rect {
  return {
    x: centerX(spec, spec.compactWidth),
    y: 0,
    width: spec.compactWidth,
    height: spec.idleHeight,
    radius: spec.idleRadius
  }
}

/**
 * Expanded state: the long-press card. Occupies nearly the full
 * screen width with a much larger radius; the sensor silhouette
 * becomes invisible inside the black chrome.
 */
export function expandedPill(spec: DeviceSpec, bodyHeight?: number): Rect {
  const height =
    bodyHeight === undefined
      ? spec.expandedHeight
      : clamp(bodyHeight, EXPANDED_BODY_MIN, EXPANDED_BODY_MAX)
  return {
    x: centerX(spec, spec.expandedWidth),
    y: 0,
    width: spec.expandedWidth,
    height,
    radius: spec.expandedRadius
  }
}

/**
 * Maximal state: the lock-screen banner — full screen width minus
 * standard horizontal margins, height driven by content.
 */
export function maximalPill(spec: DeviceSpec, bodyHeight: number): Rect {
  const width = spec.screenWidth - 32
  return {
    x: 16,
    y: 0,
    width,
    height: clamp(bodyHeight, EXPANDED_BODY_MIN, 240),
    radius: 28
  }
}

/* --------------------------------------------------------- bubbles ---- */

/**
 * A detached minimal bubble. Apple renders these circular (content
 * that fits) or oval (content that needs width) beside the pill.
 *
 * @param spec      device spec
 * @param side      which side of the pill the bubble hugs
 * @param width     bubble width (>= height: circular → oval)
 * @param pillWidth current pill width (idle 125 or compact 201)
 */
export function detachedBubble(
  spec: DeviceSpec,
  side: 'leading' | 'trailing',
  width: number,
  pillWidth: number
): Rect {
  const size = spec.idleHeight
  const w = Math.max(width, size)
  const pillX = centerX(spec, pillWidth)
  const bubbleX =
    side === 'trailing'
      ? pillX + pillWidth + BUBBLE_GAP
      : pillX - BUBBLE_GAP - w
  return {
    x: bubbleX,
    y: 0,
    width: w,
    height: size,
    radius: size / 2
  }
}

/**
 * Compute where each detached bubble sits for the *split* layout.
 *
 * The real island places the primary activity in the pill and one or
 * two secondaries as bubbles on the *right* edge of the pill when the
 * pill is idle-sized (the classic music + timer screenshot), and on
 * alternating sides when the pill is compact. This function encodes
 * the actual placement rules:
 *
 * - bubble 0 always trails the pill (right side),
 * - bubble 1 leads the pill (left side) — iPhone 18 Pro three-up,
 * - when the pill itself is compact (music playing), bubbles stack
 *   right: [pill][bubble0][bubble1].
 */
export function splitLayout(
  spec: DeviceSpec,
  pillState: IslandState,
  bubbleCount: number
): Rect[] {
  const slots = Math.min(bubbleCount, spec.bubbleSlots)
  const pillWidth = pillState === 'compact' ? spec.compactWidth : spec.idleWidth
  const result: Rect[] = []
  for (let i = 0; i < slots; i += 1) {
    // After the first bubble, subsequent bubbles chain outward.
    if (i === 0) {
      result.push(detachedBubble(spec, 'trailing', spec.idleHeight, pillWidth))
    } else {
      // Second bubble: left side when pill is idle, chained right when compact.
      const side = pillState === 'compact' ? 'trailing' : 'leading'
      const prev = result[i - 1]
      const size = spec.idleHeight
      const pillX = centerX(spec, pillWidth)
      const x =
        side === 'trailing'
          ? prev.x + prev.width + BUBBLE_GAP
          : pillX - BUBBLE_GAP - size
      result.push({ x, y: 0, width: size, height: size, radius: size / 2 })
    }
  }
  return result
}

/* ------------------------------------------------------- geometry ----- */

/**
 * The single entry point the shell uses: geometry for a state.
 *
 * `bubbleCount` is how many detached minimal bubbles accompany the
 * pill (0, 1 or 2). The returned `pill` is the rectangle to animate
 * the chrome to; `bubbles` are the detached companions.
 */
export function islandGeometry(
  state: IslandState,
  device: IslandDeviceClass = DEFAULT_DEVICE,
  options?: {
    /** Expanded body height override (84–192). */
    bodyHeight?: number
    /** How many detached bubbles accompany the pill. */
    bubbleCount?: number
    /** True when the pill itself hosts an activity while expanded. */
    splitWhenCompact?: boolean
  }
): IslandGeometry {
  const spec = DEVICE_SPECS[device]
  const bubbleCount = options?.bubbleCount ?? 0
  switch (state) {
    case 'idle':
      return {
        pill: idleSilhouette(spec),
        bubbles: bubbleCount > 0 ? splitLayout(spec, 'idle', bubbleCount) : [],
        device,
        scale: 1
      }
    case 'minimal': {
      // Minimal = pill at idle + exactly one detached bubble.
      return {
        pill: idleSilhouette(spec),
        bubbles: bubbleCount > 0 ? splitLayout(spec, 'idle', bubbleCount) : [],
        device,
        scale: 1
      }
    }
    case 'compact':
      return {
        pill: compactPill(spec),
        bubbles: bubbleCount > 0 ? splitLayout(spec, 'compact', bubbleCount) : [],
        device,
        scale: 1
      }
    case 'expanded':
      return {
        pill: expandedPill(spec, options?.bodyHeight),
        bubbles: [],
        device,
        scale: 1
      }
    case 'maximal':
      return {
        pill: maximalPill(spec, options?.bodyHeight ?? 160),
        bubbles: [],
        device,
        scale: 1
      }
  }
}

/* ------------------------------------------------------- scaling ------ */

/**
 * Render scale: how many pixels one Apple point occupies. Islands in
 * product surfaces render at 2–4× the point size; the playground
 * renders at 2× (retina-authentic).
 */
export function renderScale(targetWidthPx: number, device: IslandDeviceClass = DEFAULT_DEVICE): number {
  const spec = DEVICE_SPECS[device]
  return targetWidthPx / spec.screenWidth
}

/**
 * Convert an Apple-point rect into render pixels.
 */
export function scaleRect(rect: Rect, scale: number): Rect {
  return {
    x: rect.x * scale,
    y: rect.y * scale,
    width: rect.width * scale,
    height: rect.height * scale,
    radius: rect.radius * scale
  }
}

/**
 * Content inset inside the compact pill: the leading icon pair and
 * trailing text pair hug the pill edges with Apple's own spacing
 * (roughly 14pt from the pill edge to icon center).
 */
export function compactInsets(spec: DeviceSpec): {
  leadingIcon: Rect
  trailingContent: Rect
} {
  const pill = compactPill(spec)
  const iconSize = 16
  return {
    leadingIcon: {
      x: pill.x + 14,
      y: (pill.height - iconSize) / 2,
      width: iconSize,
      height: iconSize,
      radius: iconSize / 2
    },
    trailingContent: {
      x: pill.x + pill.width / 2 + 12,
      y: 0,
      width: pill.width / 2 - 24,
      height: pill.height,
      radius: 0
    }
  }
}

/**
 * Sensor positions *inside* a compact/expanded pill — the hardware
 * never moves, the chrome simply grows around it. Renderers use this
 * to keep the camera dot and Face ID sensors believable.
 */
export function sensorPositionsInState(
  state: IslandState,
  device: IslandDeviceClass = DEFAULT_DEVICE
): { pill: Rect; camera: Rect } {
  const spec = DEVICE_SPECS[device]
  const idle = idleSilhouette(spec)
  if (state === 'idle' || state === 'minimal') {
    const dot = cameraDot(spec)
    return { pill: idle, camera: dot }
  }
  // In compact and beyond the sensors sit at their idle coordinates
  // while the chrome widens around them.
  const dot = cameraDot(spec)
  return { pill: idle, camera: dot }
}

/**
 * The side clock position — on the Home screen iOS renders the time
 * left of the island and battery right. The playground uses this to
 * place authentic furniture around the island.
 */
export function sideFurniture(
  device: IslandDeviceClass = DEFAULT_DEVICE
): { clockX: number; clockWidth: number; batteryX: number } {
  const spec = DEVICE_SPECS[device]
  const pill = idleSilhouette(spec)
  const margin = 28
  return {
    clockX: margin,
    clockWidth: pill.x - margin * 2,
    batteryX: pill.x + pill.width + margin
  }
}

/**
 * Total footprint width of the island in a state (pill + bubbles).
 * Useful for centering computations and hit-testing.
 */
export function footprintWidth(
  geometry: IslandGeometry
): number {
  const { pill, bubbles } = geometry
  if (bubbles.length === 0) return pill.width
  const minX = Math.min(pill.x, ...bubbles.map((b): number => b.x))
  const maxX = Math.max(
    pill.x + pill.width,
    ...bubbles.map((b): number => b.x + b.width)
  )
  return maxX - minX
}

/**
 * Hit-test a point (Apple points, island-local) against the geometry:
 * true when the point falls inside the pill or any bubble.
 */
export function hitTest(geometry: IslandGeometry, px: number, py: number): boolean {
  const inside = (r: Rect): boolean =>
    px >= r.x && px <= r.x + r.width && py >= r.y && py <= r.y + r.height
  return inside(geometry.pill) || geometry.bubbles.some(inside)
}

/**
 * The recommended island state for a given number of active
 * activities, mirroring iOS behavior:
 * - 0 activities → idle
 * - the primary renders compact when it has content worth showing
 * - secondaries render as detached minimal bubbles
 */
export function restingStateFor(activeCount: number, primaryHasContent: boolean): IslandState {
  if (activeCount === 0) return 'idle'
  if (activeCount === 1 && !primaryHasContent) return 'minimal'
  return 'compact'
}
