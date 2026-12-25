import { Children, createContext, forwardRef, Fragment, useContext, useId, useMemo, useRef } from 'react'
import { isValidElement } from 'react'
import { cn } from '../../../lib/cn'
import { useControllableState } from '../../../hooks/use-controllable-state'
import { useField } from '../field'

/**
 * SelfImpulse — RadioGroup.
 *
 * The WAI-ARIA radio group kept honest: `role="radiogroup"` container,
 * `role="radio"` items with a roving tabindex where the checked item
 * holds `tabIndex 0`, and selection that FOLLOWS the arrow keys — not
 * a highlight the user then confirms — because radio means committed
 * choice, not browsing (SELFIMPULSE bug 08 — arrow-key highlight that never
 * commits — designed out). Disabled items are skipped by arrows and
 * refused by clicks. The visual dot is a hairline ring that fills
 * with the accent; the group invalid state recolors every ring.
 */

interface RadioCatalogEntry {
  value: string
  disabled: boolean
}

interface RadioGroupContextValue {
  /** The committed value, or null while nothing is selected. */
  value: string | null
  /** Commit a value. */
  setValue: (value: string) => void
  /** The item that holds `tabIndex 0` (checked, else first enabled). */
  tabStopValue: string | null
  /** Whether the whole group is marked invalid. */
  invalid: boolean
  /** Whether the whole group is disabled. */
  disabled: boolean
}

const RadioGroupContext = createContext<RadioGroupContextValue | null>(null)

function useRadioGroup(): RadioGroupContextValue {
  const context = useContext(RadioGroupContext)
  if (context === null) {
    throw new Error('RadioGroup parts must be rendered inside <RadioGroup>.')
  }
  return context
}

interface DeclaredRadioProps {
  value?: unknown
  disabled?: unknown
  children?: unknown
}

/** Reads the item catalog from the JSX before it mounts. */
function readCatalog(children: React.ReactNode): Array<RadioCatalogEntry> {
  const entries: Array<RadioCatalogEntry> = []
  const visit = (node: React.ReactNode): void => {
    Children.forEach(node, (child) => {
      if (!isValidElement(child)) return
      if (child.type === Fragment) {
        visit((child.props as { children?: React.ReactNode }).children)
        return
      }
      if (child.type !== Radio) return
      const props = child.props as DeclaredRadioProps
      if (typeof props.value !== 'string') return
      entries.push({ value: props.value, disabled: props.disabled === true })
    })
  }
  visit(children)
  return entries
}

/* --------------------------------------------------------------- group ---- */

export interface RadioGroupProps {
  /** Controlled committed value — while defined, the parent owns it. */
  value?: string | null
  /** Initial committed value when uncontrolled. Default: null. */
  defaultValue?: string | null
  /** Reports every committed value. */
  onValueChange?: (value: string) => void
  /** Layout of the items. Default: 'vertical'. */
  orientation?: 'vertical' | 'horizontal'
  /** Marks the group invalid — every dot ring turns danger. */
  invalid?: boolean
  /** Disables every item. */
  disabled?: boolean
  /** Group label — one of aria-label / aria-labelledby is required. */
  'aria-label'?: string
  /** Id of the element labelling the group. */
  'aria-labelledby'?: string
  /** Explicit group id (also the FieldLabel htmlFor target). */
  id?: string
  className?: string
  children?: React.ReactNode
}

