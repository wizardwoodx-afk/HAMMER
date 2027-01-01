import {
  createContext,
  forwardRef,
  useContext,
  useMemo,
  useSyncExternalStore,
  type ReactNode
} from 'react'
import { useReducedMotion } from 'framer-motion'
import { cn } from '../../../lib/cn'
import {
  getAgentActions,
  subscribeAgentActions,
  type AnyAgentActionDefinition,
  type AnyAgentActionEntry,
  type AgentActionStatus
} from './registry'

/**
 * SelfImpulse — Agent UI.
 *
 * The CopilotKit-style Agent-UI layer: an agent's tool calls render
 * live React components inside the chat instead of prose about them.
 * `defineAgentAction` (in `./registry`) binds a tool name to a
 * `render(args, status, result)` function; `<AgentUiRenderer>` is the
 * point in the transcript where a call gets drawn — it resolves the
 * registry, invokes the matched renderer and re-renders live as calls
 * move from `running` to `succeeded`/`failed`.
 *
 * Design ancestor: CopilotKit's `useCopilotAction` render-prop pattern
 * (`useCopilotAction({ name, render: ({ args, status, result }) => … })`).
 * The registration here is deliberately hook-free so a renderer can be
 * bound at module scope next to the feature that owns the tool.
 *
 * Degradation is the other half of the contract: an unregistered tool
 * never crashes the transcript — it renders `<ToolFallback>`, the
 * graceful mono preview (name + truncated args). A registered renderer
 * that throws is caught at the same seam and degrades to the identical
 * fallback, so a bad renderer can never take the chat down with it.
 */

/* ------------------------------------------------------------ preview ----- */

/** Preview truncation before the ellipsis. */
const DEFAULT_PREVIEW_LIMIT = 240

/**
 * Formats a tool payload for mono preview: pretty JSON, truncated past
 * `limit` with an ellipsis, and a `String()` escape hatch for values
 * JSON cannot serialize (circular references, bigints).
 */
export function formatToolPreview(args: unknown, limit: number = DEFAULT_PREVIEW_LIMIT): string {
  let text: string
  try {
    text = JSON.stringify(args, null, 2) ?? 'null'
  } catch {
    text = String(args)
  }
  if (text.length > limit) return `${text.slice(0, limit)}…`
  return text
}

const STATUS_DOT_CLASS: Record<AgentActionStatus, string> = {
  running: 'bg-accent',
  succeeded: 'bg-status-success',
  failed: 'bg-status-danger'
}

export interface ToolFallbackProps {
  /**
   * Tool name shown in the fallback header row. Omit when the fallback
   * is embedded in a host that already names the tool (`ToolCallCard`
   * does) — the row disappears and only the preview pane renders.
   */
  tool?: string
  /** Raw tool arguments to preview. Omit to render 'no arguments'. */
  args?: unknown
  /** Lifecycle; drives the header status dot. Default 'running'. */
  status?: AgentActionStatus
  /** Characters of preview before truncation. Default 240. */
  previewLimit?: number
  /** Layout-only class pass-through. */
  className?: string
}

/**
 * `<ToolFallback>` — the graceful view of a tool call no renderer owns:
 * a mono name row with a semantic status dot and a truncated preview of
 * the arguments. With `tool` omitted it degrades to the bare preview
 * pane so hosts that already show the tool name can reuse the same
 * vocabulary without duplicating it.
 */
export const ToolFallback = forwardRef<HTMLDivElement, ToolFallbackProps>(function ToolFallback(
  { tool, args, status = 'running', previewLimit = DEFAULT_PREVIEW_LIMIT, className },
  ref
) {
  const reduced = useReducedMotion() ?? false
  const standalone = tool !== undefined
  const preview =
    args === undefined ? null : (
      <pre
        data-testid="tool-fallback-args"
        className={cn(
          'm-0 max-h-48 overflow-y-auto whitespace-pre-wrap break-words rounded-sm',
          'bg-surface-sunken px-2.5 py-2 font-mono text-[12px] leading-[1.6] text-ink-secondary'
        )}
      >
        {formatToolPreview(args, previewLimit)}
      </pre>
    )

  return (
    <div
      ref={ref}
      data-testid="tool-fallback"
      data-status={status}
      className={cn(standalone ? 'w-full min-w-0 rounded-md border border-line bg-surface' : 'w-full min-w-0', className)}
    >
      {standalone ? (
        <div
          data-testid="tool-fallback-header"
          className="flex items-center gap-2 border-b border-line px-3 py-1.5"
        >
          <span
            aria-hidden="true"
            data-testid="tool-fallback-dot"
            data-status={status}
            className={cn(
              'h-1.5 w-1.5 shrink-0 rounded-pill',
              STATUS_DOT_CLASS[status],
              status === 'running' && !reduced && 'animate-pulse'
            )}
          />
          <span className="min-w-0 truncate font-mono text-[11px] text-ink">{tool}</span>
        </div>
      ) : null}
      {standalone ? (
        <div className="min-w-0 px-3 py-2.5">
          {preview ?? (
            <p data-testid="tool-fallback-empty" className="m-0 font-mono text-[10px] uppercase tracking-[0.14em] text-ink-faint">
              no arguments
            </p>
          )}
        </div>
      ) : (
        preview
      )}
    </div>
  )
})

