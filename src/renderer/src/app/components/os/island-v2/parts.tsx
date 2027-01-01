/**
 * SelfImpulse — Dynamic Island shared parts.
 *
 * The vocabulary every activity renderer draws with. Nothing here
 * knows about a specific activity: these are the chrome primitives —
 * icon glyphs at the three island scales, labels in the three text
 * tiers, progress rings, bars, waveform strips, control pills, the
 * leading/trailing content slots of a compact pill, and the
 * row/column scaffolds of an expanded card.
 *
 * Everything is `currentColor`-clean: parts inherit white from the
 * chrome and only the renderer chooses an accent from ISLAND_COLORS.
 * All sizing is in island points (the shell scales the whole layer).
 */

import { forwardRef, useMemo } from 'react'
import { motion, useReducedMotion } from 'framer-motion'
import type { Transition } from 'framer-motion'
import { ISLAND_COLORS, ISLAND_FONT_STACK, ISLAND_SPRINGS, islandSpring } from './morph'
import { trackFill } from './morph'
import type { IslandHaptic } from './types'

/* ---------------------------------------------------------- helpers -- */

/** Island-local style helper: the font stack on one class object. */
export function islandStyle(): React.CSSProperties {
  return {
    fontFamily: ISLAND_FONT_STACK,
    WebkitFontSmoothing: 'antialiased',
    fontVariantNumeric: 'tabular-nums'
  }
}

/** Clamp helper re-used by every bar/ring part. */
function clamp01(n: number): number {
  return n < 0 ? 0 : n > 1 ? 1 : n
}

/** Format seconds as m:ss / mm:ss — the island's only clock format. */
export function formatIslandClock(totalSeconds: number): string {
  const s = Math.max(0, Math.round(totalSeconds))
  const m = Math.floor(s / 60)
  const sec = s % 60
  return `${m}:${String(sec).padStart(2, '0')}`
}

/** Format seconds as h:mm:ss when ≥ 1h else m:ss. */
export function formatIslandDuration(totalSeconds: number): string {
  const s = Math.max(0, Math.round(totalSeconds))
  if (s < 3600) return formatIslandClock(s)
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const sec = s % 60
  return `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`
}

/* ------------------------------------------------------------- icon --- */

export interface IslandIconProps {
  /** Glyph node — callers pass an `IconComponent` from `../icons`. */
  children: React.ReactNode
  /** Which tier of island icon scale. */
  size?: 'minimal' | 'compact' | 'expanded'
  /** Optional accent; defaults to inherited white. */
  color?: string
  /** Accessibility label — parts are presentation-only by default. */
  'aria-label'?: string
}

const ICON_SIZES = { minimal: 13, compact: 15, expanded: 20 } as const

/**
 * A glyph inside the chrome. Sizes are the three island tiers:
 * minimal bubbles 13, compact pills 15, expanded cards 20.
 */
export const IslandIcon = forwardRef<HTMLSpanElement, IslandIconProps>(function IslandIcon(
  { children, size = 'compact', color, 'aria-label': ariaLabel },
  ref
) {
  const px = ICON_SIZES[size]
  return (
    <span
      ref={ref}
      aria-label={ariaLabel}
      role={ariaLabel !== undefined ? 'img' : undefined}
      style={{ color: color ?? ISLAND_COLORS.ink, width: px, height: px, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flex: '0 0 auto' }}
    >
      {children}
    </span>
  )
})

/* ------------------------------------------------------------ label --- */

export interface IslandLabelProps {
  children: React.ReactNode
  /** Text tier. */
  tier?: 'compact' | 'minimal' | 'expanded-title' | 'expanded-sub' | 'numeric' | 'micro'
  color?: string
  /** Clip long text with an ellipsis (default on). */
  truncate?: boolean
  as?: 'span' | 'div' | 'p'
  style?: React.CSSProperties
}

const TIER_STYLE: Record<NonNullable<IslandLabelProps['tier']>, React.CSSProperties> = {
  compact: { fontSize: 13, fontWeight: 600, letterSpacing: '0.01em', lineHeight: 1 },
  minimal: { fontSize: 11, fontWeight: 600, lineHeight: 1 },
  'expanded-title': { fontSize: 15, fontWeight: 600, lineHeight: 1.15 },
  'expanded-sub': { fontSize: 13, fontWeight: 400, lineHeight: 1.2, color: ISLAND_COLORS.inkSecondary },
  numeric: { fontSize: 22, fontWeight: 700, letterSpacing: '-0.01em', lineHeight: 1 },
  micro: { fontSize: 9.5, fontWeight: 600, letterSpacing: '0.08em', color: ISLAND_COLORS.inkTertiary, textTransform: 'uppercase' }
}

