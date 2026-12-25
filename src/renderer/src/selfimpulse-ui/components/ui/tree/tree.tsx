import { createContext, forwardRef, useContext, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { cn } from '../../../lib/cn'
import { useControllableState } from '../../../hooks/use-controllable-state'
import { ChevronRightIcon } from '../../icons'
import { matchTypeahead, useTypeahead } from '../../_shared'

/**
 * SelfImpulse — Tree.
 *
 * The WAI-ARIA tree kept honest: `role="tree"/"treeitem"/"group"` with
 * `aria-level`, `aria-setsize`, `aria-posinset` and `aria-expanded`
 * computed during the recursive render, and a roving tabindex where
 * exactly one visible item owns the tab stop. Arrows are directional —
 * ArrowRight expands-or-deepens, ArrowLeft collapses-or-returns-to-
 * parent (the shareable `useRovingTabIndex` cannot express that, so the
 * tree owns its keyboard map locally while reusing the shared
 * `useTypeahead`/`matchTypeahead` buffer for first-letter jumps).
 * Selection is a distinct gesture from expansion: clicking a row (or
 * Enter/Space) commits `aria-selected` + `aria-current`, while the
 * chevron toggles only its own branch — so drilling into a folder
 * never re-selects it (SELFIMPULSE bug 11 — expansion stealing selection —
 * designed out). Collapsed branches are absent from the DOM, which
 * keeps the visible flat order, the focus math and the typeahead pool
 * one and the same list.
 */

/** One node of the recursive tree model. */
export interface TreeNode {
  /** Stable identity — key, keyboard anchor and selection value. */
  id: string
  /** Row label; also the typeahead text. */
  label: string
  /** Nested items; absent or empty renders a leaf row. */
  children?: TreeNode[]
  /** Right-aligned quiet annotation (counts, sizes). */
  meta?: string
}

/** One visible row in the flattened walk. */
interface FlatEntry {
  node: TreeNode
  /** 1-based depth. */
  depth: number
  /** Parent treeitem id, null at the root. */
  parentId: string | null
  hasChildren: boolean
}

interface TreeContextValue {
  /** Ids of the expanded branches. */
  expanded: ReadonlySet<string>
  /** Committed selection, or null. */
  selection: string | null
  /** The item that owns `tabIndex 0`. */
  tabStopId: string | null
  /** Record focus landing on an item (roving bookkeeping). */
  setActiveId: (id: string) => void
  /** Toggle one branch. */
  toggle: (id: string) => void
  /** Commit selection for a node. */
  select: (node: TreeNode) => void
}

const TreeContext = createContext<TreeContextValue | null>(null)

function useTree(): TreeContextValue {
  const context = useContext(TreeContext)
  if (context === null) {
    throw new Error('TreeItem must be rendered inside <Tree>.')
  }
  return context
}

function flatten(nodes: TreeNode[], expanded: ReadonlySet<string>): FlatEntry[] {
  const out: FlatEntry[] = []
  const walk = (items: TreeNode[], depth: number, parentId: string | null): void => {
    for (const node of items) {
      const hasChildren = (node.children?.length ?? 0) > 0
      out.push({ node, depth, parentId, hasChildren })
      if (hasChildren && expanded.has(node.id)) {
        walk(node.children ?? [], depth + 1, node.id)
      }
    }
  }
  walk(nodes, 1, null)
  return out
}

function findNode(nodes: TreeNode[], id: string): TreeNode | undefined {
  for (const node of nodes) {
    if (node.id === id) return node
    const hit = node.children === undefined ? undefined : findNode(node.children, id)
    if (hit !== undefined) return hit
  }
  return undefined
}

export interface TreeProps {
  /** The recursive item model. */
  nodes: TreeNode[]
  /** Accessible name — required for `role="tree"`. */
  'aria-label': string
  /** Controlled selected node id — while defined, the parent owns it. */
  selectedId?: string | null
  /** Initially selected node id when uncontrolled. Default: null. */
  defaultSelectedId?: string | null
  /** Reports selection commits with the full node. */
  onSelect?: (node: TreeNode) => void
  /** Controlled expanded branch ids. */
  expandedIds?: string[]
  /** Initially expanded branch ids when uncontrolled. Default: []. */
  defaultExpandedIds?: string[]
  /** Reports expansion changes with the complete id list. */
  onExpandedChange?: (ids: string[]) => void
  className?: string
}

export const Tree = forwardRef<HTMLDivElement, TreeProps>(function Tree(
  {
    nodes,
    'aria-label': ariaLabel,
    selectedId,
    defaultSelectedId = null,
    onSelect,
    expandedIds,
    defaultExpandedIds = [],
    onExpandedChange,
    className
  },
  ref
): ReactNode {
  const [selection, setSelection] = useControllableState<string | null>({
    value: selectedId,
    defaultValue: defaultSelectedId,
    onChange:
      onSelect === undefined
        ? undefined
        : (next: string | null): void => {
            const node = next !== null ? findNode(nodes, next) : undefined
            if (node !== undefined) onSelect(node)
          }
  })
  const [expansion, setExpansion] = useControllableState<string[]>({
    value: expandedIds,
    defaultValue: defaultExpandedIds,
    onChange: onExpandedChange
  })

  const expanded = useMemo((): ReadonlySet<string> => new Set(expansion), [expansion])
  const flat = useMemo((): FlatEntry[] => flatten(nodes, expanded), [nodes, expanded])

  // Roving focus target. Seeded from the selection (or first row) and
  // kept in step with real focus; if the active row's branch collapses
  // the tab stop falls back to the first visible row so the tree never
  // loses its only focusable item.
  const [activeId, setActiveId] = useState<string | null>(selection ?? nodes[0]?.id ?? null)
  const activeVisible = flat.some((entry) => entry.node.id === activeId)
  const tabStopId = activeVisible ? activeId : (flat[0]?.node.id ?? null)

  const typeahead = useTypeahead(true)
  const containerRef = useRef<HTMLDivElement | null>(null)

  const expand = (id: string): void => {
    setExpansion((current: string[]): string[] =>
      current.includes(id) ? current : [...current, id]
    )
  }

  const toggle = (id: string): void => {
    setExpansion((current: string[]): string[] =>
      current.includes(id) ? current.filter((entry) => entry !== id) : [...current, id]
    )
  }

  const select = (node: TreeNode): void => {
    setSelection(node.id)
    setActiveId(node.id)
  }

  const focusItem = (container: HTMLElement, id: string): void => {
    setActiveId(id)
    const target = Array.from(container.querySelectorAll<HTMLElement>('[role="treeitem"]')).find(
      (element) => element.dataset.nodeId === id
    )
    if (target !== undefined && target !== document.activeElement) {
      target.focus()
    }
  }

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    const container = event.currentTarget
    const currentIndex = flat.findIndex((entry) => entry.node.id === activeId)
    const entry = flat[currentIndex === -1 ? 0 : currentIndex]
    if (entry === undefined) return

    const focusIndex = (index: number): void => {
      const next = flat[index]
      if (next !== undefined) focusItem(container, next.node.id)
    }

    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault()
        focusIndex((currentIndex === -1 ? 0 : currentIndex) + 1)
        break
      case 'ArrowUp':
        event.preventDefault()
        focusIndex((currentIndex === -1 ? flat.length : currentIndex) - 1)
        break
      case 'ArrowRight':
        if (!entry.hasChildren) break
        event.preventDefault()
        if (expanded.has(entry.node.id)) {
          focusIndex((currentIndex === -1 ? 0 : currentIndex) + 1)
        } else {
          expand(entry.node.id)
        }
        break
      case 'ArrowLeft': {
        if (entry.hasChildren && expanded.has(entry.node.id)) {
          event.preventDefault()
          toggle(entry.node.id)
          break
        }
        if (entry.parentId !== null) {
          event.preventDefault()
          focusItem(container, entry.parentId)
        }
        break
      }
      case 'Home':
        event.preventDefault()
        focusIndex(0)
        break
      case 'End':
        event.preventDefault()
        focusIndex(flat.length - 1)
        break
      case 'Enter':
      case ' ':
        event.preventDefault()
        select(entry.node)
        break
      default: {
        const key = event.key
        if (key.length !== 1 || event.ctrlKey || event.metaKey || event.altKey) return
        event.preventDefault()
        const query = typeahead.push(key)
        const labels = flat.map((row) => row.node.label)
        const match = matchTypeahead(labels, query)
        if (match >= 0) focusIndex(match)
      }
    }
  }

  const context: TreeContextValue = {
    expanded,
    selection,
    tabStopId,
    setActiveId,
    toggle,
    select
  }

  return (
    <div
      ref={(node) => {
        containerRef.current = node
        if (typeof ref === 'function') ref(node)
        else if (ref !== null && ref !== undefined) {
          ;(ref as React.MutableRefObject<HTMLDivElement | null>).current = node
        }
      }}
      role="tree"
      aria-label={ariaLabel}
      data-testid="tree"
      onKeyDown={handleKeyDown}
      className={cn('flex w-full min-w-0 flex-col py-1', className)}
    >
      <TreeContext.Provider value={context}>
        {nodes.map((node, index) => (
          <TreeItem
            key={node.id}
            node={node}
            depth={1}
            index={index}
            setSize={nodes.length}
            parentId={null}
          />
        ))}
      </TreeContext.Provider>
    </div>
  )
})

