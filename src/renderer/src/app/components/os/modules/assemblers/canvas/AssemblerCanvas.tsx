/* ============================================================================
   ASSEMBLERS CANVAS
   ----------------------------------------------------------------------------
   Our own node editor for agent chains: a dot grid with pan/zoom, hairline
   node cards, bezier wiring, a kind palette and a contextual inspector.

   The canvas is presentational over the graph: every structural change goes
   back through `onChange` with the immutable graph the model returned. The
   only local state is the viewport, the selection and the gesture previews.
   All the coordinate math lives in viewport.ts; all graph rules live in the
   graph model.
   ========================================================================= */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
  CSSProperties,
  DragEvent as ReactDragEvent,
  KeyboardEvent as ReactKeyboardEvent,
  MouseEvent as ReactMouseEvent,
  PointerEvent as ReactPointerEvent,
  ReactNode
} from 'react'
import { CircleAlert, HelpCircle, Maximize2, Minus, Plus, X } from '@/components/ui/icons'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { cn } from '@/lib/utils'
import {
  NODE_SIZE,
  addNode,
  connect,
  disconnect,
  moveNode,
  portPosition,
  removeNode,
  type AssemblerEngineId,
  type AssemblerGraph,
  type AssemblerNode,
  type AssemblerPortId
} from '../graph/model'
import { edgePath } from '../graph/edges'
import { Inspector } from './Inspector'
import {
  NODE_KIND_META,
  NodeCard,
  nodeVisualStyle,
  type NodeExecutionState,
  type PortId
} from './NodeCard'
import { PALETTE_DND_MIME, Palette, type NodeKind, type PaletteTemplate } from './Palette'
import {
  boundsOf,
  fitViewport,
  screenToWorld,
  snap,
  worldToScreen,
  zoomAt,
  type Point,
  type Viewport
} from './viewport'

/** Node drag snaps to this grid unless Alt is held. */
const GRID = 8
/** World-space spacing of the dot grid. */
const DOT_SPACING = 24

export interface AssemblerCanvasProps {
  graph: AssemblerGraph
  /** Receives the next immutable graph for every structural change. */
  onChange: (graph: AssemblerGraph) => void
  /** Start the camera here and skip the first auto-fit (e.g. restoring a saved view). */
  initialViewport?: Viewport
  /** Live per-node execution status during a workflow run. */
  executionState?: Record<string, NodeExecutionState>
  /** True while a workflow run is actively executing. */
  isRunning?: boolean
  className?: string
}

type Selection = { kind: 'node'; id: string } | { kind: 'edge'; id: string } | null

type Session =
  | { type: 'pan'; pointerId: number; start: Point; origin: Viewport }
  | { type: 'node'; pointerId: number; id: string; start: Point; origin: Point }
  | { type: 'connect'; pointerId: number; fromId: string; fromPort: AssemblerPortId }
  | { type: 'palette'; pointerId: number; template: PaletteTemplate }

interface NodePreview {
  id: string
  x: number
  y: number
}

interface ConnectPreview {
  fromId: string
  fromPort: AssemblerPortId
  pointer: Point
  targetId: string | null
  invalid: boolean
}

interface PalettePreview {
  template: PaletteTemplate
  screen: Point
  world: Point
  inside: boolean
}

function messageOf(error: unknown): string {
  if (error instanceof Error && error.message) return error.message
  if (typeof error === 'string' && error.length > 0) return error
  return 'The assembler could not apply that change'
}

function nodeContains(node: AssemblerNode, point: Point, margin = 0): boolean {
  return (
    point.x >= node.x - margin &&
    point.x <= node.x + NODE_SIZE.width + margin &&
    point.y >= node.y - margin &&
    point.y <= node.y + NODE_SIZE.height + margin
  )
}

/** Topmost node under a world point (cards are hit-tested back to front). */
function hitNode(nodes: readonly AssemblerNode[], point: Point, excludeId?: string): AssemblerNode | null {
  for (let index = nodes.length - 1; index >= 0; index -= 1) {
    const node = nodes[index]
    if (node.id === excludeId) continue
    if (nodeContains(node, point, 6)) return node
  }
  return null
}

const TOOL_BUTTON =
  'flex size-6 items-center justify-center rounded-[6px] text-muted-foreground transition-colors duration-150 hover:bg-secondary hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring'

