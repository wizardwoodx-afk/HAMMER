/**
 * SelfImpulse — Dynamic Island morph engine + device tokens.
 *
 * Two jobs:
 *
 * 1. The *morph presets* — the exact spring curves Apple's island
 *    uses between states. The island never cuts between two shapes:
 *    every transition is one continuous spring where width, height
 *    and radius interpolate together. Width leads height (the pill
 *    stretches before it grows tall), which is the single detail that
 *    makes the island read as liquid.
 *
 * 2. The *device-authentic color tokens*. The island is the one place
 *    in the catalog allowed to paint pure device colors: the chrome
 *    is #000000 (OLED-off black, the only color that merges with the
 *    bezels), content is white at the system opacities Apple uses,
 *    and the semantic accents (call green, record red, Face ID blue)
 *    are the exact SF-system values. They live here, centralized,
 *    documented — never inlined in components.
 */

import type { Transition } from 'framer-motion'
import type { Rect } from './types'
import { lerpRect } from './geometry'

/* ------------------------------------------------------------ tokens -- */

/**
 * Device-authentic island tokens. These are *not* part of the design
 * system's semantic palette: they are Apple's hardware colors, kept
 * in exactly one place so the island stays swappable when the system
 * tokens evolve. The `ISLAND` prefix makes accidental usage outside
 * this module greppable.
 */
export const ISLAND_COLORS = {
  /** The chrome — OLED pure black; pixels fully off. */
  chrome: '#000000',
  /** Primary content on chrome — white. */
  ink: '#FFFFFF',
  /** Secondary label white at Apple's 0.78 system opacity. */
  inkSecondary: 'rgba(255, 255, 255, 0.78)',
  /** Tertiary label white at 0.48. */
  inkTertiary: 'rgba(255, 255, 255, 0.48)',
  /** Hairline separators on chrome. */
  hairline: 'rgba(255, 255, 255, 0.12)',
  /** System green — call accept, connected, go. */
  green: '#30D158',
  /** System red — call end, recording, stop. */
  red: '#FF453A',
  /** System orange — warnings, muted mic. */
  orange: '#FF9F0A',
  /** System blue — Face ID, links, selected. */
  blue: '#0A84FF',
  /** System yellow — charging. */
  yellow: '#FFD60A',
  /** System teal — Maps navigation accents. */
  teal: '#40C8E0',
  /** System indigo — Focus DND moon. */
  indigo: '#5E5CE6',
  /** Progress track on chrome. */
  track: 'rgba(255, 255, 255, 0.16)',
  /** The always-on dim overlay content color. */
  dim: 'rgba(255, 255, 255, 0.40)',
  /** Bubble hover ring. */
  bubbleRing: 'rgba(255, 255, 255, 0.22)',
  /** Wallpaper scrim behind expanded content (glass chrome). */
  glass: 'rgba(28, 28, 30, 0.72)'
} as const

/** Typography tokens — Apple uses SF Pro; the web stack approximates. */
export const ISLAND_FONT_STACK =
  '-apple-system, BlinkMacSystemFont, "SF Pro Text", "SF Pro Display", "Helvetica Neue", "Segoe UI", Roboto, Arial, sans-serif'

/** System text styles the island renders (points → px at 1× scale). */
export const ISLAND_TYPE = {
  /** Compact trailing labels (song title, timer digits). */
  compact: { fontSize: 13, weight: 600, letterSpacing: '0.01em' },
  /** Minimal bubble glyph fallback label. */
  minimal: { fontSize: 11, weight: 600, letterSpacing: '0' },
  /** Expanded card title. */
  expandedTitle: { fontSize: 15, weight: 600, letterSpacing: '0' },
  /** Expanded card subtitle. */
  expandedSubtitle: { fontSize: 13, weight: 400, letterSpacing: '0' },
  /** Expanded card big numerals (timer digits, scores). */
  expandedNumeric: { fontSize: 22, weight: 700, letterSpacing: '-0.01em' },
  /** Micro caps labels. */
  micro: { fontSize: 9.5, weight: 600, letterSpacing: '0.08em' }
} as const

/* ------------------------------------------------------ morph curves -- */

/**
 * The morph spring vocabulary. Named after what the transition does
 * perceptually:
 *
 * - `bloom`     — idle/minimal → compact. Width leads; nearly
 *                 critically damped so content doesn't jiggle.
 * - `unfold`   — compact → expanded. Taller arc, softer settle.
 * - `retract`  — expanded → compact. Faster than unfold — closing
 *                 always beats opening by ~15%.
 * - `bubble`   — a detached bubble appearing/detaching.
 * - `swap`     — horizontal activity swap (content slides, chrome
 *                 stays).
 */
export const ISLAND_SPRINGS = {
  bloom: { type: 'spring', stiffness: 380, damping: 32, mass: 1 },
  unfold: { type: 'spring', stiffness: 260, damping: 26, mass: 1.05 },
  retract: { type: 'spring', stiffness: 320, damping: 30, mass: 1 },
  bubble: { type: 'spring', stiffness: 420, damping: 30, mass: 0.9 },
  swap: { type: 'spring', stiffness: 440, damping: 34, mass: 1 }
} satisfies Record<string, Transition>

/** Framer `Transition` alias of a named spring. */
export function islandSpring(name: keyof typeof ISLAND_SPRINGS): Transition {
  return ISLAND_SPRINGS[name]
}

