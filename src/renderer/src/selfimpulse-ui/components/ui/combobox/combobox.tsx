import {
  Children,
  Fragment,
  cloneElement,
  createContext,
  forwardRef,
  isValidElement,
  useCallback,
  useContext,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type InputHTMLAttributes
} from 'react'
import { cn } from '../../../lib/cn'
import { useControllableState } from '../../../hooks/use-controllable-state'
import { FloatingSurface, useDismiss } from '../../_shared'
import { SearchIcon } from '../../icons'

/**
 * SelfImpulse — Combobox.
 *
 * The filterable picker: an input whose listbox narrows as you type.
 * The WAI-ARIA combobox contract is kept exactly — the input keeps
 * focus and `aria-activedescendant` follows the highlight, arrows
 * move through the FILTERED list (startsWith matches first, then
 * includes, both case-insensitive), Enter commits and restores the
 * input to the committed label, and Escape dismisses the list and
 * restores the input to the selection. Non-matching options never
 * render, so "what you see is what Enter picks" (SELFIMPULSE bug 16 —
 * comboboxes committing invisible options — designed out).
 */

/** One declarative option, read from the JSX before it ever mounts. */
interface ComboboxOptionRecord {
  value: string
  label: string
  disabled: boolean
}

interface ComboboxContextValue {
  /** Whether the listbox surface is mounted. */
  open: boolean
  /** Open the listbox. */
  openMenu: () => void
  /** Request an open-state transition. */
  setOpen: (open: boolean) => void
  /** Dismiss the listbox and restore the input to the selection. */
  dismiss: () => void
  /** The committed value, or null while nothing is selected. */
  value: string | null
  /** Commit a value: select it, mirror its label, and close. */
  commit: (value: string) => void
  /** The live input text (controlled or uncontrolled). */
  inputValue: string
  /** Accept new input text; reopens the listbox if it was closed. */
  handleInputChange: (next: string) => void
  /** The input wrapper — positioning anchor + dismiss guard. */
  anchorRef: React.RefObject<HTMLDivElement | null>
  /** Stable id on the listbox, wired to the input's aria-controls. */
  contentId: string
  /** The declarative option catalog, in JSX order. */
  catalog: Array<ComboboxOptionRecord>
  /** The catalog narrowed by the input text. */
  filtered: Array<ComboboxOptionRecord>
  /** Highlighted index within the filtered list, −1 = none. */
  activeIndex: number
  /** Move the highlight. */
  setActiveIndex: (index: number) => void
  /** Shared keyboard contract for the input and the listbox. */
  handleKeyDown: (event: React.KeyboardEvent<HTMLElement>) => void
}

const ComboboxContext = createContext<ComboboxContextValue | null>(null)

function useCombobox(): ComboboxContextValue {
  const context = useContext(ComboboxContext)
  if (context === null) {
    throw new Error('Combobox parts must be rendered inside <Combobox>.')
  }
  return context
}

/** Props read off a declarative `<ComboboxOption>` element. */
interface DeclaredOptionProps {
  value?: unknown
  label?: unknown
  disabled?: unknown
  children?: unknown
}

/**
 * Read the option catalog straight from the JSX — the filter and the
 * keyboard contract need value + label per option even while the
 * listbox is closed.
 */
function readCatalog(children: React.ReactNode): Array<ComboboxOptionRecord> {
  const records: Array<ComboboxOptionRecord> = []
  const visit = (node: React.ReactNode): void => {
    Children.forEach(node, (child) => {
      if (!isValidElement(child)) return
      if (child.type === Fragment) {
        visit((child.props as { children?: React.ReactNode }).children)
        return
      }
      if (child.type === ComboboxContent) {
        visit((child.props as { children?: React.ReactNode }).children)
        return
      }
      if (child.type !== ComboboxOption) return
      const props = child.props as DeclaredOptionProps
      records.push({
        value: typeof props.value === 'string' ? props.value : '',
        label:
          typeof props.label === 'string'
            ? props.label
            : typeof props.children === 'string'
              ? props.children
              : typeof props.value === 'string'
                ? props.value
                : '',
        disabled: props.disabled === true
      })
    })
  }
  visit(children)
  return records
}

/**
 * Narrow the catalog by the query: startsWith matches first, then
 * includes, both case-insensitive — so the typed prefix always wins
 * the top of the list.
 */
