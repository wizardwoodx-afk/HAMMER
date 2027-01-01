import {
  createContext,
  forwardRef,
  useCallback,
  useContext,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type HTMLAttributes,
  type ReactNode
} from 'react'
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion'
import { cn } from '../../../lib/cn'
import { useControllableState } from '../../../hooks/use-controllable-state'
import { useRovingTabIndex } from '../../_shared'

/**
 * SelfImpulse — Tabs.
 *
 * The WAI-ARIA tabs pattern with automatic activation: arrow keys move
 * selection directly (no highlight-then-confirm step), a roving
 * tabindex keeps exactly one tab stop in the list, and the active
 * underline is a single `layoutId` surface that slides between
 * triggers instead of per-tab borders popping in and out — the
 * indicator is the motion, not a decoration on top of it. Reduced
 * motion swaps the slide for a static rule (SELFIMPULSE bug 10 — selection
 * changes that reflow instead of moving — designed out).
 */

type TabsOrientation = 'horizontal' | 'vertical'

interface TabsContextValue {
  /** The committed tab value. */
  value: string
  /** Commit a new tab value. */
  setValue: (value: string) => void
  /** Layout axis, drives arrow keys + indicator placement. */
  orientation: TabsOrientation
  /** Stable id prefix wiring trigger ↔ panel pairs. */
  baseId: string
  /** Registered trigger buttons in DOM order. */
  triggers: Array<HTMLButtonElement>
  /** Register a trigger node; returns its unregister. */
  registerTrigger: (node: HTMLButtonElement) => () => void
}

const TabsContext = createContext<TabsContextValue | null>(null)

function useTabs(): TabsContextValue {
  const context = useContext(TabsContext)
  if (context === null) {
    throw new Error('Tabs parts must be rendered inside <TabsRoot>.')
  }
  return context
}

export interface TabsRootProps {
  /** Controlled value — while defined, the parent owns selection. */
  value?: string
  /** Initial value when uncontrolled. Default: the first tab. */
  defaultValue?: string
  /** Reports every committed tab change. */
  onValueChange?: (value: string) => void
  /** Layout axis of the list. Default: 'horizontal'. */
  orientation?: TabsOrientation
  className?: string
  children?: ReactNode
}

export const TabsRoot = forwardRef<HTMLDivElement, TabsRootProps>(function TabsRoot(
  { value, defaultValue, onValueChange, orientation = 'horizontal', className, children },
  ref
) {
  const [state, setState] = useControllableState<string>({
    value,
    defaultValue: defaultValue ?? '',
    onChange: onValueChange
  })
  const baseId = `si-tabs-${useId()}`
  const [triggers, setTriggers] = useState<Array<HTMLButtonElement>>([])

  const registerTrigger = useCallback((node: HTMLButtonElement): (() => void) => {
    setTriggers((previous) => [...previous, node])
    return () => {
      setTriggers((previous) => previous.filter((trigger) => trigger !== node))
    }
  }, [])

  const contextValue = useMemo<TabsContextValue>(
    () => ({
      value: state,
      setValue: setState,
      orientation,
      baseId,
      triggers,
      registerTrigger
    }),
    [state, setState, orientation, baseId, triggers, registerTrigger]
  )

  return (
    <div
      ref={ref}
      data-testid="tabs"
      data-orientation={orientation}
      className={cn('flex min-w-0 flex-col', orientation === 'vertical' && 'flex-row', className)}
    >
      <TabsContext.Provider value={contextValue}>{children}</TabsContext.Provider>
    </div>
  )
})

/* ----------------------------------------------------------------- list --- */

export interface TabsListProps extends HTMLAttributes<HTMLDivElement> {}

export const TabsList = forwardRef<HTMLDivElement, TabsListProps>(function TabsList(
  { onKeyDown, className, children, ...rest },
  ref
) {
  const { value, setValue, orientation, triggers } = useTabs()

  const activeIndex = Math.max(
    0,
    triggers.findIndex((node) => node.dataset.value === value)
  )

  const roving = useRovingTabIndex({
    count: triggers.length,
    active: activeIndex,
    setActive: (index: number): void => {
      const node = triggers[index]
      if (node === undefined) return
      // Automatic activation: arrows commit the value they land on.
      setValue(node.dataset.value ?? '')
      node.focus()
    },
    horizontal: orientation === 'horizontal',
    loop: true
  })

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    roving.onKeyDown(event)
    onKeyDown?.(event)
  }

  return (
    <div
      ref={ref}
      role="tablist"
      aria-orientation={orientation}
      data-testid="tabs-list"
      onKeyDown={handleKeyDown}
      className={cn(
        'relative flex min-w-0 items-stretch gap-1',
        orientation === 'horizontal' ? 'flex-row border-b border-line' : 'flex-col border-l border-line',
        className
      )}
      {...rest}
    >
      {children}
    </div>
  )
})

