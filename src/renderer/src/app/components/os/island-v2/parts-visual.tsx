/**
 * SelfImpulse — Dynamic Island visual parts.
 *
 * The second-generation chrome vocabulary: the pieces the matured
 * activities draw with that the original nine parts didn't cover —
 * sparklines with live cursors, badges and chips, the LIVE tag, arc
 * gauges, animated equalizers, shimmer sweeps, odometer digits,
 * meter rows, indeterminate bars, status capsules, Liquid Glass
 * panels, the iOS 18.4 privacy dot and code-drawn focus glyphs.
 *
 * Same laws as `parts.tsx`: everything inherits white from the
 * chrome, accents come only from ISLAND_COLORS / per-kind glows, all
 * sizing is island points, and every part is deterministic —
 * animation state arrives through props (`frame`, `phase`), never
 * from wall-clock reads inside the render, so tests stay stable.
 */

import { forwardRef, useMemo } from 'react'
import { motion, useReducedMotion } from 'framer-motion'
import type { Transition } from 'framer-motion'
import { ISLAND_COLORS, islandSpring } from './morph'
import {
  PRIVACY_DOT_COLORS,
  ISLAND_GLASS,
  smoothPath,
  smoothAreaPath,
  sparklinePointAt,
  type PrivacySensor
} from './visuals'
import { islandStyle } from './parts'

/* --------------------------------------------------------- sparkline -- */

export interface IslandSparklineProps {
  /** The series — y values; normalized internally. */
  points: readonly number[]
  /** Draw size in points. */
  width?: number
  height?: number
  /** Stroke color. */
  color?: string
  /** Fill the area under the line (default true). */
  area?: boolean
  /** Area fill opacity. */
  areaOpacity?: number
  /** Live cursor: fraction 0..1 where the "now" dot rides. */
  cursor?: number
  /** Draw a terminal dot at the last point instead of a cursor. */
  terminalDot?: boolean
  /** Accessible description. */
  'aria-label'?: string
  /** Render an inverted trend (down = good, green). */
  invert?: boolean
}

/**
 * A live sparkline — stock ticks, sports momentum, sensor history.
 * Smoothed through the Catmull-Rom spine so 40pt charts read as
 * trend lines, with an area fill at 18% and the live cursor riding
 * the curve.
 */
export const IslandSparkline = forwardRef<SVGSVGElement, IslandSparklineProps>(function IslandSparkline(
  {
    points,
    width = 64,
    height = 18,
    color = ISLAND_COLORS.teal,
    area = true,
    areaOpacity = 0.18,
    cursor,
    terminalDot = true,
    'aria-label': ariaLabel
  },
  ref
) {
  const d = useMemo((): string => smoothPath(points, width, height), [points, width, height])
  const fill = useMemo((): string => smoothAreaPath(points, width, height), [points, width, height])
  const at = useMemo(
    (): { x: number; y: number } =>
      sparklinePointAt(points, cursor ?? 1, width, height),
    [points, cursor, width, height]
  )
  return (
    <svg
      ref={ref}
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      role={ariaLabel !== undefined ? 'img' : undefined}
      aria-label={ariaLabel}
      data-island-sparkline=""
      style={{ display: 'block', flex: '0 0 auto', overflow: 'visible' }}
    >
      {area && fill !== '' ? <path d={fill} fill={color} opacity={areaOpacity} /> : null}
      {d !== '' ? (
        <path
          d={d}
          fill="none"
          stroke={color}
          strokeWidth={1.25}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      ) : null}
      {terminalDot || cursor !== undefined ? (
        <circle cx={at.x} cy={at.y} r={1.75} fill={color} stroke="#000" strokeWidth={0.5} />
      ) : null}
    </svg>
  )
})

/* ------------------------------------------------------------ badge --- */

export interface IslandBadgeProps {
  /** The count / short text. */
  children: React.ReactNode
  /** Solid accent (system color) or ghost (hairline outline). */
  variant?: 'solid' | 'ghost'
  color?: string
  'aria-label'?: string
}

/**
 * A count badge — "+2" on stacked bubbles, unread chips. Solid
 * variants invert to black text; ghost stays chrome-toned.
 */