/* ------------------------------------------------------------ context ----- */

/**
 * Override renderers scoped to a subtree — embedding hosts and tests
 * mount renderers without touching the module-level registry. Overrides
 * shadow the registry for the tools they declare.
 */
const AgentActionOverridesContext = createContext<ReadonlyMap<string, AnyAgentActionEntry> | null>(
  null
)

export interface AgentActionProviderProps {
  /**
   * Renderers that shadow the module registry while mounted. Later
   * entries win on duplicate tool names, matching the registry's
   * replace-by-name semantics.
   */
  actions?: ReadonlyArray<AnyAgentActionDefinition>
  /** Layout-only class pass-through on the provider wrapper. */
  className?: string
  children?: ReactNode
}

/**
 * `<AgentActionProvider>` — scopes a set of agent-action renderers to a
 * subtree. Embedding hosts use it to inject their own vocabulary; tests
 * use it to mount renderers without polluting the module registry.
 */
export const AgentActionProvider = forwardRef<HTMLDivElement, AgentActionProviderProps>(
  function AgentActionProvider({ actions, className, children }, ref) {
    const overrides = useMemo<ReadonlyMap<string, AnyAgentActionEntry> | null>(() => {
      if (actions === undefined || actions.length === 0) return null
      const map = new Map<string, AnyAgentActionEntry>()
      for (const definition of actions) {
        map.set(definition.tool, { id: `si-agent-action-provider-${definition.tool}`, ...definition })
      }
      return map
    }, [actions])

    return (
      <AgentActionOverridesContext.Provider value={overrides}>
        <div ref={ref} data-testid="agent-action-provider" className={cn('contents', className)}>
          {children}
        </div>
      </AgentActionOverridesContext.Provider>
    )
  }
)

/** Reads the registry as external store — re-renders on every mutation. */
function useAgentActions(): ReadonlyMap<string, AnyAgentActionEntry> {
  return useSyncExternalStore(subscribeAgentActions, getAgentActions)
}

/* ----------------------------------------------------------- renderer ----- */

/** A single tool call, as emitted by the agent runtime. */
export interface ToolCall {
  /** Tool name — matched against registered renderers. */
  tool: string
  /** Arguments payload, as received from the runtime. */
  args?: unknown
  /** Lifecycle of the call. */
  status: AgentActionStatus
  /** Result payload — present once the call is terminal. */
  result?: unknown
}

export interface AgentUiRendererProps {
  /** The tool call to render. */
  toolCall: ToolCall
  /** Layout-only class pass-through. */
  className?: string
}

/**
 * `<AgentUiRenderer>` — resolves a tool call against the action
 * registry (provider overrides first, module registry second) and
 * renders the matched component. Unknown tools, and renderers that
 * throw, degrade to `<ToolFallback>` — the transcript never crashes on
 * an unregistered tool (the SELFIMPULSE bug where one bad renderer takes the
 * whole chat down is designed out at this single seam).
 */
export const AgentUiRenderer = forwardRef<HTMLDivElement, AgentUiRendererProps>(
  function AgentUiRenderer({ toolCall, className }, ref) {
    const overrides = useContext(AgentActionOverridesContext)
    const registry = useAgentActions()
    const entry = overrides?.get(toolCall.tool) ?? registry.get(toolCall.tool)

    let rendered: ReactNode
    if (entry === undefined) {
      return (
        <ToolFallback
          ref={ref}
          tool={toolCall.tool}
          args={toolCall.args}
          status={toolCall.status}
          className={className}
        />
      )
    }

    try {
      rendered = entry.render(toolCall.args, toolCall.status, toolCall.result)
    } catch {
      // A throwing renderer degrades to the same graceful preview —
      // the chat keeps working while the tool's owner fixes their UI.
      return (
        <ToolFallback
          ref={ref}
          tool={toolCall.tool}
          args={toolCall.args}
          status={toolCall.status}
          className={className}
        />
      )
    }

    return (
      <div
        ref={ref}
        data-testid="generative-renderer"
        data-tool={toolCall.tool}
        data-status={toolCall.status}
        className={cn('w-full min-w-0', className)}
      >
        {rendered}
      </div>
    )
  }
)