/* -------------------------------------------------------------- trigger --- */

export interface TabsTriggerProps extends Omit<HTMLAttributes<HTMLButtonElement>, 'children'> {
  /** The value this tab commits when selected. */
  value: string
  /** Disables the trigger (not selectable, skipped by roving focus). */
  disabled?: boolean
  /** Leading glyph slot — a house icon element. */
  leadingIcon?: ReactNode
  /** Tab label. */
  children: ReactNode
}

export const TabsTrigger = forwardRef<HTMLButtonElement, TabsTriggerProps>(function TabsTrigger(
  { value, disabled = false, leadingIcon, className, children, ...rest },
  forwardedRef
) {
  const { value: activeValue, setValue, orientation, baseId, registerTrigger } = useTabs()
  const nodeRef = useRef<HTMLButtonElement | null>(null)
  const reduced = useReducedMotion() ?? false

  useLayoutEffect(() => {
    const node = nodeRef.current
    if (node === null) return
    return registerTrigger(node)
  }, [registerTrigger])

  const selected = activeValue === value

  const indicator =
    selected && !disabled ? (
      reduced ? (
        <span
          data-testid="tabs-indicator"
          className={cn(
            'absolute bg-accent',
            orientation === 'horizontal' ? 'inset-x-0 bottom-[-1px] h-[2px]' : 'inset-y-0 left-[-1px] w-[2px]'
          )}
        />
      ) : (
        <motion.span
          layoutId={`${baseId}-indicator`}
          data-testid="tabs-indicator"
          transition={{ type: 'spring', stiffness: 480, damping: 40 }}
          className={cn(
            'absolute bg-accent',
            orientation === 'horizontal' ? 'inset-x-0 bottom-[-1px] h-[2px]' : 'inset-y-0 left-[-1px] w-[2px]'
          )}
        />
      )
    ) : null

  return (
    <button
      ref={(node) => {
        nodeRef.current = node
        if (typeof forwardedRef === 'function') forwardedRef(node)
        else if (forwardedRef !== null && forwardedRef !== undefined) {
          ;(forwardedRef as React.MutableRefObject<HTMLButtonElement | null>).current = node
        }
      }}
      type="button"
      role="tab"
      id={`${baseId}-trigger-${value}`}
      aria-selected={selected}
      aria-controls={`${baseId}-panel-${value}`}
      data-testid="tabs-trigger"
      data-value={value}
      data-active={selected ? 'true' : 'false'}
      data-disabled={disabled || undefined}
      data-state={selected ? 'active' : 'inactive'}
      tabIndex={selected ? 0 : -1}
      disabled={disabled}
      onClick={() => {
        if (!disabled) setValue(value)
      }}
      className={cn(
        'relative flex cursor-pointer select-none items-center gap-2 whitespace-nowrap px-3 py-2 text-[13px] font-medium',
        'transition-colors duration-150 ease-state',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60 focus-visible:ring-offset-2 focus-visible:ring-offset-canvas',
        orientation === 'horizontal' ? 'rounded-t-sm' : 'rounded-s-sm',
        selected ? 'text-ink' : 'text-ink-muted hover:text-ink',
        disabled && 'cursor-default opacity-40',
        className
      )}
      {...rest}
    >
      {leadingIcon !== undefined ? (
        <span aria-hidden="true" className="shrink-0 text-ink-faint">
          {leadingIcon}
        </span>
      ) : null}
      {children}
      {indicator}
    </button>
  )
})

/* -------------------------------------------------------------- content --- */

export interface TabsContentProps {
  /** The tab value this panel answers to. */
  value: string
  /** Extra classes on the panel. */
  className?: string
  /** Panel body. Only the active value renders. */
  children?: ReactNode
}

export const TabsContent = forwardRef<HTMLDivElement, TabsContentProps>(function TabsContent(
  { value, className, children },
  ref
) {
  const { value: activeValue, orientation, baseId } = useTabs()
  const reduced = useReducedMotion() ?? false
  const active = activeValue === value

  return (
    <AnimatePresence initial={false}>
      {active ? (
        <motion.div
          ref={ref}
          role="tabpanel"
          id={`${baseId}-panel-${value}`}
          aria-labelledby={`${baseId}-trigger-${value}`}
          data-testid="tabs-content"
          data-value={value}
          data-state="active"
          tabIndex={0}
          initial={reduced ? false : { opacity: 0, y: 3 }}
          animate={{ opacity: 1, y: 0 }}
          exit={reduced ? { opacity: 0 } : { opacity: 0, y: -2 }}
          transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
          className={cn('min-w-0 flex-1 outline-none', orientation === 'horizontal' ? 'pt-3' : 'pl-3', className)}
        >
          {children}
        </motion.div>
      ) : null}
    </AnimatePresence>
  )
})