export const IslandBadge = forwardRef<HTMLSpanElement, IslandBadgeProps>(function IslandBadge(
  { children, variant = 'solid', color = ISLAND_COLORS.blue },
  ref
) {
  const solid = variant === 'solid'
  return (
    <span
      ref={ref}
      data-island-badge=""
      data-variant={variant}
      aria-label={undefined}
      style={{
        ...islandStyle(),
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        minWidth: 16,
        height: 16,
        padding: '0 4.5px',
        borderRadius: 8,
        background: solid ? color : 'transparent',
        color: solid ? '#000' : ISLAND_COLORS.inkSecondary,
        border: solid ? 'none' : `0.5px solid ${ISLAND_COLORS.hairline}`,
        fontSize: 10,
        fontWeight: 700,
        letterSpacing: '0.01em',
        lineHeight: 1,
        flex: '0 0 auto'
      }}
    >
      {children}
    </span>
  )
})

/* ------------------------------------------------------------- chip --- */

export interface IslandChipProps {
  /** Leading glyph node. */
  icon?: React.ReactNode
  children: React.ReactNode
  /** Chip tone — hairline default, green/red/orange/blue solid. */
  tone?: 'plain' | 'green' | 'red' | 'orange' | 'blue'
}

const CHIP_TONES: Record<NonNullable<IslandChipProps['tone']>, { bg: string; fg: string }> = {
  plain: { bg: 'rgba(255,255,255,0.10)', fg: ISLAND_COLORS.ink },
  green: { bg: 'rgba(48,209,88,0.18)', fg: ISLAND_COLORS.green },
  red: { bg: 'rgba(255,69,58,0.18)', fg: ISLAND_COLORS.red },
  orange: { bg: 'rgba(255,159,10,0.18)', fg: ISLAND_COLORS.orange },
  blue: { bg: 'rgba(10,132,255,0.2)', fg: '#7cc0ff' }
}

/**
 * A pill-shaped tag — order stages, focus modes, airline names.
 * Tinted at 18% of the accent with the full-accent text: the Apple
 * way to colorize on black without halos.
 */
export const IslandChip = forwardRef<HTMLSpanElement, IslandChipProps>(function IslandChip(
  { icon, children, tone = 'plain' },
  ref
) {
  const t = CHIP_TONES[tone]
  return (
    <span
      ref={ref}
      data-island-chip=""
      data-tone={tone}
      style={{
        ...islandStyle(),
        display: 'inline-flex',
        alignItems: 'center',
        gap: 4,
        height: 18,
        padding: '0 7px',
        borderRadius: 9,
        background: t.bg,
        color: t.fg,
        fontSize: 10.5,
        fontWeight: 600,
        lineHeight: 1,
        flex: '0 0 auto',
        whiteSpace: 'nowrap'
      }}
    >
      {icon !== undefined ? (
        <span style={{ display: 'inline-flex', width: 11, height: 11, alignItems: 'center', justifyContent: 'center' }}>
          {icon}
        </span>
      ) : null}
      {children}
    </span>
  )
})

/* ---------------------------------------------------------- live tag -- */

export interface IslandLiveTagProps {
  /** Custom label (default "LIVE"). */
  label?: string
  color?: string
}

/**
 * The LIVE tag — sports, news, agent streams. The dot breathes on a
 * 1.6s cycle; deterministic markup, the breathing is pure motion.
 */
export const IslandLiveTag = forwardRef<HTMLSpanElement, IslandLiveTagProps>(function IslandLiveTag(
  { label = 'LIVE', color = ISLAND_COLORS.red },
  ref
) {
  return (
    <span
      ref={ref}
      data-island-live-tag=""
      style={{
        ...islandStyle(),
        display: 'inline-flex',
        alignItems: 'center',
        gap: 4,
        height: 16,
        padding: '0 6px',
        borderRadius: 8,
        background: 'rgba(255,69,58,0.16)',
        color,
        fontSize: 9.5,
        fontWeight: 700,
        letterSpacing: '0.08em',
        lineHeight: 1,
        flex: '0 0 auto'
      }}
    >
      <motion.span
        aria-hidden="true"
        data-island-live-dot=""
        animate={{ opacity: [1, 0.35, 1], scale: [1, 0.82, 1] }}
        transition={{ duration: 1.6, repeat: Infinity, ease: 'easeInOut' }}
        style={{ width: 4.5, height: 4.5, borderRadius: 2.25, background: color }}
      />
      {label}
    </span>
  )
})

/* --------------------------------------------------------- arc gauge -- */

