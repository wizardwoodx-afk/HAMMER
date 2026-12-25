import {
  createContext,
  forwardRef,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type HTMLAttributes
} from 'react'
import { cn } from '../../../lib/cn'
import { useControllableState } from '../../../hooks/use-controllable-state'
import {
  FloatingSurface,
  matchTypeahead,
  useDismiss,
  useRovingTabIndex,
  useTypeahead
} from '../../_shared'

/**
 * SelfImpulse — ContextMenu.
 *
 * The menu that grows out of the canvas itself: right-click (or
 * long-press, or Menu + click) anywhere inside the guarded trigger
 * area and the action list opens AT THE POINTER — not anchored to a
 * button that may be far from the click. The trick is a virtual
 * anchor: a ref'd zero-size div repositioned to the last pointer
 * coordinates before the surface mounts, so the shared
 * `FloatingSurface` positions against real geometry without a
 * dedicated per-pixel mode. The menu carries the full WAI-ARIA menu
 * contract (roving focus, typeahead, Home/End, Escape), and the
 * native browser menu is suppressed inside the guarded area only —
 * everywhere else the platform menu keeps working (SELFIMPULSE bug 09 —
 * context menus that hijack the whole viewport — designed out).
 */

interface ContextMenuContextValue {
  /** Whether the menu is mounted. */
  open: boolean
  /** Request an open-state transition. */
  setOpen: (open: boolean) => void
  /** Close the menu. */
  close: () => void
  /** The virtual anchor at the last pointer coordinates. */
  anchorRef: React.RefObject<HTMLDivElement | null>
  /** Park the virtual anchor at pointer coordinates, then open. */
  openAt: (point: { x: number; y: number }) => void
  /** Registered item buttons in DOM order. */
  items: Array<HTMLButtonElement>
  /** Register an item node; returns its unregister. */
  registerItem: (node: HTMLButtonElement) => () => void
  /** Highlighted item index, −1 = container focus. */
  activeIndex: number
  /** Move the highlight. */
  setActiveIndex: (index: number) => void
}

const ContextMenuContext = createContext<ContextMenuContextValue | null>(null)

function useContextMenu(): ContextMenuContextValue {
  const context = useContext(ContextMenuContext)
  if (context === null) {
    throw new Error('ContextMenu parts must be rendered inside <ContextMenu>.')
  }
  return context
}

export interface ContextMenuProps {
  /** Controlled open state — while defined, the parent owns it. */
  open?: boolean
  /** Initial open state when uncontrolled. Default: closed. */
  defaultOpen?: boolean
  /** Reports every transition. */
  onOpenChange?: (open: boolean) => void
  children?: React.ReactNode
}

export const ContextMenu = forwardRef<HTMLDivElement, ContextMenuProps>(function ContextMenu(
  { open, defaultOpen = false, onOpenChange, children },
  ref
) {
  const [state, setState] = useControllableState<boolean>({
    value: open,
    defaultValue: defaultOpen,
    onChange: onOpenChange
  })
  const [point, setPoint] = useState<{ x: number; y: number }>({ x: 0, y: 0 })
  const anchorRef = useRef<HTMLDivElement | null>(null)
  const [items, setItems] = useState<Array<HTMLButtonElement>>([])
  const [activeIndex, setActiveIndex] = useState(-1)

  const registerItem = useCallback((node: HTMLButtonElement): (() => void) => {
    setItems((previous) => [...previous, node])
    return () => {
      setItems((previous) => previous.filter((item) => item !== node))
    }
  }, [])

  const close = useCallback((): void => {
    setState(false)
  }, [setState])

  // Park the anchor first, open second — the surface positions against
  // the anchor rect in its mount effect, which runs after this commit.
  const openAt = useCallback(
    (next: { x: number; y: number }): void => {
      setPoint(next)
      setActiveIndex(-1)
      setState(true)
    },
    [setState]
  )

  const contextValue = useMemo<ContextMenuContextValue>(
    () => ({
      open: state,
      setOpen: setState,
      close,
      anchorRef,
      openAt,
      items,
      registerItem,
      activeIndex,
      setActiveIndex
    }),
    [state, setState, close, openAt, items, registerItem, activeIndex]
  )

  return (
    <div ref={ref} data-testid="context-menu" data-state={state ? 'open' : 'closed'} className="contents">
      <ContextMenuContext.Provider value={contextValue}>
        {/* Virtual anchor — zero-size, invisible, moved to the last
            right-click coordinates. The floating surface anchors to it. */}
        <div
          ref={anchorRef}
          aria-hidden="true"
          style={{ position: 'fixed', left: point.x, top: point.y, width: 0, height: 0 }}
        />
        {children}
      </ContextMenuContext.Provider>
    </div>
  )
})