/**
 * A text run inside the chrome. Every tier maps to an Apple text
 * style; colors default to the chrome's white scale.
 */
export const IslandLabel = forwardRef<HTMLSpanElement, IslandLabelProps>(function IslandLabel(
  { children, tier = 'compact', color, truncate = true, style },
  ref
) {
  return (
    <span
      ref={ref}
      style={{
        ...islandStyle(),
        ...TIER_STYLE[tier],
        ...(color !== undefined ? { color } : undefined),
        ...(truncate ? { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } : {}),
        ...style
      }}
    >
      {children}
    </span>
  )
})

/* ------------------------------------------------------------- ring --- */

export interface IslandRingProps {
  /** Fraction 0..1. */
  progress: number
  /** Ring size in points (defaults to expanded-tier 34). */
  size?: number
  /** Stroke width. */
  thickness?: number
  color?: string
  trackColor?: string
  /** Render the fraction as digits inside the ring. */
  children?: React.ReactNode
  'aria-label'?: string
}

/**
 * A circular progress ring — the timer / Face ID / Find My shape.
 * The track is dim white; the arc is the accent.
 */
export const IslandRing = forwardRef<HTMLDivElement, IslandRingProps>(function IslandRing(
  { progress, size = 34, thickness = 3, color = ISLAND_COLORS.ink, trackColor = ISLAND_COLORS.track, children, 'aria-label': ariaLabel },
  ref
) {
  const p = clamp01(progress)
  const r = (size - thickness) / 2
  const c = 2 * Math.PI * r
  return (
    <div
      ref={ref}
      role={ariaLabel !== undefined ? 'img' : undefined}
      aria-label={ariaLabel}
      style={{ width: size, height: size, position: 'relative', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flex: '0 0 auto' }}
    >
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} style={{ position: 'absolute', inset: 0, transform: 'rotate(-90deg)' }} aria-hidden="true">
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={trackColor} strokeWidth={thickness} />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke={color}
          strokeWidth={thickness}
          strokeLinecap="round"
          strokeDasharray={c}
          strokeDashoffset={c * (1 - p)}
        />
      </svg>
      {children !== undefined ? <span style={{ ...islandStyle(), fontSize: 11, fontWeight: 600 }}>{children}</span> : null}
    </div>
  )
})

/* ------------------------------------------------------------- bar ---- */

export interface IslandBarProps {
  /** Fraction 0..1. */
  progress: number
  height?: number
  color?: string
  trackColor?: string
  /** Rounded ends (default true). */
  rounded?: boolean
  'aria-label'?: string
}

/**
 * A linear progress bar — delivery stages, sync jobs, route progress.
 */
export const IslandBar = forwardRef<HTMLDivElement, IslandBarProps>(function IslandBar(
  { progress, height = 3, color = ISLAND_COLORS.ink, trackColor = ISLAND_COLORS.track, rounded = true, 'aria-label': ariaLabel },
  ref
) {
  const p = trackFill(progress)
  return (
    <div
      ref={ref}
      role="progressbar"
      aria-label={ariaLabel}
      aria-valuenow={Math.round(p * 100)}
      aria-valuemin={0}
      aria-valuemax={100}
      style={{ width: '100%', height, background: trackColor, borderRadius: rounded ? height / 2 : 0, overflow: 'hidden', flex: '1 1 auto' }}
    >
      <div style={{ width: `${p * 100}%`, height: '100%', background: color, borderRadius: rounded ? height / 2 : 0 }} />
    </div>
  )
})

/* -------------------------------------------------------- waveform ---- */

export interface IslandWaveformProps {
  /** 0..1 bar heights; renders up to 30. */
  levels: readonly number[]
  /** Render width in points. */
  width?: number
  /** Bar thickness. */
  barThickness?: number
  /** Gap between bars. */
  gap?: number
  color?: string
  playing?: boolean
  'aria-label'?: string
}

/**
 * An audio waveform strip — the audio activity's signature element.
 * Static in DOM, animated by re-rendering levels; deterministic
 * input produces deterministic markup (tests rely on this).
 */
