/**
 * Dynamic Island geometry tests — the Apple point spec, pinned.
 *
 * These numbers are the published iPhone 14 Pro island figures; if
 * any of these tests break, the island no longer matches the device.
 */

import { describe, expect, test } from 'vitest'
import {
  BUBBLE_GAP,
  DEFAULT_DEVICE,
  DEVICE_SPECS,
  EXPANDED_BODY_MAX,
  EXPANDED_BODY_MIN,
  cameraDot,
  compactInsets,
  compactPill,
  detachedBubble,
  expandedPill,
  footprintWidth,
  hitTest,
  idlePill,
  idleSilhouette,
  islandGeometry,
  lerp,
  lerpClamped,
  lerpRect,
  maximalPill,
  rectsEqual,
  renderScale,
  restingStateFor,
  scaleRect,
  sensorPositionsInState,
  sideFurniture,
  splitLayout
} from './geometry'

const STANDARD = DEVICE_SPECS.standard

describe('DEVICE_SPECS', (): void => {
  test('the standard device carries the published iPhone 14 Pro figures', (): void => {
    expect(STANDARD.screenWidth).toBe(393)
    expect(STANDARD.idleWidth).toBe(125)
    expect(STANDARD.idleHeight).toBe(37)
    expect(STANDARD.idleRadius).toBe(18.5)
    expect(STANDARD.compactWidth).toBe(201)
    expect(STANDARD.expandedWidth).toBe(371)
    expect(STANDARD.expandedHeight).toBe(132)
    expect(STANDARD.expandedRadius).toBe(44)
  })

  test('every device class is fully specified', (): void => {
    for (const device of ['standard', 'wide', 'narrow', 'edge'] as const) {
      const spec = DEVICE_SPECS[device]
      expect(spec.screenWidth).toBeGreaterThan(0)
      expect(spec.idleHeight).toBeGreaterThan(0)
      expect(spec.idleRadius).toBeLessThanOrEqual(spec.idleHeight / 2)
      expect(spec.compactWidth).toBeGreaterThan(spec.idleWidth)
      expect(spec.expandedWidth).toBeGreaterThan(spec.compactWidth)
      expect(spec.expandedRadius).toBeLessThanOrEqual(spec.expandedHeight / 2)
      expect(spec.bubbleSlots).toBeGreaterThanOrEqual(1)
    }
  })

  test('the wide (Pro Max) island gets a taller expanded card', (): void => {
    expect(DEVICE_SPECS.wide.expandedHeight).toBeGreaterThan(STANDARD.expandedHeight)
  })

  test('the narrow (18 Pro) island shrinks the pill but keeps the expanded width', (): void => {
    expect(DEVICE_SPECS.narrow.idleWidth).toBeLessThan(STANDARD.idleWidth)
    expect(DEVICE_SPECS.narrow.expandedWidth).toBe(STANDARD.expandedWidth)
    expect(DEVICE_SPECS.narrow.bubbleSlots).toBe(3)
  })
})

describe('idle geometry', (): void => {
  test('the idle silhouette is centered on the screen', (): void => {
    const silhouette = idleSilhouette(STANDARD)
    expect(silhouette.x).toBeCloseTo((STANDARD.screenWidth - STANDARD.idleWidth) / 2, 5)
    expect(silhouette.width).toBeCloseTo(STANDARD.idleWidth, 5)
    expect(silhouette.height).toBe(STANDARD.idleHeight)
    expect(silhouette.radius).toBe(STANDARD.idleRadius)
  })

  test('the pill box and camera dot sit inside the silhouette', (): void => {
    const pill = idlePill(STANDARD)
    const dot = cameraDot(STANDARD)
    const silhouette = idleSilhouette(STANDARD)
    expect(pill.x).toBeGreaterThanOrEqual(silhouette.x)
    expect(pill.width).toBeLessThan(silhouette.width)
    expect(dot.x + dot.width).toBeCloseTo(silhouette.x + silhouette.width, 5)
    expect(dot.y + dot.height).toBeLessThanOrEqual(silhouette.height)
  })

  test('the camera dot is a circle (width equals height, radius half)', (): void => {
    const dot = cameraDot(STANDARD)
    expect(dot.width).toBe(dot.height)
    expect(dot.radius).toBeCloseTo(dot.width / 2, 5)
  })
})

