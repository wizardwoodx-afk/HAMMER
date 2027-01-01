/**
 * SelfImpulse — Dynamic Island wallpaper system.
 *
 * The matured wallpapers: eight environments drawn entirely in code
 * (layered radial gradients, conic accents, film grain, and a slow
 * parallax drift), each with an extracted *accent signature* — the
 * colors the edge light, ambient glow and depth-of-field read from,
 * so the island's lighting always matches the world it floats in.
 *
 * Wallpapers are pure functions of (width, height): deterministic,
 * asset-free, and testable. The `<IslandWallpaper>` component adds
 * the drift motion (disabled under reduced motion).
 */

import { forwardRef, useMemo } from 'react'
import { motion, useReducedMotion } from 'framer-motion'
import { filmGrainUri } from './visuals'

/** Every environment in the catalog. */
export type IslandWallpaperId =
  | 'dawn'
  | 'mono'
  | 'grid'
  | 'aurora'
  | 'dusk'
  | 'nebula'
  | 'ocean'
  | 'forest'
  | 'titanium'

/**
 * A wallpaper's lighting signature — the data the island's chrome
 * lighting is computed from.
 */
export interface WallpaperSignature {
  /** The brightest region of the sky (screen fraction), where the edge light comes from. */
  lightFrom: { x: number; y: number }
  /** Two or three dominant colors, dim-to-bright. */
  palette: readonly string[]
  /** Default activity glow tint on this wallpaper (warm/cool). */
  castTint: 'warm' | 'cool' | 'neutral'
  /** Wallpaper base luminance 0..1 — drives the status bar ink. */
  luminance: number
}

/**
 * The wallpaper definitions. Each paints with a *stack* of CSS
 * backgrounds (first = topmost) so the grain, grid and vignette are
 * composited exactly like layered artboards, not one baked bitmap.
 */
export interface WallpaperDef {
  /** Human name (docs + playground picker). */
  label: string
  /** The background stack. */
  background: (w: number, h: number) => string
  /** The lighting signature. */
  signature: WallpaperSignature
  /** Parallax drift amplitude (px at 1×, 0 = static). */
  drift: number
}

/** Radial-gradient helper — the workhorse of every sky. */
function rad(at: string, from: string, to: string, size: string): string {
  return `radial-gradient(${size} at ${at}, ${from} 0%, ${to} 100%)`
}

const VIGNETTE = 'radial-gradient(130% 100% at 50% 40%, transparent 52%, rgba(0,0,0,0.5) 100%)'
const GRAIN = filmGrainUri(11, 0.02)
const GRAIN_SOFT = filmGrainUri(5, 0.012)

/* ----------------------------------------------------------- catalog -- */