export const IslandWaveform = forwardRef<HTMLDivElement, IslandWaveformProps>(function IslandWaveform(
  { levels, width = 64, barThickness = 2, gap = 2, color = ISLAND_COLORS.ink, playing = false, 'aria-label': ariaLabel },
  ref
) {
  const shown = useMemo((): readonly number[] => levels.slice(-30), [levels])
  const unit = barThickness + gap
  const maxBars = Math.max(1, Math.floor(width / unit))
  const bars = shown.slice(-maxBars)
  return (
    <div
      ref={ref}
      role={ariaLabel !== undefined ? 'img' : undefined}
      aria-label={ariaLabel}
      style={{ display: 'inline-flex', alignItems: 'center', gap, height: '100%', flex: '0 0 auto' }}
      data-playing={playing || undefined}
    >
      {bars.map((level, i): React.ReactElement => {
        const h = Math.max(2, clamp01(level) * 16)
        return (
          <span
            key={i}
            style={{
              width: barThickness,
              height: h,
              background: color,
              borderRadius: barThickness / 2,
              opacity: playing ? 1 : 0.45
            }}
          />
        )
      })}
    </div>
  )
})

/* ----------------------------------------------------- separators ---- */

/** The vertical hairline between compact pill halves. */
export const IslandSeparator = forwardRef<HTMLSpanElement, { height?: number }>(function IslandSeparator(
  { height = 14 },
  ref
) {
  return (
    <span
      ref={ref}
      aria-hidden="true"
      style={{ width: 1, height, background: ISLAND_COLORS.hairline, flex: '0 0 auto' }}
    />
  )
})

/* ---------------------------------------------------- control pill --- */

export interface IslandControlProps {
  /** SF Symbol node. */
  children: React.ReactNode
  /** Accessible name — controls are buttons. */
  'aria-label': string
  onPress: () => void
  variant?: 'plain' | 'green' | 'red'
  size?: 'compact' | 'expanded'
  disabled?: boolean
}

const CONTROL_SIZES = {
  compact: { box: 26, glyph: 13 },
  expanded: { box: 34, glyph: 16 }
} as const

/**
 * An interactive control inside the expanded card — pause, mute,
 * +1 min, end call. Round buttons with hairline chrome on `plain`,
 * filled on `green` / `red`.
 */
export const IslandControl = forwardRef<HTMLButtonElement, IslandControlProps>(function IslandControl(
  { children, 'aria-label': ariaLabel, onPress, variant = 'plain', size = 'expanded', disabled = false },
  ref
) {
  const s = CONTROL_SIZES[size]
  const background =
    variant === 'green' ? ISLAND_COLORS.green : variant === 'red' ? ISLAND_COLORS.red : ISLAND_COLORS.hairline
  const color = variant === 'plain' ? ISLAND_COLORS.ink : '#FFFFFF'
  return (
    <button
      ref={ref}
      type="button"
      aria-label={ariaLabel}
      disabled={disabled}
      data-island-control=""
      data-variant={variant}
      onClick={onPress}
      style={{
        width: s.box,
        height: s.box,
        borderRadius: s.box / 2,
        background,
        color,
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        flex: '0 0 auto',
        cursor: disabled ? 'default' : 'pointer',
        opacity: disabled ? 0.4 : 1,
        transition: 'opacity 150ms ease, transform 150ms ease',
        transform: 'scale(1)',
        border: 'none',
        padding: 0,
        outline: 'none'
      }}
    >
      <span style={{ width: s.glyph, height: s.glyph, display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}>{children}</span>
    </button>
  )
})

/* ------------------------------------------------------ scaffolds ---- */

export interface IslandCompactRowProps {
  /** Leading half — the icon pair. */
  leading: React.ReactNode
  /** Trailing half — the label pair. */
  trailing: React.ReactNode
}

/**
 * The compact pill's two-cell row: leading icon pair | hairline |
 * trailing label pair. Apple renders media exactly this way.
 */
export const IslandCompactRow = forwardRef<HTMLDivElement, IslandCompactRowProps>(function IslandCompactRow(
  { leading, trailing },
  ref
) {
  return (
    <div
      ref={ref}
      style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%', height: '100%', padding: '0 12px', gap: 10 }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, flex: '0 1 auto' }}>{leading}</div>
      <IslandSeparator />
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, flex: '1 1 auto', justifyContent: 'flex-start' }}>{trailing}</div>
    </div>
  )
})

