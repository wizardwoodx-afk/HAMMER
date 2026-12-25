import { createContext, forwardRef, useCallback, useContext, useId, useMemo } from 'react'
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion'
import { cn } from '../../../lib/cn'
import { useControllableState } from '../../../hooks/use-controllable-state'
import { ChevronDownIcon } from '../../icons'

/**
 * SelfImpulse — Accordion.
 *
 * Vertically stacked disclosures with one shared brain: `single`
 * behaves like an exclusive group (opening one folds the rest),
 * `multiple` like independent toggles. Triggers carry the WAI-ARIA
 * accordion contract — `aria-expanded` + `aria-controls`, arrow-key
 * navigation between triggers, Home/End — while content panes
 * animate height through the house spring and unmount fully when
 * collapsed, so nothing clipped or focusable ever hides inside a
 * closed pane (SELFIMPULSE bug 09 — fixed-height overflow — designed out).
 */

export type AccordionType = 'single' | 'multiple'

export interface AccordionProps {
  /** Selection mode. `single` keeps at most one pane open. Default 'single'. */
  type?: AccordionType
  /** Controlled open ids. While defined, the parent owns the set. */
  open?: string[]
  /** Initial open ids when uncontrolled. Default: none. */
  defaultOpen?: string[]
  /** Reports every open-id change. */
  onOpenChange?: (open: string[]) => void
  /** Compact row rhythm for dense panels. Default 'md'. */
  density?: 'md' | 'compact'
  className?: string
  children?: React.ReactNode
}

interface AccordionContextValue {
  type: AccordionType
  openIds: ReadonlySet<string>
  toggle: (id: string) => void
  density: 'md' | 'compact'
  registerTrigger: (node: HTMLElement | null) => void
  unregisterTrigger: (node: HTMLElement) => void
}

const AccordionContext = createContext<AccordionContextValue | null>(null)

function useAccordion(): AccordionContextValue {
  const context = useContext(AccordionContext)
  if (context === null) {
    throw new Error('Accordion parts must be rendered inside <Accordion>.')
  }
  return context
}

export const Accordion = forwardRef<HTMLDivElement, AccordionProps>(function Accordion(
  { type = 'single', open, defaultOpen, onOpenChange, density = 'md', className, children },
  ref
) {
  const [state, setState] = useControllableState<string[]>({
    value: open,
    defaultValue: defaultOpen ?? [],
    onChange: onOpenChange
  })

  const triggersRef = useMemo(() => new Set<HTMLElement>(), [])

  const toggle = useCallback(
    (id: string): void => {
      setState((previous) => {
        const current = previous ?? []
        const isOpen = current.includes(id)
        if (type === 'single') return isOpen ? [] : [id]
        return isOpen ? current.filter((value) => value !== id) : [...current, id]
      })
    },
    [setState, type]
  )

  const registerTrigger = useCallback(
    (node: HTMLElement | null): void => {
      if (node !== null) triggersRef.add(node)
    },
    [triggersRef]
  )

  const unregisterTrigger = useCallback(
    (node: HTMLElement): void => {
      triggersRef.delete(node)
    },
    [triggersRef]
  )

  const openIds = useMemo(() => new Set(state ?? []), [state])

  const contextValue = useMemo<AccordionContextValue>(
    () => ({ type, openIds, toggle, density, registerTrigger, unregisterTrigger }),
    [type, openIds, toggle, density, registerTrigger, unregisterTrigger]
  )

  const onKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>): void => {
      const keys = ['ArrowDown', 'ArrowUp', 'Home', 'End']
      if (!keys.includes(event.key)) return
      const triggers = Array.from(triggersRef)
      if (triggers.length === 0) return
      event.preventDefault()
      const current = triggers.indexOf(document.activeElement as HTMLElement)
      let next = current
      if (event.key === 'ArrowDown') next = (current + 1) % triggers.length
      else if (event.key === 'ArrowUp') next = (current - 1 + triggers.length) % triggers.length
      else if (event.key === 'Home') next = 0
      else if (event.key === 'End') next = triggers.length - 1
      triggers[next]?.focus()
    },
    [triggersRef]
  )

  return (
    <div
      ref={ref}
      data-testid="accordion"
      className={cn('divide-y divide-line border-y border-line', className)}
      onKeyDown={onKeyDown}
    >
      <AccordionContext.Provider value={contextValue}>{children}</AccordionContext.Provider>
    </div>
  )
})

/* ------------------------------------------------------------- item ------- */