export const RadioGroup = forwardRef<HTMLDivElement, RadioGroupProps>(function RadioGroup(
  {
    value,
    defaultValue = null,
    onValueChange,
    orientation = 'vertical',
    invalid = false,
    disabled = false,
    'aria-label': ariaLabel,
    'aria-labelledby': ariaLabelledBy,
    id,
    className,
    children
  },
  forwardedRef
) {
  const field = useField()
  const [state, setState] = useControllableState<string | null>({
    value,
    defaultValue,
    onChange:
      onValueChange === undefined
        ? undefined
        : (next: string | null): void => {
            if (next !== null) onValueChange(next)
          }
  })
  const containerRef = useRef<HTMLDivElement | null>(null)

  const catalog = useMemo((): Array<RadioCatalogEntry> => readCatalog(children), [children])
  const tabStopValue = useMemo((): string | null => {
    if (state !== null && catalog.find((entry) => entry.value === state)?.disabled !== true) {
      return state
    }
    return catalog.find((entry) => !entry.disabled)?.value ?? null
  }, [state, catalog])

  const resolvedInvalid = invalid || field.invalid
  const resolvedDisabled = disabled || field.disabled

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    const { key } = event
    const handles =
      key === 'ArrowDown' || key === 'ArrowUp' || key === 'ArrowLeft' || key === 'ArrowRight' || key === 'Home' || key === 'End'
    if (!handles || resolvedDisabled) return
    const container = containerRef.current
    if (container === null) return
    const nodes = Array.from(container.querySelectorAll<HTMLElement>('[role="radio"]'))
    const enabled = nodes.filter((node) => node.dataset.disabled !== 'true')
    if (enabled.length === 0) return
    const commit = (node: HTMLElement): void => {
      setState(node.dataset.value ?? '')
      node.focus()
    }
    event.preventDefault()
    if (key === 'Home') {
      commit(enabled[0])
      return
    }
    if (key === 'End') {
      commit(enabled[enabled.length - 1])
      return
    }
    const forward = key === 'ArrowDown' || key === 'ArrowRight'
    const currentIndex = nodes.findIndex((node) => node.dataset.value === state)
    if (currentIndex === -1) {
      commit(forward ? enabled[0] : enabled[enabled.length - 1])
      return
    }
    const total = nodes.length
    let cursor = currentIndex
    for (let step = 0; step < total; step += 1) {
      cursor = (cursor + (forward ? 1 : -1) + total) % total
      const candidate = nodes[cursor]
      if (candidate !== undefined && candidate.dataset.disabled !== 'true') {
        commit(candidate)
        return
      }
    }
  }

  return (
    <div
      ref={(node) => {
        containerRef.current = node
        if (typeof forwardedRef === 'function') forwardedRef(node)
        else if (forwardedRef !== null && forwardedRef !== undefined) {
          ;(forwardedRef as React.MutableRefObject<HTMLDivElement | null>).current = node
        }
      }}
      id={id ?? field.id}
      role="radiogroup"
      aria-label={ariaLabel}
      aria-labelledby={ariaLabelledBy}
      aria-describedby={field.describedBy}
      aria-invalid={resolvedInvalid || undefined}
      aria-required={field.required || undefined}
      aria-disabled={resolvedDisabled || undefined}
      data-testid="radio-group"
      data-invalid={resolvedInvalid || undefined}
      data-disabled={resolvedDisabled || undefined}
      onKeyDown={handleKeyDown}
      className={cn(
        'flex gap-1',
        orientation === 'horizontal' ? 'flex-row flex-wrap gap-x-4 gap-y-1' : 'flex-col',
        resolvedDisabled && 'opacity-40',
        className
      )}
    >
      <RadioGroupContext.Provider
        value={{
          value: state,
          setValue: (next: string): void => setState(next),
          tabStopValue,
          invalid: resolvedInvalid,
          disabled: resolvedDisabled
        }}
      >
        {children}
      </RadioGroupContext.Provider>
    </div>
  )
})

/* ---------------------------------------------------------------- item ---- */

export interface RadioProps {
  /** The committed value when this item is selected. */
  value: string
  /** Non-selectable item; skipped by arrows and refused on click. */
  disabled?: boolean
  /** Supporting copy under the label, wired via aria-describedby. */
  description?: string
  className?: string
  children?: React.ReactNode
}

export const Radio = forwardRef<HTMLDivElement, RadioProps>(function Radio(
  { value, disabled = false, description, className, children },
  ref
) {
  const group = useRadioGroup()
  const labelId = `si-radio-label-${useId()}`
  const descriptionId = `si-radio-description-${useId()}`
  const checked = group.value === value
  const resolvedDisabled = group.disabled || disabled
  const describedBy = description !== undefined ? descriptionId : undefined

  return (
    <div
      ref={ref}
      role="radio"
      aria-checked={checked}
      aria-labelledby={labelId}
      aria-describedby={describedBy}
      aria-disabled={resolvedDisabled || undefined}
      tabIndex={group.tabStopValue === value ? 0 : -1}
      data-testid="radio"
      data-value={value}
      data-state={checked ? 'checked' : 'unchecked'}
      data-disabled={resolvedDisabled || undefined}
      onClick={() => {
        if (!resolvedDisabled) group.setValue(value)
      }}
      className={cn(
        'flex w-fit cursor-pointer items-start gap-2.5 rounded-sm',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60 focus-visible:ring-offset-2 focus-visible:ring-offset-canvas',
        resolvedDisabled && 'cursor-default opacity-40',
        className
      )}
    >
      <span
        aria-hidden="true"
        className={cn(
          'mt-px flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-full border transition-colors duration-150 ease-state',
          checked
            ? 'border-accent'
            : group.invalid
              ? 'border-status-danger'
              : 'border-line-strong'
        )}
      >
        <span
          className={cn(
            'h-2 w-2 rounded-full bg-accent transition-transform duration-200 ease-state',
            checked ? 'scale-100' : 'scale-0'
          )}
        />
      </span>
      <span className="flex min-w-0 flex-col gap-0.5">
        <span id={labelId} className="text-[13px] leading-5 text-ink">
          {children}
        </span>
        {description !== undefined ? (
          <span id={descriptionId} data-testid="radio-description" className="text-[11.5px] leading-relaxed text-ink-muted">
            {description}
          </span>
        ) : null}
      </span>
    </div>
  )
})
