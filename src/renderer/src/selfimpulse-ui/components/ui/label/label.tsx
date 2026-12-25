import { forwardRef } from 'react'
import { cn } from '../../../lib/cn'

/**
 * SelfImpulse — FormLabel.
 *
 * Field label with two house voices: the body voice (sans, ink, 12.5px)
 * for forms, and the micro voice (mono uppercase tracking, ink-faint)
 * for the editorial settings tables. The required asterisk is a single
 * status-danger character — color is the signal, never a word. The
 * label wires to its control through `htmlFor`; the requiredness
 * itself stays on the control (`aria-required`), the asterisk is the
 * sighted mirror of that fact.
 */

export interface FormLabelProps {
  /** Id of the labelled form control. */
  htmlFor?: string
  /** Appends the status-danger required asterisk. */
  required?: boolean
  /** Switches to the mono-uppercase micro voice. */
  micro?: boolean
  /** Dims the label to match a disabled control. */
  disabled?: boolean
  className?: string
  children?: React.ReactNode
}

export const FormLabel = forwardRef<HTMLLabelElement, FormLabelProps>(function FormLabel(
  { htmlFor, required = false, micro = false, disabled = false, className, children },
  ref
) {
  return (
    <label
      ref={ref}
      htmlFor={htmlFor}
      data-testid="form-label"
      data-disabled={disabled ? true : undefined}
      className={cn(
        'inline-flex items-center gap-1',
        micro
          ? 'font-mono text-[10px] uppercase tracking-[0.14em] text-ink-faint'
          : 'text-[12.5px] font-medium text-ink-secondary',
        disabled && 'opacity-40',
        className
      )}
    >
      {children}
      {required ? (
        <span aria-hidden="true" data-testid="form-label-required" className="text-status-danger">
          *
        </span>
      ) : null}
    </label>
  )
})