/** Reduced-motion transition — every morph becomes a fast fade-cut. */
export const ISLAND_REDUCED: Transition = { duration: 0 }

/**
 * Presentation ranks — how "grown" each state is.
 */
const STATE_RANK: Record<string, number> = {
  idle: 0,
  minimal: 0,
  compact: 1,
  expanded: 2,
  maximal: 3
}

/**
 * Which spring a state pair uses: growing into a card unfolds,
 * shrinking from a card retracts, everything else blooms or swaps.
 * Unknown pairs fall back to `bloom`.
 */
export function springForTransition(
  from: string,
  to: string
): keyof typeof ISLAND_SPRINGS {
  const a = STATE_RANK[from] ?? 0
  const b = STATE_RANK[to] ?? 0
  if (b > a) return b >= STATE_RANK.expanded ? 'unfold' : 'bloom'
  if (a > b) return a >= STATE_RANK.expanded ? 'retract' : 'bloom'
  return 'swap'
}

/* ----------------------------------------------------- rect morphing -- */

/**
 * A keyed rect-morph: interpolate every rect field from → to over
 * t (0..1). The radius interpolates *slower* than the extents (t is
 * eased with a square-root curve), which reproduces Apple's behavior
 * where the rounded corners stay generous while the body stretches.
 */
export function morphRect(from: Rect, to: Rect, t: number): Rect {
  const clamped = t < 0 ? 0 : t > 1 ? 1 : t
  const extentT = clamped
  const radiusT = Math.sqrt(clamped)
  const base = lerpRect(from, to, extentT)
  return { ...base, radius: lerpRect(from, to, radiusT).radius }
}

/**
 * Cross-dissolve opacity curves for content swaps: leading content
 * exits a touch earlier than trailing content enters, so text never
 * overlaps mid-morph.
 */
export function contentSwapOpacity(t: number): { out: number; in: number } {
  const clamped = t < 0 ? 0 : t > 1 ? 1 : t
  return {
    out: 1 - Math.min(clamped * 2, 1),
    in: Math.max(clamped * 2 - 1, 0)
  }
}

/**
 * The bubble detach arc: a bubble leaving the pill rides outward on a
 * slight downward-then-up arc (Apple's parabola, not a straight
 * slide). Returns the y-offset in points for progress t.
 */
export function bubbleArcOffset(t: number): number {
  const clamped = t < 0 ? 0 : t > 1 ? 1 : t
  return -Math.sin(clamped * Math.PI) * 2.5 + 0
}

/**
 * The scale "pop" a bubble plays when a new activity arrives —
 * the ease-out-back curve: tiny at 0, overshooting past 1 mid-flight,
 * settling exactly at 1.
 */
export function bubbleArriveScale(t: number): number {
  const clamped = t < 0 ? 0 : t > 1 ? 1 : t
  if (clamped === 1) return 1
  // easeOutBack with c1 = 1.70158 (the standard overshoot constant).
  const c1 = 1.70158
  const c3 = c1 + 1
  const u = clamped - 1
  const back = 1 + c3 * u * u * u + c1 * u * u
  return 0.2 + 0.8 * back
}

/** The idle "breathing" the Face ID dot does while scanning: 0..1. */
export function faceIdPulse(t: number): number {
  const clamped = t < 0 ? 0 : t > 1 ? 1 : t
  return 0.5 + Math.sin(clamped * Math.PI * 2) * 0.5
}

/**
 * Waveform bar heights for a given audio energy seed — deterministic
 * pseudo-random so tests can assert stable renders. 24 bars, 0.15..1.
 */
export function waveformHeights(seed: number, bars = 24): number[] {
  const result: number[] = []
  for (let i = 0; i < bars; i += 1) {
    const value = Math.abs(Math.sin(seed * 12.9898 + i * 78.233)) * 43758.5453
    const frac = value - Math.floor(value)
    result.push(0.15 + frac * 0.85)
  }
  return result
}

/**
 * Charging bolt shimmer progress for a frame time (ms) — a 1400ms
 * cycle across the bolt glyph.
 */
export function shimmerProgress(atMs: number, cycleMs = 1400): number {
  return (atMs % cycleMs) / cycleMs
}

/**
 * The route-progress sweep for flight/delivery arcs: eased in-out
 * traversal for the remaining fraction.
 */
export function traversalEase(t: number): number {
  const clamped = t < 0 ? 0 : t > 1 ? 1 : t
  return clamped < 0.5
    ? 2 * clamped * clamped
    : 1 - Math.pow(-2 * clamped + 2, 2) / 2
}

/* ------------------------------------------------------- dimming ----- */

/**
 * Ambient dim factor: bright = 1, dim (always-on) ≈ 0.4, off = 0.
 * The shell multiplies content opacity by this.
 */
export function ambientFactor(ambient: 'bright' | 'dim' | 'off'): number {
  switch (ambient) {
    case 'bright':
      return 1
    case 'dim':
      return 0.4
    case 'off':
      return 0
  }
}

/**
 * Progress-bar fill for a 0..1 fraction rendered as a spring-friendly
 * "value with headroom" (so the tail never overshoots past 1).
 */
export function trackFill(fraction: number): number {
  const clamped = fraction < 0 ? 0 : fraction > 1 ? 1 : fraction
  return Math.min(clamped, 1)
}