function ToolButton({
  label,
  onClick,
  children
}: {
  label: string
  onClick: () => void
  children: ReactNode
}) {
  return (
    <button type="button" aria-label={label} title={label} onClick={onClick} className={TOOL_BUTTON}>
      {children}
    </button>
  )
}

/** The keyboard and pointer paths, parked in a `?` popover instead of a banner. */
const CANVAS_SHORTCUTS: ReadonlyArray<readonly [keys: string, action: string]> = [
  ['Tab', 'Cycle through nodes'],
  ['Arrows', 'Nudge the selected node'],
  ['Shift + Arrows', 'Nudge by 32 px'],
  ['Enter', 'Focus the inspector'],
  ['Delete', 'Remove the selection'],
  ['Esc', 'Clear the selection'],
  ['Ctrl + Scroll', 'Zoom the canvas'],
  ['Scroll', 'Pan the canvas'],
  ['Double-click', 'Add an Agent node']
]

function CanvasHelp() {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button type="button" aria-label="Canvas shortcuts" title="Canvas shortcuts" className={TOOL_BUTTON}>
          <HelpCircle size={12} strokeWidth={1.8} />
        </button>
      </PopoverTrigger>
      <PopoverContent side="top" align="start" sideOffset={8} className="w-64 p-3">
        <p className="text-[length:var(--t-12)] font-medium text-foreground">Canvas shortcuts</p>
        <dl className="mt-2 grid grid-cols-[auto_1fr] items-baseline gap-x-3 gap-y-1.5 text-[length:var(--t-11)]">
          {CANVAS_SHORTCUTS.map(([keys, action]) => (
            <div key={keys} className="contents">
              <dt className="whitespace-nowrap font-mono text-muted-foreground">{keys}</dt>
              <dd className="text-muted-foreground">{action}</dd>
            </div>
          ))}
        </dl>
      </PopoverContent>
    </Popover>
  )
}

