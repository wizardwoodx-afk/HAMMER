import {
  createContext,
  forwardRef,
  useCallback,
  useContext,
  useId,
  useMemo,
  useRef,
  type HTMLAttributes
} from 'react'
import { cn } from '../../../lib/cn'
import { useControllableState } from '../../../hooks/use-controllable-state'
import { useHoverIntent } from '../../../hooks/use-hover-intent'
import { FloatingSurface, useDismiss } from '../../_shared'
import type { Placement } from '../../_shared'
import { Avatar } from '../avatar'
import type { AvatarStatus } from '../avatar'

/**
 * SelfImpulse — HoverCard.
 *
 * The preview card that floats beside an inline mention: it opens on
 * hover *intent* (a resting pointer, not a passing one) and on
 * keyboard focus, and closes on leave, blur or Escape — the full
 * pointer + keyboard parity contract. Touch never opens it: a tap
 * marks the trigger as touch-sourced and both entry paths are
 * suppressed, so mobile users never meet a sticky card they cannot
 * dismiss (SELFIMPULSE bug 05 — hover traps on touch — designed out).
 */

/** Taps suppress hover/focus opening for this long, ms. */
const TOUCH_SUPPRESS_MS = 500

interface HoverCardContextValue {
  /** Whether the card is mounted. */
  open: boolean
  /** Request an open-state transition. */
  setOpen: (open: boolean) => void
  /** The trigger node — also the positioning anchor. */
  anchorRef: React.RefObject<HTMLElement | null>
  /** The card node — guards focus moves into the card. */
  contentRef: React.RefObject<HTMLDivElement | null>
  /** Wired to the card's aria-labelledby by the name heading. */
  nameId: string
  /** Record a touch press on the trigger. */
  markTouch: () => void
  /** Whether a touch press happened within the suppression window. */
  isTouch: () => boolean
}

const HoverCardContext = createContext<HoverCardContextValue | null>(null)

function useHoverCard(): HoverCardContextValue {
  const context = useContext(HoverCardContext)
  if (context === null) {
    throw new Error('HoverCard parts must be rendered inside <HoverCard>.')
  }
  return context
}

export interface HoverCardProps {
  /** Controlled open state — while defined, the parent owns it. */
  open?: boolean
  /** Initial open state when uncontrolled. Default: closed. */
  defaultOpen?: boolean
  /** Reports every transition. */
  onOpenChange?: (open: boolean) => void
  /** Rest time before hover entry opens the card. Default 100 ms. */
  openDelay?: number
  /** Grace period after the pointer leaves. Default 150 ms. */
  closeDelay?: number
  className?: string
  children?: React.ReactNode
}

export const HoverCard = forwardRef<HTMLDivElement, HoverCardProps>(function HoverCard(
  { open, defaultOpen = false, onOpenChange, openDelay = 100, closeDelay = 150, className, children },
  ref
) {
  const [state, setState] = useControllableState<boolean>({
    value: open,
    defaultValue: defaultOpen,
    onChange: onOpenChange
  })
  const contentRef = useRef<HTMLDivElement | null>(null)
  const touchAtRef = useRef<number>(Number.NEGATIVE_INFINITY)
  const nameId = `si-hover-card-name-${useId()}`

  const markTouch = useCallback((): void => {
    touchAtRef.current = Date.now()
  }, [])
  const isTouch = useCallback((): boolean => Date.now() - touchAtRef.current < TOUCH_SUPPRESS_MS, [])

  // Intent ref doubles as the positioning anchor — one node, one geometry.
  const { ref: anchorRef } = useHoverIntent<HTMLElement>(
    {
      onEnter: (): void => {
        if (!isTouch()) setState(true)
      },
      onLeave: (): void => setState(false)
    },
    { enterDelay: openDelay, leaveDelay: closeDelay }
  )

  const contextValue = useMemo<HoverCardContextValue>(
    () => ({
      open: state,
      setOpen: setState,
      anchorRef,
      contentRef,
      nameId,
      markTouch,
      isTouch
    }),
    [state, setState, anchorRef, nameId, markTouch, isTouch]
  )

  return (
    <div
      ref={ref}
      data-testid="hover-card"
      data-state={state ? 'open' : 'closed'}
      className={cn('inline-block', className)}
    >
      <HoverCardContext.Provider value={contextValue}>{children}</HoverCardContext.Provider>
    </div>
  )
})

