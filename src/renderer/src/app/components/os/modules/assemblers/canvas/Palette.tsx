/* ============================================================================
   ASSEMBLERS CANVAS — Palette
   ----------------------------------------------------------------------------
   The left rail of node templates: Trigger, Personal Agent,
   Work Agent, Tool / MCP, Approval Gate, plus generic Agent, Gate,
   and Output nodes. Supports both canvas-owned pointer drag, native HTML5
   drag-and-drop, and click-to-insert at the viewport centre.
   ========================================================================= */

import type { DragEvent as ReactDragEvent, PointerEvent as ReactPointerEvent } from 'react'
import { cn } from '@/lib/utils'
import type { AssemblerEngineId, AssemblerNode } from '../graph/model'
import { nodeVisualStyle } from './NodeCard'

export type NodeKind = AssemblerNode['kind']

export interface PaletteTemplate {
  id: string
  kind: NodeKind
  engineId?: AssemblerEngineId
  label: string
  description: string
  ariaLabel: string
}

export const PALETTE_DND_MIME = 'application/x-selfimpulse-node'

export const PALETTE_TEMPLATES: readonly PaletteTemplate[] = [
  {
    id: 'trigger',
    kind: 'trigger',
    label: 'Trigger',
    description: 'Starts the run',
    ariaLabel: 'Add Trigger node'
  },
  {
    id: 'personal-agent',
    kind: 'agent',
    engineId: 'personal',
    label: 'Personal Agent',
    description: 'Private reasoning & briefs',
    ariaLabel: 'Add Personal Agent node'
  },
  {
    id: 'work-agent',
    kind: 'agent',
    engineId: 'work',
    label: 'Work Agent',
    description: 'External tasks & execution',
    ariaLabel: 'Add Work Agent node'
  },
  {
    id: 'tool',
    kind: 'tool',
    label: 'Tool / MCP',
    description: 'Calls a tool or MCP',
    ariaLabel: 'Add Tool / MCP node'
  },
  {
    id: 'approval',
    kind: 'approval',
    label: 'Approval Gate',
    description: 'Pauses for sign-off',
    ariaLabel: 'Add Approval Gate node'
  },
  {
    id: 'agent',
    kind: 'agent',
    label: 'Agent',
    description: 'Unbound agent',
    ariaLabel: 'Add Agent node'
  },
  {
    id: 'gate',
    kind: 'gate',
    label: 'Gate',
    description: 'Branches on a condition',
    ariaLabel: 'Add Gate node'
  },
  {
    id: 'output',
    kind: 'output',
    label: 'Output',
    description: 'Delivers the result',
    ariaLabel: 'Add Output node'
  }
]

export interface PaletteProps {
  /** Place a node without dragging (click / keyboard), at the viewport centre. */
  onInsert: (template: PaletteTemplate) => void
  /** Pointer-down on a template: the canvas takes over the drag from here. */
  onDragStart?: (event: ReactPointerEvent<HTMLButtonElement>, template: PaletteTemplate) => void
  /** The template id currently being dragged onto the canvas. */
  activeTemplateId?: string | null
  className?: string
}

export function Palette({ onInsert, onDragStart, activeTemplateId = null, className }: PaletteProps) {
  const handleNativeDragStart = (
    event: ReactDragEvent<HTMLButtonElement>,
    template: PaletteTemplate
  ) => {
    event.dataTransfer.effectAllowed = 'copy'
    event.dataTransfer.setData(
      PALETTE_DND_MIME,
      JSON.stringify({
        id: template.id,
        kind: template.kind,
        engineId: template.engineId,
        label: template.label
      })
    )
  }

  return (
    <aside
      aria-label="Node palette"
      className={cn('flex w-[212px] shrink-0 flex-col border-r border-border', className)}
    >
      <div className="border-b border-border px-3 py-2">
        <p className="text-[length:var(--t-11)] font-medium text-muted-foreground">
          Nodes · Drag or Click
        </p>
      </div>
      <div className="scrollbar-minimal flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto p-1.5">
        {PALETTE_TEMPLATES.map((template) => {
          const visual = nodeVisualStyle({ kind: template.kind, engineId: template.engineId })
          const Icon = visual.Icon
          const active = activeTemplateId === template.id
          return (
            <button
              key={template.id}
              type="button"
              draggable
              aria-label={template.ariaLabel}
              onDragStart={(event) => handleNativeDragStart(event, template)}
              onPointerDown={(event) => onDragStart?.(event, template)}
              onClick={() => onInsert(template)}
              className={cn(
                'group flex w-full touch-none select-none items-center gap-2.5 rounded-[var(--shape-control)] px-2 py-1.5 text-left',
                'transition-colors duration-150',
                'hover:bg-secondary/60 focus-visible:bg-secondary/60 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring',
                'active:opacity-80',
                active && 'bg-secondary'
              )}
            >
              <span
                aria-hidden
                className={cn(
                  'flex size-6 shrink-0 items-center justify-center rounded-[7px]',
                  'transition-transform duration-150 group-hover:scale-105',
                  visual.iconTileClass
                )}
              >
                <Icon size={12} strokeWidth={1.7} />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[length:var(--t-12)] font-medium leading-tight text-foreground">
                  {template.label}
                </span>
                <span className="mt-0.5 block truncate text-[length:var(--t-11)] leading-tight text-muted-foreground">
                  {template.description}
                </span>
              </span>
            </button>
          )
        })}
      </div>
    </aside>
  )
}