export const WALLPAPER_DEFS: Readonly<Record<IslandWallpaperId, WallpaperDef>> = {
  /** The original dawn — violet night warming at the horizon. */
  dawn: {
    label: 'Dawn',
    background: (_w, _h): string =>
      [
        GRAIN,
        VIGNETTE,
        rad('18% 0%', 'rgba(94, 66, 158, 0.55)', 'transparent', '90% 70%'),
        rad('88% 12%', 'rgba(255, 138, 76, 0.18)', 'transparent', '70% 55%'),
        'linear-gradient(178deg, #2b2140 0%, #171226 48%, #0b0814 100%)'
      ].join(', '),
    signature: {
      lightFrom: { x: 0.2, y: 0.05 },
      palette: ['#2b2140', '#5e429e', '#ff8a4c'],
      castTint: 'warm',
      luminance: 0.1
    },
    drift: 10
  },

  /** Mono — the gallery-dark default. */
  mono: {
    label: 'Mono',
    background: (_w, _h): string =>
      [
        GRAIN_SOFT,
        rad('50% -10%', 'rgba(255,255,255,0.07)', 'transparent', '80% 45%'),
        'linear-gradient(180deg, #17171b 0%, #0d0d10 55%, #060608 100%)'
      ].join(', '),
    signature: {
      lightFrom: { x: 0.5, y: 0.0 },
      palette: ['#17171b', '#3a3a40', '#8e8e96'],
      castTint: 'neutral',
      luminance: 0.06
    },
    drift: 4
  },

  /** Grid — the blueprint. */
  grid: {
    label: 'Grid',
    background: (_w, _h): string =>
      [
        GRAIN,
        VIGNETTE,
        rad('30% 0%', 'rgba(64, 200, 224, 0.12)', 'transparent', '75% 50%'),
        'repeating-linear-gradient(0deg, rgba(255,255,255,0.05) 0 1px, transparent 1px 26px)',
        'repeating-linear-gradient(90deg, rgba(255,255,255,0.05) 0 1px, transparent 1px 26px)',
        'linear-gradient(180deg, #0d1420 0%, #080d16 100%)'
      ].join(', '),
    signature: {
      lightFrom: { x: 0.35, y: 0.02 },
      palette: ['#0d1420', '#1d3448', '#40c8e0'],
      castTint: 'cool',
      luminance: 0.08
    },
    drift: 6
  },

  /**
   * Aurora — emerald curtains over indigo snow. The hero of the
   * catalog: three overlapping curtains with different parallax so
   * the drift reads as one moving sky.
   */
  aurora: {
    label: 'Aurora',
    background: (_w, _h): string =>
      [
        GRAIN,
        VIGNETTE,
        rad('22% 18%', 'rgba(52, 199, 122, 0.34)', 'transparent', '62% 44%'),
        rad('58% 6%', 'rgba(90, 200, 250, 0.22)', 'transparent', '55% 38%'),
        rad('86% 26%', 'rgba(94, 92, 230, 0.26)', 'transparent', '48% 40%'),
        'linear-gradient(172deg, #04131c 0%, #061423 55%, #020a12 100%)'
      ].join(', '),
    signature: {
      lightFrom: { x: 0.24, y: 0.16 },
      palette: ['#04131c', '#1b6f5a', '#34c77a', '#5afc8e'],
      castTint: 'cool',
      luminance: 0.09
    },
    drift: 14
  },

  /** Dusk — the orange segment, city lights below. */
  dusk: {
    label: 'Dusk',
    background: (_w, _h): string =>
      [
        GRAIN,
        VIGNETTE,
        rad('50% 88%', 'rgba(255, 94, 58, 0.3)', 'transparent', '70% 42%'),
        rad('42% 4%', 'rgba(255, 159, 10, 0.36)', 'transparent', '64% 40%'),
        'linear-gradient(176deg, #3d1630 0%, #6b2535 34%, #241428 72%, #120a18 100%)'
      ].join(', '),
    signature: {
      lightFrom: { x: 0.44, y: 0.05 },
      palette: ['#241428', '#a53f4e', '#ff9f0a'],
      castTint: 'warm',
      luminance: 0.12
    },
    drift: 9
  },

  /** Nebula — deep field with a violet core. */
  nebula: {
    label: 'Nebula',
    background: (_w, _h): string =>
      [
        GRAIN,
        VIGNETTE,
        rad('64% 30%', 'rgba(191, 90, 242, 0.3)', 'transparent', '52% 38%'),
        rad('30% 62%', 'rgba(94, 92, 230, 0.22)', 'transparent', '46% 34%'),
        rad('12% 12%', 'rgba(10, 132, 255, 0.16)', 'transparent', '40% 30%'),
        'linear-gradient(168deg, #0a0616 0%, #120a24 60%, #05030e 100%)'
      ].join(', '),
    signature: {
      lightFrom: { x: 0.62, y: 0.28 },
      palette: ['#0a0616', '#5e5ce6', '#bf5af2'],
      castTint: 'cool',
      luminance: 0.07
    },
    drift: 8
  },

  /** Ocean — teal shallows over the abyss. */
  ocean: {
    label: 'Ocean',
    background: (_w, _h): string =>
      [
        GRAIN,
        VIGNETTE,
        rad('30% 8%', 'rgba(64, 200, 224, 0.28)', 'transparent', '70% 46%'),
        rad('74% 40%', 'rgba(10, 132, 255, 0.2)', 'transparent', '56% 42%'),
        'linear-gradient(174deg, #06283a 0%, #083a56 45%, #041824 100%)'
      ].join(', '),
    signature: {
      lightFrom: { x: 0.3, y: 0.08 },
      palette: ['#041824', '#0a84ff', '#40c8e0'],
      castTint: 'cool',
      luminance: 0.1
    },
    drift: 12
  },

  /** Forest — moss light. */
  forest: {
    label: 'Forest',
    background: (_w, _h): string =>
      [
        GRAIN,
        VIGNETTE,
        rad('26% 10%', 'rgba(120, 220, 120, 0.2)', 'transparent', '60% 44%'),
        rad('70% 34%', 'rgba(52, 199, 89, 0.14)', 'transparent', '50% 36%'),
        'linear-gradient(170deg, #0e2018 0%, #0f2b1e 52%, #06130d 100%)'
      ].join(', '),
    signature: {
      lightFrom: { x: 0.26, y: 0.1 },
      palette: ['#06130d', '#1d5c3a', '#30d158'],
      castTint: 'cool',
      luminance: 0.08
    },
    drift: 7
  },

  /**
   * Titanium — the hardware-store metal: brushed horizontal sheen
   * with one warm reflection. The wallpaper that most flatters a
   * black pill (maximum edge-light contrast).
   */
  titanium: {
    label: 'Titanium',
    background: (_w, _h): string =>
      [
        GRAIN_SOFT,
        'repeating-linear-gradient(90deg, rgba(255,255,255,0.028) 0 1px, transparent 1px 3px)',
        rad('30% 0%', 'rgba(255, 236, 210, 0.16)', 'transparent', '62% 40%'),
        'linear-gradient(176deg, #33353a 0%, #24262b 42%, #17181c 78%, #101114 100%)'
      ].join(', '),
    signature: {
      lightFrom: { x: 0.32, y: 0.0 },
      palette: ['#101114', '#4a4d54', '#ffecd2'],
      castTint: 'warm',
      luminance: 0.14
    },
    drift: 3
  }
}

