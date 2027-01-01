import { createContext, forwardRef, useContext, useEffect, useId, useMemo, useState } from 'react'
import { cn } from '../../../lib/cn'
import { FormLabel } from '../label'

/**
 * SelfImpulse — Field.
 *
 * The form block architecture: one root that owns the wiring ids and
 * the control state flags, plus four slots — label, hint, error and
 * the control itself. FieldError is `role="alert"` in the
 * status-danger voice and replaces the hint while shown, so the
 * field never announces instruction and failure at the same time
 * (the SELFIMPULSE double-announcement bug designed out). Controls pull the
 * wiring through `useField()` — which degrades to inert defaults
 * outside a field — and apply `id`, `aria-describedby` and
 * `aria-invalid` themselves, so every control stays usable solo.
 */

interface FieldContextValue {
  /** Id the label's `htmlFor` and the control's `id` share. */
  controlId: string
  /** Id of the hint node, wired to `aria-describedby`. */
  hintId: string
  /** Id of the error node, wired to `aria-describedby`. */
  errorId: string
  /** Whether the field is marked invalid. */
  invalid: boolean
  /** Whether the control is disabled. */
  disabled: boolean
  /** Whether the control is required. */
  required: boolean
  /** Whether an error node is currently shown (replaces the hint). */
  errorPresent: boolean
  /** Whether a hint node is currently shown. */
  hintPresent: boolean
  /** Presence register used by the hint/error slots. */
  setSlotPresence: (slot: 'hint' | 'error', present: boolean) => void
}

const FieldContext = createContext<FieldContextValue | null>(null)

/** Wiring values a control consumes through {@link useField}. */
export interface FieldControlState {
  /** The control's id — also the label's `htmlFor` target. */
  id: string | undefined
  /** `aria-describedby` target: the error while shown, else the hint. */
  describedBy: string | undefined
  /** Invalid flag for `aria-invalid` + danger styling. */
  invalid: boolean
  /** Disabled flag. */
  disabled: boolean
  /** Required flag for `aria-required`. */
  required: boolean
}

const STANDALONE_CONTROL: FieldControlState = {
  id: undefined,
  describedBy: undefined,
  invalid: false,
  disabled: false,
  required: false
}

/**
 * Control-side accessor. Outside a `<Field>` it returns inert
 * defaults, so any control may call it unconditionally.
 */
export function useField(): FieldControlState {
  const context = useContext(FieldContext)
  if (context === null) return STANDALONE_CONTROL
  return {
    id: context.controlId,
    describedBy: context.errorPresent
      ? context.errorId
      : context.hintPresent
        ? context.hintId
        : undefined,
    invalid: context.invalid,
    disabled: context.disabled,
    required: context.required
  }
}

function useFieldContext(): FieldContextValue {
  const context = useContext(FieldContext)
  if (context === null) {
    throw new Error('Field parts must be rendered inside <Field>.')
  }
  return context
}

/* --------------------------------------------------------------- root ------ */

export interface FieldProps {
  /** Marks the field invalid — shows FieldError, hides FieldHint. */
  invalid?: boolean
  /** Disables the control; FieldLabel dims to match. */
  disabled?: boolean
  /** Marks the control required; FieldLabel shows the danger asterisk. */
  required?: boolean
  /** Explicit control id — generated when omitted. */
  id?: string
  className?: string
  children?: React.ReactNode
}

export const Field = forwardRef<HTMLDivElement, FieldProps>(function Field(
  { invalid = false, disabled = false, required = false, id, className, children },
  ref
) {
  const generatedId = useId()
  const [slots, setSlots] = useState({ hint: false, error: false })

  const setSlotPresence = useMemo(
    () => (slot: 'hint' | 'error', present: boolean): void => {
      setSlots((previous) => (previous[slot] === present ? previous : { ...previous, [slot]: present }))
    },
    []
  )

  const contextValue = useMemo<FieldContextValue>(
    () => ({
      controlId: id ?? `si-field-${generatedId}`,
      hintId: `si-field-hint-${generatedId}`,
      errorId: `si-field-error-${generatedId}`,
      invalid,
      disabled,
      required,
      errorPresent: slots.error,
      hintPresent: slots.hint,
      setSlotPresence
    }),
    [generatedId, id, invalid, disabled, required, slots, setSlotPresence]
  )

  return (
    <div
      ref={ref}
      data-testid="field"
      data-invalid={invalid || undefined}
      data-disabled={disabled || undefined}
      className={cn('flex w-full flex-col gap-1.5', className)}
    >
      <FieldContext.Provider value={contextValue}>{children}</FieldContext.Provider>
    </div>
  )
})

/** Alias of {@link Field} — the root that owns the wiring ids. */
export const FieldRoot = Field

/* -------------------------------------------------------------- label ------ */

export interface FieldLabelProps {
  /** Switches FormLabel to the mono-uppercase micro voice. */
  micro?: boolean
  className?: string
  children?: React.ReactNode
}

export const FieldLabel = forwardRef<HTMLLabelElement, FieldLabelProps>(function FieldLabel(
  { micro = false, className, children },
  ref
) {
  const field = useFieldContext()
  return (
    <FormLabel
      ref={ref}
      htmlFor={field.controlId}
      required={field.required}
      disabled={field.disabled}
      micro={micro}
      className={className}
    >
      {children}
    </FormLabel>
  )
})

/* --------------------------------------------------------------- hint ------ */

export interface FieldHintProps {
  className?: string
  children?: React.ReactNode
}

export const FieldHint = forwardRef<HTMLParagraphElement, FieldHintProps>(function FieldHint(
  { className, children },
  ref
) {
  const field = useFieldContext()
  const { setSlotPresence } = field
  const shown = !field.errorPresent && children !== undefined

  useEffect(() => {
    setSlotPresence('hint', shown)
    return () => setSlotPresence('hint', false)
  }, [shown, setSlotPresence])

  if (!shown) return null
  return (
    <p
      ref={ref}
      id={field.hintId}
      data-testid="field-hint"
      className={cn('text-[11.5px] leading-relaxed text-ink-muted', className)}
    >
      {children}
    </p>
  )
})

/* -------------------------------------------------------------- error ------ */

export interface FieldErrorProps {
  className?: string
  children?: React.ReactNode
}

export const FieldError = forwardRef<HTMLParagraphElement, FieldErrorProps>(function FieldError(
  { className, children },
  ref
) {
  const field = useFieldContext()
  const { setSlotPresence } = field
  const shown = field.invalid && children !== undefined

  useEffect(() => {
    setSlotPresence('error', shown)
    return () => setSlotPresence('error', false)
  }, [shown, setSlotPresence])

  if (!shown) return null
  return (
    <p
      ref={ref}
      id={field.errorId}
      role="alert"
      data-testid="field-error"
      className={cn('text-[11.5px] leading-relaxed text-status-danger', className)}
    >
      {children}
    </p>
  )
})

/* ------------------------------------------------------------ content ------ */

export interface FieldContentProps {
  className?: string
  children?: React.ReactNode
}

export const FieldContent = forwardRef<HTMLDivElement, FieldContentProps>(function FieldContent(
  { className, children },
  ref
) {
  return (
    <div ref={ref} data-testid="field-content" className={cn('min-w-0', className)}>
      {children}
    </div>
  )
})
