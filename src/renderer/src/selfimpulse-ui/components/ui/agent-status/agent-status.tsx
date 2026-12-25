import { forwardRef, useEffect, useRef, useState } from 'react'
import { useReducedMotion } from 'framer-motion'
import { cn } from '../../../lib/cn'

/**
 * SelfImpulse — AgentStatus.
 *
 * `AgentStatusBar` is the live run-state strip: a semantic dot, the
 * phase label, and an elapsed clock in tabular figures that ticks
 * while the run is live and freezes the moment it lands on `error` or
 * `done` (a failed run still shows how long it lived — that number is
 * the diagnosis). `AgentStatusDot` is the same state machine as the
 * bare dot, for hosts that only want the mark.
 *
 * The state machine is fixed — 'idle' | 'connecting' | 'thinking' |
 * 'tool' | 'streaming' | 'error' | 'done' — every phase maps to a
 * semantic color and a canonical label, and the four live phases pulse
 * unless the user prefers reduced motion (CONVENTIONS: no pulsing
 * under `prefers-reduced-motion`). The clock is one `setInterval` on a
 * `useEffect`; `idle` hides the clock entirely (nothing is running,
 * there is nothing to time).
 */

/** The run phases, in lifecycle order. */
export type AgentStatusState = 'idle' | 'connecting' | 'thinking' | 'tool' | 'streaming' | 'error' | 'done'

/** Clock tick while a phase is live. */
const TICK_MS = 250

/** Per-state presentation: canonical label, dot fill, liveness. */
interface AgentStatusMeta {
  readonly label: string
  readonly dot: string
  readonly live: boolean
}

const STATUS_META: Record<AgentStatusState, AgentStatusMeta> = {
  idle: { label: 'idle', dot: 'border border-line bg-canvas', live: false },
  connecting: { label: 'connecting', dot: 'bg-status-info', live: true },
  thinking: { label: 'thinking', dot: 'bg-accent', live: true },
  tool: { label: 'running tools', dot: 'bg-accent', live: true },
  streaming: { label: 'streaming', dot: 'bg-accent', live: true },
  error: { label: 'error', dot: 'bg-status-danger', live: false },
  done: { label: 'done', dot: 'bg-status-success', live: false }
}

/**
 * Elapsed formatter — raw milliseconds under a second, one decimal in
 * seconds above, so the tabular figures stay short and legible.
 */
export function formatElapsed(ms: number): string {
  if (ms < 1000) return `${ms}ms`
  return `${(ms / 1000).toFixed(1)}s`
}

export interface AgentStatusDotProps {
  /** Run phase; drives the dot's semantic fill and pulse. */
  state: AgentStatusState
  /** Layout-only class pass-through. */
  className?: string
}

/**
 * `<AgentStatusDot>` — the bare semantic mark of the run state:
 * hollow at idle, accent while thinking/tool/streaming, info while
 * connecting, danger on error, success on done. Live phases pulse
 * unless the user prefers reduced motion.
 */
export const AgentStatusDot = forwardRef<HTMLSpanElement, AgentStatusDotProps>(
  function AgentStatusDot({ state, className }, ref) {
    const reduced = useReducedMotion() ?? false
    const meta = STATUS_META[state]
    return (
      <span
        ref={ref}
        aria-hidden="true"
        data-testid="agent-status-dot"
        data-state={state}
        className={cn(
          'h-1.5 w-1.5 shrink-0 rounded-pill',
          meta.dot,
          meta.live && !reduced && 'animate-pulse',
          className
        )}
      />
    )
  }
)

export interface AgentStatusBarProps {
  /** Run phase; drives the dot, the label and whether the clock ticks. */
  state: AgentStatusState
  /** Label override; defaults to the state's canonical phase label. */
  label?: string
  /** Epoch-ms start of the run. Default: the bar's mount time. */
  startedAt?: number
  /** Layout-only class pass-through. */
  className?: string
}

/**
 * `<AgentStatusBar>` — dot, phase label and live elapsed clock. The
 * clock ticks every 250ms while the phase is live and freezes on
 * `error`/`done`; `idle` shows no clock. The bar carries
 * `role="status"` with the phase label as its accessible name, so a
 * screen reader hears phase transitions without the clock's chatter.
 */
export const AgentStatusBar = forwardRef<HTMLDivElement, AgentStatusBarProps>(
  function AgentStatusBar({ state, label, startedAt, className }, ref) {
    const meta = STATUS_META[state]
    // Started once: an explicit startedAt, else the mount instant —
    // later startedAt changes are ignored by design (the bar times a
    // single run, not prop churn).
    const started = useRef<number>(startedAt ?? Date.now())
    const [now, setNow] = useState<number>(() => Date.now())

    useEffect(() => {
      if (!meta.live) return
      setNow(Date.now())
      const id = window.setInterval((): void => {
        setNow(Date.now())
      }, TICK_MS)
      return (): void => {
        window.clearInterval(id)
      }
    }, [meta.live])

    const resolvedLabel = label ?? meta.label
    const elapsedMs = Math.max(0, now - started.current)

    return (
      <div
        ref={ref}
        data-testid="agent-status-bar"
        data-state={state}
        role="status"
        aria-label={resolvedLabel}
        className={cn('flex w-full min-w-0 items-center gap-2', className)}
      >
        <AgentStatusDot state={state} />
        <span
          data-testid="agent-status-label"
          className="min-w-0 truncate font-mono text-[10px] uppercase tracking-[0.14em] text-ink-muted"
        >
          {resolvedLabel}
        </span>
        {state !== 'idle' ? (
          <span
            aria-hidden="true"
            data-testid="agent-status-elapsed"
            className={cn(
              'ml-auto shrink-0 font-mono text-[10px] uppercase tracking-[0.14em]',
              'tabular-nums text-ink-faint'
            )}
          >
            {formatElapsed(elapsedMs)}
          </span>
        ) : null}
      </div>
    )
  }
)
