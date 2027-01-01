/**
 * SelfImpulse — Dynamic Island visual system.
 *
 * The matured visual vocabulary of the island, beyond the flat black
 * pill: the shadow ladder that grows with the state (Apple's island
 * casts a drop shadow *and* a blur shadow as it expands), the
 * specular edge light that makes the chrome read as glass, the Liquid
 * Glass material layers (iOS 26's design language brought to the
 * island), the Apple Intelligence multicolor glow stops, the
 * deterministic film-grain noise generator, camera-lens rendering
 * tokens, the gooey metaball constants, and the smooth-path geometry
 * sparklines draw with.
 *
 * Every function here is pure and deterministic: identical inputs
 * produce identical markup, which the test suite asserts. Nothing in
 * this module renders; it only computes. The components that draw
 * from it live in `parts-visual.tsx`, `glow.tsx`, `gooey.tsx`,
 * `wallpapers.tsx` and the chrome itself.
 */

import type { IslandState } from './types'

/* ============================================================ shadows == */
/**
 * The shadow ladder — how the island floats.
 *
 * At idle the island *is* the screen (OLED pixels off, zero shadow:
 * a shadow would betray that the black is paint, not absence). From
 * minimal upward the island progressively detaches: first a tight
 * ambient shadow, then a two-layer contact + cast shadow, then the
 * full expanded treatment — a deep soft shadow *plus* a wide
 * low-opacity blur shadow, which is what gives real cards their
 * aeronautical feel above a wallpaper.
 */
export interface ShadowSpec {
  /** Layered box-shadow CSS value. */
  boxShadow: string
  /** How many layers (for tests + the inspector). */
  layers: number
}

/** A single shadow layer. */
export interface ShadowLayer {
  /** Blur radius, px. */
  blur: number
  /** Y offset, px. */
  offsetY: number
  /** Spread, px. */
  spread: number
  /** Layer opacity. */
  alpha: number
}

const SHADOW_LAYERS: Readonly<Record<IslandState, readonly ShadowLayer[]>> = {
  idle: [],
  minimal: [
    { blur: 8, offsetY: 2, spread: -2, alpha: 0.22 }
  ],
  compact: [
    { blur: 6, offsetY: 1, spread: 0, alpha: 0.3 },
    { blur: 14, offsetY: 4, spread: -4, alpha: 0.26 }
  ],
  expanded: [
    { blur: 8, offsetY: 2, spread: 0, alpha: 0.32 },
    { blur: 26, offsetY: 10, spread: -6, alpha: 0.34 },
    { blur: 60, offsetY: 24, spread: -18, alpha: 0.18 }
  ],
  maximal: [
    { blur: 10, offsetY: 2, spread: 0, alpha: 0.3 },
    { blur: 30, offsetY: 12, spread: -8, alpha: 0.32 },
    { blur: 72, offsetY: 28, spread: -20, alpha: 0.2 }
  ]
}

/**
 * Render the shadow ladder for a state into one `box-shadow` value.
 * Black shadows on pure black chrome are invisible — the shadow is
 * cast *around* the island onto the wallpaper, so it only appears
 * once the shape has grown past the idle silhouette.
 */
export function shadowFor(state: IslandState): ShadowSpec {
  const layers = SHADOW_LAYERS[state]
  if (layers.length === 0) return { boxShadow: 'none', layers: 0 }
  const parts = layers.map(
    (l): string => `0 ${l.offsetY}px ${l.blur}px ${l.spread}px rgba(0, 0, 0, ${l.alpha})`
  )
  return { boxShadow: parts.join(', '), layers: parts.length }
}

/**
 * The wallpaper ambient shadow the island casts at night — a warm
 * penumbra tinted by the current activity accent (the "light under
 * the door"). Returns a CSS value usable as an outer glow.
 */
export function ambientShadow(accent: string, state: IslandState): string {
  if (state === 'idle') return 'none'
  const strength = state === 'compact' ? 0.16 : state === 'minimal' ? 0.1 : 0.28
  return `0 6px ${state === 'expanded' ? 44 : 20}px ${accent}, 0 2px 12px rgba(0,0,0,${strength})`
}