export interface IslandArcGaugeProps {
  /** 0..1 around the arc. */
  value: number
  /** Center glyph (the speed unit, a bolt). */
  children?: React.ReactNode
  /** Gauge size. */
  size?: number
  color?: string
  trackColor?: string
  'aria-label'?: string
}

/**
 * A semicircular arc gauge — speed readouts, charge level, battery
 * health. The arc runs 180° with round caps; the value glyph parks
 * inside the arc's chord.
 */
export const IslandArcGauge = forwardRef<HTMLDivElement, IslandArcGaugeProps>(function IslandArcGauge(
  { value, children, size = 46, color = ISLAND_COLORS.teal, trackColor = ISLAND_COLORS.track, 'aria-label': ariaLabel },
  ref
) {
  const v = value < 0 ? 0 : value > 1 ? 1 : value
  const w = size
  const h = size / 2 + 6
  const r = size / 2 - 3
  const cx = w / 2
  const cy = h - 3
  const arc = Math.PI * r
  return (
    <div
      ref={ref}
      role={ariaLabel !== undefined ? 'img' : undefined}
      aria-label={ariaLabel}
      data-island-arc-gauge=""
      style={{ width: w, height: h, position: 'relative', display: 'inline-flex', justifyContent: 'center', alignItems: 'flex-end', flex: '0 0 auto' }}
    >
      <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} aria-hidden="true">
        <path
          d={`M ${cx - r} ${cy} A ${r} ${r} 0 0 1 ${cx + r} ${cy}`}
          fill="none"
          stroke={trackColor}
          strokeWidth={3}
          strokeLinecap="round"
        />
        <path
          d={`M ${cx - r} ${cy} A ${r} ${r} 0 0 1 ${cx + r} ${cy}`}
          fill="none"
          stroke={color}
          strokeWidth={3}
          strokeLinecap="round"
          strokeDasharray={arc}
          strokeDashoffset={arc * (1 - v)}
        />
      </svg>
      <span
        style={{
          ...islandStyle(),
          position: 'absolute',
          bottom: 0,
          left: 0,
          right: 0,
          display: 'inline-flex',
          justifyContent: 'center',
          color: ISLAND_COLORS.ink
        }}
      >
        {children}
      </span>
    </div>
  )
})

/* -------------------------------------------------------- equalizer --- */

export interface IslandEqualizerProps {
  /** Animation frame — increment to animate (one frame per tick). */
  frame?: number
  /** Number of bars. */
  bars?: number
  /** 0..1 overall energy. */
  energy?: number
  /** Bar width/gap in points. */
  barWidth?: number
  gap?: number
  color?: string
  /** Total render height. */
  height?: number
  playing?: boolean
  'aria-label'?: string
}

/**
 * The animated equalizer — calls, audio, translate listening. Pure
 * function of `frame`: bar heights come from the deterministic
 * `equalizerHeights` wave, so the animation is just re-rendering one
 * frame ahead — identical inputs, identical markup.
 */
export const IslandEqualizer = forwardRef<HTMLDivElement, IslandEqualizerProps>(function IslandEqualizer(
  {
    frame = 0,
    bars = 5,
    energy = 0.8,
    barWidth = 2,
    gap = 2,
    color = ISLAND_COLORS.ink,
    height = 16,
    playing = true,
    'aria-label': ariaLabel
  },
  ref
) {
  const reduced = useReducedMotion() ?? false
  // Lazy import avoided: visuals.equalizerHeights is pure and cheap.
  const heights = useMemo((): number[] => {
    const seed = reduced || !playing ? 0 : frame
    const out: number[] = []
    for (let i = 0; i < bars; i += 1) {
      const t = seed * 0.22 + i * 1.7
      const wave = 0.5 + 0.5 * Math.sin(t) * Math.cos(t * 0.61 + 0.35)
      out.push(Math.max(0.14, Math.min(1, wave * energy)))
    }
    return out
  }, [frame, bars, energy, playing, reduced])
  return (
    <div
      ref={ref}
      data-island-equalizer=""
      data-playing={playing || undefined}
      role={ariaLabel !== undefined ? 'img' : undefined}
      aria-label={ariaLabel}
      style={{ display: 'inline-flex', alignItems: 'center', gap, height, flex: '0 0 auto' }}
    >
      {heights.map((h, i): React.ReactElement => (
        <span
          key={i}
          style={{
            width: barWidth,
            height: Math.max(2, h * height),
            background: color,
            borderRadius: barWidth / 2,
            opacity: playing ? 1 : 0.4
          }}
        />
      ))}
    </div>
  )
})

