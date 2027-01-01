/**
 * SelfImpulse — Dynamic Island light system.
 *
 * Three light layers around the chrome, each with a different job:
 *
 * 1. `<IslandSiriGlow>`   — the Apple Intelligence edge light: the
 *    multicolor glow that circles the island while an assistant
 *    activity listens, rebuilt from the shipped effect's anatomy
 *    (angular gradient strata, each wider and softer than the one
 *    inside it, rotating slowly while it breathes).
 * 2. `<IslandAmbientGlow>` — the light the island casts *onto* the
 *    wallpaper beneath it, tinted by the current activity's accent
 *    (the "light under the door" that grounds the black pill in a
 *    colored world).
 * 3. `<IslandEdgeLight>`  — the specular rim: the 1px inner hairline
 *    that makes the chrome read as polished glass instead of paint.
 *
 * All three are pure-motion components: identical props produce
 * identical markup, animation lives in framer-motion transitions,
 * and reduced-motion collapses everything to static (glows freeze,
 * rims stay).
 */

import { forwardRef, useMemo } from 'react'
import { motion, useReducedMotion } from 'framer-motion'
import { ISLAND_COLORS } from './morph'
import {
  SIRI_GLOW_STRATA,
  SIRI_GLOW_REVOLUTION_MS,
  siriGlowConic,
  siriGlowBreath,
  edgeLightHairline
} from './visuals'

/* ------------------------------------------------------ siri glow ---- */

export interface IslandSiriGlowProps {
  /** Glow on/off — render null when false (cheap unmount). */
  active: boolean
  /** The px size of the chrome this halo wraps (its borderRadius too). */
  width: number
  height: number
  radius: number
  /** Left offset of the chrome within its root (px) — the halo is
   * positioned at the chrome's own rect, not the root's origin. */
  left?: number
  /** Static mode for tests/docs (no rotation, one frame of light). */
  still?: boolean
  'data-testid'?: string
}

/**
 * The Apple Intelligence edge glow.
 *
 * Four filled conic-gradient layers, each slightly larger than the
 * chrome and blurred, stacked BEHIND the pill (the opaque chrome
 * covers their centers). This construction — a blurred colored
 * duplicate behind the shape — is how the effect survives on the
 * web: light surrounds the pill on every edge symmetrically, the
 * conic hue varies around the perimeter, and each stratum is wider
 * and softer than the one inside it. The whole orbit rotates one
 * revolution per 3.2s while the outer stratum breathes on a 2.4s
 * sinus — the periods are coprime so the composite never visibly
 * repeats. On `still` (or reduced motion) the glow renders one
 * fixed frame at full presence.
 */
export const IslandSiriGlow = forwardRef<HTMLDivElement, IslandSiriGlowProps>(function IslandSiriGlow(
  { active, width, height, radius, left = 0, still = false, 'data-testid': testId = 'island-siri-glow' },
  ref
) {
  const reduced = useReducedMotion() ?? false
  if (!active) return null
  return (
    <div
      ref={ref}
      data-testid={testId}
      data-island-siri-glow=""
      aria-hidden="true"
      style={{
        position: 'absolute',
        left,
        top: 0,
        width,
        height,
        borderRadius: radius,
        pointerEvents: 'none',
        overflow: 'visible'
      }}
    >
      {SIRI_GLOW_STRATA.map((s, i): React.ReactElement => (
        <SiriGlowStratum
          key={i}
          stratum={s}
          radius={radius}
          index={i}
          still={still || reduced}
        />
      ))}
    </div>
  )
})

/** One filled, blurred conic layer of the glow. */
const SiriGlowStratum = forwardRef<
  HTMLDivElement,
  { stratum: (typeof SIRI_GLOW_STRATA)[number]; radius: number; index: number; still: boolean }
>(function SiriGlowStratum({ stratum, radius, index, still }, ref) {
  const gradient = useMemo((): string => siriGlowConic(index * 0.13), [index])
  const animate = still
    ? { rotate: 0, opacity: stratum.alpha }
    : {
        rotate: 360,
        opacity: [stratum.alpha * 0.85, stratum.alpha, stratum.alpha * 0.85]
      }
  return (
    <motion.div
      ref={ref}
      data-island-glow-stratum=""
      data-index={index}
      animate={animate}
      transition={{
        rotate: {
          duration: (SIRI_GLOW_REVOLUTION_MS / 1000) * (1 + index * 0.22),
          repeat: Infinity,
          ease: 'linear'
        },
        opacity: {
          duration: 2.4 + index * 0.35,
          repeat: Infinity,
          ease: 'easeInOut'
        }
      }}
      style={{
        position: 'absolute',
        inset: stratum.inset,
        borderRadius: Math.max(0, radius - stratum.inset),
        background: gradient,
        filter: `blur(${stratum.blur * 0.45}px)`,
        opacity: stratum.alpha,
        willChange: 'transform, opacity'
      }}
    />
  )
})

