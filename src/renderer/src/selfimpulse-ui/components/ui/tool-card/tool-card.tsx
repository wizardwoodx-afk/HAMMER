import { forwardRef, useId } from 'react'
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion'
import { cn } from '../../../lib/cn'
import { useControllableState } from '../../../hooks/use-controllable-state'
import { ChevronDownIcon, XIcon } from '../../icons'
import { ToolFallback } from '../agent-ui/agent-ui'
import type { AgentActionStatus } from '../agent-ui/registry'

/**
 * SelfImpulse — ToolCallCard.
 *
 * The generic chrome around one tool call: a mono header strip (tool
 * name, semantic status dot, tabular-nums elapsed, optional cancel)
 * with the arguments and result folded behind the house disclosure
 * animation. It is the structured sibling of the Agent-UI layer —
 * when a call has no registered renderer, `AgentUiRenderer` draws
 * `ToolFallback`; when a host wants the full folded inspector instead,
 * it draws this. The two share the fallback's preview vocabulary: record
 * arguments render as a mono key/value grid, raw payloads (strings,
 * arrays, nested values) render through the embedded `<ToolFallback>`
 * preview pane so nothing ever shows up as `[object Object]`.
 *
 * The header is a disclosure button with the full WAI-ARIA contract
 * (`aria-expanded` / `aria-controls`) and the cancel control sits
 * OUTSIDE the toggle — a button inside a button is invalid HTML and
 * the SELFIMPULSE bug where canceling a call also collapses it is designed
 * out by construction. A card with neither args nor result renders a
 * header-only row with no disclosure semantics at all.
 */

/** Lifecycle of the call; drives the header dot and cancel visibility. */
export type ToolCallStatus = AgentActionStatus

const STATUS_DOT_CLASS: Record<ToolCallStatus, string> = {
  running: 'bg-accent',
  succeeded: 'bg-status-success',
  failed: 'bg-status-danger'
}

/** `isRecord` — the grid renders plain objects only; everything else preview. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Compact mono value for a grid cell — strings raw, everything else JSON. */
function formatToolValue(value: unknown): string {
  if (typeof value === 'string') return value
  try {
    return JSON.stringify(value) ?? 'null'
  } catch {
    return String(value)
  }
}

/** Full payload text for the result pane — 2-space JSON, strings as-is. */
function formatToolPayload(value: unknown): string {
  if (typeof value === 'string') return value
  try {
    return JSON.stringify(value, null, 2) ?? 'null'
  } catch {
    return String(value)
  }
}

export interface ToolCallCardProps {
  /** Tool name, mono in the header strip. */
  tool: string
  /** Tool arguments — records render as a key/value grid, raw values as the shared preview pane. */
  args?: unknown
  /** Result payload — strings render as-is, anything else pretty JSON. */
  result?: unknown
  /** Lifecycle of the call; drives the header dot and the cancel affordance. */
  status: ToolCallStatus
  /** Elapsed milliseconds, mono tabular figures in the header. */
  elapsedMs?: number
  /** Cancel affordance — rendered only while `status` is 'running'. Omit to hide. */
  onCancel?: () => void
  /** Controlled open state of the args/result body. */
  open?: boolean
  /** Initial open state when uncontrolled. Default: collapsed. */
  defaultOpen?: boolean
  /** Reports every open-state change. */
  onOpenChange?: (open: boolean) => void
  /** Layout-only class pass-through. */
  className?: string
}