export interface IslandExpandedCardProps {
  /** Top row: usually glyph + title + trailing value. */
  header?: React.ReactNode
  /** Body: progress, route, scoreboard. */
  children?: React.ReactNode
  /** Bottom row: interactive controls. */
  controls?: React.ReactNode
}

/**
 * The expanded card scaffold: header / body / controls with Apple's
 * paddings. Renderers compose; the scaffold guarantees spacing.
 */
export const IslandExpandedCard = forwardRef<HTMLDivElement, IslandExpandedCardProps>(function IslandExpandedCard(
  { header, children, controls },
  ref
) {
  return (
    <div
      ref={ref}
      data-island-expanded=""
      style={{ display: 'flex', flexDirection: 'column', width: '100%', height: '100%', padding: '14px 18px 12px', gap: 10, ...islandStyle() }}
    >
      {header !== undefined ? <div style={{ display: 'flex', alignItems: 'center', gap: 10, minHeight: 20 }}>{header}</div> : null}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8, flex: '1 1 auto', justifyContent: 'center', minWidth: 0 }}>{children}</div>
      {controls !== undefined ? <div style={{ display: 'flex', alignItems: 'center', gap: 12, justifyContent: 'center' }}>{controls}</div> : null}
    </div>
  )
})

/* ---------------------------------------------------------- avatar --- */

export interface IslandAvatarProps {
  initials: string
  /** Diameter in points. */
  size?: number
  color?: string
}

/** A monogram avatar — the call activity and SharePlay use it. */
export const IslandAvatar = forwardRef<HTMLDivElement, IslandAvatarProps>(function IslandAvatar(
  { initials, size = 24, color = ISLAND_COLORS.green },
  ref
) {
  return (
    <div
      ref={ref}
      aria-hidden="true"
      style={{
        width: size,
        height: size,
        borderRadius: size / 2,
        background: color,
        color: '#fff',
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        fontSize: size * 0.42,
        fontWeight: 600,
        flex: '0 0 auto',
        ...islandStyle()
      }}
    >
      {initials.slice(0, 2).toUpperCase()}
    </div>
  )
})

/* ---------------------------------------------------- status dot ----- */

export interface IslandDotProps {
  color?: string
  /** Pulse the dot (recording red, privacy). */
  pulse?: boolean
  size?: number
}

/** A status dot — recording, privacy, live indicators. */
export const IslandDot = forwardRef<HTMLSpanElement, IslandDotProps>(function IslandDot(
  { color = ISLAND_COLORS.red, pulse = false, size = 5 },
  ref
) {
  return (
    <span
      ref={ref}
      data-island-dot=""
      data-pulse={pulse || undefined}
      style={{ width: size, height: size, borderRadius: size / 2, background: color, flex: '0 0 auto', boxShadow: pulse ? `0 0 0 ${size * 0.7}px rgba(255,69,58,0.18)` : undefined }}
    />
  )
})

/* ---------------------------------------------------- pulse ring ---- */

export interface IslandPulseProps {
  /** Monotonic sequence — re-fires the pulse on change. */
  sequence: number
  /** Strength of the visual haptic. */
  kind?: IslandHaptic
  /** Center origin of the ripple. */
  children?: React.ReactNode
}

const HAPTIC_SCALE: Record<IslandHaptic, number> = {
  light: 0.9,
  medium: 1.0,
  heavy: 1.15,
  rigid: 0.85,
  soft: 0.95,
  success: 1.0,
  warning: 1.0,
  failure: 1.1
}

/**
 * The visual haptic: a ripple ring emanating from the island on each
 * pulse. Scales with the haptic kind (heavy reads larger than light).
 */
export function IslandPulse({ sequence, kind = 'medium' }: IslandPulseProps): React.ReactElement | null {
  const reduced = useReducedMotion() ?? false
  const scale = HAPTIC_SCALE[kind]
  if (sequence <= 0) return null
  return (
    <motion.span
      key={sequence}
      aria-hidden="true"
      data-island-pulse=""
      initial={reduced ? { opacity: 0 } : { opacity: 0.55, scale: 1 }}
      animate={reduced ? { opacity: 0 } : { opacity: 0, scale }}
      transition={reduced ? { duration: 0 } : { duration: 0.7, ease: 'easeOut' }}
      style={{ position: 'absolute', inset: 0, borderRadius: 'inherit', border: `1px solid ${ISLAND_COLORS.bubbleRing}`, pointerEvents: 'none' }}
    />
  )
}