function filterCatalog(
  catalog: Array<ComboboxOptionRecord>,
  query: string
): Array<ComboboxOptionRecord> {
  const trimmed = query.trim().toLowerCase()
  if (trimmed === '') return catalog
  const starts: Array<ComboboxOptionRecord> = []
  const contains: Array<ComboboxOptionRecord> = []
  for (const option of catalog) {
    const label = option.label.toLowerCase()
    if (label.startsWith(trimmed)) starts.push(option)
    else if (label.includes(trimmed)) contains.push(option)
  }
  return [...starts, ...contains]
}

export interface ComboboxProps {
  /** Controlled value — while defined, the parent owns it. */
  value?: string | null
  /** Initial value when uncontrolled. Default: null (nothing selected). */
  defaultValue?: string | null
  /** Reports every committed option value. */
  onValueChange?: (value: string) => void
  /** Controlled input text — while defined, the parent owns it. */
  inputValue?: string
  /** Initial input text when uncontrolled. Default: ''. */
  defaultInputValue?: string
  /** Reports every input text transition. */
  onInputChange?: (input: string) => void
  /** Controlled open state — while defined, the parent owns it. */
  open?: boolean
  /** Initial open state when uncontrolled. Default: closed. */
  defaultOpen?: boolean
  /** Reports every open-state transition. */
  onOpenChange?: (open: boolean) => void
  children?: React.ReactNode
}

export const Combobox = forwardRef<HTMLDivElement, ComboboxProps>(function Combobox(
  {
    value,
    defaultValue = null,
    onValueChange,
    inputValue,
    defaultInputValue = '',
    onInputChange,
    open,
    defaultOpen = false,
    onOpenChange,
    children
  },
  ref
) {
  const [state, setState] = useControllableState<string | null>({
    value,
    defaultValue,
    onChange:
      onValueChange === undefined
        ? undefined
        : (next: string | null): void => {
            // Commit always produces a concrete value — null never reports.
            if (next !== null) onValueChange(next)
          }
  })
  const [text, setText] = useControllableState<string>({
    value: inputValue,
    defaultValue: defaultInputValue,
    onChange: onInputChange
  })
  const [openState, setOpenState] = useControllableState<boolean>({
    value: open,
    defaultValue: defaultOpen,
    onChange: onOpenChange
  })
  const [activeIndex, setActiveIndex] = useState(-1)
  const anchorRef = useRef<HTMLDivElement | null>(null)
  const contentId = `si-combobox-content-${useId()}`

  const catalog = useMemo((): Array<ComboboxOptionRecord> => readCatalog(children), [children])
  const filtered = useMemo(
    (): Array<ComboboxOptionRecord> => filterCatalog(catalog, text),
    [catalog, text]
  )
  const selected = useMemo(
    (): ComboboxOptionRecord | null => catalog.find((option) => option.value === state) ?? null,
    [catalog, state]
  )

  const openMenu = useCallback((): void => {
    setOpenState(true)
  }, [setOpenState])

  // Restoring the input to the committed label — Escape and outside
  // presses must never strand a half-typed filter in the field.
  const restoreInput = useCallback((): void => {
    setText(selected !== null ? selected.label : '')
  }, [setText, selected])

  const dismiss = useCallback((): void => {
    setOpenState(false)
    restoreInput()
  }, [setOpenState, restoreInput])

  const commit = useCallback(
    (next: string): void => {
      const record = catalog.find((option) => option.value === next) ?? null
      setState(next)
      setText(record !== null ? record.label : next)
      setOpenState(false)
    },
    [catalog, setState, setText, setOpenState]
  )

  const handleInputChange = useCallback(
    (next: string): void => {
      setText(next)
      if (!openState) setOpenState(true)
      setActiveIndex(-1)
    },
    [setText, openState, setOpenState]
  )

  // Arrow navigation over the FILTERED list, skipping disabled options.
  const stepActive = useCallback(
    (from: number, delta: number): void => {
      const total = filtered.length
      if (total === 0) return
      let cursor = from
      for (let step = 0; step < total; step += 1) {
        cursor = (cursor + delta + total) % total
        const option = filtered[cursor]
        if (option !== undefined && option.disabled !== true) {
          setActiveIndex(cursor)
          return
        }
      }
    },
    [filtered]
  )

  const handleKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLElement>): void => {
      const total = filtered.length
      if (event.key === 'Tab') {
        if (openState) dismiss()
        return
      }
      if (event.key === 'ArrowDown') {
        event.preventDefault()
        if (!openState) {
          openMenu()
          stepActive(-1, 1)
        } else {
          stepActive(activeIndex, 1)
        }
        return
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault()
        if (!openState) {
          openMenu()
          stepActive(total, -1)
        } else {
          stepActive(activeIndex === -1 ? total : activeIndex, -1)
        }
        return
      }
      if (!openState) return
      if (event.key === 'Enter') {
        const record = filtered[activeIndex]
        if (activeIndex >= 0 && record !== undefined && record.disabled !== true) {
          event.preventDefault()
          commit(record.value)
        }
      }
    },
    [filtered, activeIndex, openState, commit, openMenu, stepActive, dismiss]
  )

  const contextValue = useMemo<ComboboxContextValue>(
    () => ({
      open: openState,
      openMenu,
      setOpen: setOpenState,
      dismiss,
      value: state,
      commit,
      inputValue: text,
      handleInputChange,
      anchorRef,
      contentId,
      catalog,
      filtered,
      activeIndex,
      setActiveIndex,
      handleKeyDown
    }),
    [
      openState,
      openMenu,
      setOpenState,
      dismiss,
      state,
      commit,
      text,
      handleInputChange,
      contentId,
      catalog,
      filtered,
      activeIndex,
      handleKeyDown
    ]
  )

  return (
    <div ref={ref} data-testid="combobox" data-state={openState ? 'open' : 'closed'} className="contents">
      <ComboboxContext.Provider value={contextValue}>{children}</ComboboxContext.Provider>
    </div>
  )
})