/* --------------------------------------------------- ambient glow ---- */

export interface IslandAmbientGlowProps {
  /** Accent color (from glowForKind). */
  color: string
  /** Chrome rect this glow hugs beneath (px). */
  width: number
  height: number
  radius?: number
  /** Strength multiplier (ambient dim scales this). */
  strength?: number
  'data-testid'?: string
}

/**
 * The ambient cast — the island's light on the wallpaper. A soft
 * elliptical bloom under the chrome, breathing on a slow 5s cycle so
 * the still island still feels alive. Cheap: one blurred div.
 */
export const IslandAmbientGlow = forwardRef<HTMLDivElement, IslandAmbientGlowProps>(function IslandAmbientGlow(
  { color, width, height, radius = 28, strength = 1, 'data-testid': testId = 'island-ambient-glow' },
  ref
) {
  const reduced = useReducedMotion() ?? false
  return (
    <motion.div
      ref={ref}
      data-testid={testId}
      data-island-ambient-glow=""
      aria-hidden="true"
      initial={false}
      animate={
        reduced
          ? { opacity: strength }
          : { opacity: [strength * 0.72, strength, strength * 0.72] }
      }
      transition={{ duration: 5, repeat: Infinity, ease: 'easeInOut' }}
      style={{
        position: 'absolute',
        left: -width * 0.15,
        top: height * 0.55,
        width: width * 1.3,
        height: height * 2.2,
        borderRadius: '50%',
        background: `radial-gradient(50% 50% at 50% 50%, ${color} 0%, transparent 70%)`,
        filter: 'blur(14px)',
        pointerEvents: 'none'
      }}
      data-radius={radius}
    />
  )
})

/* ----------------------------------------------------- edge light ---- */

export interface IslandEdgeLightProps {
  /** Strength 0..1 (wallpaper-luminance-driven — see edgeLightStrength). */
  strength?: number
  'data-testid'?: string
}

/**
 * The specular rim — the polished-glass hairline. An inset shadow
 * stack lit from 12 o'clock; `strength` scales every layer together
 * so bright wallpapers get a confident rim and dark ones a whisper.
 */
export const IslandEdgeLight = forwardRef<HTMLDivElement, IslandEdgeLightProps>(function IslandEdgeLight(
  { strength = 1, 'data-testid': testId = 'island-edge-light' },
  ref
) {
  const s = strength < 0 ? 0 : strength > 1 ? 1 : strength
  const base = useMemo((): string => edgeLightHairline(), [])
  return (
    <div
      ref={ref}
      data-testid={testId}
      data-island-edge-light=""
      aria-hidden="true"
      style={{
        position: 'absolute',
        inset: 0,
        borderRadius: 'inherit',
        boxShadow: base,
        opacity: s,
        pointerEvents: 'none'
      }}
    />
  )
})

/* ------------------------------------------------- intelligence ring - */

export interface IslandIntelligenceRingProps {
  /** The assistant's "listening" frame — drives dot orbit position. */
  frame?: number
  size?: number
  color?: string
}

/**
 * The listening ring — a minimal single-color cousin of the Siri
 * glow used *inside* the chrome (the compact assistant state): a
 * 1.5px arc sweeping a 240° orbit with a comet head. `frame`
 * advances the comet deterministically.
 */
export const IslandIntelligenceRing = forwardRef<SVGSVGElement, IslandIntelligenceRingProps>(
  function IslandIntelligenceRing({ frame = 0, size = 18, color = ISLAND_COLORS.teal }, ref) {
    const reduced = useReducedMotion() ?? false
    const r = size / 2 - 1
    const c = 2 * Math.PI * r
    const sweep = 0.66
    const head = reduced ? 0 : ((frame * 0.06) % 1) * (1 - sweep)
    return (
      <svg
        ref={ref}
        width={size}
        height={size}
        viewBox={`0 0 ${size} ${size}`}
        aria-hidden="true"
        data-island-intelligence-ring=""
        style={{ display: 'block', flex: '0 0 auto' }}
      >
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={ISLAND_COLORS.track} strokeWidth={1.5} />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke={color}
          strokeWidth={1.5}
          strokeLinecap="round"
          strokeDasharray={`${c * sweep} ${c}`}
          strokeDashoffset={-c * head}
          transform={`rotate(-90 ${size / 2} ${size / 2})`}
        />
      </svg>
    )
  }
)

/* ---------------------------------------------------- breath helper -- */

/** Exported for tests: the composite breath factor at a timestamp. */
export { siriGlowBreath }