/* ========================================================= edge light == */
/**
 * The specular edge — the 1px inner hairline that catches light.
 *
 * Real device glass has a polished chamfer; under wallpaper light it
 * reads as a brighter rim on the top edge fading at the sides. The
 * island fakes this with an `inset` white hairline whose opacity
 * peaks at 12 o'clock (0.16) and falls to nothing by 5 and 7
 * o'clock. Subtle is the point: visible on close inspection, absent
 * at a glance.
 */
export const EDGE_LIGHT_PEAK = 0.16

/** The edge-light hairline as an inset shadow, lit from above. */
export function edgeLightHairline(): string {
  return [
    `inset 0 1px 0 rgba(255, 255, 255, ${EDGE_LIGHT_PEAK})`,
    'inset 0 -0.5px 0 rgba(255, 255, 255, 0.05)',
    'inset 1px 0 0 rgba(255, 255, 255, 0.06)',
    'inset -1px 0 0 rgba(255, 255, 255, 0.06)'
  ].join(', ')
}

/**
 * A stronger rim for the bubbles — they sit apart from the pill, so
 * their edge catches a little more light (Apple's bubbles read
 * brighter-rimmed than the pill in side-by-side screenshots).
 */
export function bubbleEdgeLight(): string {
  return [
    'inset 0 1px 0 rgba(255, 255, 255, 0.2)',
    'inset 0 -1px 0 rgba(255, 255, 255, 0.07)',
    'inset 1px 0 0 rgba(255, 255, 255, 0.1)',
    'inset -1px 0 0 rgba(255, 255, 255, 0.1)'
  ].join(', ')
}

/* ===================================================== liquid glass ==== */
/**
 * Liquid Glass (iOS 26) material tokens.
 *
 * Apple's 2025 material refracts the content behind it, catches
 * specular highlights that shift with device motion, and adapts its
 * tint to what passes underneath. On the web, genuine refraction
 * needs shaders; the faithful *impression* is built from a stack of
 * gradients: a dark translucent base, a top-loaded specular band, a
 * bottom bounce light, and an edge bloom. These tokens describe
 * that stack for the surfaces that opt into glass (the expanded
 * card scrim, the lock-screen banner, the showcase panels).
 */
export interface LiquidGlassSpec {
  /** The translucent base fill. */
  base: string
  /** Inner highlight stack (edge + specular). */
  highlight: string
  /** The backdrop blur radius this material wants (px). */
  blur: number
  /** A saturate boost applied with the blur — glass amplifies color. */
  saturate: number
}

export const ISLAND_GLASS: Readonly<Record<'card' | 'banner' | 'panel', LiquidGlassSpec>> = {
  /** The expanded card scrim — the darkest glass (content legibility first). */
  card: {
    base: 'linear-gradient(180deg, rgba(44, 44, 48, 0.66) 0%, rgba(20, 20, 22, 0.82) 100%)',
    highlight: [
      'inset 0 1px 0 rgba(255, 255, 255, 0.14)',
      'inset 0 -1px 0 rgba(255, 255, 255, 0.05)',
      'inset 1px 0 0 rgba(255, 255, 255, 0.06)',
      'inset -1px 0 0 rgba(255, 255, 255, 0.06)'
    ].join(', '),
    blur: 22,
    saturate: 1.35
  },
  /** The lock-screen banner — lighter, wallpaper-tinted. */
  banner: {
    base: 'linear-gradient(180deg, rgba(50, 50, 54, 0.55) 0%, rgba(24, 24, 27, 0.72) 100%)',
    highlight: [
      'inset 0 1px 0 rgba(255, 255, 255, 0.18)',
      'inset 0 -1px 0 rgba(255, 255, 255, 0.06)'
    ].join(', '),
    blur: 28,
    saturate: 1.4
  },
  /** Doc/showcase panels — the clearest glass. */
  panel: {
    base: 'linear-gradient(180deg, rgba(58, 58, 64, 0.5) 0%, rgba(28, 28, 32, 0.68) 100%)',
    highlight: [
      'inset 0 1px 0 rgba(255, 255, 255, 0.2)',
      'inset 0 -1px 0 rgba(255, 255, 255, 0.07)'
    ].join(', '),
    blur: 30,
    saturate: 1.5
  }
}

/**
 * The moving specular band — Liquid Glass highlights track motion.
 * Given a 0..1 phase (from a clock or a drag), returns the CSS
 * `background-position` of a diagonal white gradient so panels
 * shimmer as they animate. Deterministic; 0 and 1 coincide.
 */
