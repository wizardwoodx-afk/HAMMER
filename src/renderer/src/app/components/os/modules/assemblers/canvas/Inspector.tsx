/* ============================================================================
   ASSEMBLERS CANVAS — Inspector
   ----------------------------------------------------------------------------
   The right rail, shown only while a node is selected. One inset card of
   hairline-divided 40px rows: label left, control right. One primary action
   (Done) at the bottom; deleting is a quiet destructive text action. Every
   field is controlled by props: the canvas owns the graph and applies the
   patches.
   ========================================================================= */

import type { Ref } from 'react'
import { Trash2 } from '@/components/ui/icons'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import type { AssemblerNode } from '../graph/model'
import { EngineBadge, NODE_KIND_META, nodeVisualStyle } from './NodeCard'

export interface InspectorProps {
  node: AssemblerNode
  /** Patch the selected node (label, config, …). */
  onChange: (patch: Partial<AssemblerNode>) => void
  onDelete: () => void
  /** Dismiss the inspector (the bottom primary action). */
  onClose?: () => void
  /** Attached to the label field so the canvas can focus it on Enter. */
  labelInputRef?: Ref<HTMLInputElement>
  className?: string
}

function readConfig(node: AssemblerNode, key: string): string {
  const config = node.config as Record<string, unknown> | undefined
  const value = config?.[key]
  return typeof value === 'string' ? value : ''
}

function configPatch(node: AssemblerNode, key: string, value: string): Partial<AssemblerNode> {
  const config = { ...((node.config ?? {}) as Record<string, unknown>), [key]: value }
  return { config } as unknown as Partial<AssemblerNode>
}

/** A borderless control that lets the row's hairline be the only frame. */
const INSPECTOR_FIELD =
  'h-8 w-full min-w-0 rounded-[6px] bg-transparent px-1.5 text-[length:var(--t-12)] text-foreground placeholder:text-muted-foreground focus-visible:bg-secondary/50 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-border'

const ROW = 'flex min-h-10 items-center gap-3 border-b border-border px-3 py-1 last:border-b-0'

const ROW_LABEL = 'w-14 shrink-0 text-[length:var(--t-11)] text-muted-foreground'

