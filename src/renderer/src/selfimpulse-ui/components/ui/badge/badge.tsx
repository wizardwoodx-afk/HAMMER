import { forwardRef } from 'react'
import { cn } from '../../../lib/cn'

/**
 * SelfImpulse — Badge.
 *
 * The smallest semantic unit in the console: a count, a category, a
 * run state. Outline-weight by default (hairline on surface), solid
 * only for the accent family, and the counter variant formats
 * thousands the way telemetry does — `1.2k`, `9.9k`, `10k+` — never
 * a raw six-digit blob that breaks layout.
 */

export type BadgeVariant = 'neutral' | 'accent' | 'success' | 'warning' | 'danger' | 'info' | 'outline'
export type BadgeSize = 'sm' | 'md'

export interface BadgeProps {
  variant?: BadgeVariant
  size?: BadgeSize
  /** Renders the leading dot (status language, not decoration). */
  withDot?: boolean
  /** Upper cap before the + suffix. Only affects numeric children. */
  max?: number
  className?: string
  children?: React.ReactNode
}

const VARIANT_CLASS: Record<BadgeVariant, string> = {
  neutral: 'bg-surface-sunken text-ink-secondary border-transparent',
  accent: 'bg-accent text-on-accent border-transparent',
  success: 'bg-status-success/12 text-status-success border-status-success/25',
  warning: 'bg-status-warning/12 text-status-warning border-status-warning/25',
  danger: 'bg-status-danger/12 text-status-danger border-status-danger/25',
  info: 'bg-status-info/12 text-status-info border-status-info/25',
  outline: 'bg-transparent text-ink-secondary border-line-strong'
}

const DOT_CLASS: Record<BadgeVariant, string> = {
  neutral: 'bg-ink-faint',
  accent: 'bg-on-accent',
  success: 'bg-status-success',
  warning: 'bg-status-warning',
  danger: 'bg-status-danger',
  info: 'bg-status-info',
  outline: 'bg-ink-faint'
}

const SIZE_CLASS: Record<BadgeSize, string> = {
  sm: 'h-[18px] min-w-[18px] px-1.5 text-[10px] gap-1',
  md: 'h-[22px] min-w-[22px] px-2 text-[11px] gap-1.5'
}

export function formatBadgeCount(value: number, max: number): string {
  if (value <= max) return String(value)
  if (value >= 1000) return `${Math.floor(value / 1000)}k+`
  if (max >= 100) return '100+'
  return `${max}+`
}

export const Badge = forwardRef<HTMLSpanElement, BadgeProps>(function Badge(
  { variant = 'neutral', size = 'md', withDot = false, max, className, children },
  ref
) {
  const content =
    typeof children === 'number' && max !== undefined ? formatBadgeCount(children, max) : children

  return (
    <span
      ref={ref}
      data-testid="badge"
      data-variant={variant}
      className={cn(
        'inline-flex items-center justify-center whitespace-nowrap rounded-pill border font-medium',
        'tabular-nums tracking-[0.01em]',
        VARIANT_CLASS[variant],
        SIZE_CLASS[size],
        className
      )}
    >
      {withDot ? (
        <span aria-hidden="true" data-testid="badge-dot" className={cn('h-1.5 w-1.5 rounded-pill', DOT_CLASS[variant])} />
      ) : null}
      {content}
    </span>
  )
})