describe('state geometry', (): void => {
  test('compact grows the pill to 201 × 37 centered', (): void => {
    const compact = compactPill(STANDARD)
    expect(compact.width).toBe(201)
    expect(compact.height).toBe(37)
    expect(compact.x).toBeCloseTo((393 - 201) / 2, 5)
  })

  test('expanded spans 371 wide with the 44 radius', (): void => {
    const expanded = expandedPill(STANDARD)
    expect(expanded.width).toBe(371)
    expect(expanded.height).toBe(132)
    expect(expanded.radius).toBe(44)
  })

  test('expanded body height clamps to the legal range', (): void => {
    expect(expandedPill(STANDARD, 20).height).toBe(EXPANDED_BODY_MIN)
    expect(expandedPill(STANDARD, 9999).height).toBe(EXPANDED_BODY_MAX)
    expect(expandedPill(STANDARD, 150).height).toBe(150)
  })

  test('maximal spans the screen minus standard margins', (): void => {
    const maximal = maximalPill(STANDARD, 180)
    expect(maximal.width).toBe(393 - 32)
    expect(maximal.x).toBe(16)
  })

  test('sensors keep their absolute screen position across states', (): void => {
    const idle = sensorPositionsInState('idle')
    const compact = sensorPositionsInState('compact')
    expect(idle.camera.x).toBe(compact.camera.x)
    expect(idle.camera.y).toBe(compact.camera.y)
  })

  test('compact insets place the leading icon inside the pill', (): void => {
    const insets = compactInsets(STANDARD)
    const pill = compactPill(STANDARD)
    expect(insets.leadingIcon.x).toBeGreaterThan(pill.x)
    expect(insets.leadingIcon.x + insets.leadingIcon.width).toBeLessThan(pill.x + pill.width)
    expect(insets.trailingContent.width).toBeGreaterThan(0)
  })
})

describe('split layout', (): void => {
  test('a trailing bubble hugs the pill with the 4pt gap', (): void => {
    const [bubble] = splitLayout(STANDARD, 'idle', 1)
    const pill = idleSilhouette(STANDARD)
    expect(bubble.x - (pill.x + pill.width)).toBeCloseTo(BUBBLE_GAP, 5)
    expect(bubble.height).toBe(STANDARD.idleHeight)
    expect(bubble.radius).toBeCloseTo(bubble.height / 2, 5)
  })

  test('a second bubble leads the pill when the pill is idle', (): void => {
    const bubbles = splitLayout(STANDARD, 'idle', 2)
    const pill = idleSilhouette(STANDARD)
    expect(bubbles).toHaveLength(2)
    expect(bubbles[1].x + bubbles[1].width + BUBBLE_GAP).toBeCloseTo(pill.x, 5)
  })

  test('with a compact pill, both bubbles trail to the right', (): void => {
    const bubbles = splitLayout(STANDARD, 'compact', 2)
    const pill = compactPill(STANDARD)
    expect(bubbles[0].x).toBeGreaterThanOrEqual(pill.x + pill.width + BUBBLE_GAP)
    expect(bubbles[1].x).toBeGreaterThan(bubbles[0].x)
  })

  test('the bubble count is capped by device slots', (): void => {
    expect(splitLayout(STANDARD, 'idle', 5)).toHaveLength(STANDARD.bubbleSlots)
    expect(splitLayout(STANDARD, 'idle', 0)).toHaveLength(0)
  })

  test('detachedBubble widens to hold wider content', (): void => {
    const circle = detachedBubble(STANDARD, 'trailing', 10, STANDARD.idleWidth)
    const oval = detachedBubble(STANDARD, 'trailing', 56, STANDARD.idleWidth)
    expect(circle.width).toBe(STANDARD.idleHeight)
    expect(oval.width).toBe(56)
    expect(oval.height).toBe(STANDARD.idleHeight)
  })
})

