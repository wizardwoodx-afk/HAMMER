import { forwardRef } from 'react'
import { useReducedMotion } from 'framer-motion'
import { cn } from '../../../lib/cn'
import './thinking.css'

/**
 * SelfImpulse — ThinkingIndicator.
 *
 * The pure-display "the model is reasoning" affordance: two shimmer
 * lines sweeping in a gradient band, an optional visible label, and a
 * polite live region so assistive tech hears that reasoning started.
 * No timers, no state, no lifecycle — the sweep is a CSS keyframe
 * animation (`si-thinking-sweep`, defined in `thinking.css` next to
 * this file), and the second line runs a quarter-second behind the
 * first with a shorter track, so the pair reads as a thought forming
 * rather than a loading bar.
 *
 * The gradient is the one sanctioned exception to the no-decorative-
 * gradients rule: it is a functional motion affordance (the shimmer IS
 * the signal), and it disappears entirely for reduced-motion users —
 * `useReducedMotion()` drops the sweep spans, leaving calm static
 * lines, and the global `prefers-reduced-motion` kill switch backs the
 * component-level guard up.
 */

/** The sr-only announcement when no visible label is provided. */
const DEFAULT_ANNOUNCEMENT = 'Reasoning'

export interface ThinkingIndicatorProps {
  /** Visible label under the lines (e.g. 'reasoning…'). Omit for lines only. */
  label?: string
  /** Layout-only class pass-through. */
  className?: string
}

export const ThinkingIndicator = forwardRef<HTMLDivElement, ThinkingIndicatorProps>(
  function ThinkingIndicator({ label, className }, ref) {
    const reduced = useReducedMotion() ?? false

    return (
      <div
        ref={ref}
        data-testid="thinking-indicator"
        role="status"
        aria-live="polite"
        aria-label={label ?? DEFAULT_ANNOUNCEMENT}
        className={cn('flex w-full min-w-0 flex-col gap-2', className)}
      >
        <span className="sr-only">{label ?? DEFAULT_ANNOUNCEMENT}</span>
        <div
          aria-hidden="true"
          data-testid="thinking-line"
          data-variant="lead"
          className="relative h-3.5 w-full overflow-hidden rounded-pill bg-surface-sunken"
        >
          {reduced ? null : (
            <span
              data-testid="thinking-sweep"
              className={cn(
                'absolute inset-y-0 left-0 w-1/2 rounded-pill',
                'bg-gradient-to-r from-transparent via-accent/20 to-transparent',
                'animate-[si-thinking-sweep_1.6s_ease-in-out_infinite]'
              )}
            />
          )}
        </div>
        <div
          aria-hidden="true"
          data-testid="thinking-line"
          data-variant="tail"
          className="relative h-3.5 w-[60%] overflow-hidden rounded-pill bg-surface-sunken"
        >
          {reduced ? null : (
            <span
              data-testid="thinking-sweep"
              className={cn(
                'absolute inset-y-0 left-0 w-1/2 rounded-pill',
                'bg-gradient-to-r from-transparent via-accent/20 to-transparent',
                'animate-[si-thinking-sweep_1.6s_ease-in-out_infinite]',
                '[animation-delay:0.25s]'
              )}
            />
          )}
        </div>
        {label !== undefined ? (
          <p
            data-testid="thinking-label"
            className="m-0 font-mono text-[10px] uppercase tracking-[0.14em] text-ink-faint"
          >
            {label}
          </p>
        ) : null}
      </div>
    )
  }
)