/* ---------------------------------------------------------- shimmer --- */

export interface IslandShimmerProps {
  children: React.ReactNode
  /** 0..1 phase of the sweep head (drive from a clock). */
  phase?: number
  /** Sweep color. */
  color?: string
}

/**
 * A shimmer sweep across arbitrary content — the charging bolt, the
 * "working…" rows, live translations. Pure gradient math on `phase`
 * — no CSS keyframes, so the DOM is identical between renders.
 */
export const IslandShimmer = forwardRef<HTMLSpanElement, IslandShimmerProps>(function IslandShimmer(
  { children, phase = 0, color = 'rgba(255,255,255,0.65)' },
  ref
) {
  const p = phase < 0 ? 0 : phase > 1 ? 1 : phase
  const center = -30 + p * 160
  return (
    <span
      ref={ref}
      data-island-shimmer=""
      style={{
        position: 'relative',
        display: 'inline-flex',
        maxWidth: '100%'
      }}
    >
      {children}
      <span
        aria-hidden="true"
        style={{
          position: 'absolute',
          inset: 0,
          background: `linear-gradient(100deg, transparent ${center - 18}%, ${color} ${center}%, transparent ${center + 18}%)`,
          borderRadius: 'inherit',
          pointerEvents: 'none'
        }}
      />
    </span>
  )
})

/* ------------------------------------------------------ stat grid ----- */

export interface IslandStatGridProps {
  cells: readonly { label: string; value: React.ReactNode }[]
  /** Columns (default 2). */
  columns?: number
}

/**
 * The expanded card's data grain, gridded — flight terminals, stock
 * ranges, sports splits. Micro caps above, values below, hairline
 * rhythm between cells.
 */
export const IslandStatGrid = forwardRef<HTMLDivElement, IslandStatGridProps>(function IslandStatGrid(
  { cells, columns = 2 },
  ref
) {
  return (
    <div
      ref={ref}
      data-island-stat-grid=""
      style={{
        display: 'grid',
        gridTemplateColumns: `repeat(${Math.max(1, columns)}, minmax(0, 1fr))`,
        gap: '8px 12px',
        width: '100%'
      }}
    >
      {cells.map((cell): React.ReactElement => (
        <div
          key={cell.label}
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 2,
            minWidth: 0,
            ...islandStyle()
          }}
        >
          <span
            style={{
              fontSize: 9.5,
              fontWeight: 600,
              letterSpacing: '0.08em',
              textTransform: 'uppercase',
              color: ISLAND_COLORS.inkTertiary
            }}
          >
            {cell.label}
          </span>
          <span style={{ fontSize: 13, fontWeight: 600, color: ISLAND_COLORS.ink, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {cell.value}
          </span>
        </div>
      ))}
    </div>
  )
})

/* ---------------------------------------------------------- meters ---- */

export interface IslandMeterRowProps {
  label: string
  /** 0..1 fill. */
  value: number
  /** Right-aligned value node. */
  valueLabel?: React.ReactNode
  color?: string
  trackColor?: string
  height?: number
}

/**
 * A labeled meter row — storage, energy, humidity. The track runs
 * full width under a micro-caps label + trailing value.
 */
export const IslandMeterRow = forwardRef<HTMLDivElement, IslandMeterRowProps>(function IslandMeterRow(
  { label, value, valueLabel, color = ISLAND_COLORS.teal, trackColor = ISLAND_COLORS.track, height = 3 },
  ref
) {
  const v = value < 0 ? 0 : value > 1 ? 1 : value
  return (
    <div ref={ref} data-island-meter="" style={{ display: 'flex', flexDirection: 'column', gap: 4, width: '100%', ...islandStyle() }}>
      <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 8 }}>
        <span style={{ fontSize: 9.5, fontWeight: 600, letterSpacing: '0.08em', textTransform: 'uppercase', color: ISLAND_COLORS.inkTertiary }}>{label}</span>
        {valueLabel !== undefined ? <span style={{ fontSize: 12, fontWeight: 600, color: ISLAND_COLORS.ink }}>{valueLabel}</span> : null}
      </div>
      <div
        role="progressbar"
        aria-label={label}
        aria-valuenow={Math.round(v * 100)}
        aria-valuemin={0}
        aria-valuemax={100}
        style={{ width: '100%', height, background: trackColor, borderRadius: height / 2, overflow: 'hidden' }}
      >
        <div style={{ width: `${v * 100}%`, height: '100%', background: color, borderRadius: height / 2 }} />
      </div>
    </div>
  )
})

