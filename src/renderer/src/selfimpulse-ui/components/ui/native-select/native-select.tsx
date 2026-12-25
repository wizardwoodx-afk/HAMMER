import { forwardRef, useId } from 'react'
import { cn } from '../../../lib/cn'
import { ChevronDownIcon } from '../../icons'
import { FormLabel } from '../label'

/**
 * SelfImpulse — NativeSelect.
 *
 * A real `<select>` dressed in house clothing — no listbox rebuild.
 * The UA chrome is suppressed (`appearance-none`) and the chevron is
 * overlaid as furniture, but the popup stays native: keyboard, type-
 * ahead, and platform muscle memory keep working, which no custom
 * dropdown can promise (SELFIMPULSE bug 14 — rebuilt select traps — designed
 * out by simply not rebuilding). Label, hint and the control wire up
 * through ids; value and onChange pass straight through.
 */

export interface NativeSelectProps {
  /** Renders a FormLabel wired to the control. */
  label?: string
  /** Supporting copy under the control. */
  hint?: string
  /** Disables the control and dims the label. */
  disabled?: boolean
  /** Controlled value — forwarded to the select element. */
  value?: string
  /** Initial value when uncontrolled. */
  defaultValue?: string
  /** Change passthrough for the select element. */
  onChange?: (event: React.ChangeEvent<HTMLSelectElement>) => void
  /** Explicit id; generated when omitted. */
  id?: string
  className?: string
  /** `<option>` (and `<optgroup>`) elements. */
  children?: React.ReactNode
}

export const NativeSelect = forwardRef<HTMLSelectElement, NativeSelectProps>(function NativeSelect(
  { label, hint, disabled = false, value, defaultValue, onChange, id, className, children },
  ref
) {
  const generatedId = useId()
  const selectId = id ?? `si-select-${generatedId}`

  return (
    <div data-testid="native-select" className={cn('w-full', className)}>
      {label !== undefined ? (
        <div className="mb-1.5">
          <FormLabel htmlFor={selectId} disabled={disabled}>
            {label}
          </FormLabel>
        </div>
      ) : null}
      <div className="relative">
        <select
          ref={ref}
          id={selectId}
          data-testid="native-select-input"
          disabled={disabled}
          value={value}
          defaultValue={value === undefined ? defaultValue : undefined}
          onChange={onChange}
          className={cn(
            'w-full cursor-pointer appearance-none rounded-md border border-line bg-surface py-1.5 pl-3 pr-8 text-[13px] text-ink',
            'transition-colors duration-150 ease-state hover:border-line-strong',
            'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60',
            disabled && 'cursor-default opacity-40'
          )}
        >
          {children}
        </select>
        <ChevronDownIcon
          size={14}
          aria-hidden="true"
          className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-ink-faint"
        />
      </div>
      {hint !== undefined ? (
        <p data-testid="native-select-hint" className="mt-1 text-[11.5px] text-ink-muted">
          {hint}
        </p>
      ) : null}
    </div>
  )
})
