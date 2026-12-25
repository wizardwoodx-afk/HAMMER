/* ============================================================================
   ASSEMBLERS CANVAS — NodeCard
   ----------------------------------------------------------------------------
   One graph node as a hairline card: kind glyph in a quiet tile, the label,
   a one-line subtitle, the bound engine as tiny muted text, a status-dot slot
   and the node's ports. Selection is a subtle neutral ring - the accent is
   never painted across the card. Purely presentational: every pointer gesture
   is forwarded to the canvas, which owns the interaction state.
   ========================================================================= */

import type { CSSProperties, PointerEvent as ReactPointerEvent, ReactNode } from 'react'
import {
  Bot,
  Brain,
  Briefcase,
  Check,
  GitBranch,
  Loader2,
  Send,
  ShieldCheck,
  Wrench,
  Zap,
  type LucideIcon
} from '@/components/ui/icons'
import { engineDisplayName } from '@shared/engines'
import { cn } from '@/lib/utils'
import { NODE_SIZE, portPosition, type AssemblerNode, type AssemblerPort } from '../graph/model'

/** Ports a card can expose. `in` on the left; outputs on the right. */
export type PortId = AssemblerPort

export interface NodeKindMeta {
  label: string
  description: string
  Icon: LucideIcon
}

/** The palette/card vocabulary for each node kind, in one place. */
export const NODE_KIND_META: Record<AssemblerNode['kind'], NodeKindMeta> = {
  trigger: { label: 'Trigger', description: 'Starts the run', Icon: Zap },
  agent: { label: 'Agent', description: 'Does the work', Icon: Bot },
  tool: { label: 'Tool / MCP', description: 'Calls a tool or MCP', Icon: Wrench },
  approval: { label: 'Approval Gate', description: 'Pauses for sign-off', Icon: ShieldCheck },
  gate: { label: 'Gate', description: 'Branches on a condition', Icon: GitBranch },
  output: { label: 'Output', description: 'Delivers the result', Icon: Send }
}

interface NodeVisualStyle {
  Icon: LucideIcon
  description: string
  stripeClass: string
  iconTileClass: string
}

export function nodeVisualStyle(node: Pick<AssemblerNode, 'kind' | 'engineId'>): NodeVisualStyle {
  if (node.kind === 'agent' && node.engineId === 'personal') {
    return {
      Icon: Brain,
      description: 'Personal agent',
      stripeClass: 'border-l-[3px] border-l-violet-500/80',
      iconTileClass: 'bg-violet-500/12 text-violet-500'
    }
  }
  if (node.kind === 'agent' && node.engineId === 'work') {
    return {
      Icon: Briefcase,
      description: 'Work agent',
      stripeClass: 'border-l-[3px] border-l-foreground/70',
      iconTileClass: 'bg-foreground/10 text-foreground'
    }
  }
  switch (node.kind) {
    case 'trigger':
      return {
        Icon: Zap,
        description: NODE_KIND_META.trigger.description,
        stripeClass: 'border-l-[3px] border-l-amber-500/80',
        iconTileClass: 'bg-amber-500/12 text-amber-500'
      }
    case 'tool':
      return {
        Icon: Wrench,
        description: NODE_KIND_META.tool.description,
        stripeClass: 'border-l-[3px] border-l-teal-500/80',
        iconTileClass: 'bg-teal-500/12 text-teal-500'
      }
    case 'approval':
      return {
        Icon: ShieldCheck,
        description: NODE_KIND_META.approval.description,
        stripeClass: 'border-l-[3px] border-l-orange-500/80',
        iconTileClass: 'bg-orange-500/12 text-orange-500'
      }
    case 'gate':
      return {
        Icon: GitBranch,
        description: NODE_KIND_META.gate.description,
        stripeClass: 'border-l-[3px] border-l-amber-400/70',
        iconTileClass: 'bg-secondary text-muted-foreground'
      }
    case 'output':
      return {
        Icon: Send,
        description: NODE_KIND_META.output.description,
        stripeClass: 'border-l-[3px] border-l-emerald-500/80',
        iconTileClass: 'bg-emerald-500/12 text-emerald-500'
      }
    default:
      return {
        Icon: Bot,
        description: NODE_KIND_META.agent.description,
        stripeClass: 'border-l-[3px] border-l-foreground/30',
        iconTileClass: 'bg-secondary text-muted-foreground'
      }
  }
}