export function Inspector({
  node,
  onChange,
  onDelete,
  onClose,
  labelInputRef,
  className
}: InspectorProps) {
  const meta = NODE_KIND_META[node.kind]
  const visual = nodeVisualStyle(node)
  const Icon = visual.Icon

  return (
    <aside
      aria-label="Node inspector"
      data-inspector
      className={cn('flex w-[clamp(220px,24vw,280px)] shrink-0 flex-col border-l border-border', className)}
    >
      <header className="flex items-center gap-2.5 px-4 pb-2 pt-3.5">
        <span
          aria-hidden
          className={cn(
            'flex size-6 shrink-0 items-center justify-center rounded-[7px]',
            visual.iconTileClass
          )}
        >
          <Icon size={12} strokeWidth={1.7} />
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-[length:var(--t-12)] font-medium leading-tight text-foreground">
            {meta.label}
          </p>
          <p className="mt-0.5 truncate font-mono text-[length:var(--t-11)] leading-tight text-muted-foreground">
            {node.id}
          </p>
        </div>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-3 pt-1">
        <div className="overflow-hidden rounded-[var(--shape-control)] border border-border bg-card/40">
          <label className={ROW}>
            <span className={ROW_LABEL}>Label</span>
            <input
              ref={labelInputRef}
              type="text"
              value={node.label}
              onChange={(event) => onChange({ label: event.target.value })}
              placeholder={meta.label}
              className={INSPECTOR_FIELD}
            />
          </label>

          <div className={ROW}>
            <span className={ROW_LABEL}>Engine</span>
            <div className="flex min-w-0 flex-1 items-center justify-end gap-1.5">
              {node.kind === 'agent' ? (
                <select
                  aria-label="Engine"
                  value={node.engineId ?? ''}
                  onChange={(event) => {
                    const val = event.target.value
                    onChange({
                      engineId: val === 'personal' || val === 'work' ? val : undefined
                    })
                  }}
                  className={INSPECTOR_FIELD}
                >
                  <option value="">Not bound</option>
                  <option value="personal">Home</option>
                  <option value="work">Work</option>
                </select>
              ) : node.engineId ? (
                <EngineBadge engineId={node.engineId} className="text-muted-foreground" />
              ) : (
                <span className="text-[length:var(--t-11)] text-muted-foreground">
                  Not bound
                </span>
              )}
            </div>
          </div>

          {node.kind === 'agent' && (
            <label className={ROW}>
              <span className={ROW_LABEL}>Job</span>
              <input
                type="text"
                value={readConfig(node, 'job')}
                onChange={(event) => onChange(configPatch(node, 'job', event.target.value))}
                placeholder="Primary job"
                className={INSPECTOR_FIELD}
              />
            </label>
          )}

          {node.kind === 'tool' && (
            <>
              <label className={ROW}>
                <span className={ROW_LABEL}>MCP</span>
                <input
                  type="text"
                  value={readConfig(node, 'tool')}
                  onChange={(event) => onChange(configPatch(node, 'tool', event.target.value))}
                  placeholder="e.g. github-ci-mcp"
                  className={INSPECTOR_FIELD}
                />
              </label>
              <label className={ROW}>
                <span className={ROW_LABEL}>Action</span>
                <input
                  type="text"
                  value={readConfig(node, 'action')}
                  onChange={(event) => onChange(configPatch(node, 'action', event.target.value))}
                  placeholder="e.g. create_issue"
                  className={INSPECTOR_FIELD}
                />
              </label>
            </>
          )}

          {node.kind === 'approval' && (
            <>
              <label className={ROW}>
                <span className={ROW_LABEL}>Approver</span>
                <input
                  type="text"
                  value={readConfig(node, 'approver')}
                  onChange={(event) => onChange(configPatch(node, 'approver', event.target.value))}
                  placeholder="e.g. Owner"
                  className={INSPECTOR_FIELD}
                />
              </label>
              <div className="border-b border-border px-3 py-2.5 last:border-b-0">
                <label className="flex flex-col gap-1.5">
                  <span className="text-[length:var(--t-11)] text-muted-foreground">Gate Rule</span>
                  <textarea
                    value={readConfig(node, 'condition')}
                    onChange={(event) => onChange(configPatch(node, 'condition', event.target.value))}
                    placeholder="e.g. requiresHumanSignoff === true"
                    rows={3}
                    spellCheck={false}
                    className={cn(INSPECTOR_FIELD, 'h-auto resize-y py-1.5 font-mono leading-relaxed')}
                  />
                </label>
              </div>
            </>
          )}

          {node.kind === 'gate' && (
            <div className="border-b border-border px-3 py-2.5 last:border-b-0">
              <label className="flex flex-col gap-1.5">
                <span className="text-[length:var(--t-11)] text-muted-foreground">Condition</span>
                <textarea
                  value={readConfig(node, 'condition')}
                  onChange={(event) => onChange(configPatch(node, 'condition', event.target.value))}
                  placeholder="e.g. result.approved === true"
                  rows={3}
                  spellCheck={false}
                  className={cn(INSPECTOR_FIELD, 'h-auto resize-y py-1.5 font-mono leading-relaxed')}
                />
              </label>
            </div>
          )}

          {node.kind === 'trigger' && (
            <label className={ROW}>
              <span className={ROW_LABEL}>Trigger</span>
              <input
                type="text"
                value={readConfig(node, 'trigger')}
                onChange={(event) => onChange(configPatch(node, 'trigger', event.target.value))}
                placeholder="What starts this run?"
                className={INSPECTOR_FIELD}
              />
            </label>
          )}

          {node.kind === 'output' && (
            <label className={ROW}>
              <span className={ROW_LABEL}>Format</span>
              <input
                type="text"
                value={readConfig(node, 'format')}
                onChange={(event) => onChange(configPatch(node, 'format', event.target.value))}
                placeholder="e.g. markdown"
                className={INSPECTOR_FIELD}
              />
            </label>
          )}
        </div>
      </div>

      <footer className="flex items-center gap-2 border-t border-border px-3 py-2.5">
        <button
          type="button"
          onClick={onDelete}
          className={cn(
            'inline-flex h-7 items-center gap-1.5 rounded-[var(--shape-control)] px-1.5',
            'text-[length:var(--t-11)] font-medium text-destructive/80',
            'transition-colors duration-150 hover:bg-destructive/10 hover:text-destructive',
            'focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-destructive'
          )}
        >
          <Trash2 size={12} strokeWidth={1.8} aria-hidden />
          Delete node
        </button>
        <span className="flex-1" />
        {onClose && (
          <Button type="button" size="sm" onClick={onClose}>
            Done
          </Button>
        )}
      </footer>
    </aside>
  )
}