export function specularBandPosition(phase: number): { x: number; y: number } {
  const p = phase < 0 ? 0 : phase > 1 ? 1 : phase
  return { x: -30 + p * 60, y: 100 - Math.sin(p * Math.PI) * 40 }
}

/* =================================================== intelligence glow = */
/**
 * The Apple Intelligence glow — Siri's signature edge light.
 *
 * Reconstructed from the shipped effect: several *angular* (conic)
 * gradients rendered around the island's border, each one wider and
 * more heavily blurred than the one inside it, so the light bleeds
 * inward from the edge in colored strata while staying hard-edged
 * on the outside. The hue orbit is the full Siri rainbow: blue →
 * cyan → teal → violet → magenta → orange → blue.
 */
export interface SiriGlowStop {
  /** Hue angle on the orbit, 0..1. */
  at: number
  /** The system-authentic glow color. */
  color: string
}

export const SIRI_GLOW_ORBIT: readonly SiriGlowStop[] = [
  { at: 0.0, color: '#0A84FF' },
  { at: 0.18, color: '#40C8E0' },
  { at: 0.38, color: '#30D5B4' },
  { at: 0.58, color: '#5E5CE6' },
  { at: 0.78, color: '#BF5AF2' },
  { at: 0.9, color: '#FF9F0A' },
  { at: 1.0, color: '#0A84FF' }
]

/**
 * The luminous orbit — the same hue path lifted to the pastel
 * luminances Siri's shipped glow actually paints on black (a halo
 * of system-solid hues dies against #000; Apple's effect is
 * luminous). Same stops, brighter colors.
 */
export const SIRI_GLOW_ORBIT_LUMEN: readonly SiriGlowStop[] = [
  { at: 0.0, color: '#7FC0FF' },
  { at: 0.18, color: '#8CEAF5' },
  { at: 0.38, color: '#7DF5CF' },
  { at: 0.58, color: '#B1A6FF' },
  { at: 0.78, color: '#EF9BFF' },
  { at: 0.9, color: '#FFC86B' },
  { at: 1.0, color: '#7FC0FF' }
]

/**
 * Build a conic-gradient string from the luminous Siri orbit
 * starting at a given phase (0..1) — the glow *rotates* while the
 * assistant listens, one full revolution roughly every 3.2s.
 */
export function siriGlowConic(phase = 0): string {
  const start = Math.round(((phase % 1) + 1) % 1 * 360)
  const stops = SIRI_GLOW_ORBIT_LUMEN.map(
    (s): string => `${s.color} ${Math.round(start + s.at * 360)}deg`
  )
  return `conic-gradient(from ${start}deg, ${stops.join(', ')})`
}

/**
 * The glow's strata — four angular gradients, each wider and softer
 * than the last (the documented reconstruction of the shipped
 * effect). Rendered outside-in: the widest, softest layer paints
 * first; the tightest, hardest layer lands closest to the border.
 */
export interface GlowStratum {
  /** Ring thickness in px. */
  thickness: number
  /** Blur radius in px. */
  blur: number
  /** Layer opacity. */
  alpha: number
  /** Inset from the chrome edge (px) — negative expands outward. */
  inset: number
}

export const SIRI_GLOW_STRATA: readonly GlowStratum[] = [
  { thickness: 28, blur: 26, alpha: 0.5, inset: -18 },
  { thickness: 16, blur: 16, alpha: 0.62, inset: -10 },
  { thickness: 9, blur: 9, alpha: 0.8, inset: -5 },
  { thickness: 5, blur: 4, alpha: 1, inset: -2 }
]

/** Siri glow revolution period (ms) while listening. */
export const SIRI_GLOW_REVOLUTION_MS = 3200

/** The breathing period (ms) of the outer stratum. */
export const SIRI_GLOW_BREATH_MS = 2400

/**
 * Breathing amplitude multiplier for the glow — a slow sinusoidal
 * swell so the light feels alive even when the conic rotation is
 * imperceptible between frames.
 */
export function siriGlowBreath(atMs: number): number {
  return 0.86 + 0.14 * Math.sin((atMs / SIRI_GLOW_BREATH_MS) * Math.PI * 2)
}

