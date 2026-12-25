import { forwardRef } from 'react'
import { motion, useReducedMotion } from 'framer-motion'
import { cn } from '../../../lib/cn'

/**
 * SelfImpulse — Progress.
 *
 * Determinate progress is always clamped to [0, max] — the rail is
 * value-bound, never a bar that escapes its track (SELFIMPULSE bug 07 —
 * 110% width overflow — designed out by construction). Indeterminate
 * work is honest about being motion: a short rail shuttles across the
 * track on an x-keyframe loop that collapses to a still bar under
 * reduced motion. Status tints the rail only; the track stays sunken
 * surface so color reads as state, never decoration.
 */

export type ProgressStatus = 'neutral' | 'success' | 'warning' | 'danger'

export interface ProgressProps {
  /** Current amount, 0…max. Clamped on render. Default 0. */
  value?: number
  /** Ceiling that means "done". Default 100. */
  max?: number
  /** Animated shuttle for work with no known ceiling. */
  indeterminate?: boolean
  /** Colors the rail. Default 'neutral'. */
  status?: ProgressStatus
  className?: string
}

const STATUS_CLASS: Record<ProgressStatus, string> = {
  neutral: 'bg-accent',
  success: 'bg-status-success',
  warning: 'bg-status-warning',
  danger: 'bg-status-danger'
}

function clamp(value: number, max: number): number {
  return Math.min(Math.max(value, 0), max)
}

export const Progress = forwardRef<HTMLDivElement, ProgressProps>(function Progress(
  { value = 0, max = 100, indeterminate = false, status = 'neutral', className },
  ref
) {
  const reduced = useReducedMotion() ?? false
  const safeMax = Math.max(max, 1)
  const clamped = clamp(value, safeMax)
  const percent = (clamped / safeMax) * 100

  return (
    <div
      ref={ref}
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={safeMax}
      aria-valuenow={indeterminate ? undefined : clamped}
      data-testid="progress"
      data-state={indeterminate ? 'indeterminate' : 'determinate'}
      className={cn('w-full', className)}
    >
      <div
        data-testid="progress-track"
        className="relative h-1 w-full overflow-hidden rounded-pill bg-surface-sunken"
      >
        {indeterminate ? (
          reduced ? (
            <div
              data-testid="progress-rail"
              className={cn('h-full w-[30%] rounded-pill', STATUS_CLASS[status])}
            />
          ) : (
            <motion.div
              data-testid="progress-rail"
              className={cn('h-full w-[30%] rounded-pill', STATUS_CLASS[status])}
              initial={{ x: '-100%' }}
              animate={{ x: ['-100%', '433%'] }}
              transition={{ duration: 1.4, ease: 'easeInOut', repeat: Infinity }}
            />
          )
        ) : (
          <div
            data-testid="progress-rail"
            className={cn('h-full rounded-pill', STATUS_CLASS[status])}
            style={{ width: `${percent}%` }}
          />
        )}
      </div>
    </div>
  )
})

/* ------------------------------------------------------------- ring ------ */

export interface ProgressRingProps {
  /** Pixel edge length of the ring. Default 32. */
  size?: number
  /** Current amount, 0…max. Clamped on render. Default 0. */
  value?: number
  /** Ceiling that means "done". Default 100. */
  max?: number
  /** Stroke width in pixels. Default 3. */
  thickness?: number
  /** Colors the arc. Default 'neutral'. */
  status?: ProgressStatus
  /** Center label — a percentage, a count, any node. */
  children?: React.ReactNode
  className?: string
}

const STROKE_CLASS: Record<ProgressStatus, string> = {
  neutral: 'stroke-accent',
  success: 'stroke-status-success',
  warning: 'stroke-status-warning',
  danger: 'stroke-status-danger'
}

export const ProgressRing = forwardRef<HTMLDivElement, ProgressRingProps>(function ProgressRing(
  { size = 32, value = 0, max = 100, thickness = 3, status = 'neutral', children, className },
  ref
) {
  const safeMax = Math.max(max, 1)
  const clamped = clamp(value, safeMax)
  const radius = (size - thickness) / 2
  const circumference = 2 * Math.PI * radius
  const offset = circumference * (1 - clamped / safeMax)

  return (
    <div
      ref={ref}
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={safeMax}
      aria-valuenow={clamped}
      data-testid="progress-ring"
      className={cn('relative inline-flex', className)}
    >
      <svg
        width={size}
        height={size}
        viewBox={`0 0 ${size} ${size}`}
        aria-hidden="true"
        focusable="false"
      >
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          strokeWidth={thickness}
          className="stroke-line"
          data-testid="progress-ring-track"
        />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          strokeWidth={thickness}
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={offset}
          transform={`rotate(-90 ${size / 2} ${size / 2})`}
          className={STROKE_CLASS[status]}
          data-testid="progress-ring-rail"
        />
      </svg>
      {children !== undefined ? (
        <div
          data-testid="progress-ring-label"
          className="absolute inset-0 flex items-center justify-center font-mono text-[10px] tabular-nums text-ink-secondary"
        >
          {children}
        </div>
      ) : null}
    </div>
  )
})
