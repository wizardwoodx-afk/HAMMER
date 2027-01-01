/**
 * Dynamic Island morph + tokens tests.
 *
 * The spring vocabulary, the rect morph interpolation (radius lags
 * extents), the deterministic waveform, ambient dimming factors and
 * the device-authentic color tokens — the visual constants pinned.
 */

import { describe, expect, test } from 'vitest'
import {
  ISLAND_COLORS,
  ISLAND_SPRINGS,
  ISLAND_TYPE,
  ambientFactor,
  bubbleArcOffset,
  bubbleArriveScale,
  contentSwapOpacity,
  faceIdPulse,
  islandSpring,
  morphRect,
  shimmerProgress,
  springForTransition,
  trackFill,
  traversalEase,
  waveformHeights
} from './morph'
import type { Rect } from './types'

const FROM: Rect = { x: 0, y: 0, width: 125, height: 37, radius: 18.5 }
const TO: Rect = { x: 11, y: 0, width: 371, height: 132, radius: 44 }

describe('ISLAND_COLORS', (): void => {
  test('the chrome is pure OLED black', (): void => {
    expect(ISLAND_COLORS.chrome).toBe('#000000')
  })

  test('the system accents carry the SF values', (): void => {
    expect(ISLAND_COLORS.green).toBe('#30D158')
    expect(ISLAND_COLORS.red).toBe('#FF453A')
    expect(ISLAND_COLORS.orange).toBe('#FF9F0A')
    expect(ISLAND_COLORS.blue).toBe('#0A84FF')
    expect(ISLAND_COLORS.yellow).toBe('#FFD60A')
    expect(ISLAND_COLORS.teal).toBe('#40C8E0')
    expect(ISLAND_COLORS.indigo).toBe('#5E5CE6')
  })

  test('content whites are the system opacities', (): void => {
    expect(ISLAND_COLORS.inkSecondary).toContain('0.78')
    expect(ISLAND_COLORS.inkTertiary).toContain('0.48')
    expect(ISLAND_COLORS.hairline).toContain('0.12')
  })
})

describe('ISLAND_TYPE', (): void => {
  test('the tiers carry the Apple point sizes', (): void => {
    expect(ISLAND_TYPE.compact.fontSize).toBe(13)
    expect(ISLAND_TYPE.expandedTitle.fontSize).toBe(15)
    expect(ISLAND_TYPE.expandedNumeric.fontSize).toBe(22)
    expect(ISLAND_TYPE.micro.fontSize).toBeLessThan(10)
  })
})

describe('springs', (): void => {
  test('the vocabulary is defined and distinct', (): void => {
    const names = Object.keys(ISLAND_SPRINGS)
    expect(names).toEqual(['bloom', 'unfold', 'retract', 'bubble', 'swap'])
    expect(ISLAND_SPRINGS.retract.stiffness).toBeGreaterThan(ISLAND_SPRINGS.unfold.stiffness)
  })

  test('islandSpring returns the named spring intact', (): void => {
    expect(islandSpring('bloom')).toBe(ISLAND_SPRINGS.bloom)
  })

  test('springForTransition maps pairs to curves', (): void => {
    expect(springForTransition('idle', 'compact')).toBe('bloom')
    expect(springForTransition('compact', 'expanded')).toBe('unfold')
    expect(springForTransition('expanded', 'compact')).toBe('retract')
    expect(springForTransition('expanded', 'maximal')).toBe('unfold')
  })
})

describe('morphRect', (): void => {
  test('endpoints are exact', (): void => {
    expect(morphRect(FROM, TO, 0)).toEqual(FROM)
    expect(morphRect(FROM, TO, 1)).toEqual(TO)
  })

  test('t clamps outside 0..1', (): void => {
    expect(morphRect(FROM, TO, -5).width).toBe(FROM.width)
    expect(morphRect(FROM, TO, 5).width).toBe(TO.width)
  })

  test('the radius lags the extents at mid-morph', (): void => {
    const mid = morphRect(FROM, TO, 0.5)
    expect(mid.width).toBeCloseTo((125 + 371) / 2, 5)
    // radius eases with sqrt: t=0.5 → radius at 0.71 progress.
    const linearMid = FROM.radius + (TO.radius - FROM.radius) * 0.5
    expect(mid.radius).toBeGreaterThan(linearMid)
  })
})

describe('content + bubble motion', (): void => {
  test('content swap: out fades before in arrives', (): void => {
    expect(contentSwapOpacity(0)).toEqual({ out: 1, in: 0 })
    expect(contentSwapOpacity(0.5).out).toBe(0)
    expect(contentSwapOpacity(0.6).in).toBeCloseTo(0.2, 5)
    expect(contentSwapOpacity(1)).toEqual({ out: 0, in: 1 })
  })

  test('the bubble arc rises then returns to baseline', (): void => {
    expect(bubbleArcOffset(0)).toBeCloseTo(0, 5)
    expect(bubbleArcOffset(1)).toBeCloseTo(0, 5)
    expect(bubbleArcOffset(0.5)).toBeLessThan(-1)
  })

  test('bubble arrival overshoots mid-flight and settles at 1', (): void => {
    expect(bubbleArriveScale(0)).toBeCloseTo(0.2, 5)
    expect(bubbleArriveScale(0.5)).toBeGreaterThan(1)
    expect(bubbleArriveScale(1)).toBe(1)
  })

  test('faceIdPulse sweeps 0..1..0', (): void => {
    expect(faceIdPulse(0)).toBeCloseTo(0.5, 5)
    expect(faceIdPulse(0.25)).toBeCloseTo(1, 5)
    expect(faceIdPulse(0.75)).toBeCloseTo(0, 5)
  })
})

describe('waveformHeights', (): void => {
  test('is deterministic per seed', (): void => {
    expect(waveformHeights(7)).toEqual(waveformHeights(7))
    expect(waveformHeights(7)).not.toEqual(waveformHeights(8))
  })

  test('bars stay inside 0.15..1', (): void => {
    for (const level of waveformHeights(42, 30)) {
      expect(level).toBeGreaterThanOrEqual(0.15)
      expect(level).toBeLessThanOrEqual(1)
    }
  })

  test('respects the requested bar count', (): void => {
    expect(waveformHeights(1, 10)).toHaveLength(10)
    expect(waveformHeights(1, 24)).toHaveLength(24)
  })
})

describe('progress helpers', (): void => {
  test('shimmerProgress cycles within the period', (): void => {
    expect(shimmerProgress(0)).toBe(0)
    expect(shimmerProgress(700, 1400)).toBeCloseTo(0.5, 5)
    expect(shimmerProgress(1400, 1400)).toBeCloseTo(0, 5)
  })

  test('traversalEase is monotonic and symmetric-ish', (): void => {
    expect(traversalEase(0)).toBe(0)
    expect(traversalEase(1)).toBe(1)
    expect(traversalEase(0.5)).toBeCloseTo(0.5, 5)
    expect(traversalEase(0.75)).toBeGreaterThan(traversalEase(0.25))
  })

  test('trackFill clamps to the track', (): void => {
    expect(trackFill(-1)).toBe(0)
    expect(trackFill(0.5)).toBe(0.5)
    expect(trackFill(2)).toBe(1)
  })

  test('ambient factors match the always-on tiers', (): void => {
    expect(ambientFactor('bright')).toBe(1)
    expect(ambientFactor('dim')).toBeCloseTo(0.4, 5)
    expect(ambientFactor('off')).toBe(0)
  })
})