/** Alias of {@link ContextMenu} — the root that owns the open state. */
export const ContextMenuRoot = ContextMenu

/* ------------------------------------------------------------ trigger ---- */

export interface ContextMenuTriggerProps extends HTMLAttributes<HTMLDivElement> {}

export const ContextMenuTrigger = forwardRef<HTMLDivElement, ContextMenuTriggerProps>(
  function ContextMenuTrigger({ onContextMenu, className, children, ...rest }, ref) {
    const { open, openAt } = useContextMenu()

    return (
      <div
        ref={ref}
        data-testid="context-menu-trigger"
        data-state={open ? 'open' : 'closed'}
        onContextMenu={(event) => {
          // The native menu is suppressed inside the guarded area only.
          event.preventDefault()
          onContextMenu?.(event)
          openAt({ x: event.clientX, y: event.clientY })
        }}
        className={cn('block', className)}
        {...rest}
      >
        {children}
      </div>
    )
  }
)

/* ------------------------------------------------------------ content ---- */

export interface ContextMenuContentProps {
  /** Called when the user dismisses via Escape or an outside press. */
  onDismiss?: () => void
  className?: string
  children?: React.ReactNode
}

export const ContextMenuContent = forwardRef<HTMLDivElement, ContextMenuContentProps>(
  function ContextMenuContent({ onDismiss, className, children }, ref) {
    const { open, close, anchorRef, items, activeIndex, setActiveIndex } = useContextMenu()
    const menuRef = useRef<HTMLDivElement | null>(null)
    const typeahead = useTypeahead(open)

    useDismiss({
      open,
      floatingRef: menuRef,
      anchorRef,
      onDismiss: () => {
        close()
        onDismiss?.()
      }
    })

    // Leaving (or re-opening) resets the highlight to the container.
    useLayoutEffect(() => {
      if (!open && activeIndex !== -1) setActiveIndex(-1)
    })

    const labels = useMemo(
      (): Array<string> => items.map((node) => node.textContent ?? ''),
      [items]
    )

    const roving = useRovingTabIndex({
      count: items.length,
      active: Math.max(activeIndex, 0),
      setActive: setActiveIndex,
      horizontal: false,
      loop: true
    })

    // Focus mirrors the highlight: the container when nothing is
    // active, the active item button otherwise.
    useLayoutEffect(() => {
      if (!open) return
      const active = items[activeIndex]
      if (activeIndex >= 0 && active !== undefined) active.focus()
      else menuRef.current?.focus()
    }, [open, items, activeIndex])

    const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
      if (event.key === 'Tab') {
        close()
        return
      }
      if (activeIndex === -1 && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
        event.preventDefault()
        setActiveIndex(items.length === 0 ? -1 : event.key === 'ArrowDown' ? 0 : items.length - 1)
        return
      }
      if (event.key.length === 1 && !event.metaKey && !event.ctrlKey && !event.altKey) {
        const query = typeahead.push(event.key)
        const match = matchTypeahead(labels, query)
        if (match >= 0) {
          event.preventDefault()
          setActiveIndex(match)
        }
        return
      }
      roving.onKeyDown(event)
    }

    return (
      <FloatingSurface
        open={open}
        anchorRef={anchorRef}
        placement="bottom-start"
        offset={2}
        className="min-w-[200px]"
      >
        <div
          ref={(node) => {
            menuRef.current = node
            if (typeof ref === 'function') ref(node)
            else if (ref !== null && ref !== undefined) {
              ;(ref as React.MutableRefObject<HTMLDivElement | null>).current = node
            }
          }}
          role="menu"
          aria-orientation="vertical"
          data-testid="context-menu-content"
          data-state={open ? 'open' : 'closed'}
          tabIndex={-1}
          onKeyDown={handleKeyDown}
          className={cn('flex flex-col py-1.5', className)}
        >
          {children}
        </div>
      </FloatingSurface>
    )
  }
)