/* ======================================================== film grain == */
/**
 * Deterministic film grain — the matured wallpaper substrate.
 *
 * Every flat gradient eventually reads as plastic; the fix is an
 * imperceptible noise film (1.5% white speckle). The generator is a
 * tiny deterministic SVG turbulence filter embedded as a data URI:
 * same seed → same grain, no binary assets, ~200 bytes.
 */
export function filmGrainUri(seed = 7, opacity = 0.015): string {
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128">` +
    `<filter id="n"><feTurbulence type="fractalNoise" baseFrequency="0.9" numOctaves="2" seed="${seed}"/>` +
    `<feColorMatrix type="saturate" values="0"/></filter>` +
    `<rect width="128" height="128" filter="url(%23n)" opacity="${opacity}"/></svg>`
  return `url("data:image/svg+xml,${svg.replace(/"/g, "'").replace(/%23/g, '%23')}")`
}

/** Grain overlay as a ready CSS background stack entry. */
export function grainOverlay(seed = 7): string {
  return `${filmGrainUri(seed)}`
}

/* ==================================================== camera optics === */
/**
 * The camera optics — what sits inside the pill.
 *
 * Under bright wallpaper the sensor silhouette is *visible*: a lens
 * assembly (two concentric rings — outer barrel, inner lens — with
 * a violet-blue anti-reflective coating) plus the dim proximity
 * sensor dot right of it. These are the exact opacities that read
 * as "hardware under glass" rather than "dead pixels".
 */
export interface CameraOptics {
  /** Lens outer barrel color (steel ring). */
  barrel: string
  /** Lens inner color (the dark glass itself). */
  lens: string
  /** Anti-reflective coating bloom — a violet-blue hint. */
  coating: string
  /** The proximity sensor dot. */
  proximity: string
}

export const CAMERA_OPTICS: CameraOptics = {
  barrel: 'rgba(255, 255, 255, 0.06)',
  lens: 'rgba(10, 8, 16, 0.6)',
  coating: 'radial-gradient(circle at 40% 35%, rgba(120, 100, 255, 0.22), rgba(60, 180, 220, 0.08) 55%, transparent 70%)',
  proximity: 'rgba(255, 255, 255, 0.03)'
}

/* ==================================================== metaball gooey === */
/**
 * The gooey constants — liquid merging between pill and bubble.
 *
 * Apple's island fuses with separating bubbles like mercury; the
 * Android rebuilds do it with a shader (blur + hard alpha cutoff).
 * The web equivalent is an SVG `feGaussianBlur` + `feColorMatrix`
 * pair: blur the alpha channel, then cut it hard at 50%, which
 * grows rounded necks between shapes near each other. The numbers
 * below are tuned against the 37pt bubble at scale 2 — if bubbles
 * resize, retune together.
 */
export const GOOEY_BLUR = 7
export const GOOEY_CUTOFF = '19 -9'
export const GOOEY_FILTER_ID = 'island-gooey'

/** The `filter: url(…)` value, or '' when unavailable. */
export function gooeyFilterUrl(): string {
  return `url(#${GOOEY_FILTER_ID})`
}

/* ==================================================== sparkline paths = */
/**
 * Smooth-path geometry — the spine of every sparkline.
 *
 * Catmull-Rom → cubic Bézier conversion: input points become a
 * C¹-continuous curve with no overshoot (unlike a naive spline),
 * which is what makes tiny 40px charts read as trend lines instead
 * of roller coasters. Output is an SVG `d` string.
 */
export function smoothPath(points: readonly number[], width: number, height: number): string {
  if (points.length === 0) return ''
  if (points.length === 1) {
    // A single datum still draws a line — a flat one, edge to edge —
    // so a 1-point series reads as "no movement yet", not "no chart".
    const y = height / 2
    return `M 0 ${y.toFixed(2)} L ${width} ${y.toFixed(2)}`
  }
  const min = Math.min(...points)
  const max = Math.max(...points)
  const span = max - min || 1
  const step = width / (points.length - 1)
  const xy = points.map((v, i): [number, number] => [
    i * step,
    height - 2 - ((v - min) / span) * (height - 4)
  ])
  let d = `M ${xy[0][0].toFixed(2)} ${xy[0][1].toFixed(2)}`
  for (let i = 0; i < xy.length - 1; i += 1) {
    const p0 = xy[Math.max(0, i - 1)]
    const p1 = xy[i]
    const p2 = xy[i + 1]
    const p3 = xy[Math.min(xy.length - 1, i + 2)]
    const c1x = p1[0] + (p2[0] - p0[0]) / 6
    const c1y = p1[1] + (p2[1] - p0[1]) / 6
    const c2x = p2[0] - (p3[0] - p1[0]) / 6
    const c2y = p2[1] - (p3[1] - p1[1]) / 6
    d += ` C ${c1x.toFixed(2)} ${c1y.toFixed(2)}, ${c2x.toFixed(2)} ${c2y.toFixed(2)}, ${p2[0].toFixed(2)} ${p2[1].toFixed(2)}`
  }
  return d
}