/** Alias of {@link Combobox} — the root that owns value + input text. */
export const ComboboxRoot = Combobox

/* -------------------------------------------------------------- input ---- */

export interface ComboboxInputProps
  extends Omit<
    InputHTMLAttributes<HTMLInputElement>,
    'value' | 'defaultValue' | 'onChange' | 'type' | 'children' | 'role'
  > {
  /** Placeholder shown while the input is empty. */
  placeholder?: string
}

export const ComboboxInput = forwardRef<HTMLInputElement, ComboboxInputProps>(
  function ComboboxInput({ placeholder, onFocus, onKeyDown, className, ...rest }, ref) {
    const { open, openMenu, inputValue, handleInputChange, handleKeyDown, anchorRef, contentId, filtered, activeIndex } =
      useCombobox()
    const activeRecord = filtered[activeIndex]
    const activeDescendant =
      open && activeIndex >= 0 && activeRecord !== undefined
        ? `${contentId}-option-${activeRecord.value}`
        : undefined

    return (
      <div
        ref={anchorRef}
        data-testid="combobox-input"
        className={cn(
          'flex w-full items-center gap-2 rounded-md border border-line bg-surface px-3 py-2',
          'transition-colors duration-150 ease-state hover:border-line-strong',
          'focus-within:border-line-strong focus-within:ring-2 focus-within:ring-accent/60',
          className
        )}
      >
        <span aria-hidden="true" className="shrink-0 text-ink-faint">
          <SearchIcon size={14} />
        </span>
        <input
          ref={ref}
          type="text"
          role="combobox"
          aria-expanded={open}
          aria-haspopup="listbox"
          aria-controls={contentId}
          aria-autocomplete="list"
          aria-activedescendant={activeDescendant}
          data-testid="combobox-field"
          className="min-w-0 flex-1 bg-transparent text-[13px] text-ink outline-none placeholder:text-ink-faint"
          value={inputValue}
          placeholder={placeholder}
          onFocus={(event) => {
            onFocus?.(event)
            openMenu()
          }}
          onChange={(event) => {
            handleInputChange(event.currentTarget.value)
          }}
          onKeyDown={(event) => {
            handleKeyDown(event)
            onKeyDown?.(event)
          }}
          {...rest}
        />
      </div>
    )
  }
)

/* ------------------------------------------------------------- option ---- */

export interface ComboboxOptionProps {
  /** The committed value when this option is selected. */
  value: string
  /** Filter + display text; defaults to children when a string. */
  label?: string
  /** Non-selectable option; skipped by arrows, refused on commit. */
  disabled?: boolean
  /** Extra classes on the row (layout only). */
  className?: string
  /** Row content, or a render prop receiving selection + highlight. */
  children?: React.ReactNode | ((state: { selected: boolean; active: boolean }) => React.ReactNode)
}