/* -------------------------------------------------------------- items ---- */

export interface ContextMenuItemProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  /** Leading glyph slot — a house icon element. */
  leadingIcon?: React.ReactNode
  /** Danger treatment for irreversible actions. */
  destructive?: boolean
  /** Non-interactive item; excluded from selection and typeahead focus. */
  disabled?: boolean
  /** Fires on click or Enter, then the menu closes. */
  onSelect?: () => void
}

export const ContextMenuItem = forwardRef<HTMLButtonElement, ContextMenuItemProps>(
  function ContextMenuItem(
    { leadingIcon, destructive = false, disabled = false, onSelect, onClick, className, children, ...rest },
    forwardedRef
  ) {
    const { items, activeIndex, registerItem, close } = useContextMenu()
    const nodeRef = useRef<HTMLButtonElement | null>(null)
    const index = nodeRef.current !== null ? items.indexOf(nodeRef.current) : -1

    useLayoutEffect(() => {
      const node = nodeRef.current
      if (node === null) return
      return registerItem(node)
    }, [registerItem])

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
        role="menuitem"
        data-testid="context-menu-item"
        data-active={index >= 0 && index === activeIndex ? 'true' : 'false'}
        aria-disabled={disabled ? 'true' : undefined}
        data-disabled={disabled ? 'true' : undefined}
        tabIndex={-1}
        onClick={(event) => {
          onClick?.(event)
          if (disabled) return
          onSelect?.()
          close()
        }}
        className={cn(
          'flex w-full cursor-pointer items-center gap-2.5 px-3 py-1.5 text-left text-[13px] text-ink',
          'transition-colors duration-150 ease-state hover:bg-surface-sunken',
          'focus-visible:outline-none',
          index >= 0 && index === activeIndex && 'bg-surface-sunken',
          destructive && 'text-status-danger',
          disabled && 'pointer-events-none cursor-default opacity-40',
          className
        )}
        {...rest}
      >
        {leadingIcon !== undefined ? (
          <span aria-hidden="true" className="shrink-0 text-ink-faint">
            {leadingIcon}
          </span>
        ) : null}
        <span className="min-w-0 flex-1 truncate">{children}</span>
      </button>
    )
  }
)

/* ------------------------------------------------- labels + separators --- */

export interface ContextMenuLabelProps extends HTMLAttributes<HTMLDivElement> {}

export const ContextMenuLabel = forwardRef<HTMLDivElement, ContextMenuLabelProps>(
  function ContextMenuLabel({ className, children, ...rest }, ref) {
    return (
      <div
        ref={ref}
        data-testid="context-menu-label"
        className={cn(
          'px-3 pb-1 pt-2 font-mono text-[10px] uppercase tracking-[0.14em] text-ink-faint',
          className
        )}
        {...rest}
      >
        {children}
      </div>
    )
  }
)

export interface ContextMenuSeparatorProps extends HTMLAttributes<HTMLDivElement> {}

export const ContextMenuSeparator = forwardRef<HTMLDivElement, ContextMenuSeparatorProps>(
  function ContextMenuSeparator({ className, ...rest }, ref) {
    return (
      <div
        ref={ref}
        role="separator"
        data-testid="context-menu-separator"
        className={cn('mx-2 my-1 h-px shrink-0 bg-line', className)}
        {...rest}
      />
    )
  }
)