/** The engine a node is bound to, read-only, as tiny muted text. */
export function EngineBadge({ engineId, className }: { engineId?: string; className?: string }) {
  if (!engineId) return null
  return (
    <span
      className={cn('min-w-0 truncate text-[length:var(--t-11)] text-muted-foreground', className)}
      title={engineDisplayName(engineId)}
    >
      {engineDisplayName(engineId)}
    </span>
  )
}

/** The ports a node exposes, in render order. Gates and approvals branch; the rest pass through. */
export function portsFor(node: AssemblerNode): PortId[] {
  return node.kind === 'gate' || node.kind === 'approval' ? ['in', 'true', 'false'] : ['in', 'out']
}

function portLabel(port: PortId): string {
  switch (port) {
    case 'in':
      return 'input'
    case 'true':
      return 'true output'
    case 'false':
      return 'false output'
    default:
      return 'output'
  }
}

export type NodeExecutionStatus = 'idle' | 'preview' | 'running' | 'success' | 'error'

export interface NodeExecutionState {
  status: NodeExecutionStatus
  durationMs?: number
}

export interface NodeCardProps {
  node: AssemblerNode
  /** Live world position while the card is being dragged (overrides node.x/y). */
  position?: { x: number; y: number }
  selected?: boolean
  dragging?: boolean
  /** The port the canvas is currently connecting to, and whether it is legal. */
  connectHint?: { port: PortId; valid: boolean } | null
  /** Ports highlighted by an edge hover (port-to-port glow). */
  highlightedPorts?: readonly PortId[]
  /** Live execution state for workflow run simulation. */
  execution?: NodeExecutionState
  /** Status-dot slot: any small indicator the host wants to show. */
  status?: ReactNode
  onPointerDown?: (event: ReactPointerEvent<HTMLDivElement>) => void
  onPointerMove?: (event: ReactPointerEvent<HTMLDivElement>) => void
  onPointerUp?: (event: ReactPointerEvent<HTMLDivElement>) => void
  onPointerCancel?: (event: ReactPointerEvent<HTMLDivElement>) => void
  onPortPointerDown?: (event: ReactPointerEvent<HTMLButtonElement>, port: PortId) => void
  onPortPointerEnter?: (port: PortId) => void
  onPortPointerLeave?: (port: PortId) => void
  className?: string
}