describe('islandGeometry', (): void => {
  test('idle has no bubbles when none are requested', (): void => {
    const geo = islandGeometry('idle', DEFAULT_DEVICE)
    expect(geo.bubbles).toHaveLength(0)
    expect(geo.device).toBe('standard')
  })

  test('minimal carries its bubbles beside the idle pill', (): void => {
    const geo = islandGeometry('minimal', 'standard', { bubbleCount: 1 })
    expect(geo.pill.width).toBeCloseTo(125, 5)
    expect(geo.bubbles).toHaveLength(1)
  })

  test('expanded drops the bubbles — the card takes the stage', (): void => {
    const geo = islandGeometry('expanded', 'standard', { bubbleCount: 2 })
    expect(geo.bubbles).toHaveLength(0)
    expect(geo.pill.width).toBe(371)
  })

  test('footprint spans pill + bubbles', (): void => {
    const geo = islandGeometry('minimal', 'standard', { bubbleCount: 2 })
    const width = footprintWidth(geo)
    expect(width).toBeGreaterThan(geo.pill.width)
    expect(width).toBeGreaterThan(125 + 2 * 37 + 2 * BUBBLE_GAP - 1)
  })

  test('hit-testing covers the pill and bubbles, not the gaps between', (): void => {
    const geo = islandGeometry('minimal', 'standard', { bubbleCount: 1 })
    const { pill, bubbles } = geo
    expect(hitTest(geo, pill.x + 5, pill.y + 5)).toBe(true)
    expect(hitTest(geo, bubbles[0].x + 5, bubbles[0].y + 5)).toBe(true)
    expect(hitTest(geo, 0, pill.y + 5)).toBe(false)
  })
})

describe('scaling and math', (): void => {
  test('render scale maps device width to target pixels', (): void => {
    expect(renderScale(786, 'standard')).toBeCloseTo(2, 5)
    expect(renderScale(393, 'standard')).toBeCloseTo(1, 5)
  })

  test('scaleRect multiplies every field including the radius', (): void => {
    const scaled = scaleRect({ x: 10, y: 20, width: 100, height: 37, radius: 18.5 }, 2)
    expect(scaled).toEqual({ x: 20, y: 40, width: 200, height: 74, radius: 37 })
  })

  test('lerp interpolates; lerpClamped clamps', (): void => {
    expect(lerp(0, 10, 0.5)).toBe(5)
    expect(lerp(0, 10, 2)).toBe(20)
    expect(lerpClamped(0, 10, 2)).toBe(10)
    expect(lerpClamped(0, 10, -1)).toBe(0)
  })

  test('lerpRect interpolates every field', (): void => {
    const a = { x: 0, y: 0, width: 100, height: 37, radius: 18.5 }
    const b = { x: 50, y: 10, width: 200, height: 74, radius: 44 }
    const mid = lerpRect(a, b, 0.5)
    expect(mid.width).toBe(150)
    expect(mid.height).toBeCloseTo(55.5, 5)
    expect(mid.radius).toBeCloseTo(31.25, 5)
  })

  test('rectsEqual tolerates sub-pixel drift', (): void => {
    const a = { x: 0, y: 0, width: 125, height: 37, radius: 18.5 }
    const b = { x: 0.005, y: 0, width: 125.004, height: 37, radius: 18.5 }
    expect(rectsEqual(a, b)).toBe(true)
    expect(rectsEqual(a, { ...a, width: 200 })).toBe(false)
  })

  test('side furniture leaves room for the clock beside the pill', (): void => {
    const furniture = sideFurniture('standard')
    const pill = idleSilhouette(STANDARD)
    expect(furniture.clockX + furniture.clockWidth).toBeLessThanOrEqual(pill.x)
    expect(furniture.batteryX).toBeGreaterThan(pill.x + pill.width)
  })

  test('restingStateFor mirrors iOS resting rules', (): void => {
    expect(restingStateFor(0, false)).toBe('idle')
    expect(restingStateFor(1, false)).toBe('minimal')
    expect(restingStateFor(1, true)).toBe('compact')
    expect(restingStateFor(3, true)).toBe('compact')
  })
})
