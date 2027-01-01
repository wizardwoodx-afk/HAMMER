import { forwardRef } from 'react'
import type { InputHTMLAttributes } from 'react'
import { cn } from '../../../lib/cn'
import { useField } from '../field'

/**
 * SelfImpulse — Input.
 *
 * The text control of the catalog: one bordered frame on the wrapper,
 * a transparent input inside, and inset icon slots that are pure
 * furniture (`pointer-events-none` — the pointer belongs to the
 * caret, never the glyph). Focus is carried by the wrapper through
 * `focus-within`, so the ring is one continuous shape around the
 * whole control instead of an inner outline. Inside a `<Field>` the
 * input picks up `id`, `aria-describedby` and `aria-invalid` from the
 * field context, which keeps the wiring honest without manual id
 * threading; standalone it degrades silently.
 */

type InputSize = 'sm' | 'md' | 'lg'

interface InputSizeSpec {
  /** Wrapper frame height. */
  frame: string
  /** Input font size (inputs do not inherit font from ancestors). */
  text: string
  /** Left padding without a leading icon. */
  left: string
  /** Right padding without a trailing icon. */
  right: string
}

const INPUT_SIZE: Record<InputSize, InputSizeSpec> = {
  sm: { frame: 'h-[30px]', text: 'text-[12px]', left: 'pl-2.5', right: 'pr-2.5' },
  md: { frame: 'h-9', text: 'text-[13px]', left: 'pl-3', right: 'pr-3' },
  lg: { frame: 'h-[42px]', text: 'text-[14px]', left: 'pl-3.5', right: 'pr-3.5' }
}

const ICON_SLOT = 'pl-8'

export interface InputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'size'> {
  /** Control height: sm 30, md 36, lg 42. Default: 'md'. */
  size?: InputSize
  /** Invalid state — danger border plus `aria-invalid`. */
  invalid?: boolean
  /** Monospace body for token counts and code-ish values. */
  monospace?: boolean
  /** Inset leading glyph (decorative — pointer-events-none). */
  leadingIcon?: React.ReactNode
  /** Inset trailing glyph (decorative — pointer-events-none). */
  trailingIcon?: React.ReactNode
  /**
   * Strips the frame (border, background, focus ring, height) so the
   * control can live inside a composite shell such as InputGroup —
   * the shell owns the chrome there.
   */
  frameless?: boolean
}

export const Input = forwardRef<HTMLInputElement, InputProps>(function Input(
  {
    size = 'md',
    invalid,
    monospace = false,
    leadingIcon,
    trailingIcon,
    frameless = false,
    className,
    id,
    disabled,
    required,
    ...rest
  },
  ref
) {
  const field = useField()
  const describedBy = rest['aria-describedby'] ?? field.describedBy
  const resolvedInvalid = invalid ?? field.invalid
  const resolvedDisabled = disabled ?? field.disabled
  const resolvedRequired = required ?? field.required
  const hasLeading = leadingIcon !== undefined && leadingIcon !== null
  const hasTrailing = trailingIcon !== undefined && trailingIcon !== null
  const spec = INPUT_SIZE[size]

  return (
    <div
      data-testid="input"
      data-disabled={resolvedDisabled || undefined}
      className={cn(
        'relative flex min-w-0 transition-colors duration-150 ease-state',
        frameless ? '' : cn('w-full rounded-md border bg-surface', spec.frame),
        frameless
          ? ''
          : resolvedInvalid
            ? 'border-status-danger'
            : cn('border-line', !resolvedDisabled && 'hover:border-line-strong'),
        !frameless && 'focus-within:outline-none focus-within:ring-2 focus-within:ring-accent/60',
        resolvedDisabled && !frameless && 'cursor-default opacity-40',
        className
      )}
    >
      {hasLeading ? (
        <span
          aria-hidden="true"
          data-testid="input-leading-icon"
          className="pointer-events-none absolute left-2.5 top-1/2 flex -translate-y-1/2 items-center text-ink-faint"
        >
          {leadingIcon}
        </span>
      ) : null}
      <input
        ref={ref}
        {...rest}
        id={id ?? field.id}
        data-testid="input-element"
        disabled={resolvedDisabled}
        required={resolvedRequired}
        aria-invalid={resolvedInvalid || undefined}
        aria-describedby={describedBy}
        className={cn(
          'h-full min-w-0 flex-1 bg-transparent font-sans text-ink outline-none placeholder:text-ink-faint disabled:cursor-default',
          spec.text,
          hasLeading ? ICON_SLOT : spec.left,
          hasTrailing ? ICON_SLOT : spec.right,
          monospace && 'font-mono text-[12px] tabular-nums'
        )}
      />
      {hasTrailing ? (
        <span
          aria-hidden="true"
          data-testid="input-trailing-icon"
          className="pointer-events-none absolute right-2.5 top-1/2 flex -translate-y-1/2 items-center text-ink-faint"
        >
          {trailingIcon}
        </span>
      ) : null}
    </div>
  )
})