/* ------------------------------------------------- indeterminate bar -- */

/**
 * The indeterminate bar — syncing, searching, translating. A 30%
 * segment travels the track on a 1.4s loop with a soft breathing
 * opacity. Pure motion: no wall-clock reads.
 */
export const IslandIndeterminateBar = forwardRef<HTMLDivElement, { 'aria-label'?: string; color?: string; height?: number }>(
  function IslandIndeterminateBar({ 'aria-label': ariaLabel, color = ISLAND_COLORS.ink, height = 3 }, ref) {
    const reduced = useReducedMotion() ?? false
    return (
      <div
        ref={ref}
        data-island-indeterminate=""
        role="progressbar"
        aria-label={ariaLabel}
        style={{ width: '100%', height, background: ISLAND_COLORS.track, borderRadius: height / 2, overflow: 'hidden', position: 'relative' }}
      >
        <motion.div
          animate={
            reduced
              ? { left: '35%' }
              : { left: ['-35%', '105%'] }
          }
          transition={
            reduced
              ? { duration: 0 }
              : ({ duration: 1.4, repeat: Infinity, ease: 'easeInOut' } satisfies Transition)
          }
          style={{ position: 'absolute', top: 0, bottom: 0, width: '30%', background: color, borderRadius: height / 2 }}
        />
      </div>
    )
  }
)

/* --------------------------------------------------- status capsule -- */

export interface IslandStatusCapsuleProps {
  /** Leading glyph. */
  icon?: React.ReactNode
  /** Capsule label (the app name). */
  label: string
  /** Optional trailing meta. */
  meta?: React.ReactNode
  color?: string
}

/**
 * The lock-screen banner's leading capsule — a rounded glass chip
 * with the activity's identity. The lock banner and timeline rows
 * share it.
 */
export const IslandStatusCapsule = forwardRef<HTMLDivElement, IslandStatusCapsuleProps>(function IslandStatusCapsule(
  { icon, label, meta, color = ISLAND_COLORS.ink },
  ref
) {
  return (
    <div
      ref={ref}
      data-island-capsule=""
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 6,
        height: 22,
        padding: '0 9px 0 7px',
        borderRadius: 11,
        background: 'rgba(255,255,255,0.08)',
        border: `0.5px solid ${ISLAND_COLORS.hairline}`,
        ...islandStyle()
      }}
    >
      {icon !== undefined ? (
        <span style={{ display: 'inline-flex', width: 13, height: 13, alignItems: 'center', justifyContent: 'center', color }}>
          {icon}
        </span>
      ) : null}
      <span style={{ fontSize: 11.5, fontWeight: 600, color: ISLAND_COLORS.ink, lineHeight: 1 }}>{label}</span>
      {meta !== undefined ? <span style={{ fontSize: 10.5, color: ISLAND_COLORS.inkTertiary, lineHeight: 1 }}>{meta}</span> : null}
    </div>
  )
})

/* ------------------------------------------------------ glass panel --- */

export interface IslandGlassPanelProps {
  children: React.ReactNode
  /** Material: card (darkest), banner, panel (clearest). */
  material?: 'card' | 'banner' | 'panel'
  /** Border radius (px). */
  radius?: number
  style?: React.CSSProperties
  'data-testid'?: string
}

/**
 * A Liquid Glass panel — iOS 26's material, translated to the web's
 * honest subset: dark translucent gradient base, specular edge
 * stack, backdrop blur + saturation (where supported; happy-dom
 * renders the fallback gracefully), and an optional moving specular
 * band driven by `phase`.
 */
export const IslandGlassPanel = forwardRef<HTMLDivElement, IslandGlassPanelProps>(function IslandGlassPanel(
  { children, material = 'card', radius = 24, style, 'data-testid': testId = 'island-glass' },
  ref
) {
  const glass = ISLAND_GLASS[material]
  return (
    <div
      ref={ref}
      data-testid={testId}
      data-island-glass=""
      data-material={material}
      style={{
        position: 'relative',
        borderRadius: radius,
        background: glass.base,
        boxShadow: glass.highlight,
        backdropFilter: `blur(${glass.blur}px) saturate(${glass.saturate})`,
        WebkitBackdropFilter: `blur(${glass.blur}px) saturate(${glass.saturate})`,
        overflow: 'hidden',
        ...style
      }}
    >
      {children}
    </div>
  )
})