/* ---------------------------------------------------------------- item ---- */

export interface TreeItemProps {
  /** The node this row renders. */
  node: TreeNode
  /** 1-based depth — drives `aria-level` and indentation. */
  depth: number
  /** 0-based position in the sibling set; rendered 1-based (`aria-posinset`). */
  index: number
  /** Sibling count — drives `aria-setsize`. */
  setSize: number
  /** Parent treeitem id, null at the root. */
  parentId: string | null
}

/**
 * The expanded branch of a parent: one `role="group"`, one full
 * TreeItem per child. Lives outside the component so the recursive
 * `<TreeItem>` reference resolves to the const — a named function
 * expression's own name shadows that binding inside its body, which
 * would make the recursion a raw two-argument function and break JSX.
 */
function renderBranchChildren(node: TreeNode, depth: number): ReactNode {
  const children = node.children ?? []
  return (
    <div role="group" data-testid="tree-group" className="flex flex-col">
      {children.map((child, childIndex) => (
        <TreeItem
          key={child.id}
          node={child}
          depth={depth + 1}
          index={childIndex}
          setSize={children.length}
          parentId={node.id}
        />
      ))}
    </div>
  )
}

export const TreeItem = forwardRef<HTMLDivElement, TreeItemProps>(function TreeItem(
  { node, depth, index, setSize, parentId },
  ref
): ReactNode {
  const tree = useTree()
  const children = node.children ?? []
  const hasChildren = children.length > 0
  const isExpanded = hasChildren && tree.expanded.has(node.id)
  const isSelected = tree.selection === node.id

  return (
    <div
      ref={ref}
      role="treeitem"
      aria-level={depth}
      aria-setsize={setSize}
      aria-posinset={index + 1}
      aria-selected={isSelected}
      aria-current={isSelected ? 'true' : undefined}
      aria-expanded={hasChildren ? isExpanded : undefined}
      tabIndex={tree.tabStopId === node.id ? 0 : -1}
      data-testid="tree-item"
      data-node-id={node.id}
      data-parent-id={parentId}
      data-state={isSelected ? 'selected' : 'idle'}
      className="group outline-none"
      onFocus={(event) => {
        // React onFocus rides focusin, which bubbles — a nested row
        // reaching focus would overwrite the active id on its way up
        // the tree. Only the event's own target may claim it.
        if (event.target === event.currentTarget) {
          tree.setActiveId(node.id)
        }
      }}
    >
      <div
        data-testid="tree-item-row"
        onClick={(): void => tree.select(node)}
        style={{ paddingLeft: `${(depth - 1) * 16 + 8}px` }}
        className={cn(
          'flex h-8 cursor-pointer select-none items-center gap-1.5 rounded-sm pr-2',
          'transition-colors duration-150 ease-state',
          'group-focus-visible:ring-2 group-focus-visible:ring-accent/60',
          isSelected ? 'bg-accent-soft text-ink' : 'text-ink-secondary hover:bg-surface-sunken hover:text-ink'
        )}
      >
        {hasChildren ? (
          <span
            aria-hidden="true"
            data-testid="tree-chevron"
            data-node-id={node.id}
            data-expanded={isExpanded}
            onClick={(event) => {
              event.stopPropagation()
              tree.toggle(node.id)
            }}
            className={cn(
              'flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded-xs text-ink-faint',
              'transition-colors duration-150 ease-state hover:text-ink'
            )}
          >
            <ChevronRightIcon
              size={14}
              className={cn('transition-transform duration-200 ease-state', isExpanded ? 'rotate-90' : 'rotate-0')}
            />
          </span>
        ) : (
          <span aria-hidden="true" data-testid="tree-leaf-spacer" className="h-5 w-5 shrink-0" />
        )}
        <span className="min-w-0 truncate text-[13px]">{node.label}</span>
        {node.meta !== undefined ? (
          <span
            data-testid="tree-item-meta"
            className="ml-auto shrink-0 font-mono text-[10px] uppercase tracking-[0.14em] text-ink-faint tabular-nums"
          >
            {node.meta}
          </span>
        ) : null}
      </div>
      {hasChildren && isExpanded ? renderBranchChildren(node, depth) : null}
    </div>
  )
})