/** The ordered catalog for pickers. */
export const WALLPAPER_ORDER: readonly IslandWallpaperId[] = [
  'dawn', 'aurora', 'dusk', 'nebula', 'ocean', 'forest', 'titanium', 'grid', 'mono'
]

/** The picker label for an id (falls back to the id). */
export function wallpaperLabel(id: string): string {
  const def = WALLPAPER_DEFS[id as IslandWallpaperId]
  return def?.label ?? id
}

/* ------------------------------------------------------- component ---- */

export interface IslandWallpaperProps {
  /** Which environment. */
  wallpaper?: IslandWallpaperId
  /** Size in px. */
  width: number
  height: number
  /** Disable the drift (docs thumbnails keep it static). */
  still?: boolean
  /** Blur radius (px) — depth-of-field when a card is expanded. */
  blur?: number
  /** Extra dim 0..1 layered over (depth-of-field's darkening half). */
  dim?: number
  'data-testid'?: string
}

/**
 * One wallpaper layer. Renders the background stack with the
 * signature's parallax drift, an optional depth blur + dim, and
 * nothing else — the phone frame, status bar and island mount on
 * top. Deterministic: `still` renders identical markup every time.
 */
export const IslandWallpaper = forwardRef<HTMLDivElement, IslandWallpaperProps>(function IslandWallpaper(
  { wallpaper = 'aurora', width, height, still = false, blur = 0, dim = 0, 'data-testid': testId = 'island-wallpaper' },
  ref
) {
  const reduced = useReducedMotion() ?? false
  const def = WALLPAPER_DEFS[wallpaper]
  const background = useMemo((): string => def.background(width, height), [def, width, height])
  const animate = still || reduced ? { x: 0, y: 0 } : { x: def.drift * 0.6, y: def.drift * 0.25 }
  return (
    <motion.div
      ref={ref}
      data-testid={testId}
      data-wallpaper={wallpaper}
      aria-hidden="true"
      initial={false}
      animate={animate}
      transition={{ duration: 24, repeat: Infinity, repeatType: 'mirror', ease: 'easeInOut' }}
      style={{
        position: 'absolute',
        inset: -Math.ceil(def.drift),
        width: width + def.drift * 2,
        height: height + def.drift * 2,
        background,
        filter: blur > 0 ? `blur(${blur}px)` : undefined,
        transform: blur > 0 ? 'scale(1.04)' : undefined
      }}
    >
      {dim > 0 ? (
        <div style={{ position: 'absolute', inset: 0, background: `rgba(0,0,0,${Math.min(dim, 1)})` }} />
      ) : null}
    </motion.div>
  )
})

/**
 * The signature lookup helpers the chrome lighting reads from.
 * Unknown ids fall back to `mono` — never crash on bad data.
 */
export function wallpaperSignature(id: string): WallpaperSignature {
  return WALLPAPER_DEFS[id as IslandWallpaperId]?.signature ?? WALLPAPER_DEFS.mono.signature
}

/**
 * The edge-light strength for a wallpaper: brighter skies (higher
 * luminance) bounce more light onto the chrome's rim, so the hairline
 * is allowed to read stronger there.
 */
export function edgeLightStrength(id: string): number {
  const sig = wallpaperSignature(id)
  return 0.5 + Math.min(1, sig.luminance * 3.2) * 0.5
}

/**
 * Depth-of-field schedule — given the island state, how much the
 * wallpaper blurs and dims. Idle: none. Compact: a breath (2px).
 * Expanded: the full portrait bokeh (16px + 22% dim), so the card
 * sits in its own focal plane like Apple's iOS 26 renders.
 */
export function depthOfField(state: string): { blur: number; dim: number } {
  switch (state) {
    case 'compact':
    case 'minimal':
      return { blur: 3, dim: 0.1 }
    case 'expanded':
      return { blur: 16, dim: 0.26 }
    case 'maximal':
      return { blur: 22, dim: 0.38 }
    default:
      return { blur: 0, dim: 0 }
  }
}
