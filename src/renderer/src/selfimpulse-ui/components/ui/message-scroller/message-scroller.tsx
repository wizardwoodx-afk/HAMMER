import {
  Children,
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type ReactNode
} from 'react'
import { motion, useReducedMotion } from 'framer-motion'
import { cn } from '../../../lib/cn'
import { useScrollInfo } from '../../../hooks/use-scroll-info'
import { ChevronDownIcon } from '../../icons'
import { Badge } from '../badge'

/**
 * SelfImpulse — MessageScroller.
 *
 * The transcript viewport. It pins to the latest turn but never
 * yanks the reader: new messages auto-follow only while the user is
 * within 120px of the bottom, and once they scroll up, arrivals
 * increment a "Jump to latest" pill instead of stealing the scroll
 * position — the SELFIMPULSE bug where a streaming transcript rips the
 * console out from under a back-reading user is designed out by
 * telemetry-gated following.
 */

/** The imperative surface exposed through the ref. */
export interface MessageScrollerHandle {
  /** Smooth-scroll to the latest turn and clear the jump counter. */
  scrollToBottom: () => void
}

/** How close to the bottom (px) auto-following stays armed. */
const FOLLOW_THRESHOLD_PX = 120

export interface MessageScrollerProps {
  /** Transcript turns; arrival order is the render order. */
  children?: ReactNode
  /** Layout-only class pass-through. */
  className?: string
}

export const MessageScroller = forwardRef<MessageScrollerHandle, MessageScrollerProps>(
  function MessageScroller({ children, className }, ref) {
    const reduced = useReducedMotion() ?? false
    const { ref: viewportRef, info } = useScrollInfo<HTMLDivElement>(FOLLOW_THRESHOLD_PX)
    const [jumpCount, setJumpCount] = useState(0)
    const turnCount = Children.count(children)

    // The scroll effect reads the latest telemetry without re-running
    // on every scroll event.
    const infoRef = useRef(info)
    infoRef.current = info

    const follow = useCallback(
      (behavior: 'auto' | 'smooth'): void => {
        const node = viewportRef.current
        setJumpCount(0)
        if (node === null) return
        if (typeof node.scrollTo === 'function') {
          node.scrollTo({
            top: node.scrollHeight,
            behavior: behavior === 'smooth' && !reduced ? 'smooth' : 'auto'
          })
        } else {
          node.scrollTop = node.scrollHeight
        }
      },
      [viewportRef, reduced]
    )

    const scrollToBottom = useCallback((): void => {
      follow('smooth')
    }, [follow])

    useImperativeHandle(ref, (): MessageScrollerHandle => ({ scrollToBottom }), [scrollToBottom])

    // Arrival gate: follow when the reader is at the bottom, otherwise
    // count the miss. The first run (mount) always follows — instantly,
    // no choreography — a fresh transcript opens on the latest turn.
    const mountedRef = useRef(false)
    useEffect((): void => {
      const instant = !mountedRef.current
      mountedRef.current = true
      if (infoRef.current.atBottom) {
        follow(instant ? 'auto' : 'smooth')
        return
      }
      setJumpCount((previous) => previous + 1)
      // `turnCount` is the arrival signal — the only dependency.
    }, [turnCount, follow])

    // Catching back up by hand clears the counter too.
    useEffect((): void => {
      if (info.atBottom) setJumpCount(0)
    }, [info.atBottom])

    return (
      <div
        data-testid="message-scroller"
        data-jump-count={jumpCount}
        className={cn('relative flex min-h-0 w-full flex-1 flex-col', className)}
      >
        <div
          ref={viewportRef}
          data-testid="message-scroller-viewport"
          className="min-h-0 flex-1 overflow-y-auto"
        >
          {children}
        </div>
        {jumpCount > 0 ? (
          <motion.button
            type="button"
            data-testid="jump-to-latest"
            data-count={jumpCount}
            onClick={scrollToBottom}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{ duration: reduced ? 0 : 0.16, ease: [0.16, 1, 0.3, 1] }}
            className={cn(
              'absolute bottom-4 left-1/2 -translate-x-1/2',
              'inline-flex cursor-pointer items-center gap-2 rounded-pill border border-line-strong',
              'bg-surface-raised px-3 py-1.5 text-[12px] font-medium text-ink',
              'shadow-[0_8px_24px_-8px_rgb(0_0_0/0.24)]',
              'transition-colors duration-150 ease-state hover:bg-surface',
              'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60 focus-visible:ring-offset-2 focus-visible:ring-offset-canvas'
            )}
          >
            <Badge variant="accent" size="sm">
              {jumpCount}
            </Badge>
            <span>Jump to latest</span>
            <span aria-hidden="true" className="text-ink-faint">
              <ChevronDownIcon size={13} />
            </span>
          </motion.button>
        ) : null}
      </div>
    )
  }
)