/* ------------------------------------------------------ privacy dot -- */

export interface IslandPrivacyDotProps {
  /** Which sensor is live — camera paints orange, mic green. */
  sensor: PrivacySensor
  /** Diameter px. */
  size?: number
  /** Pulse while the sensor streams (default true). */
  pulse?: boolean
}

/**
 * The iOS 18.4 privacy dot — the camera/mic indicator that sits
 * immediately beside the island's live activity content. Small,
 * confident, and it breathes.
 */
export const IslandPrivacyDot = forwardRef<HTMLSpanElement, IslandPrivacyDotProps>(function IslandPrivacyDot(
  { sensor, size = 5, pulse = true },
  ref
) {
  const reduced = useReducedMotion() ?? false
  const color = PRIVACY_DOT_COLORS[sensor]
  return (
    <span
      ref={ref}
      data-island-privacy-dot=""
      data-sensor={sensor}
      aria-label={sensor === 'camera' ? 'Camera in use' : 'Microphone in use'}
      role="img"
      style={{ display: 'inline-flex', position: 'relative', width: size, height: size, flex: '0 0 auto' }}
    >
      <span
        style={{
          position: 'absolute',
          inset: 0,
          borderRadius: size / 2,
          background: color,
          boxShadow: `0 0 ${size}px ${color}`
        }}
      />
      {pulse && !reduced ? (
        <motion.span
          aria-hidden="true"
          animate={{ opacity: [0.5, 0], scale: [1, 2.4] }}
          transition={{ duration: 1.8, repeat: Infinity, ease: 'easeOut' }}
          style={{ position: 'absolute', inset: 0, borderRadius: size / 2, background: color }}
        />
      ) : null}
    </span>
  )
})

/* ------------------------------------------------- focus glyphs ------ */

/** The Focus sunburst — DND's moon done as a moon, DND's sun as rays. */
export const IslandSunburst = forwardRef<SVGSVGElement, { size?: number; color?: string }>(function IslandSunburst(
  { size = 20, color = ISLAND_COLORS.yellow },
  ref
) {
  const rays = [0, 45, 90, 135, 180, 225, 270, 315]
  return (
    <svg ref={ref} width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" data-island-glyph="sunburst">
      <circle cx="12" cy="12" r="4.6" fill={color} />
      {rays.map((a): React.ReactElement => (
        <rect
          key={a}
          x="11.25"
          y="1.6"
          width="1.5"
          height="3.4"
          rx="0.75"
          fill={color}
          transform={`rotate(${a} 12 12)`}
        />
      ))}
    </svg>
  )
})

/** The crescent moon — Sleep Focus. */
export const IslandMoonGlyph = forwardRef<SVGSVGElement, { size?: number; color?: string }>(function IslandMoonGlyph(
  { size = 20, color = ISLAND_COLORS.indigo },
  ref
) {
  return (
    <svg ref={ref} width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" data-island-glyph="moon">
      <path
        d="M 15.2 3.4 A 9.2 9.2 0 1 0 20.6 15.5 A 7.4 7.4 0 0 1 15.2 3.4 Z"
        fill={color}
      />
    </svg>
  )
})

/** The cloud+sun weather glyph — weather's expanded identity. */
export const IslandSunCloudGlyph = forwardRef<SVGSVGElement, { size?: number; color?: string; accent?: string }>(
  function IslandSunCloudGlyph({ size = 20, color = ISLAND_COLORS.ink, accent = ISLAND_COLORS.yellow }, ref) {
    return (
      <svg ref={ref} width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" data-island-glyph="sun-cloud">
        <circle cx="9" cy="9" r="3.4" fill={accent} />
        <path
          d="M 8 17.5 A 3.6 3.6 0 0 1 8.6 10.4 A 4.6 4.6 0 0 1 17.3 11.6 A 3.2 3.2 0 0 1 17 17.5 Z"
          fill={color}
          opacity="0.92"
        />
      </svg>
    )
  }
)

/* -------------------------------------------------- spring re-export -- */

export { islandSpring }