/* ------------------------------------------------------------ trigger ---- */

export interface HoverCardTriggerProps extends HTMLAttributes<HTMLSpanElement> {}

export const HoverCardTrigger = forwardRef<HTMLSpanElement, HoverCardTriggerProps>(
  function HoverCardTrigger({ className, children, onPointerDown, onFocus, onBlur, ...rest }, ref) {
    const { open, setOpen, anchorRef, contentRef, markTouch, isTouch } = useHoverCard()

    return (
      <span
        ref={(node) => {
          anchorRef.current = node
          if (typeof ref === 'function') ref(node)
          else if (ref !== null && ref !== undefined) {
            ;(ref as React.MutableRefObject<HTMLSpanElement | null>).current = node
          }
        }}
        data-testid="hover-card-trigger"
        data-state={open ? 'open' : 'closed'}
        onPointerDown={(event) => {
          if (event.pointerType === 'touch') markTouch()
          onPointerDown?.(event)
        }}
        onFocus={(event) => {
          if (!isTouch()) setOpen(true)
          onFocus?.(event)
        }}
        onBlur={(event) => {
          const next = event.relatedTarget
          if (next instanceof Node && event.currentTarget.contains(next)) return
          if (next instanceof Node && contentRef.current?.contains(next) === true) return
          setOpen(false)
          onBlur?.(event)
        }}
        className={cn('inline-flex', className)}
        {...rest}
      >
        {children}
      </span>
    )
  }
)

/* ------------------------------------------------------------ content ---- */

export interface HoverCardContentProps {
  /** Identity name — seeds the Avatar, the heading and its id. */
  name: string
  /** Square image for the Avatar; falls back to initials. */
  src?: string
  /** Presence dot on the Avatar shoulder. */
  status?: AvatarStatus
  /** One-line identity meta under the name (role, handle…). */
  meta?: string
  /** Preferred placement beside the trigger. Default 'right'. */
  placement?: Placement
  className?: string
  children?: React.ReactNode
}

export const HoverCardContent = forwardRef<HTMLDivElement, HoverCardContentProps>(
  function HoverCardContent({ name, src, status, meta, placement = 'right', className, children }, ref) {
    const { open, setOpen, anchorRef, contentRef, nameId } = useHoverCard()

    // Escape closes; dismissal by outside press is left to leave/blur —
    // the card already follows the pointer away from the trigger.
    useDismiss({
      open,
      floatingRef: contentRef,
      anchorRef,
      onDismiss: (): void => setOpen(false),
      outsidePress: false
    })

    return (
      <FloatingSurface
        open={open}
        anchorRef={anchorRef}
        placement={placement}
        offset={10}
        className="w-64 max-w-[min(288px,88vw)]"
      >
        <div
          ref={(node) => {
            contentRef.current = node
            if (typeof ref === 'function') ref(node)
            else if (ref !== null && ref !== undefined) {
              ;(ref as React.MutableRefObject<HTMLDivElement | null>).current = node
            }
          }}
          role="dialog"
          aria-labelledby={nameId}
          data-testid="hover-card-content"
          data-state={open ? 'open' : 'closed'}
          className={cn('flex flex-col gap-3 p-4', className)}
        >
          <div className="flex items-center gap-3">
            <Avatar name={name} src={src} status={status} size="lg" />
            <div className="min-w-0">
              <h3
                id={nameId}
                data-testid="hover-card-name"
                className="truncate text-[13px] font-medium leading-tight text-ink"
              >
                {name}
              </h3>
              {meta !== undefined ? (
                <p
                  data-testid="hover-card-meta"
                  className="mt-0.5 truncate text-[11.5px] leading-tight text-ink-muted"
                >
                  {meta}
                </p>
              ) : null}
            </div>
          </div>
          {children !== undefined ? (
            <div
              data-testid="hover-card-body"
              className="text-[12.5px] leading-[1.6] text-ink-secondary"
            >
              {children}
            </div>
          ) : null}
        </div>
      </FloatingSurface>
    )
  }
)
