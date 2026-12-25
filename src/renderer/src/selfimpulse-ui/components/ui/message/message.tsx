import { forwardRef, useState, type ReactNode } from 'react'
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion'
import { cn } from '../../../lib/cn'
import { RefreshIcon } from '../../icons'

/**
 * SelfImpulse — Message.
 *
 * The transcript entry. Four voices that never share shape: user turns
 * sit right on the accent-soft wash with a squared top-right corner,
 * agent turns sit left on the surface with a hairline and a squared
 * top-left, system notes are centered micro-mono asides, and tool
 * calls are a full column with a mono header strip (name, status dot,
 * duration) and a body that collapses past six lines. A transcript
 * built from these is scannable by silhouette alone — the SELFIMPULSE bug
 * where every turn is an identical card is designed out by voice.
 *
 * MessageActions is the quiet hover-revealed tool row (refresh /
 * regenerate). Copy is deliberately omitted: the icon inventory has no
 * fitting glyph, and a copy button that looks like refresh (or vice
 * versa) is worse than none.
 */

/** The four transcript voices. */
export type MessageVariant = 'user' | 'agent' | 'system' | 'tool'

/** Lifecycle of a tool call. */
export type ToolStatus = 'running' | 'complete' | 'error'

/** Lines of tool body shown before the 'Show more' affordance. */
const TOOL_PREVIEW_LINES = 6

const TOOL_DOT_CLASS: Record<ToolStatus, string> = {
  running: 'bg-accent animate-pulse',
  complete: 'bg-status-success',
  error: 'bg-status-danger'
}

export interface MessageProps {
  /** The speaker voice. */
  variant: MessageVariant
  /** Speaker name for the user / agent header strip. */
  sender?: string
  /** Timestamp, rendered in mono tabular figures. */
  timestamp?: string
  /** Model identifier, agent header strip only. */
  model?: string
  /** Streaming marker (agent only): blinking cursor block after the body. */
  streaming?: boolean
  /** Tool-call status (tool only), drives the header status dot. */
  status?: ToolStatus
  /** Tool-call duration, already formatted ('240ms'); tool header only. */
  duration?: string
  /** Body; a string renders pre-wrapped at 13px / 1.65. */
  children?: ReactNode
  /** Layout-only class pass-through. */
  className?: string
}

export const Message = forwardRef<HTMLDivElement, MessageProps>(function Message(
  { variant, sender, timestamp, model, streaming = false, status, duration, children, className },
  ref
) {
  if (variant === 'system') {
    return (
      <div ref={ref} data-testid="message" data-variant="system" className={cn('group flex w-full justify-center py-1', className)}>
        <p className="text-center font-mono text-[10px] uppercase tracking-[0.14em] text-ink-faint">
          {children}
        </p>
      </div>
    )
  }

  if (variant === 'tool') {
    return (
      <div ref={ref} data-testid="message" data-variant="tool" className={cn('group flex w-full justify-start', className)}>
        <ToolColumn status={status} duration={duration} name={sender}>{children}</ToolColumn>
      </div>
    )
  }

  const isUser = variant === 'user'
  return (
    <div
      ref={ref}
      data-testid="message"
      data-variant={variant}
      data-streaming={streaming ? 'true' : undefined}
      className={cn('group flex w-full', isUser ? 'justify-end' : 'justify-start', className)}
    >
      <div
        data-testid="message-panel"
        className={cn(
          'flex min-w-0 max-w-[75%] flex-col gap-1 px-3.5 py-2.5',
          isUser
            ? 'rounded-lg rounded-tr-xs border border-transparent bg-accent-soft'
            : 'rounded-lg rounded-tl-xs border border-line bg-surface'
        )}
      >
        {sender !== undefined || timestamp !== undefined || model !== undefined ? (
          <div data-testid="message-header" className="flex items-baseline gap-2">
            {sender !== undefined ? (
              <span className="text-[11.5px] font-medium text-ink-secondary">{sender}</span>
            ) : null}
            {model !== undefined ? (
              <span className="font-mono text-[10px] text-ink-faint">{model}</span>
            ) : null}
            {timestamp !== undefined ? (
              <span className="font-mono text-[10px] tabular-nums text-ink-faint">{timestamp}</span>
            ) : null}
          </div>
        ) : null}
        <div className="min-w-0">
          {typeof children === 'string' ? (
            <p className="whitespace-pre-wrap break-words text-[13px] leading-[1.65] text-ink">
              {children}
              {streaming ? <StreamingCursor /> : null}
            </p>
          ) : (
            children
          )}
        </div>
      </div>
    </div>
  )
})

/** The blinking block that marks a turn still being written. */
function StreamingCursor(): ReactNode {
  return (
    <span
      data-testid="message-cursor"
      aria-hidden="true"
      className="ml-0.5 inline-block h-[14px] w-[7px] translate-y-[2px] bg-accent animate-pulse"
    />
  )
}

