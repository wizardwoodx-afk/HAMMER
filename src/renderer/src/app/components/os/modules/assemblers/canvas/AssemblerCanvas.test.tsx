import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import {
  addNode,
  connect,
  createGraph,
  setAssemblerIdCounter,
  type AssemblerGraph
} from '../graph/model'
import { AssemblerCanvas } from './AssemblerCanvas'

function fixture(): AssemblerGraph {
  const empty = createGraph('Test assembler', 'ag_test')
  const trigger = addNode(empty, {
    kind: 'trigger',
    label: 'Kickoff',
    x: 40,
    y: 40,
    engineId: 'personal'
  })
  return addNode(trigger.graph, {
    kind: 'agent',
    label: 'Researcher',
    x: 400,
    y: 40,
    agentId: 'agent_1'
  }).graph
}

function wired(): AssemblerGraph {
  const graph = fixture()
  return connect(graph, { nodeId: graph.nodes[0].id, port: 'out' }, graph.nodes[1].id).graph
}

function Harness({ initial, onChange }: { initial: AssemblerGraph; onChange?: (graph: AssemblerGraph) => void }) {
  const [graph, setGraph] = useState(initial)
  return (
    <AssemblerCanvas
      graph={graph}
      initialViewport={{ x: 0, y: 0, zoom: 1 }}
      onChange={(next) => {
        onChange?.(next)
        setGraph(next)
      }}
    />
  )
}

function canvas(): HTMLElement {
  return screen.getByRole('region', { name: 'Assembler canvas' })
}

function lastGraph(onChange: ReturnType<typeof vi.fn>): AssemblerGraph {
  const calls = onChange.mock.calls
  return calls[calls.length - 1][0] as AssemblerGraph
}

beforeEach(() => {
  setAssemblerIdCounter(0)
})

afterEach(() => {
  cleanup()
})