/** The closed area variant of {@link smoothPath} for filled sparklines. */
export function smoothAreaPath(points: readonly number[], width: number, height: number): string {
  const line = smoothPath(points, width, height)
  if (line === '') return ''
  return `${line} L ${width} ${height} L 0 ${height} Z`
}

/**
 * Normalized point-on-sparkline lookup — where a marker dot sits at
 * progress t (0..1), for the live "now" cursor.
 */
export function sparklinePointAt(
  points: readonly number[],
  t: number,
  width: number,
  height: number
): { x: number; y: number } {
  if (points.length === 0) return { x: 0, y: height / 2 }
  const clamped = t < 0 ? 0 : t > 1 ? 1 : t
  const min = Math.min(...points)
  const max = Math.max(...points)
  const span = max - min || 1
  const idx = clamped * (points.length - 1)
  const i = Math.floor(idx)
  const frac = idx - i
  const a = points[Math.min(i, points.length - 1)]
  const b = points[Math.min(i + 1, points.length - 1)]
  const v = a + (b - a) * frac
  return {
    x: clamped * width,
    y: height - 2 - ((v - min) / span) * (height - 4)
  }
}

/* ==================================================== privacy optics === */
/**
 * The privacy indicator (iOS 18.4 placement).
 *
 * When an app uses the camera or microphone, iOS paints a small
 * status dot *beside* the island — camera orange for the lens,
 * green for the mic — moved in 18.4 to sit immediately adjacent to
 * the trailing edge of the live activity content. This function
 * computes its resting x-offset (points, from the pill's trailing
 * edge) for each state.
 */
export type PrivacySensor = 'camera' | 'microphone'

export const PRIVACY_DOT_COLORS: Readonly<Record<PrivacySensor, string>> = {
  camera: '#FF9F0A',
  microphone: '#30D158'
}

/** Where the privacy dot parks beside the chrome (points from pill trailing edge). */
export function privacyDotOffset(state: IslandState): number {
  switch (state) {
    case 'idle':
      return 4
    case 'minimal':
      return 8
    case 'compact':
      return 8
    default:
      return 10
  }
}

/* ===================================================== activity glows = */
/**
 * Per-kind ambient glow accent — the color the island casts on the
 * wallpaper beneath. Each kind gets its system-authentic hue; kinds
 * without a strong identity default to a neutral white glow.
 */
export const ACTIVITY_GLOW: Readonly<Record<string, string>> = {
  call: 'rgba(48, 209, 88, 0.20)',
  audio: 'rgba(250, 43, 86, 0.20)',
  timer: 'rgba(255, 214, 10, 0.18)',
  stopwatch: 'rgba(255, 214, 10, 0.18)',
  maps: 'rgba(64, 200, 224, 0.22)',
  sports: 'rgba(191, 90, 242, 0.20)',
  shareplay: 'rgba(94, 92, 230, 0.20)',
  flight: 'rgba(10, 132, 255, 0.20)',
  delivery: 'rgba(52, 199, 89, 0.20)',
  ride: 'rgba(255, 159, 10, 0.20)',
  charging: 'rgba(48, 209, 88, 0.24)',
  faceid: 'rgba(10, 132, 255, 0.22)',
  airdrop: 'rgba(10, 132, 255, 0.20)',
  applepay: 'rgba(255, 255, 255, 0.16)',
  privacy: 'rgba(255, 159, 10, 0.20)',
  recording: 'rgba(255, 69, 58, 0.24)',
  'voice-memo': 'rgba(255, 69, 58, 0.22)',
  hotspot: 'rgba(10, 132, 255, 0.18)',
  airpods: 'rgba(255, 255, 255, 0.14)',
  focus: 'rgba(94, 92, 230, 0.20)',
  silent: 'rgba(255, 159, 10, 0.18)',
  flashlight: 'rgba(255, 255, 255, 0.14)',
  findmy: 'rgba(10, 132, 255, 0.22)',
  weather: 'rgba(64, 200, 224, 0.18)',
  translate: 'rgba(64, 200, 224, 0.24)',
  'wallet-key': 'rgba(10, 132, 255, 0.20)',
  order: 'rgba(48, 209, 88, 0.18)',
  'agent-run': 'rgba(191, 90, 242, 0.22)',
  build: 'rgba(10, 132, 255, 0.18)',
  sync: 'rgba(64, 200, 224, 0.18)',
  print: 'rgba(255, 255, 255, 0.12)',
  burn: 'rgba(255, 159, 10, 0.20)'
}