/* ------------------------------------------------------------ tool body ---- */

interface ToolColumnProps {
  /** Tool name, shown in the header strip. */
  name?: string
  /** Tool-call status; drives the header status dot. */
  status?: ToolStatus
  /** Formatted duration ('240ms'). */
  duration?: string
  children?: ReactNode
}

function ToolColumn({ name, status = 'complete', duration, children }: ToolColumnProps): ReactNode {
  const reduced = useReducedMotion() ?? false
  const [expanded, setExpanded] = useState(false)
  const lines = typeof children === 'string' ? children.replace(/\n$/, '').split('\n') : null
  const collapsible = lines !== null && lines.length > TOOL_PREVIEW_LINES

  return (
    <div
      data-testid="message-tool"
      className="flex w-full min-w-0 max-w-[75%] flex-col rounded-lg border border-line bg-surface"
    >
      <div
        data-testid="message-tool-header"
        data-status={status}
        className="flex items-center gap-2 border-b border-line px-3 py-1.5"
      >
        <span
          aria-hidden="true"
          data-testid="message-tool-dot"
          className={cn('h-1.5 w-1.5 shrink-0 rounded-pill', TOOL_DOT_CLASS[status])}
        />
        <span className="min-w-0 truncate font-mono text-[11px] text-ink">{name ?? 'tool'}</span>
        {duration !== undefined ? (
          <span className="shrink-0 font-mono text-[10px] tabular-nums text-ink-faint">· {duration}</span>
        ) : null}
      </div>
      <div className="min-w-0 px-3 py-2.5">
        {lines !== null ? (
          <>
            <pre
              data-testid="message-tool-body"
              className="m-0 whitespace-pre-wrap break-words font-mono text-[12px] leading-[1.6] text-ink-secondary"
            >
              {(collapsible ? lines.slice(0, TOOL_PREVIEW_LINES) : lines).join('\n')}
            </pre>
            <AnimatePresence initial={false}>
              {collapsible && expanded ? (
                <motion.div
                  key="tool-extras"
                  initial={{ height: 0, opacity: 0 }}
                  animate={{ height: 'auto', opacity: 1 }}
                  exit={{ height: 0, opacity: 0 }}
                  transition={
                    reduced
                      ? { duration: 0 }
                      : { height: { type: 'spring', stiffness: 360, damping: 36 }, opacity: { duration: 0.18 } }
                  }
                  className="overflow-hidden"
                >
                  {/* Only the hidden lines live in the animated region —
                      the six-line preview above never reflows. */}
                  <pre
                    data-testid="message-tool-extras"
                    className="m-0 whitespace-pre-wrap break-words font-mono text-[12px] leading-[1.6] text-ink-secondary"
                  >
                    {lines.slice(TOOL_PREVIEW_LINES).join('\n')}
                  </pre>
                </motion.div>
              ) : null}
            </AnimatePresence>
            {collapsible ? (
              <button
                type="button"
                data-testid="message-tool-toggle"
                data-state={expanded ? 'open' : 'closed'}
                aria-expanded={expanded}
                onClick={(): void => {
                  setExpanded((previous) => !previous)
                }}
                className={cn(
                  'mt-1.5 inline-flex h-6 cursor-pointer items-center rounded-sm px-2',
                  'font-mono text-[10px] uppercase tracking-[0.14em] text-ink-secondary',
                  'transition-colors duration-150 ease-state hover:bg-surface-sunken hover:text-ink',
                  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60'
                )}
              >
                {expanded ? 'Show less' : 'Show more'}
              </button>
            ) : null}
          </>
        ) : (
          children
        )}
      </div>
    </div>
  )
}

/* --------------------------------------------------------------- actions --- */

export interface MessageActionsProps {
  /** Regenerate / reactivate the turn. Omit to render nothing. */
  onReactivate?: () => void
  /** Layout-only class pass-through. */
  className?: string
}

/**
 * `<MessageActions>` — hover-revealed ghost icon row for a turn. The
 * reveal keys off the ancestor `.group` (any Message root). Copy is
 * intentionally absent — see the family note above.
 */
export const MessageActions = forwardRef<HTMLDivElement, MessageActionsProps>(
  function MessageActions({ onReactivate, className }, ref) {
    if (onReactivate === undefined) return null
    return (
      <div
        ref={ref}
        data-testid="message-actions"
        className={cn(
          'flex items-center gap-1 opacity-0 transition-opacity duration-150 ease-state',
          'group-hover:opacity-100 focus-within:opacity-100',
          className
        )}
      >
        <button
          type="button"
          aria-label="Regenerate"
          data-testid="message-reactivate"
          onClick={onReactivate}
          className={cn(
            'inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-sm text-ink-faint',
            'transition-colors duration-150 ease-state hover:bg-surface-sunken hover:text-ink',
            'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60'
          )}
        >
          <RefreshIcon size={13} />
        </button>
      </div>
    )
  }
)
