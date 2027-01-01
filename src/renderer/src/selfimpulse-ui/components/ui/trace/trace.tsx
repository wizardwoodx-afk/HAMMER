import { forwardRef, useState, type ReactNode } from 'react'
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion'
import { cn } from '../../../lib/cn'

/**
 * SelfImpulse — Trace.
 *
 * The run timeline. A vertical hairline spine, one dot per entry whose
 * fill encodes the span's status (running pulses in the accent,
 * complete is solid ink, error is danger, pending is a hollow ring),
 * mono micro telemetry beside each title, and nested groups that
 * indent with their own mini spine. Two doors into the same surface:
 * compose `<Trace>/<TraceEntry>/<TraceGroup>` by hand, or hand
 * `<TraceTimeline>` a span tree. Bodies over the fold collapse behind
 * 'Show more' so a deep trace never becomes a wall — the SELFIMPULSE bug
 * where a run's timeline is unusable mid-flight is designed out by
 * status-first dots and folded bodies.
 *
 * The spine's `pl-5` lives on the entries (not the Trace root) so
 * each entry's dot can center on the spine at `left-[-5px]` — net
 * geometry identical to a padded root, dots exactly on the hairline.
 */

/** Lifecycle of a trace span. */
export type TraceStatus = 'pending' | 'running' | 'complete' | 'error'

const DOT_CLASS: Record<TraceStatus, string> = {
  running: 'bg-accent animate-pulse',
  complete: 'bg-ink',
  error: 'bg-status-danger',
  pending: 'border border-line bg-canvas'
}

/** Telemetry-style token count: `1.2k`, never `1200`. */
export function formatTokens(value: number): string {
  if (value < 1000) return String(value)
  const k = value / 1000
  const rounded = k >= 10 ? Math.round(k) : Math.round(k * 10) / 10
  return `${rounded}k`
}

/* ---------------------------------------------------------------- spine ---- */

export interface TraceProps {
  /** TraceEntry / TraceGroup children, one per row. */
  children?: ReactNode
  /** Layout-only class pass-through. */
  className?: string
}

/** The vertical spine every entry hangs from. */
export const Trace = forwardRef<HTMLDivElement, TraceProps>(function Trace(
  { children, className },
  ref
) {
  return (
    <div ref={ref} data-testid="trace" className={cn('flex flex-col border-l border-line', className)}>
      {children}
    </div>
  )
})

/* --------------------------------------------------------------- entry ----- */

export interface TraceEntryProps {
  /** Span title, 13px medium. */
  title: string
  /** Lifecycle; drives the dot fill. Default 'complete'. */
  status?: TraceStatus
  /** Span duration in ms, rendered as '+120ms'. */
  duration?: number
  /** Token count, rendered as '1.2k tok'. */
  tokens?: number
  /** Collapse the body behind a 'Show more' toggle. */
  expandable?: boolean
  /** Initial body state for expandable entries. Default: collapsed. */
  defaultExpanded?: boolean
  /** Body content — telemetry, nested groups, anything. */
  children?: ReactNode
  /** Layout-only class pass-through. */
  className?: string
}

export const TraceEntry = forwardRef<HTMLDivElement, TraceEntryProps>(function TraceEntry(
  { title, status = 'complete', duration, tokens, expandable = false, defaultExpanded = false, children, className },
  ref
) {
  const reduced = useReducedMotion() ?? false
  const [expanded, setExpanded] = useState(defaultExpanded)
  const showBody = !expandable || expanded

  return (
    <div ref={ref} data-testid="trace-entry" data-status={status} className={cn('relative pl-5 pb-4 last:pb-0', className)}>
      <span
        aria-hidden="true"
        data-testid="trace-entry-dot"
        data-status={status}
        className={cn('absolute left-[-5px] top-[3px] h-[10px] w-[10px] rounded-pill', DOT_CLASS[status])}
      />
      <p className="text-[13px] font-medium text-ink">{title}</p>
      {duration !== undefined || tokens !== undefined ? (
        <p data-testid="trace-entry-meta" className="mt-0.5 font-mono text-[10px] uppercase tracking-[0.14em] text-ink-faint tabular-nums">
          {duration !== undefined ? `+${duration}ms` : null}
          {duration !== undefined && tokens !== undefined ? ' · ' : null}
          {tokens !== undefined ? `${formatTokens(tokens)} tok` : null}
        </p>
      ) : null}
      {expandable ? (
        <button
          type="button"
          data-testid="trace-entry-toggle"
          data-state={expanded ? 'open' : 'closed'}
          aria-expanded={expanded}
          onClick={(): void => {
            setExpanded((previous) => !previous)
          }}
          className={cn(
            'mt-1 inline-flex h-6 cursor-pointer items-center rounded-sm px-2',
            'font-mono text-[10px] uppercase tracking-[0.14em] text-ink-muted',
            'transition-colors duration-150 ease-state hover:bg-surface-sunken hover:text-ink',
            'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60'
          )}
        >
          {expanded ? 'Show less' : 'Show more'}
        </button>
      ) : null}
      {showBody && children !== undefined ? (
        expandable ? (
          <AnimatePresence initial={false}>
            <motion.div
              key="trace-entry-body"
              initial={{ height: 0, opacity: 0 }}
              animate={{ height: 'auto', opacity: 1 }}
              transition={
                reduced
                  ? { duration: 0 }
                  : { height: { type: 'spring', stiffness: 360, damping: 36 }, opacity: { duration: 0.18 } }
              }
              className="overflow-hidden"
            >
              <div className="pt-2 text-[12.5px] leading-[1.6] text-ink-secondary">{children}</div>
            </motion.div>
          </AnimatePresence>
        ) : (
          <div className="pt-1.5 text-[12.5px] leading-[1.6] text-ink-secondary">{children}</div>
        )
      ) : null}
    </div>
  )
})