/** Neutral fallback glow. */
export const NEUTRAL_GLOW = 'rgba(255, 255, 255, 0.10)'

/** Look up a kind's ambient glow (neutral when unknown). */
export function glowForKind(kind: string): string {
  return ACTIVITY_GLOW[kind] ?? NEUTRAL_GLOW
}

/**
 * Kinds that trigger the Apple Intelligence edge glow — the
 * assistant-class activities where the island should light up with
 * the Siri spectrum. `translate` (the visual-intelligence moment),
 * `agent`, and the system voice assistant.
 */
export const INTELLIGENCE_KINDS: readonly string[] = ['translate', 'agent-run', 'voice-memo']

/** Whether a kind should light the intelligence glow. */
export function isIntelligenceKind(kind: string): boolean {
  return INTELLIGENCE_KINDS.includes(kind)
}

/* ==================================================== shimmer sweeps = */
/**
 * The shimmer window — a moving highlight sweep across a label or
 * bar. Given the frame time, returns the 0..1 phase of the sweep
 * head and whether the sweep is currently visible.
 */
export function shimmerPhase(atMs: number, cycleMs = 1600, holdMs = 500): { phase: number; visible: boolean } {
  const cycle = atMs % (cycleMs + holdMs)
  if (cycle > cycleMs) return { phase: 1, visible: false }
  return { phase: cycle / cycleMs, visible: true }
}

/**
 * Charging bolt shimmer — the bolt glyph brightens on a 1.4s cycle
 * with a sweep that reads as current flowing.
 */
export function chargingShimmer(atMs: number): number {
  return (atMs % 1400) / 1400
}

/* =================================================== equalizer motion = */
/**
 * Equalizer bar heights for a *live* audio level. Deterministic per
 * frame index so two renders of the same frame agree (tests), yet
 * animated because each frame re-renders one step ahead. `energy`
 * scales the whole strip (0.4 = quiet passage, 1 = loud chorus).
 */
export function equalizerHeights(seed: number, bars = 5, energy = 0.8): number[] {
  const out: number[] = []
  for (let i = 0; i < bars; i += 1) {
    const t = seed * 0.22 + i * 1.7
    const wave = 0.5 + 0.5 * Math.sin(t) * Math.cos(t * 0.61 + 0.35)
    out.push(Math.max(0.14, Math.min(1, wave * energy)))
  }
  return out
}

/** The equalizer frame cadence (ms per step) at 1×. */
export const EQUALIZER_FRAME_MS = 130

/* ===================================================== number flips == */
/**
 * Rolling-digit arithmetic: how far each digit column has rolled
 * when a number changes. Each column rolls independently with a
 * small stagger so 9:59 → 10:00 ripples left-to-right instead of
 * snapping — the odometer feel.
 */
export function digitRolls(from: string, to: string): number[] {
  const len = Math.max(from.length, to.length)
  const rolls: number[] = []
  for (let i = 0; i < len; i += 1) {
    const a = from.charCodeAt(i)
    const b = to.charCodeAt(i)
    if (a === b) rolls.push(0)
    else rolls.push(1)
  }
  return rolls
}

/* ================================================= route dash motion = */
/**
 * The marching-dash phase for route lines — traveled route edges
 * crawl with a subtle dash motion (Maps' "you are moving" tell).
 * Phase is 0..1 of the dash cycle.
 */
export function routeDashPhase(atMs: number, cycleMs = 900): number {
  return (atMs % cycleMs) / cycleMs
}

/** The dash pattern (on/off px) for traveled route edges. */
export const ROUTE_DASH: readonly [number, number] = [3, 3]