export const ComboboxOption = forwardRef<HTMLDivElement, ComboboxOptionProps>(
  function ComboboxOption({ value, label, disabled = false, className, children }, ref) {
    const { value: selected, filtered, activeIndex, setActiveIndex, commit, contentId } = useCombobox()
    const index = filtered.findIndex((option) => option.value === value)
    const isActive = index >= 0 && index === activeIndex
    const isSelected = selected === value
    const content =
      typeof children === 'function' ? children({ selected: isSelected, active: isActive }) : children

    return (
      <div
        ref={ref}
        id={`${contentId}-option-${value}`}
        role="option"
        aria-selected={isSelected}
        aria-disabled={disabled ? 'true' : undefined}
        data-testid="combobox-option"
        data-active={isActive ? 'true' : 'false'}
        data-state={isSelected ? 'selected' : 'unselected'}
        data-disabled={disabled ? 'true' : undefined}
        tabIndex={-1}
        onMouseEnter={() => {
          if (!disabled && index >= 0) setActiveIndex(index)
        }}
        onClick={() => {
          if (!disabled) commit(value)
        }}
        className={cn(
          'flex w-full cursor-pointer items-center gap-2.5 px-3 py-1.5 text-left text-[13px] text-ink',
          'transition-colors duration-150 ease-state',
          isActive && 'bg-surface-sunken',
          isSelected && 'text-accent',
          disabled && 'pointer-events-none cursor-default opacity-40',
          className
        )}
      >
        <span className="min-w-0 flex-1 truncate">{content !== undefined ? content : label}</span>
      </div>
    )
  }
)

/* ------------------------------------------------------------ content ---- */

export interface ComboboxContentProps {
  /** Called when the user dismisses via Escape or an outside press. */
  onDismiss?: () => void
  className?: string
  children?: React.ReactNode
}

export const ComboboxContent = forwardRef<HTMLDivElement, ComboboxContentProps>(
  function ComboboxContent({ onDismiss, className, children }, ref) {
    const { open, dismiss, anchorRef, contentId, filtered, activeIndex, setActiveIndex, handleKeyDown } =
      useCombobox()
    const listRef = useRef<HTMLDivElement | null>(null)
    const activeRecord = filtered[activeIndex]
    const activeDescendant =
      open && activeIndex >= 0 && activeRecord !== undefined
        ? `${contentId}-option-${activeRecord.value}`
        : undefined

    // Escape + outside press; the input wrapper is guarded so typing
    // and re-focusing never dismiss their own listbox.
    useDismiss({
      open,
      floatingRef: listRef,
      anchorRef,
      onDismiss: () => {
        dismiss()
        onDismiss?.()
      }
    })

    // Leaving resets the highlight.
    useLayoutEffect(() => {
      if (!open && activeIndex !== -1) setActiveIndex(-1)
    })

    // Non-matching options never render, and the survivors render in
    // the filter's ranking (startsWith first, then includes) — the
    // keyboard walks the exact list the user sees, and Enter commits
    // exactly what the listbox showed. Non-option furniture renders
    // ahead of the ranked rows.
    const visible = useMemo((): Array<React.ReactNode> => {
      const elementsByValue = new Map<string, React.ReactElement>()
      const extras: Array<React.ReactNode> = []
      Children.forEach(children, (child) => {
        if (isValidElement(child) && child.type === ComboboxOption) {
          const props = child.props as { value?: unknown }
          if (typeof props.value === 'string') elementsByValue.set(props.value, child)
        } else {
          extras.push(child)
        }
      })
      const ranked = filtered.flatMap((option): Array<React.ReactNode> => {
        const element = elementsByValue.get(option.value)
        return element !== undefined ? [cloneElement(element, { key: option.value })] : []
      })
      const furniture = extras.map((extra, index) => (
        <Fragment key={`furniture-${index}`}>{extra}</Fragment>
      ))
      return [...furniture, ...ranked]
    }, [children, filtered])

    return (
      <FloatingSurface
        open={open}
        anchorRef={anchorRef}
        placement="bottom-start"
        matchAnchorWidth
        className="min-w-[200px]"
      >
        <div
          ref={(node) => {
            listRef.current = node
            if (typeof ref === 'function') ref(node)
            else if (ref !== null && ref !== undefined) {
              ;(ref as React.MutableRefObject<HTMLDivElement | null>).current = node
            }
          }}
          id={contentId}
          role="listbox"
          aria-activedescendant={activeDescendant}
          data-testid="combobox-content"
          data-state={open ? 'open' : 'closed'}
          tabIndex={-1}
          onKeyDown={handleKeyDown}
          className={cn('flex max-h-[min(320px,60vh)] flex-col overflow-y-auto py-1.5', className)}
        >
          {visible}
          {open && filtered.length === 0 ? (
            <div
              role="status"
              data-testid="combobox-empty"
              className="px-3 py-4 text-center font-mono text-[10px] uppercase tracking-[0.14em] text-ink-faint"
            >
              No matches
            </div>
          ) : null}
        </div>
      </FloatingSurface>
    )
  }
)