describe('AssemblerCanvas', () => {
  it('renders nodes, engine badges and the palette', () => {
    render(<Harness initial={fixture()} />)
    expect(screen.getByText('Kickoff')).toBeTruthy()
    expect(screen.getByText('Researcher')).toBeTruthy()
    expect(screen.getByText('Home')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Add Trigger node' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Add Agent node' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Add Gate node' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Add Output node' })).toBeTruthy()
  })

  it('adds an Agent node on double-click', () => {
    const onChange = vi.fn()
    render(<Harness initial={fixture()} onChange={onChange} />)
    fireEvent.doubleClick(canvas(), { clientX: 300, clientY: 220 })
    const next = lastGraph(onChange)
    expect(next.nodes).toHaveLength(3)
    expect(next.nodes[2].kind).toBe('agent')
    expect(Number.isFinite(next.nodes[2].x)).toBe(true)
  })

  it('cycles selection with Tab and clears it with Escape', () => {
    render(<Harness initial={fixture()} />)
    fireEvent.keyDown(canvas(), { key: 'Tab' })
    expect(screen.getByLabelText('Node inspector')).toBeTruthy()
    expect((screen.getByLabelText('Label') as HTMLInputElement).value).toBe('Kickoff')

    fireEvent.keyDown(canvas(), { key: 'Tab' })
    expect((screen.getByLabelText('Label') as HTMLInputElement).value).toBe('Researcher')

    fireEvent.keyDown(canvas(), { key: 'Tab', shiftKey: true })
    expect((screen.getByLabelText('Label') as HTMLInputElement).value).toBe('Kickoff')

    fireEvent.keyDown(canvas(), { key: 'Escape' })
    expect(screen.queryByLabelText('Node inspector')).toBeNull()
  })

  it('nudges the selected node by 8, or 32 with Shift', () => {
    const onChange = vi.fn()
    render(<Harness initial={fixture()} onChange={onChange} />)
    fireEvent.keyDown(canvas(), { key: 'Tab' })
    fireEvent.keyDown(canvas(), { key: 'ArrowRight' })
    expect(lastGraph(onChange).nodes[0]).toMatchObject({ x: 48, y: 40 })
    fireEvent.keyDown(canvas(), { key: 'ArrowDown', shiftKey: true })
    expect(lastGraph(onChange).nodes[0]).toMatchObject({ x: 48, y: 72 })
  })

  it('removes the selected node with Delete', () => {
    const onChange = vi.fn()
    render(<Harness initial={fixture()} onChange={onChange} />)
    fireEvent.keyDown(canvas(), { key: 'Tab' })
    fireEvent.keyDown(canvas(), { key: 'Delete' })
    expect(lastGraph(onChange).nodes).toHaveLength(1)
    expect(screen.queryByLabelText('Node inspector')).toBeNull()
  })

  it('edits the label and deletes from the inspector', () => {
    const onChange = vi.fn()
    render(<Harness initial={fixture()} onChange={onChange} />)
    fireEvent.keyDown(canvas(), { key: 'Tab' })
    fireEvent.change(screen.getByLabelText('Label'), { target: { value: 'Start' } })
    expect(lastGraph(onChange).nodes[0].label).toBe('Start')

    fireEvent.click(screen.getByRole('button', { name: 'Delete node' }))
    expect(lastGraph(onChange).nodes).toHaveLength(1)
    expect(screen.queryByLabelText('Node inspector')).toBeNull()
  })

  it('inserts a palette kind with a click', () => {
    const onChange = vi.fn()
    render(<Harness initial={fixture()} onChange={onChange} />)
    fireEvent.click(screen.getByRole('button', { name: 'Add Gate node' }))
    const next = lastGraph(onChange)
    expect(next.nodes).toHaveLength(3)
    expect(next.nodes[2].kind).toBe('gate')
  })

  it('drags a node with snapping, and Alt disables the grid', () => {
    const onChange = vi.fn()
    render(<Harness initial={fixture()} onChange={onChange} />)
    const nodeId = fixtureNodeId()
    const card = document.querySelector(`[data-node-id="${nodeId}"]`) as HTMLElement

    fireEvent.pointerDown(card, { pointerId: 2, button: 0, clientX: 50, clientY: 50 })
    fireEvent.pointerMove(window, { pointerId: 2, clientX: 63, clientY: 57 })
    fireEvent.pointerUp(window, { pointerId: 2, clientX: 63, clientY: 57 })
    expect(lastGraph(onChange).nodes[0]).toMatchObject({ x: 56, y: 48 })

    const cardAgain = document.querySelector(`[data-node-id="${nodeId}"]`) as HTMLElement
    fireEvent.pointerDown(cardAgain, { pointerId: 3, button: 0, clientX: 50, clientY: 50 })
    fireEvent.pointerMove(window, { pointerId: 3, clientX: 63, clientY: 57, altKey: true })
    fireEvent.pointerUp(window, { pointerId: 3, clientX: 63, clientY: 57, altKey: true })
    expect(lastGraph(onChange).nodes[0]).toMatchObject({ x: 69, y: 55 })
  })

  it('wires an output port to another node', () => {
    const onChange = vi.fn()
    render(<Harness initial={fixture()} onChange={onChange} />)
    const port = screen.getByRole('button', { name: 'output of Kickoff' })
    fireEvent.pointerDown(port, { pointerId: 5, button: 0, clientX: 260, clientY: 76 })
    fireEvent.pointerMove(window, { pointerId: 5, clientX: 450, clientY: 76 })
    fireEvent.pointerUp(window, { pointerId: 5, clientX: 450, clientY: 76 })

    const next = lastGraph(onChange)
    expect(next.edges).toHaveLength(1)
    expect(next.edges[0]).toMatchObject({
      from: next.nodes[0].id,
      to: next.nodes[1].id,
      fromPort: 'out'
    })
  })

  it('reports a self-connection inline instead of crashing', () => {
    const onChange = vi.fn()
    render(<Harness initial={fixture()} onChange={onChange} />)
    const port = screen.getByRole('button', { name: 'output of Kickoff' })
    fireEvent.pointerDown(port, { pointerId: 6, button: 0, clientX: 260, clientY: 76 })
    fireEvent.pointerUp(window, { pointerId: 6, clientX: 100, clientY: 60 })
    expect(screen.getByRole('alert').textContent).toContain('cannot connect to itself')
    expect(onChange).not.toHaveBeenCalled()
  })

  it('selects an edge and deletes it with Delete', () => {
    const onChange = vi.fn()
    render(<Harness initial={wired()} onChange={onChange} />)
    const hit = document.querySelector('[data-edge-hit]') as SVGPathElement
    expect(hit).toBeTruthy()
    fireEvent.click(hit)
    fireEvent.keyDown(canvas(), { key: 'Delete' })
    expect(lastGraph(onChange).edges).toHaveLength(0)
  })

  it('zooms around the pointer with Ctrl+wheel, within limits', () => {
    render(<Harness initial={fixture()} />)
    ctrlWheel(canvas(), -100)
    expect(screen.getByLabelText('Zoom 116 percent')).toBeTruthy()
    for (let index = 0; index < 12; index += 1) {
      ctrlWheel(canvas(), -400)
    }
    expect(screen.getByLabelText('Zoom 200 percent')).toBeTruthy()
  })

  it('pans by dragging empty canvas space', () => {
    render(<Harness initial={fixture()} />)
    fireEvent.pointerDown(canvas(), { pointerId: 9, button: 0, clientX: 100, clientY: 100 })
    fireEvent.pointerMove(window, { pointerId: 9, clientX: 140, clientY: 120 })
    fireEvent.pointerUp(window, { pointerId: 9, clientX: 140, clientY: 120 })
    const grid = document.querySelector('[data-canvas-grid]') as HTMLElement
    expect(grid.style.backgroundPosition).toBe('40px 20px')
  })

  it('supports zoom in, zoom out, and reset zoom via floating viewport controls', () => {
    render(<Harness initial={fixture()} />)
    fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }))
    expect(screen.getByLabelText('Zoom 120 percent')).toBeTruthy()
    fireEvent.click(screen.getByLabelText('Zoom 120 percent'))
    expect(screen.getByLabelText('Zoom 100 percent')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Zoom out' }))
    expect(screen.getByLabelText('Zoom 83 percent')).toBeTruthy()
  })

  it('renders animated dashed edges when running and port-to-port glow on edge hover', () => {
    const graph = wired()
    render(<AssemblerCanvas graph={graph} initialViewport={{ x: 0, y: 0, zoom: 1 }} onChange={() => {}} isRunning />)
    const animated = document.querySelector('[data-edge-animated="true"]') as SVGPathElement
    expect(animated).toBeTruthy()
    expect(animated.getAttribute('stroke-dasharray')).toBe('6 6')

    const hit = document.querySelector('[data-edge-hit]') as SVGPathElement
    fireEvent.mouseEnter(hit)
    const edgeGroup = document.querySelector('[data-edge-id]') as SVGGElement
    expect(edgeGroup.dataset.edgeHovered).toBe('true')
    const highlighted = document.querySelectorAll('[data-highlighted="true"]')
    expect(highlighted.length).toBe(2)
  })

  it('displays running and success execution badges on NodeCard', () => {
    const graph = wired()
    const n0 = graph.nodes[0].id
    const n1 = graph.nodes[1].id
    render(
      <AssemblerCanvas
        graph={graph}
        initialViewport={{ x: 0, y: 0, zoom: 1 }}
        onChange={() => {}}
        executionState={{
          [n0]: { status: 'success', durationMs: 320 },
          [n1]: { status: 'running' }
        }}
      />
    )
    expect(screen.getByLabelText('Succeeded in 320ms')).toBeTruthy()
    expect(screen.getByLabelText('Running')).toBeTruthy()
  })
})

/** The first node id of the fixture graph, rebuilt deterministically. */
function fixtureNodeId(): string {
  return (document.querySelector('[data-node-id]') as HTMLElement).dataset.nodeId as string
}

/**
 * happy-dom drops mouse modifier flags from WheelEvent init, so the event is
 * built and patched explicitly: ctrlKey is what routes a wheel to zoom.
 */
function ctrlWheel(target: Element, deltaY: number): void {
  const event = new WheelEvent('wheel', {
    deltaY,
    clientX: 400,
    clientY: 300,
    bubbles: true,
    cancelable: true
  })
  Object.defineProperty(event, 'ctrlKey', { configurable: true, value: true })
  fireEvent(target, event)
}