/* ----------------------------------------------------- key-value ---- */

export interface IslandKeyValueProps {
  label: string
  value: React.ReactNode
  /** Horizontal inline form (default) or stacked. */
  stacked?: boolean
  /** Right-align the value when inline. */
  end?: boolean
}

/** A micro-caps label above a value — the expanded card data grain. */
export const IslandKeyValue = forwardRef<HTMLDivElement, IslandKeyValueProps>(function IslandKeyValue(
  { label, value, stacked = true, end = false },
  ref
) {
  return (
    <div
      ref={ref}
      style={{
        display: 'flex',
        flexDirection: stacked ? 'column' : 'row',
        alignItems: stacked ? (end ? 'flex-end' : 'flex-start') : 'baseline',
        gap: stacked ? 2 : 6,
        minWidth: 0,
        textAlign: end ? 'right' : 'left',
        flex: '0 1 auto'
      }}
    >
      <IslandLabel tier="micro">{label}</IslandLabel>
      <IslandLabel tier="expanded-sub" color={ISLAND_COLORS.ink}>{value}</IslandLabel>
    </div>
  )
})

/* -------------------------------------------------- route progress -- */

export interface IslandRouteProps {
  /** 0..1 progress along the route. */
  progress: number
  /** Route total length label. */
  totalLabel?: string
  /** Remaining label. */
  remainingLabel?: string
  color?: string
}

/**
 * A route line with a traveled portion, origin + destination dots.
 * Flight and delivery expanded cards render it.
 */
export const IslandRoute = forwardRef<HTMLDivElement, IslandRouteProps>(function IslandRoute(
  { progress, totalLabel, remainingLabel, color = ISLAND_COLORS.teal },
  ref
) {
  const p = clamp01(progress)
  return (
    <div ref={ref} style={{ display: 'flex', alignItems: 'center', gap: 8, width: '100%' }}>
      <span aria-hidden="true" style={{ width: 5, height: 5, borderRadius: 2.5, background: ISLAND_COLORS.inkTertiary, flex: '0 0 auto' }} />
      <div style={{ position: 'relative', flex: '1 1 auto', height: 2, background: ISLAND_COLORS.track, borderRadius: 1 }}>
        <div style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: `${p * 100}%`, background: color, borderRadius: 1 }} />
        <span
          aria-hidden="true"
          style={{ position: 'absolute', left: `calc(${p * 100}% - 4px)`, top: -3, width: 8, height: 8, borderRadius: 4, background: color }}
        />
      </div>
      <span aria-hidden="true" style={{ width: 5, height: 5, borderRadius: 1, background: ISLAND_COLORS.inkTertiary, flex: '0 0 auto' }} />
      {remainingLabel !== undefined ? <IslandLabel tier="micro">{totalLabel !== undefined ? `${totalLabel} · ` : ''}{remainingLabel}</IslandLabel> : null}
    </div>
  )
})

/* ---------------------------------------------------- stage steps ---- */

export interface IslandStagesProps {
  stages: readonly string[]
  current: number
  color?: string
}

/**
 * A discrete stage tracker — delivery pipeline, order fulfillment.
 * Filled up to and including `current`.
 */
export const IslandStages = forwardRef<HTMLDivElement, IslandStagesProps>(function IslandStages(
  { stages, current, color = ISLAND_COLORS.green },
  ref
) {
  return (
    <div ref={ref} role="list" style={{ display: 'flex', alignItems: 'center', gap: 4, width: '100%' }}>
      {stages.map((stage, i): React.ReactElement => {
        const done = i <= current
        return (
          <div
            key={stage}
            role="listitem"
            aria-current={i === current ? 'step' : undefined}
            title={stage}
            style={{
              flex: '1 1 auto',
              height: 3,
              borderRadius: 1.5,
              background: done ? color : ISLAND_COLORS.track,
              display: 'flex',
              alignItems: 'center',
              gap: 4
            }}
          />
        )
      })}
    </div>
  )
})

/* ---------------------------------------------------------- sheets --- */

/** A reusable spring for sheet-like reveals (bubble detach). */
export function bubbleSpring(): Transition {
  return islandSpring('bubble')
}

/** Export the full spring table for consumers (playground inspector). */
export { ISLAND_SPRINGS }