export function AssemblerCanvas({
  graph,
  onChange,
  initialViewport,
  executionState,
  isRunning = false,
  className
}: AssemblerCanvasProps) {
  const rootRef = useRef<HTMLDivElement>(null)
  const inspectorInputRef = useRef<HTMLInputElement>(null)
  const sessionRef = useRef<Session | null>(null)
  const abortRef = useRef<AbortController | null>(null)
  const didFitRef = useRef(initialViewport !== undefined)

  const [viewport, setViewport] = useState<Viewport>(initialViewport ?? { x: 0, y: 0, zoom: 1 })
  const [selection, setSelection] = useState<Selection>(null)
  const [hoveredEdgeId, setHoveredEdgeId] = useState<string | null>(null)
  const [hoveredPort, setHoveredPort] = useState<{ nodeId: string; port: PortId } | null>(null)
  const [gesture, setGesture] = useState<Session['type'] | null>(null)
  const [nodePreview, setNodePreview] = useState<NodePreview | null>(null)
  const [connectPreview, setConnectPreview] = useState<ConnectPreview | null>(null)
  const [palettePreview, setPalettePreview] = useState<PalettePreview | null>(null)
  const [error, setError] = useState<string | null>(null)

  const nodesById = useMemo(
    () => new Map(graph.nodes.map((node) => [node.id, node])),
    [graph.nodes]
  )
  const selectedNode =
    selection?.kind === 'node' ? (nodesById.get(selection.id) ?? null) : null

  const focusRoot = useCallback(() => {
    rootRef.current?.focus({ preventScroll: true })
  }, [])

  const clientToScreen = useCallback((client: Point): Point => {
    const rect = rootRef.current?.getBoundingClientRect()
    return { x: client.x - (rect?.left ?? 0), y: client.y - (rect?.top ?? 0) }
  }, [])

  const clientToWorld = useCallback(
    (client: Point): Point => screenToWorld(clientToScreen(client), viewport),
    [clientToScreen, viewport]
  )

  /** Run one model mutation, surfacing its typed errors inline instead of throwing. */
  const apply = useCallback(
    (mutate: () => AssemblerGraph) => {
      try {
        const next = mutate()
        setError(null)
        onChange(next)
      } catch (mutationError) {
        setError(messageOf(mutationError))
      }
    },
    [onChange]
  )

  const addNodeAt = useCallback(
    (
      kind: NodeKind,
      x: number,
      y: number,
      options?: { engineId?: AssemblerEngineId; label?: string }
    ) => {
      const base = options?.label ?? NODE_KIND_META[kind].label
      const count = graph.nodes.filter(
        (node) => node.kind === kind && (options?.engineId ? node.engineId === options.engineId : true)
      ).length
      try {
        const result = addNode(graph, {
          kind,
          label: count === 0 ? base : `${base} ${count + 1}`,
          x,
          y,
          ...(options?.engineId ? { engineId: options.engineId } : {})
        })
        setError(null)
        onChange(result.graph)
        setSelection({ kind: 'node', id: result.nodeId })
      } catch (addError) {
        setError(messageOf(addError))
      }
    },
    [graph, onChange]
  )

  const tryConnect = useCallback(
    (fromId: string, fromPort: AssemblerPortId, toId: string) => {
      try {
        const result = connect(graph, { nodeId: fromId, port: fromPort }, toId)
        setError(null)
        onChange(result.graph)
        setSelection({ kind: 'edge', id: result.edgeId })
      } catch (connectError) {
        setError(messageOf(connectError))
      }
    },
    [graph, onChange]
  )

  /** Point the camera at every node (or reset on an empty graph). */
  const fit = useCallback(() => {
    const element = rootRef.current
    if (!element || graph.nodes.length === 0) {
      setViewport({ x: 0, y: 0, zoom: 1 })
      return
    }
    const bounds = boundsOf(
      graph.nodes.map((node) => ({
        x: node.x,
        y: node.y,
        width: NODE_SIZE.width,
        height: NODE_SIZE.height
      }))
    )
    if (!bounds) return
    const rect = element.getBoundingClientRect()
    setViewport(fitViewport(bounds, { width: rect.width, height: rect.height }))
  }, [graph.nodes])

  /** Fit once, when the first content appears. */
  useEffect(() => {
    if (didFitRef.current || graph.nodes.length === 0) return
    didFitRef.current = true
    fit()
  }, [fit, graph.nodes.length])

  /** Abort any in-flight gesture when the canvas unmounts mid-drag. */
  useEffect(() => {
    return () => {
      abortRef.current?.abort()
      abortRef.current = null
      sessionRef.current = null
    }
  }, [])

  /** Ctrl/⌘ + wheel zooms around the pointer; a plain wheel pans. */
  useEffect(() => {
    const element = rootRef.current
    if (!element) return
    const onWheel = (event: WheelEvent) => {
      event.preventDefault()
      const rect = element.getBoundingClientRect()
      const anchor = { x: event.clientX - rect.left, y: event.clientY - rect.top }
      if (event.ctrlKey || event.metaKey) {
        const factor = Math.exp(-event.deltaY * 0.0015)
        setViewport((current) => zoomAt(current, anchor, current.zoom * factor))
      } else {
        setViewport((current) => ({
          ...current,
          x: current.x - event.deltaX,
          y: current.y - event.deltaY
        }))
      }
    }
    element.addEventListener('wheel', onWheel, { passive: false })
    return () => element.removeEventListener('wheel', onWheel)
  }, [])

  const zoomBy = (factor: number) => {
    const rect = rootRef.current?.getBoundingClientRect()
    const anchor = { x: (rect?.width ?? 0) / 2, y: (rect?.height ?? 0) / 2 }
    setViewport((current) => zoomAt(current, anchor, current.zoom * factor))
  }

  const resetZoom = () => {
    const rect = rootRef.current?.getBoundingClientRect()
    const anchor = { x: (rect?.width ?? 0) / 2, y: (rect?.height ?? 0) / 2 }
    setViewport((current) => zoomAt(current, anchor, 1))
  }

  const insertAtCentre = (template: PaletteTemplate) => {
    const rect = rootRef.current?.getBoundingClientRect()
    const world = screenToWorld(
      { x: (rect?.width ?? 0) / 2, y: (rect?.height ?? 0) / 2 },
      viewport
    )
    const cascade = (graph.nodes.length % 4) * 12
    addNodeAt(
      template.kind,
      world.x - NODE_SIZE.width / 2 + cascade,
      world.y - NODE_SIZE.height / 2 + cascade,
      { engineId: template.engineId, label: template.label }
    )
  }

  const abortSession = () => {
    abortRef.current?.abort()
    abortRef.current = null
    sessionRef.current = null
    setGesture(null)
    setNodePreview(null)
    setConnectPreview(null)
    setPalettePreview(null)
  }

  /**
   * Track one pointer gesture on the window until pointerup: pan, node move,
   * wiring or a palette drop. The gesture reads its starting graph/viewport,
   * so nothing depends on stale preview state.
   */
  const beginSession = (session: Session) => {
    sessionRef.current = session
    setGesture(session.type)
    const controller = new AbortController()
    abortRef.current = controller
    const { signal } = controller

    const finish = () => {
      if (abortRef.current === controller) {
        abortRef.current = null
        sessionRef.current = null
        setGesture(null)
        setNodePreview(null)
        setConnectPreview(null)
        setPalettePreview(null)
      }
      controller.abort()
    }

    const onMove = (event: PointerEvent) => {
      if (event.pointerId !== session.pointerId) return
      if (session.type === 'pan') {
        setViewport({
          ...session.origin,
          x: session.origin.x + (event.clientX - session.start.x),
          y: session.origin.y + (event.clientY - session.start.y)
        })
        return
      }
      const rect = rootRef.current?.getBoundingClientRect()
      if (!rect) return
      const inside =
        event.clientX >= rect.left &&
        event.clientX <= rect.right &&
        event.clientY >= rect.top &&
        event.clientY <= rect.bottom
      const world = screenToWorld(
        { x: event.clientX - rect.left, y: event.clientY - rect.top },
        viewport
      )
      if (session.type === 'node') {
        const step = event.altKey ? 0 : GRID
        const rawX = session.origin.x + (event.clientX - session.start.x) / viewport.zoom
        const rawY = session.origin.y + (event.clientY - session.start.y) / viewport.zoom
        setNodePreview({
          id: session.id,
          x: step ? snap(rawX, step) : rawX,
          y: step ? snap(rawY, step) : rawY
        })
      } else if (session.type === 'connect') {
        const target = hitNode(graph.nodes, world, session.fromId)
        const source = nodesById.get(session.fromId)
        setConnectPreview({
          fromId: session.fromId,
          fromPort: session.fromPort,
          pointer: world,
          targetId: target?.id ?? null,
          invalid: source ? nodeContains(source, world) : false
        })
      } else if (session.type === 'palette') {
        setPalettePreview({
          template: session.template,
          screen: { x: event.clientX - rect.left, y: event.clientY - rect.top },
          world,
          inside
        })
      }
    }

    const onUp = (event: PointerEvent) => {
      if (event.pointerId !== session.pointerId) return
      const rect = rootRef.current?.getBoundingClientRect()
      const world = rect
        ? screenToWorld(
            { x: event.clientX - rect.left, y: event.clientY - rect.top },
            viewport
          )
        : { x: 0, y: 0 }
      finish()
      if (session.type === 'node') {
        const step = event.altKey ? 0 : GRID
        const rawX = session.origin.x + (event.clientX - session.start.x) / viewport.zoom
        const rawY = session.origin.y + (event.clientY - session.start.y) / viewport.zoom
        const x = step ? snap(rawX, step) : rawX
        const y = step ? snap(rawY, step) : rawY
        if (x === session.origin.x && y === session.origin.y) return
        apply(() => moveNode(graph, session.id, x, y))
      } else if (session.type === 'connect') {
        const target = hitNode(graph.nodes, world, session.fromId)
        if (target) {
          tryConnect(session.fromId, session.fromPort, target.id)
        } else {
          const source = nodesById.get(session.fromId)
          if (source && nodeContains(source, world)) {
            setError('A node cannot connect to itself')
          }
        }
      } else if (session.type === 'palette') {
        const inside =
          !!rect &&
          event.clientX >= rect.left &&
          event.clientX <= rect.right &&
          event.clientY >= rect.top &&
          event.clientY <= rect.bottom
        if (inside) {
          addNodeAt(
            session.template.kind,
            snap(world.x - NODE_SIZE.width / 2, GRID),
            snap(world.y - NODE_SIZE.height / 2, GRID),
            { engineId: session.template.engineId, label: session.template.label }
          )
        }
      }
    }

    const onCancel = () => finish()

    window.addEventListener('pointermove', onMove, { signal })
    window.addEventListener('pointerup', onUp, { signal })
    window.addEventListener('pointercancel', onCancel, { signal })
  }

  const onCanvasPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    focusRoot()
    if (event.button === 1) event.preventDefault()
    if (event.button !== 0 && event.button !== 1) return
    setSelection(null)
    setError(null)
    beginSession({
      type: 'pan',
      pointerId: event.pointerId,
      start: { x: event.clientX, y: event.clientY },
      origin: viewport
    })
  }

  const onNodePointerDown = (event: ReactPointerEvent<HTMLDivElement>, node: AssemblerNode) => {
    if (event.button !== 0) return
    event.stopPropagation()
    focusRoot()
    setSelection({ kind: 'node', id: node.id })
    setError(null)
    beginSession({
      type: 'node',
      pointerId: event.pointerId,
      id: node.id,
      start: { x: event.clientX, y: event.clientY },
      origin: { x: node.x, y: node.y }
    })
  }

  const onPortPointerDown = (
    event: ReactPointerEvent<HTMLButtonElement>,
    node: AssemblerNode,
    port: PortId
  ) => {
    if (event.button !== 0) return
    event.stopPropagation()
    if (port === 'in') return
    event.preventDefault()
    focusRoot()
    setSelection({ kind: 'node', id: node.id })
    setError(null)
    beginSession({
      type: 'connect',
      pointerId: event.pointerId,
      fromId: node.id,
      fromPort: port
    })
  }

  const onPaletteDragStart = (
    event: ReactPointerEvent<HTMLButtonElement>,
    template: PaletteTemplate
  ) => {
    if (event.button !== 0) return
    beginSession({ type: 'palette', pointerId: event.pointerId, template })
  }

  const onCanvasDragOver = (event: ReactDragEvent<HTMLDivElement>) => {
    if (!event.dataTransfer.types.includes(PALETTE_DND_MIME)) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'copy'
  }

  const onCanvasDrop = (event: ReactDragEvent<HTMLDivElement>) => {
    const raw = event.dataTransfer.getData(PALETTE_DND_MIME)
    if (!raw) return
    event.preventDefault()
    try {
      const parsed = JSON.parse(raw) as Partial<PaletteTemplate>
      if (!parsed.kind) return
      const world = clientToWorld({ x: event.clientX, y: event.clientY })
      addNodeAt(
        parsed.kind,
        snap(world.x - NODE_SIZE.width / 2, GRID),
        snap(world.y - NODE_SIZE.height / 2, GRID),
        { engineId: parsed.engineId, label: parsed.label }
      )
    } catch {
      /* ignore malformed drop payload */
    }
  }

  const onCanvasDoubleClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement
    if (target.closest('[data-node-id], [data-edge-hit], button, input, textarea')) return
    const world = clientToWorld({ x: event.clientX, y: event.clientY })
    addNodeAt('agent', world.x - NODE_SIZE.width / 2, world.y - NODE_SIZE.height / 2)
  }

  const patchSelectedNode = (patch: Partial<AssemblerNode>) => {
    if (!selectedNode) return
    const next: AssemblerNode = { ...selectedNode, ...patch, id: selectedNode.id }
    onChange({
      ...graph,
      nodes: graph.nodes.map((node) => (node.id === selectedNode.id ? next : node))
    })
  }

  const deleteSelectedNode = () => {
    if (!selectedNode) return
    apply(() => removeNode(graph, selectedNode.id))
    setSelection(null)
  }

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement
    const inField = target.closest('input, textarea, select, [contenteditable="true"]') !== null

    if (event.key === 'Escape') {
      if (sessionRef.current) {
        abortSession()
      } else {
        setSelection(null)
        setError(null)
        focusRoot()
      }
      return
    }

    if (inField || target !== rootRef.current) return

    switch (event.key) {
      case 'Tab': {
        if (graph.nodes.length === 0) return
        event.preventDefault()
        const order = graph.nodes.map((node) => node.id)
        const current = selection?.kind === 'node' ? order.indexOf(selection.id) : -1
        const delta = event.shiftKey ? -1 : 1
        const next = (current + delta + order.length) % order.length
        setSelection({ kind: 'node', id: order[next] })
        break
      }
      case 'ArrowUp':
      case 'ArrowDown':
      case 'ArrowLeft':
      case 'ArrowRight': {
        if (!selectedNode) return
        event.preventDefault()
        const step = event.shiftKey ? 32 : GRID
        const dx = event.key === 'ArrowLeft' ? -step : event.key === 'ArrowRight' ? step : 0
        const dy = event.key === 'ArrowUp' ? -step : event.key === 'ArrowDown' ? step : 0
        apply(() => moveNode(graph, selectedNode.id, selectedNode.x + dx, selectedNode.y + dy))
        break
      }
      case 'Enter': {
        if (!selectedNode) return
        event.preventDefault()
        inspectorInputRef.current?.focus()
        break
      }
      case 'Delete':
      case 'Backspace': {
        if (!selection) return
        event.preventDefault()
        if (selection.kind === 'node') {
          apply(() => removeNode(graph, selection.id))
        } else {
          apply(() => disconnect(graph, selection.id))
        }
        setSelection(null)
        break
      }
      default:
        break
    }
  }

  const gridStyle: CSSProperties = {
    backgroundImage: 'radial-gradient(var(--border) 1px, transparent 1px)',
    backgroundSize: `${DOT_SPACING * viewport.zoom}px ${DOT_SPACING * viewport.zoom}px`,
    backgroundPosition: `${viewport.x}px ${viewport.y}px`
  }

  const worldStyle: CSSProperties = {
    transform: `translate3d(${viewport.x}px, ${viewport.y}px, 0) scale(${viewport.zoom})`,
    transformOrigin: '0 0'
  }

  const zoomPercent = Math.round(viewport.zoom * 100)
  const helpId = 'assembler-canvas-help'

  const connectHintFor = (node: AssemblerNode): { port: PortId; valid: boolean } | null => {
    if (!connectPreview) return null
    if (connectPreview.targetId === node.id) return { port: 'in', valid: true }
    if (connectPreview.invalid && connectPreview.fromId === node.id) {
      return { port: connectPreview.fromPort, valid: false }
    }
    return null
  }

  const highlightedPortsFor = (nodeId: string): PortId[] => {
    const ports: PortId[] = []
    for (const edge of graph.edges) {
      const edgeHovered =
        hoveredEdgeId === edge.id ||
        (hoveredPort?.nodeId === edge.from && hoveredPort.port === edge.fromPort) ||
        (hoveredPort?.nodeId === edge.to && hoveredPort.port === 'in')
      if (!edgeHovered) continue
      if (edge.from === nodeId && !ports.includes(edge.fromPort)) ports.push(edge.fromPort)
      if (edge.to === nodeId && !ports.includes('in')) ports.push('in')
    }
    return ports
  }

  return (
    <div
      className={cn(
        'flex h-full min-h-0 w-full overflow-hidden bg-background text-foreground',
        className
      )}
      onKeyDown={handleKeyDown}
    >
      <Palette
        onInsert={insertAtCentre}
        onDragStart={onPaletteDragStart}
        activeTemplateId={palettePreview?.template.id ?? null}
      />

      <div
        ref={rootRef}
        tabIndex={0}
        role="region"
        aria-label="Assembler canvas"
        aria-describedby={helpId}
        data-canvas-viewport
        onPointerDown={onCanvasPointerDown}
        onDoubleClick={onCanvasDoubleClick}
        onDragOver={onCanvasDragOver}
        onDrop={onCanvasDrop}
        className={cn(
          'relative min-w-0 flex-1 select-none overflow-hidden bg-background outline-none',
          'focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring',
          gesture === 'pan' && 'cursor-grabbing',
          gesture === 'connect' && 'cursor-crosshair',
          gesture === 'palette' && 'cursor-copy'
        )}
      >
        <p id={helpId} className="sr-only">
          Assembler canvas. Tab cycles nodes, arrow keys nudge the selected node, Enter
          opens the inspector, Delete removes the selection and Escape clears it.
        </p>
        {/* Dot grid: one repeated hairline dot, pinned to the world transform. */}
        <div aria-hidden data-canvas-grid className="pointer-events-none absolute inset-0" style={gridStyle} />

        {/* Edges live in screen space so strokes and hit areas stay constant. */}
        <svg
          role="group"
          aria-label="Connections"
          className="pointer-events-none absolute inset-0 h-full w-full overflow-hidden"
        >
          <defs>
            <style>{`
              @keyframes assembler-edge-flow {
                from { stroke-dashoffset: 24; }
                to { stroke-dashoffset: 0; }
              }
            `}</style>
            <marker
              id="assembler-arrow"
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="5"
              markerHeight="5"
              orient="auto-start-reverse"
            >
              <path d="M 0 1.5 L 8.5 5 L 0 8.5 z" fill="currentColor" />
            </marker>
          </defs>
          {graph.edges.map((edge) => {
            const fromNode = nodesById.get(edge.from)
            const toNode = nodesById.get(edge.to)
            if (!fromNode || !toNode) return null
            // Edges follow the live drag preview, not just the committed graph.
            const fromDisplay =
              nodePreview?.id === fromNode.id
                ? { ...fromNode, x: nodePreview.x, y: nodePreview.y }
                : fromNode
            const toDisplay =
              nodePreview?.id === toNode.id
                ? { ...toNode, x: nodePreview.x, y: nodePreview.y }
                : toNode
            const from = worldToScreen(portPosition(fromDisplay, edge.fromPort), viewport)
            const to = worldToScreen(portPosition(toDisplay, 'in'), viewport)
            const path = edgePath(from, to)
            const selected = selection?.kind === 'edge' && selection.id === edge.id
            const isHovered =
              hoveredEdgeId === edge.id ||
              (hoveredPort?.nodeId === edge.from && hoveredPort.port === edge.fromPort) ||
              (hoveredPort?.nodeId === edge.to && hoveredPort.port === 'in')
            const fromStatus = executionState?.[edge.from]?.status
            const strokeColor = selected
              ? 'var(--foreground)'
              : isHovered
                ? 'var(--ring)'
                : edge.fromPort === 'true'
                  ? 'var(--success, #22c55e)'
                  : edge.fromPort === 'false'
                    ? 'var(--destructive, #ef4444)'
                    : 'var(--border)'
            const flowColor =
              fromStatus === 'success'
                ? '#22c55e'
                : fromStatus === 'running'
                  ? '#38bdf8'
                  : 'var(--ring)'
            return (
              <g
                key={edge.id}
                data-edge-id={edge.id}
                data-edge-hovered={isHovered || undefined}
                style={{ color: strokeColor }}
              >
                {isHovered && (
                  <path
                    d={path}
                    fill="none"
                    strokeWidth={7}
                    strokeOpacity={0.22}
                    className="transition-opacity duration-150"
                    style={{ stroke: strokeColor, filter: 'drop-shadow(0 0 6px currentColor)' }}
                  />
                )}
                <path
                  d={path}
                  fill="none"
                  strokeWidth={selected || isHovered ? 2.25 : 1.5}
                  markerEnd="url(#assembler-arrow)"
                  className="transition-[stroke,stroke-width] duration-150"
                  style={{ stroke: strokeColor }}
                />
                {isRunning && (
                  <path
                    d={path}
                    fill="none"
                    strokeWidth={2}
                    strokeDasharray="6 6"
                    data-edge-animated="true"
                    style={{
                      stroke: flowColor,
                      animation: 'assembler-edge-flow 0.65s linear infinite'
                    }}
                  />
                )}
                <path
                  d={path}
                  fill="none"
                  stroke="transparent"
                  strokeWidth={14}
                  data-edge-hit={edge.id}
                  className="pointer-events-auto cursor-pointer"
                  onPointerDown={(event) => event.stopPropagation()}
                  onMouseEnter={() => setHoveredEdgeId(edge.id)}
                  onMouseLeave={() => setHoveredEdgeId((prev) => (prev === edge.id ? null : prev))}
                  onClick={() => {
                    setSelection({ kind: 'edge', id: edge.id })
                    setError(null)
                    focusRoot()
                  }}
                >
                  <title>{`Connection ${edge.from} to ${edge.to}`}</title>
                </path>
              </g>
            )
          })}
          {connectPreview &&
            (() => {
              const source = nodesById.get(connectPreview.fromId)
              if (!source) return null
              const from = worldToScreen(portPosition(source, connectPreview.fromPort), viewport)
              const to = worldToScreen(connectPreview.pointer, viewport)
              return (
                <path
                  d={edgePath(from, to)}
                  fill="none"
                  strokeWidth={1.5}
                  strokeDasharray="4 4"
                  style={{ stroke: connectPreview.invalid ? 'var(--destructive)' : 'var(--ring)' }}
                />
              )
            })()}
        </svg>

        {/* The world: nodes at their world coordinates under one transform. */}
        <div className="absolute left-0 top-0" style={worldStyle}>
          {palettePreview?.inside && (
            <div
              aria-hidden
              className="absolute rounded-[var(--shape-control)] border border-dashed border-foreground/25 bg-foreground/[0.03]"
              style={{
                width: NODE_SIZE.width,
                height: NODE_SIZE.height,
                transform: `translate3d(${palettePreview.world.x - NODE_SIZE.width / 2}px, ${palettePreview.world.y - NODE_SIZE.height / 2}px, 0)`
              }}
            />
          )}
          {graph.nodes.map((node) => (
            <NodeCard
              key={node.id}
              node={node}
              position={nodePreview?.id === node.id ? nodePreview : undefined}
              selected={selection?.kind === 'node' && selection.id === node.id}
              dragging={nodePreview?.id === node.id}
              connectHint={connectHintFor(node)}
              highlightedPorts={highlightedPortsFor(node.id)}
              execution={executionState?.[node.id]}
              onPointerDown={(event) => onNodePointerDown(event, node)}
              onPortPointerDown={(event, port) => onPortPointerDown(event, node, port)}
              onPortPointerEnter={(port) => setHoveredPort({ nodeId: node.id, port })}
              onPortPointerLeave={() =>
                setHoveredPort((prev) => (prev?.nodeId === node.id ? null : prev))
              }
              className={cn(
                nodePreview?.id === node.id
                  ? 'z-20'
                  : selection?.kind === 'node' && selection.id === node.id
                    ? 'z-10'
                    : 'z-0'
              )}
            />
          ))}
        </div>

        {graph.nodes.length === 0 && (
          <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-1 px-6 text-center">
            <p className="text-[length:var(--t-13)] font-medium text-muted-foreground">
              Drop a node to begin
            </p>
            <p className="max-w-[38ch] text-[length:var(--t-11)] leading-relaxed text-muted-foreground">
              Drag a kind from the palette, or double-click anywhere for an Agent.
            </p>
          </div>
        )}

        {/* One compact floating zoom / fit cluster; hints live behind `?`. */}
        <div
          onPointerDown={(event) => event.stopPropagation()}
          className="absolute bottom-3 left-3 flex items-center gap-0.5 rounded-[var(--shape-control)] border border-border/80 bg-card/95 p-1 shadow-sm backdrop-blur-md"
        >
          <ToolButton label="Zoom out" onClick={() => zoomBy(1 / 1.2)}>
            <Minus size={12} strokeWidth={1.8} />
          </ToolButton>
          <button
            type="button"
            onClick={resetZoom}
            title="Reset zoom to 100%"
            aria-label={`Zoom ${zoomPercent} percent`}
            className="w-10 rounded-[5px] py-0.5 text-center font-mono text-[length:var(--t-11)] tabular-nums text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
          >
            {zoomPercent}%
          </button>
          <ToolButton label="Zoom in" onClick={() => zoomBy(1.2)}>
            <Plus size={12} strokeWidth={1.8} />
          </ToolButton>
          <span aria-hidden className="mx-0.5 h-3.5 w-px bg-border" />
          <ToolButton label="Fit to content" onClick={fit}>
            <Maximize2 size={12} strokeWidth={1.8} />
          </ToolButton>
          <span aria-hidden className="mx-0.5 h-3.5 w-px bg-border" />
          <CanvasHelp />
        </div>

        {/* Drag ghost for palette drops. */}
        {palettePreview?.inside &&
          (() => {
            const visual = nodeVisualStyle({
              kind: palettePreview.template.kind,
              engineId: palettePreview.template.engineId
            })
            const Icon = visual.Icon
            return (
              <div
                aria-hidden
                className="pointer-events-none absolute z-30 flex items-center gap-1.5 rounded-[var(--shape-control)] border border-border bg-card px-2 py-1 text-[length:var(--t-11)] text-foreground opacity-90 shadow-sm"
                style={{ left: palettePreview.screen.x + 10, top: palettePreview.screen.y + 10 }}
              >
                <Icon size={11} strokeWidth={1.8} />
                {palettePreview.template.label}
              </div>
            )
          })()}

        {error && (
          <div
            role="alert"
            onPointerDown={(event) => event.stopPropagation()}
            className="absolute bottom-12 left-1/2 z-30 flex max-w-[calc(100%-24px)] -translate-x-1/2 items-center gap-1.5 rounded-full bg-background/95 px-2.5 py-1 text-[length:var(--t-11)] text-destructive"
          >
            <CircleAlert size={12} strokeWidth={1.8} className="shrink-0" />
            <span className="min-w-0 truncate">{error}</span>
            <button
              type="button"
              aria-label="Dismiss error"
              onClick={() => setError(null)}
              className="shrink-0 rounded-full p-0.5 text-destructive/70 transition-colors duration-150 hover:text-destructive focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-destructive"
            >
              <X size={11} strokeWidth={2} />
            </button>
          </div>
        )}
      </div>

      {selectedNode && (
        <Inspector
          node={selectedNode}
          onChange={patchSelectedNode}
          onDelete={deleteSelectedNode}
          onClose={() => {
            setSelection(null)
            focusRoot()
          }}
          labelInputRef={inspectorInputRef}
        />
      )}
    </div>
  )
}

export default AssemblerCanvas