export function NodeCard({
  node,
  position,
  selected = false,
  dragging = false,
  connectHint = null,
  highlightedPorts,
  execution,
  status,
  onPointerDown,
  onPointerMove,
  onPointerUp,
  onPointerCancel,
  onPortPointerDown,
  onPortPointerEnter,
  onPortPointerLeave,
  className
}: NodeCardProps) {
  const meta = NODE_KIND_META[node.kind]
  const visual = nodeVisualStyle(node)
  const Icon = visual.Icon
  const x = position?.x ?? node.x
  const y = position?.y ?? node.y
  const execStatus = execution?.status ?? 'idle'
  const style: CSSProperties = {
    width: NODE_SIZE.width,
    height: NODE_SIZE.height,
    transform: `translate3d(${x}px, ${y}px, 0)`
  }

  return (
    <div
      role="group"
      aria-label={`${meta.label} node: ${node.label}`}
      data-node-id={node.id}
      data-dragging={dragging || undefined}
      data-execution-status={execStatus !== 'idle' ? execStatus : undefined}
      style={style}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
      className={cn(
        'absolute left-0 top-0 flex select-none flex-col justify-between rounded-[var(--shape-control)] border bg-card px-3 py-2.5 text-foreground shadow-xs',
        'transition-[border-color,box-shadow,opacity] duration-150',
        visual.stripeClass,
        execStatus === 'running'
          ? 'border-foreground/50 ring-2 ring-foreground/15'
          : execStatus === 'success'
            ? 'border-emerald-500/50'
            : execStatus === 'preview'
              ? 'border-foreground/35 ring-2 ring-ring/30'
              : selected
                ? 'border-foreground/35 ring-2 ring-ring/25'
                : 'border-border hover:border-foreground/25',
        dragging && 'cursor-grabbing opacity-90 shadow-md',
        !dragging && 'cursor-grab',
        className
      )}
    >
      <div className="flex min-w-0 items-center gap-2">
        <span
          aria-hidden
          className={cn(
            'flex size-6 shrink-0 items-center justify-center rounded-[7px]',
            visual.iconTileClass
          )}
        >
          <Icon size={12} strokeWidth={1.7} />
        </span>
        <span
          className="min-w-0 flex-1 truncate text-[length:var(--t-12)] font-medium leading-tight"
          title={node.label}
        >
          {node.label}
        </span>
        {execStatus === 'running' ? (
          <span
            data-slot="status"
            aria-label="Running"
            className="inline-flex shrink-0 items-center gap-1 rounded-full bg-foreground/12 px-1.5 py-0.5 text-[length:var(--t-11)] font-medium text-foreground"
          >
            <Loader2 size={10} className="animate-spin" aria-hidden />
          </span>
        ) : execStatus === 'success' ? (
          <span
            data-slot="status"
            aria-label={`Succeeded in ${execution?.durationMs ?? 0}ms`}
            className="inline-flex shrink-0 items-center gap-0.5 rounded-full bg-emerald-500/12 px-1.5 py-0.5 font-mono text-[length:var(--t-11)] font-medium tabular-nums text-emerald-500"
          >
            <Check size={10} strokeWidth={2.4} aria-hidden />
            {execution?.durationMs ?? 0}ms
          </span>
        ) : execStatus === 'preview' ? (
          <span
            data-slot="status"
            aria-label="Next in the previewed order"
            className="inline-flex shrink-0 items-center gap-1 rounded-full bg-ring/12 px-1.5 py-0.5 text-[length:var(--t-11)] font-medium text-ring"
          >
            <span className="size-1.5 rounded-full bg-ring" aria-hidden />
            next
          </span>
        ) : (
          <span
            className="flex size-2 shrink-0 items-center justify-center"
            data-slot="status"
          >
            {status}
          </span>
        )}
      </div>

      <div className="flex min-w-0 items-center gap-1.5">
        <span className="truncate text-[length:var(--t-11)] text-muted-foreground">
          {visual.description}
        </span>
        {node.engineId && (
          <>
            <span aria-hidden className="size-0.5 shrink-0 rounded-full bg-muted-foreground/50" />
            <EngineBadge engineId={node.engineId} className="max-w-[45%] shrink-0" />
          </>
        )}
      </div>

      {portsFor(node).map((port) => {
        const point = portPosition(node, port)
        const hint = connectHint?.port === port ? connectHint : null
        const isHighlighted = highlightedPorts?.includes(port) ?? false
        return (
          <button
            key={port}
            type="button"
            tabIndex={-1}
            aria-label={`${portLabel(port)} of ${node.label}`}
            title={portLabel(port)}
            data-port={port}
            data-highlighted={isHighlighted || undefined}
            onPointerDown={onPortPointerDown ? (event) => onPortPointerDown(event, port) : undefined}
            onPointerEnter={onPortPointerEnter ? () => onPortPointerEnter(port) : undefined}
            onPointerLeave={onPortPointerLeave ? () => onPortPointerLeave(port) : undefined}
            style={{ left: point.x - node.x, top: point.y - node.y }}
            className={cn(
              'absolute size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full border bg-background p-0 outline-none',
              'transition-[border-color,background-color,box-shadow,transform] duration-150',
              'border-muted-foreground/40 hover:scale-125 hover:border-ring hover:bg-ring/20 hover:shadow-[0_0_8px_var(--ring)]',
              isHighlighted && 'scale-125 border-ring bg-ring/25 shadow-[0_0_8px_var(--ring)]',
              hint?.valid && 'scale-125 border-foreground bg-foreground/20 ring-2 ring-foreground/10',
              hint && !hint.valid && 'border-destructive bg-destructive/20 ring-2 ring-destructive/20'
            )}
          />
        )
      })}
    </div>
  )
}
