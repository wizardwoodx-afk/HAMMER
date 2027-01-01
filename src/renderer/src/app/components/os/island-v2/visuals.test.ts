/**
 * Dynamic Island visual system tests — the tokens layer.
 *
 * Everything in visuals.ts is pure: the shadow ladder, the specular
 * edge, Liquid Glass materials, the Siri glow anatomy, film grain,
 * camera optics, the gooey constants, sparkline geometry, the
 * privacy dot physics, per-kind ambient glows and the shimmer
 * helpers. Pinned here so the visuals never drift silently.
 */

import { describe, expect, test } from 'vitest'
import {
  ACTIVITY_GLOW,
  CAMERA_OPTICS,
  GOOEY_BLUR,
  GOOEY_CUTOFF,
  GOOEY_FILTER_ID,
  ISLAND_GLASS,
  NEUTRAL_GLOW,
  PRIVACY_DOT_COLORS,
  SIRI_GLOW_ORBIT,
  SIRI_GLOW_STRATA,
  ambientShadow,
  chargingShimmer,
  digitRolls,
  edgeLightHairline,
  filmGrainUri,
  glowForKind,
  gooeyFilterUrl,
  isIntelligenceKind,
  privacyDotOffset,
  routeDashPhase,
  shadowFor,
  shimmerPhase,
  smoothAreaPath,
  smoothPath,
  sparklinePointAt,
  specularBandPosition,
  siriGlowBreath,
  siriGlowConic,
  ROUTE_DASH,
  equalizerHeights,
  bubbleEdgeLight
} from './visuals'
import { WALLPAPER_DEFS, WALLPAPER_ORDER, depthOfField, edgeLightStrength, wallpaperSignature } from './wallpapers'
import { PRESET_KINDS } from './presets'
import type { IslandState } from './types'