interface ItemContextValue {
  value: string
  isOpen: boolean
  triggerId: string
  contentId: string
}

const ItemContext = createContext<ItemContextValue | null>(null)

function useAccordionItem(): ItemContextValue {
  const context = useContext(ItemContext)
  if (context === null) {
    throw new Error('Accordion parts must be rendered inside <AccordionItem>.')
  }
  return context
}

export interface AccordionItemProps {
  /** Stable id used by `open` / `onOpenChange`. */
  value: string
  /** Disables this item's trigger and dims the row. */
  disabled?: boolean
  className?: string
  children?: React.ReactNode
}

export const AccordionItem = forwardRef<HTMLDivElement, AccordionItemProps>(function AccordionItem(
  { value, disabled = false, className, children },
  ref
) {
  const root = useAccordion()
  const triggerId = useId()
  const contentId = useId()

  const isOpen = root.openIds.has(value)

  const contextValue = useMemo<ItemContextValue>(
    () => ({
      value,
      isOpen,
      triggerId: `si-acc-${triggerId}`,
      contentId: `si-acc-content-${contentId}`
    }),
    [value, isOpen, triggerId, contentId]
  )

  return (
    <div
      ref={ref}
      data-testid="accordion-item"
      data-state={isOpen ? 'open' : 'closed'}
      data-disabled={disabled ? true : undefined}
      className={cn(
        'group/item',
        disabled && 'pointer-events-none opacity-40',
        root.density === 'compact' ? 'text-[12px]' : undefined,
        className
      )}
    >
      <ItemContext.Provider value={contextValue}>{children}</ItemContext.Provider>
    </div>
  )
})

/* ---------------------------------------------------------- trigger ------ */

export interface AccordionTriggerProps {
  /** Replaces the default chevron with custom furniture. */
  indicatorIcon?: React.ReactNode
  className?: string
  children?: React.ReactNode
}

export const AccordionTrigger = forwardRef<HTMLButtonElement, AccordionTriggerProps>(
  function AccordionTrigger({ indicatorIcon, className, children }, forwardedRef) {
    const root = useAccordion()
    const item = useAccordionItem()

    return (
      <button
        ref={(node) => {
          if (node !== null) {
            root.registerTrigger(node)
            if (typeof forwardedRef === 'function') forwardedRef(node)
            else if (forwardedRef !== null && forwardedRef !== undefined) {
              ;(forwardedRef as React.MutableRefObject<HTMLButtonElement | null>).current = node
            }
          }
        }}
        type="button"
        id={item.triggerId}
        aria-expanded={item.isOpen}
        aria-controls={item.contentId}
        data-testid="accordion-trigger"
        data-state={item.isOpen ? 'open' : 'closed'}
        onClick={() => root.toggle(item.value)}
        className={cn(
          'flex w-full cursor-pointer items-center gap-3 py-3.5 text-left text-[13px] font-medium text-ink',
          'transition-colors duration-150 ease-state hover:text-ink',
          'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60 focus-visible:ring-offset-2 focus-visible:ring-offset-canvas',
          className
        )}
      >
        <span className="flex-1">{children}</span>
        {indicatorIcon !== undefined ? (
          indicatorIcon
        ) : (
          <ChevronDownIcon
            size={14}
            className={cn(
              'text-ink-faint transition-transform duration-200 ease-state',
              item.isOpen && 'rotate-180 text-ink'
            )}
          />
        )}
      </button>
    )
  }
)

/* ---------------------------------------------------------- content ------ */

export interface AccordionContentProps {
  className?: string
  children?: React.ReactNode
}

export const AccordionContent = forwardRef<HTMLDivElement, AccordionContentProps>(
  function AccordionContent({ className, children }, ref) {
    const item = useAccordionItem()
    const reduced = useReducedMotion() ?? false

    return (
      <AnimatePresence initial={false}>
        {item.isOpen ? (
          <motion.div
            ref={ref}
            id={item.contentId}
            role="region"
            aria-labelledby={item.triggerId}
            data-testid="accordion-content"
            data-state="open"
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={
              reduced
                ? { duration: 0 }
                : { height: { type: 'spring', stiffness: 360, damping: 36 }, opacity: { duration: 0.18 } }
            }
            className={cn('overflow-hidden', className)}
          >
            <div className="pb-4 text-[13px] leading-[1.65] text-ink-secondary">{children}</div>
          </motion.div>
        ) : null}
      </AnimatePresence>
    )
  }
)
