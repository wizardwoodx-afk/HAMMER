import { forwardRef, useState } from 'react'
import { cn } from '../../../lib/cn'
import { useControllableState } from '../../../hooks/use-controllable-state'
import { useField } from '../field'

/**
 * SelfImpulse — Slider.
 *
 * A real `<input type="range">` re-skinned, never rebuilt: the native
 * control stays on top (transparent track, thumb drawn through the
 * Tailwind arbitrary `&::-webkit-slider-thumb` / `&::-moz-range-thumb`
 * variants — the production pattern for Tailwind 4, no external CSS
 * anywhere), so keyboard, drag and platform a11y are all inherited.
 * The visible progress is a separate fill div behind the input whose
 * width is computed from the clamped percentage — no gradients, one
 * flat accent bar. A value bubble surfaces on focus and leaves on
 * blur so mouse users see the number exactly when the control is
 * active.
 */

/** Pseudo-element geometry for the native thumb — color is separate. */
const THUMB_SHAPE = [
  '[&::-webkit-slider-thumb]:h-3.5 [&::-webkit-slider-thumb]:w-3.5',
  '[&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full',
  '[&::-webkit-slider-thumb]:border [&::-webkit-slider-thumb]:border-line-strong',
  '[&::-webkit-slider-thumb]:cursor-pointer',
  '[&::-moz-range-thumb]:h-3.5 [&::-moz-range-thumb]:w-3.5',
  '[&::-moz-range-thumb]:appearance-none [&::-moz-range-thumb]:rounded-full',
  '[&::-moz-range-thumb]:border [&::-moz-range-thumb]:border-line-strong',
  '[&::-webkit-slider-runnable-track]:appearance-none [&::-webkit-slider-runnable-track]:bg-transparent',
  '[&::-moz-range-track]:appearance-none [&::-moz-range-track]:bg-transparent'
].join(' ')

/** Thumb fill color per state — kept separate so the classes never collide. */
const THUMB_COLOR = {
  accent: '[&::-webkit-slider-thumb]:bg-accent [&::-moz-range-thumb]:bg-accent',
  danger: '[&::-webkit-slider-thumb]:bg-status-danger [&::-moz-range-thumb]:bg-status-danger'
} as const

export interface SliderProps {
  /** Controlled value — while defined, the parent owns it. */
  value?: number
  /** Initial value when uncontrolled. Default: the minimum. */
  defaultValue?: number
  /** Reports every accepted (step-snapped, clamped) value. */
  onChange?: (value: number) => void
  /** Range floor. Default: 0. */
  min?: number
  /** Range ceiling. Default: 100. */
  max?: number
  /** Step granularity, snapped on every change. Default: 1. */
  step?: number
  /** Invalid state — the fill and thumb turn danger. */
  invalid?: boolean
  /** Disables the control. */
  disabled?: boolean
  /** Accessible name for the native range input. */
  'aria-label'?: string
  /** Explicit control id — generated when omitted. */
  id?: string
  className?: string
}

export const Slider = forwardRef<HTMLInputElement, SliderProps>(function Slider(
  {
    value,
    defaultValue,
    onChange,
    min = 0,
    max = 100,
    step = 1,
    invalid = false,
    disabled = false,
    'aria-label': ariaLabel,
    id,
    className
  },
  ref
) {
  const field = useField()
  const [state, setState] = useControllableState<number>({
    value,
    defaultValue: defaultValue ?? min,
    onChange
  })
  const [focused, setFocused] = useState(false)

  const resolvedInvalid = invalid || field.invalid
  const resolvedDisabled = disabled || field.disabled
  const safeStep = step > 0 ? step : 1
  const span = max - min
  const fraction = span === 0 ? 0 : Math.min(1, Math.max(0, (state - min) / span))
  const percent = Math.round(fraction * 100)

  // Native inputs are untrusted reporters: snap to the step and let
  // the clamp (via fraction above) keep the fill honest.
  const commit = (raw: number): void => {
    const snapped = min + Math.round((raw - min) / safeStep) * safeStep
    setState(Math.min(max, Math.max(min, snapped)))
  }

  return (
    <div
      data-testid="slider"
      data-disabled={resolvedDisabled || undefined}
      data-invalid={resolvedInvalid || undefined}
      className={cn(
        'relative flex h-5 w-full select-none items-center',
        resolvedDisabled && 'opacity-40',
        className
      )}
    >
      <div
        data-testid="slider-track"
        className="relative h-1.5 w-full overflow-hidden rounded-full border border-line bg-surface-sunken"
      >
        <div
          data-testid="slider-fill"
          aria-hidden="true"
          className={cn(
            'absolute inset-y-0 left-0 rounded-full transition-[width] duration-150 ease-state',
            resolvedInvalid ? 'bg-status-danger' : 'bg-accent'
          )}
          style={{ width: `${percent}%` }}
        />
      </div>
      <input
        ref={ref}
        {...(field.describedBy !== undefined ? { 'aria-describedby': field.describedBy } : {})}
        id={id ?? field.id}
        type="range"
        data-testid="slider-input"
        min={min}
        max={max}
        step={safeStep}
        value={state}
        disabled={resolvedDisabled}
        aria-label={ariaLabel}
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuenow={state}
        aria-invalid={resolvedInvalid || undefined}
        onChange={(event) => commit(Number(event.target.value))}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        className={cn(
          'absolute inset-0 h-full w-full cursor-pointer appearance-none bg-transparent',
          'focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/60',
          THUMB_SHAPE,
          resolvedInvalid ? THUMB_COLOR.danger : THUMB_COLOR.accent,
          resolvedDisabled && 'cursor-default'
        )}
      />
      {focused ? (
        <span
          data-testid="slider-bubble"
          aria-hidden="true"
          className="pointer-events-none absolute -top-8 -translate-x-1/2 rounded-sm border border-line bg-surface-raised px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-ink"
          style={{ left: `${percent}%` }}
        >
          {state}
        </span>
      ) : null}
    </div>
  )
})