/* --------------------------------------------------------------- group ----- */

export interface TraceGroupProps {
  /** TraceEntry (or nested TraceGroup) children. */
  children?: ReactNode
  /** Layout-only class pass-through. */
  className?: string
}

/** A nested branch of the run: indented, with its own mini spine. */
export const TraceGroup = forwardRef<HTMLDivElement, TraceGroupProps>(function TraceGroup(
  { children, className },
  ref
) {
  return (
    <div
      ref={ref}
      data-testid="trace-group"
      className={cn('ml-5 flex flex-col border-l border-line pb-4 last:pb-0', className)}
    >
      {children}
    </div>
  )
})

/* ------------------------------------------------------------ timeline ---- */

/** One node of the run's span tree. */
export interface TraceSpan {
  /** Stable identity. */
  id: string
  /** Span label. */
  label: string
  /** Epoch-ms start — orders and identifies spans for callers. */
  startedAt: number
  /** Span duration in ms. */
  duration?: number
  /** Tokens consumed by the span. */
  tokens?: number
  /** Lifecycle; drives the dot fill. */
  status: TraceStatus
  /** Child spans, rendered as a nested group. */
  children?: TraceSpan[]
}

export interface TraceTimelineProps {
  /** The span tree (top-level spans render in order). */
  spans: TraceSpan[]
  /** Whether spans with children start expanded. Default: true. */
  defaultExpanded?: boolean
  /** Layout-only class pass-through on the spine root. */
  className?: string
}

/** Renders a span tree through the composed Trace parts. */
export function TraceTimeline({ spans, defaultExpanded = true, className }: TraceTimelineProps): ReactNode {
  return (
    <Trace data-testid="trace-timeline" className={className}>
      {spans.map((span) => (
        <SpanNode key={span.id} span={span} defaultExpanded={defaultExpanded} />
      ))}
    </Trace>
  )
}

function SpanNode({ span, defaultExpanded }: { span: TraceSpan; defaultExpanded: boolean }): ReactNode {
  const hasChildren = span.children !== undefined && span.children.length > 0
  return (
    <TraceEntry
      title={span.label}
      status={span.status}
      duration={span.duration}
      tokens={span.tokens}
      expandable={hasChildren}
      defaultExpanded={defaultExpanded}
    >
      {hasChildren ? (
        <TraceGroup>
          {span.children?.map((child) => (
            <SpanNode key={child.id} span={child} defaultExpanded={defaultExpanded} />
          ))}
        </TraceGroup>
      ) : null}
    </TraceEntry>
  )
}

/* -------------------------------------------------------------- summary ---- */

export interface TraceSummaryProps {
  /** The span tree to total (same shape the timeline renders). */
  spans: TraceSpan[]
  /** Layout-only class pass-through. */
  className?: string
}

/** Depth-first flatten of a span tree. */
function flattenSpans(spans: TraceSpan[]): TraceSpan[] {
  const out: TraceSpan[] = []
  const walk = (nodes: TraceSpan[]): void => {
    for (const node of nodes) {
      out.push(node)
      if (node.children !== undefined) walk(node.children)
    }
  }
  walk(spans)
  return out
}

/** Mono run totals: span count, summed duration, summed tokens. */
export function TraceSummary({ spans, className }: TraceSummaryProps): ReactNode {
  const flat = flattenSpans(spans)
  const totalDuration = flat.reduce((sum, span) => sum + (span.duration ?? 0), 0)
  const totalTokens = flat.reduce((sum, span) => sum + (span.tokens ?? 0), 0)

  return (
    <div
      data-testid="trace-summary"
      className={cn(
        'flex flex-wrap items-baseline gap-x-3 gap-y-1',
        'font-mono text-[10px] uppercase tracking-[0.14em] text-ink-faint tabular-nums',
        className
      )}
    >
      <span>{flat.length} spans</span>
      <span aria-hidden="true">·</span>
      <span>+{totalDuration}ms</span>
      <span aria-hidden="true">·</span>
      <span>{formatTokens(totalTokens)} tok</span>
    </div>
  )
}