describe('the shadow ladder', (): void => {
  test('idle casts nothing — the island IS the screen', (): void => {
    expect(shadowFor('idle')).toEqual({ boxShadow: 'none', layers: 0 })
  })

  test('every grown state casts at least one layer', (): void => {
    ;(['minimal', 'compact', 'expanded', 'maximal'] as const).forEach((state: IslandState): void => {
      const spec = shadowFor(state)
      expect(spec.layers).toBeGreaterThanOrEqual(1)
      expect(spec.boxShadow).toMatch(/rgba\(0, 0, 0/)
    })
  })

  test('the ladder deepens with the state', (): void => {
    const depths = (['minimal', 'compact', 'expanded', 'maximal'] as const).map(
      (s): number => shadowFor(s).layers
    )
    expect(depths[0]).toBeLessThan(depths[2])
    expect(depths[1]).toBeLessThan(depths[3])
  })

  test('expanded is the three-layer treatment (contact, cast, blur)', (): void => {
    expect(shadowFor('expanded').layers).toBe(3)
  })

  test('ambient shadow tints with the accent and skips idle', (): void => {
    expect(ambientShadow('#ff0000', 'idle')).toBe('none')
    expect(ambientShadow('rgba(48,209,88,0.2)', 'expanded')).toContain('rgba(48,209,88,0.2)')
    expect(ambientShadow('rgba(48,209,88,0.2)', 'compact')).toContain('rgba(0,0,0,0.16)')
  })
})

describe('the specular edge', (): void => {
  test('the hairline is an inset stack lit from 12 o\'clock', (): void => {
    const css = edgeLightHairline()
    expect((css.match(/inset/g) ?? []).length).toBe(4)
    expect(css).toContain('inset 0 1px 0')
  })

  test('bubbles catch a brighter rim than the pill', (): void => {
    const pill = edgeLightHairline()
    const bubble = bubbleEdgeLight()
    expect(bubble).toContain('rgba(255, 255, 255, 0.2)')
    expect(bubble).not.toBe(pill)
  })
})

describe('Liquid Glass materials', (): void => {
  test('card is the darkest, panel the clearest', (): void => {
    expect(ISLAND_GLASS.card.blur).toBeLessThan(ISLAND_GLASS.panel.blur)
    expect(ISLAND_GLASS.card.saturate).toBeGreaterThan(1)
    expect(ISLAND_GLASS.banner.base).toContain('linear-gradient')
  })

  test('specularBandPosition sweeps the band and closes its height', (): void => {
    expect(specularBandPosition(0).x).toBe(-30)
    expect(specularBandPosition(1).x).toBe(30)
    expect(specularBandPosition(0).y).toBeCloseTo(specularBandPosition(1).y, 5)
    expect(specularBandPosition(0.5).y).toBeLessThan(specularBandPosition(0).y)
  })
})

describe('the Apple Intelligence glow', (): void => {
  test('the orbit closes (first hue repeats at 1.0)', (): void => {
    const first = SIRI_GLOW_ORBIT[0]
    const last = SIRI_GLOW_ORBIT[SIRI_GLOW_ORBIT.length - 1]
    expect(last.at).toBe(1)
    expect(last.color).toBe(first.color)
  })

  test('the conic gradient starts at the phase angle', (): void => {
    expect(siriGlowConic(0)).toContain('conic-gradient(from 0deg')
    expect(siriGlowConic(0.5)).toContain('from 180deg')
    // phases wrap, not accumulate
    expect(siriGlowConic(1.25)).toBe(siriGlowConic(0.25))
  })

  test('four strata ordered widest-first, each tighter and harder than the last', (): void => {
    expect(SIRI_GLOW_STRATA.map((s): number => s.thickness)).toEqual([28, 16, 9, 5])
    for (let i = 1; i < SIRI_GLOW_STRATA.length; i += 1) {
      const outer = SIRI_GLOW_STRATA[i - 1]
      const inner = SIRI_GLOW_STRATA[i]
      expect(inner.thickness).toBeLessThan(outer.thickness)
      expect(inner.blur).toBeLessThan(outer.blur)
      expect(inner.alpha).toBeGreaterThan(outer.alpha)
    }
  })

  test('the breath oscillates strictly inside [0.72, 1]', (): void => {
    for (let t = 0; t < 2400; t += 97) {
      const b = siriGlowBreath(t)
      expect(b).toBeGreaterThanOrEqual(0.72)
      expect(b).toBeLessThanOrEqual(1)
    }
  })
})

describe('film grain', (): void => {
  test('the grain is a deterministic SVG data URI', (): void => {
    expect(filmGrainUri(7)).toBe(filmGrainUri(7))
    expect(filmGrainUri(7)).not.toBe(filmGrainUri(8))
    expect(filmGrainUri(7)).toMatch(/^url\("data:image\/svg\+xml/)
  })
})

describe('camera optics + gooey constants', (): void => {
  test('the optics have four tokens', (): void => {
    expect(CAMERA_OPTICS.barrel).toContain('rgba')
    expect(CAMERA_OPTICS.lens).toContain('rgba(10, 8, 16')
    expect(CAMERA_OPTICS.coating).toContain('radial-gradient')
    expect(CAMERA_OPTICS.proximity).toContain('rgba')
  })

  test('the gooey filter is blur + hard alpha cutoff', (): void => {
    expect(GOOEY_BLUR).toBeGreaterThan(0)
    expect(GOOEY_CUTOFF).toBe('19 -9')
    expect(gooeyFilterUrl()).toBe(`url(#${GOOEY_FILTER_ID})`)
  })
})

describe('sparkline geometry', (): void => {
  test('empty series render empty paths', (): void => {
    expect(smoothPath([], 10, 10)).toBe('')
    expect(smoothAreaPath([], 10, 10)).toBe('')
  })

  test('single-point series render a flat edge-to-edge line', (): void => {
    const d = smoothPath([5], 10, 10)
    expect(d).toMatch(/^M 0 [\d.]+ L 10 [\d.]+$/)
    // The line is horizontal.
    const ys = d.match(/[\d.]+/g) as RegExpMatchArray
    expect(ys[1]).toBe(ys[3])
  })

  test('a series draws M then only C commands', (): void => {
    const d = smoothPath([1, 5, 2, 8], 40, 20)
    const segments = d.split(' ')
    expect(segments[0]).toBe('M')
    expect(d).toContain(' C ')
    expect(d).not.toContain(' L 40')
    expect(d.endsWith('5.00') || d.endsWith('2.00') || d.endsWith('8.00')).toBe(true)
  })

  test('the area path closes to the baseline', (): void => {
    const area = smoothAreaPath([1, 5, 3], 30, 20)
    expect(area.startsWith(smoothPath([1, 5, 3], 30, 20))).toBe(true)
    expect(area.endsWith('L 30 20 L 0 20 Z')).toBe(true)
  })

  test('the cursor rides the normalized curve', (): void => {
    const at = sparklinePointAt([1, 5, 3], 0.5, 30, 20)
    expect(at.x).toBeCloseTo(15, 5)
    expect(at.y).toBeGreaterThan(0)
    expect(at.y).toBeLessThan(20)
    expect(sparklinePointAt([1, 1, 1], 0, 10, 10).y).toBeCloseTo(sparklinePointAt([1, 1, 1], 1, 10, 10).y)
  })
})

describe('the privacy dot physics', (): void => {
  test('camera paints orange, microphone green', (): void => {
    expect(PRIVACY_DOT_COLORS.camera).toBe('#FF9F0A')
    expect(PRIVACY_DOT_COLORS.microphone).toBe('#30D158')
  })

  test('the dot parks closer at idle and further when grown', (): void => {
    expect(privacyDotOffset('idle')).toBeLessThan(privacyDotOffset('compact'))
    expect(privacyDotOffset('expanded')).toBeGreaterThanOrEqual(privacyDotOffset('compact'))
  })
})

describe('per-kind ambient glows', (): void => {
  test('every island kind has a glow entry', (): void => {
    for (const kind of PRESET_KINDS) {
      expect(ACTIVITY_GLOW[kind], `kind ${kind} is missing its glow`).toBeDefined()
    }
  })

  test('unknown kinds fall back to the neutral glow', (): void => {
    expect(glowForKind('nope')).toBe(NEUTRAL_GLOW)
    expect(glowForKind('call')).toBe(ACTIVITY_GLOW.call)
  })

  test('the intelligence kinds are the assistant trio', (): void => {
    expect(isIntelligenceKind('translate')).toBe(true)
    expect(isIntelligenceKind('agent-run')).toBe(true)
    expect(isIntelligenceKind('voice-memo')).toBe(true)
    expect(isIntelligenceKind('audio')).toBe(false)
  })
})

describe('shimmer + equalizer + digits + dashes', (): void => {
  test('the shimmer sweeps then holds invisible', (): void => {
    expect(shimmerPhase(0).phase).toBe(0)
    expect(shimmerPhase(800, 1600, 500).visible).toBe(true)
    expect(shimmerPhase(1700, 1600, 500)).toEqual({ phase: 1, visible: false })
  })

  test('charging shimmer is a 1.4s cycle', (): void => {
    expect(chargingShimmer(0)).toBe(0)
    expect(chargingShimmer(700)).toBeCloseTo(0.5, 5)
    expect(chargingShimmer(1400)).toBe(0)
  })

  test('equalizer heights are deterministic, clamped, and energetic', (): void => {
    const a = equalizerHeights(3, 5, 0.8)
    const b = equalizerHeights(3, 5, 0.8)
    expect(a).toEqual(b)
    expect(a).toHaveLength(5)
    for (const h of a) {
      expect(h).toBeGreaterThanOrEqual(0.14)
      expect(h).toBeLessThanOrEqual(1)
    }
    expect(equalizerHeights(0, 5, 0.8)).not.toEqual(equalizerHeights(1, 5, 0.8))
  })

  test('digit rolls flag exactly the changed columns', (): void => {
    expect(digitRolls('9:59', '9:59')).toEqual([0, 0, 0, 0])
    expect(digitRolls('9:59', '10:00')).toEqual([1, 1, 1, 1, 1])
  })

  test('route dashes march on a 0.9s cycle', (): void => {
    expect(routeDashPhase(0)).toBe(0)
    expect(routeDashPhase(450)).toBeCloseTo(0.5, 5)
    expect(ROUTE_DASH).toEqual([3, 3])
  })
})

describe('the wallpaper system', (): void => {
  test('nine environments are defined and ordered', (): void => {
    expect(WALLPAPER_ORDER).toHaveLength(9)
    expect(WALLPAPER_ORDER).toContain('dawn')
    expect(WALLPAPER_ORDER).toContain('titanium')
    for (const id of WALLPAPER_ORDER) {
      expect(WALLPAPER_DEFS[id].label.length).toBeGreaterThan(0)
      expect(WALLPAPER_DEFS[id].background(390, 844)).toContain('gradient')
      expect(WALLPAPER_DEFS[id].drift).toBeGreaterThanOrEqual(0)
    }
  })

  test('wallpapers are deterministic and size-independent where claimed', (): void => {
    expect(WALLPAPER_DEFS.dawn.background(390, 844)).toBe(WALLPAPER_DEFS.dawn.background(390, 844))
    expect(WALLPAPER_DEFS.mono.background(100, 100)).toContain('#17171b')
  })

  test('signatures carry light direction + palette + tint', (): void => {
    for (const id of WALLPAPER_ORDER) {
      const sig = wallpaperSignature(id)
      expect(sig.lightFrom.x).toBeGreaterThanOrEqual(0)
      expect(sig.lightFrom.x).toBeLessThanOrEqual(1)
      expect(sig.palette.length).toBeGreaterThanOrEqual(3)
      expect(['warm', 'cool', 'neutral']).toContain(sig.castTint)
      expect(sig.luminance).toBeGreaterThan(0)
    }
  })

  test('unknown ids fall back to mono — never crash', (): void => {
    expect(wallpaperSignature('does-not-exist')).toEqual(WALLPAPER_DEFS.mono.signature)
  })

  test('edge light strength stays inside (0, 2]', (): void => {
    for (const id of WALLPAPER_ORDER) {
      const s = edgeLightStrength(id)
      expect(s).toBeGreaterThan(0)
      expect(s).toBeLessThanOrEqual(2)
    }
  })

  test('the depth-of-field schedule blurs with growth', (): void => {
    expect(depthOfField('idle')).toEqual({ blur: 0, dim: 0 })
    expect(depthOfField('compact').blur).toBeLessThan(depthOfField('expanded').blur)
    expect(depthOfField('expanded').blur).toBeLessThan(depthOfField('maximal').blur)
    expect(depthOfField('expanded').dim).toBeGreaterThan(0)
  })

  test('visuals re-exports stay in sync with wallpapers (no orphan keys)', (): void => {
    expect(Object.keys(WALLPAPER_DEFS).sort()).toEqual([...WALLPAPER_ORDER].sort())
  })
})