export const ToolCallCard = forwardRef<HTMLDivElement, ToolCallCardProps>(function ToolCallCard(
  {
    tool,
    args,
    result,
    status,
    elapsedMs,
    onCancel,
    open,
    defaultOpen = false,
    onOpenChange,
    className
  },
  ref
) {
  const reduced = useReducedMotion() ?? false
  const [isOpen, setIsOpen] = useControllableState<boolean>({
    value: open,
    defaultValue: defaultOpen,
    onChange: onOpenChange
  })
  const triggerId = `si-tool-card-${useId()}`
  const contentId = `si-tool-card-content-${useId()}`

  const hasArgs = args !== undefined
  const hasResult = result !== undefined
  const hasBody = hasArgs || hasResult
  const argsEntries = isRecord(args) ? Object.entries(args) : []
  const useGrid = argsEntries.length > 0

  const dot = (
    <span
      aria-hidden="true"
      data-testid="tool-card-dot"
      data-status={status}
      className={cn(
        'h-1.5 w-1.5 shrink-0 rounded-pill',
        STATUS_DOT_CLASS[status],
        status === 'running' && !reduced && 'animate-pulse'
      )}
    />
  )
  const name = (
    <span data-testid="tool-card-name" className="min-w-0 truncate font-mono text-[11px] text-ink">
      {tool}
    </span>
  )
  const elapsed =
    elapsedMs !== undefined ? (
      <span
        data-testid="tool-card-elapsed"
        className="shrink-0 font-mono text-[10px] tabular-nums text-ink-faint"
      >
        · {Math.max(0, Math.round(elapsedMs))}ms
      </span>
    ) : null

  return (
    <div
      ref={ref}
      data-testid="tool-card"
      data-status={status}
      data-state={isOpen ? 'open' : 'closed'}
      className={cn('w-full min-w-0 rounded-lg border border-line bg-surface', className)}
    >
      <div
        data-testid="tool-card-header"
        data-status={status}
        className={cn('flex items-center gap-2 px-3 py-1.5', hasBody && 'border-b border-line')}
      >
        {hasBody ? (
          <button
            type="button"
            id={triggerId}
            data-testid="tool-card-toggle"
            data-state={isOpen ? 'open' : 'closed'}
            aria-expanded={isOpen}
            aria-controls={contentId}
            onClick={(): void => {
              setIsOpen((previous) => !previous)
            }}
            className={cn(
              'flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-sm text-left',
              'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60'
            )}
          >
            {dot}
            {name}
            {elapsed}
            <ChevronDownIcon
              size={12}
              className={cn(
                'ml-auto shrink-0 text-ink-faint transition-transform duration-200 ease-state',
                isOpen ? 'rotate-180' : 'rotate-0'
              )}
            />
          </button>
        ) : (
          <div className="flex min-w-0 flex-1 items-center gap-2">
            {dot}
            {name}
            {elapsed}
          </div>
        )}
        {onCancel !== undefined && status === 'running' ? (
          <button
            type="button"
            data-testid="tool-card-cancel"
            aria-label="Cancel tool call"
            onClick={onCancel}
            className={cn(
              'inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-sm text-ink-faint',
              'transition-colors duration-150 ease-state hover:bg-status-danger/10 hover:text-status-danger',
              'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60'
            )}
          >
            <XIcon size={12} />
          </button>
        ) : null}
      </div>

      <AnimatePresence initial={false}>
        {hasBody && isOpen ? (
          <motion.div
            id={contentId}
            role="region"
            aria-labelledby={triggerId}
            data-testid="tool-card-body"
            data-state="open"
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={
              reduced
                ? { duration: 0 }
                : {
                    height: { type: 'spring', stiffness: 360, damping: 36 },
                    opacity: { duration: 0.18 }
                  }
            }
            className="overflow-hidden"
          >
            <div className="flex min-w-0 flex-col gap-3 px-3 py-2.5">
              {hasArgs ? (
                <section data-testid="tool-card-args" className="min-w-0">
                  <p className="m-0 font-mono text-[10px] uppercase tracking-[0.14em] text-ink-faint">
                    Args
                  </p>
                  {useGrid ? (
                    <dl
                      data-testid="tool-card-args-grid"
                      className={cn(
                        'mt-1 grid max-h-48 grid-cols-[minmax(56px,max-content)_1fr] gap-x-3 gap-y-1.5',
                        'overflow-y-auto'
                      )}
                    >
                      {argsEntries.map(([key, value]) => (
                        <div key={key} className="col-span-2 grid grid-cols-subgrid gap-x-3">
                          <dt className="min-w-0 break-all font-mono text-[11px] text-ink-faint">
                            {key}
                          </dt>
                          <dd className="min-w-0 break-all font-mono text-[12px] text-ink-secondary">
                            {formatToolValue(value)}
                          </dd>
                        </div>
                      ))}
                    </dl>
                  ) : (
                    <div className="mt-1 min-w-0">
                      <ToolFallback args={args} previewLimit={480} />
                    </div>
                  )}
                </section>
              ) : null}
              {hasResult ? (
                <section data-testid="tool-card-result" className="min-w-0">
                  <p className="m-0 font-mono text-[10px] uppercase tracking-[0.14em] text-ink-faint">
                    Result
                  </p>
                  <pre
                    data-testid="tool-card-result-pre"
                    className={cn(
                      'm-0 mt-1 max-h-64 overflow-y-auto whitespace-pre-wrap break-words rounded-sm',
                      'bg-surface-sunken px-2.5 py-2 font-mono text-[12px] leading-[1.6] text-ink-secondary'
                    )}
                  >
                    {formatToolPayload(result)}
                  </pre>
                </section>
              ) : null}
            </div>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  )
})
