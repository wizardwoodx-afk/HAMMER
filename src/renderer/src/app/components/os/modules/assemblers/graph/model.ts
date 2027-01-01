/* ============================================================================
   Assembler graph model.

   Pure, immutable operations over the agent-chain graph: nodes, edges and
   validation. Every function returns a fresh value and never mutates its
   input. Ids are deterministic (`an_`/`ae_`/`ag_` plus a monotonic counter),
   never random, so the same call sequence always produces the same ids.
   ========================================================================= */

export type AssemblerNodeId = string
export type AssemblerPortId = 'out' | 'true' | 'false'
export type AssemblerNodeKind = 'trigger' | 'agent' | 'gate' | 'output' | 'tool' | 'approval'
export type AssemblerEngineId = 'personal' | 'work'
export type AssemblerPort = 'in' | AssemblerPortId

export type AssemblerGraphErrorCode =
  | 'unknown-node'
  | 'self-edge'
  | 'duplicate-edge'
  | 'cycle'
  | 'invalid-port'
  | 'invalid-input'

export interface AssemblerNode {
  id: AssemblerNodeId
  kind: AssemblerNodeKind
  label: string
  agentId?: string
  engineId?: AssemblerEngineId
  x: number
  y: number
  config?: Record<string, unknown>
}

export interface AssemblerEdge {
  id: string
  from: AssemblerNodeId
  to: AssemblerNodeId
  fromPort: AssemblerPortId
}

export interface AssemblerGraph {
  id: string
  name: string
  version: 1
  nodes: AssemblerNode[]
  edges: AssemblerEdge[]
}

/** Fields accepted when appending a node to a graph. */
export interface AssemblerNodeInput {
  kind: AssemblerNodeKind
  label: string
  x: number
  y: number
  agentId?: string
  engineId?: AssemblerEngineId
  config?: Record<string, unknown>
}

export interface AssemblerGraphValidation {
  ok: boolean
  problems: string[]
}

/** Node box used by the canvas for layout and port geometry. */
export const NODE_SIZE: { width: number; height: number } = { width: 220, height: 72 }

const ERROR_MESSAGES: Record<AssemblerGraphErrorCode, string> = {
  'unknown-node': 'The node does not exist in this graph',
  'self-edge': 'A node cannot connect to itself',
  'duplicate-edge': 'This connection already exists',
  cycle: 'This connection would create a cycle',
  'invalid-port': 'The port is not valid for this node',
  'invalid-input': 'Invalid assembler graph input'
}

export class AssemblerGraphError extends Error {
  readonly code: AssemblerGraphErrorCode

  constructor(code: AssemblerGraphErrorCode, message?: string) {
    super(message ?? ERROR_MESSAGES[code] ?? 'Assembler graph error')
    this.name = 'AssemblerGraphError'
    this.code = code
  }
}

type IdPrefix = 'an' | 'ae' | 'ag'

const idCounters: Record<IdPrefix, number> = { an: 0, ae: 0, ag: 0 }

/**
 * Seed the deterministic id counter. The default counter is monotonic for the
 * lifetime of the module; tests and replays inject a known start so ids are
 * reproducible. Never uuid-based.
 */
export function setAssemblerIdCounter(next: number): void {
  const start = typeof next === 'number' && Number.isFinite(next) ? Math.max(0, Math.floor(next)) : 0
  idCounters.an = start
  idCounters.ae = start
  idCounters.ag = start
}

function nextId(prefix: IdPrefix, taken?: ReadonlySet<string>): string {
  do {
    idCounters[prefix] += 1
  } while (taken?.has(`${prefix}_${idCounters[prefix]}`))
  return `${prefix}_${idCounters[prefix]}`
}

const NODE_KINDS: ReadonlySet<string> = new Set<AssemblerNodeKind>([
  'trigger',
  'agent',
  'gate',
  'output',
  'tool',
  'approval'
])
const OUT_PORTS: ReadonlySet<AssemblerPortId> = new Set<AssemblerPortId>(['out'])
const GATE_PORTS: ReadonlySet<AssemblerPortId> = new Set<AssemblerPortId>(['true', 'false'])
const NO_PORTS: ReadonlySet<AssemblerPortId> = new Set<AssemblerPortId>()

function allowedPorts(kind: AssemblerNodeKind): ReadonlySet<AssemblerPortId> {
  switch (kind) {
    case 'gate':
    case 'approval':
      return GATE_PORTS
    case 'trigger':
    case 'agent':
    case 'tool':
    case 'output':
      return OUT_PORTS
    default:
      return NO_PORTS
  }
}

function isAssemblerPort(value: unknown): value is AssemblerPortId {
  return value === 'out' || value === 'true' || value === 'false'
}

function requireGraph(graph: AssemblerGraph): void {
  if (
    !graph ||
    typeof graph !== 'object' ||
    !Array.isArray(graph.nodes) ||
    !Array.isArray(graph.edges)
  ) {
    throw new AssemblerGraphError('invalid-input', 'A graph needs nodes and edges arrays')
  }
}

function requireCoordinate(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new AssemblerGraphError('invalid-input', `${field} must be a finite number`)
  }
  return value
}

function isNodeLike(value: unknown): value is AssemblerNode {
  if (!value || typeof value !== 'object') return false
  const node = value as Partial<AssemblerNode>
  return (
    typeof node.id === 'string' &&
    node.id.length > 0 &&
    typeof node.kind === 'string' &&
    typeof node.label === 'string' &&
    typeof node.x === 'number' &&
    Number.isFinite(node.x) &&
    typeof node.y === 'number' &&
    Number.isFinite(node.y)
  )
}

function isEdgeLike(value: unknown): value is AssemblerEdge {
  if (!value || typeof value !== 'object') return false
  const edge = value as Partial<AssemblerEdge>
  return (
    typeof edge.id === 'string' &&
    edge.id.length > 0 &&
    typeof edge.from === 'string' &&
    typeof edge.to === 'string'
  )
}

/** True when `goal` is reachable from `start` by following outgoing edges. */
function reaches(graph: AssemblerGraph, start: AssemblerNodeId, goal: AssemblerNodeId): boolean {
  const seen = new Set<AssemblerNodeId>()
  const stack: AssemblerNodeId[] = [start]
  while (stack.length > 0) {
    const id = stack.pop() as AssemblerNodeId
    if (id === goal) return true
    if (seen.has(id)) continue
    seen.add(id)
    for (const edge of graph.edges) {
      if (edge.from === id) stack.push(edge.to)
    }
  }
  return false
}

/** A stable rotation of a cycle so the same loop is reported once. */
function canonicalCycle(cycle: AssemblerNodeId[]): string {
  let best = cycle.join('>')
  for (let i = 1; i < cycle.length; i += 1) {
    const rotated = [...cycle.slice(i), ...cycle.slice(0, i)].join('>')
    if (rotated < best) best = rotated
  }
  return best
}

function findCycles(nodes: AssemblerNode[], edges: AssemblerEdge[]): AssemblerNodeId[][] {
  const adjacency = new Map<AssemblerNodeId, AssemblerNodeId[]>()
  for (const node of nodes) {
    if (!adjacency.has(node.id)) adjacency.set(node.id, [])
  }
  for (const edge of edges) {
    const targets = adjacency.get(edge.from)
    if (targets && adjacency.has(edge.to)) targets.push(edge.to)
  }

  const state = new Map<AssemblerNodeId, 0 | 1 | 2>()
  const stack: AssemblerNodeId[] = []
  const cycles: AssemblerNodeId[][] = []
  const seen = new Set<string>()

  const visit = (id: AssemblerNodeId): void => {
    state.set(id, 1)
    stack.push(id)
    for (const next of adjacency.get(id) ?? []) {
      const status = state.get(next) ?? 0
      if (status === 1) {
        const cycle = stack.slice(stack.indexOf(next))
        const key = canonicalCycle(cycle)
        if (!seen.has(key)) {
          seen.add(key)
          cycles.push([...cycle, next])
        }
      } else if (status === 0) {
        visit(next)
      }
    }
    stack.pop()
    state.set(id, 2)
  }

  for (const node of nodes) {
    if ((state.get(node.id) ?? 0) === 0) visit(node.id)
  }
  return cycles
}

/** Create an empty graph. `id` is optional and generated deterministically. */
export function createGraph(name: string, id?: string): AssemblerGraph {
  const cleanName = typeof name === 'string' && name.trim().length > 0 ? name.trim() : 'Untitled assembler'
  const cleanId = typeof id === 'string' && id.trim().length > 0 ? id.trim() : nextId('ag')
  return { id: cleanId, name: cleanName, version: 1, nodes: [], edges: [] }
}

/** Append a node. Returns the new graph and the generated node id. */
export function addNode(
  graph: AssemblerGraph,
  input: AssemblerNodeInput
): { graph: AssemblerGraph; nodeId: AssemblerNodeId } {
  requireGraph(graph)
  const kind = input?.kind
  if (!NODE_KINDS.has(kind)) {
    throw new AssemblerGraphError('invalid-input', `Unknown node kind: ${String(kind)}`)
  }
  const label = typeof input.label === 'string' ? input.label.trim() : ''
  if (label.length === 0) {
    throw new AssemblerGraphError('invalid-input', 'A node needs a non-empty label')
  }
  const x = requireCoordinate(input.x, 'x')
  const y = requireCoordinate(input.y, 'y')
  const engineId = input.engineId
  if (engineId !== undefined && engineId !== 'personal' && engineId !== 'work') {
    throw new AssemblerGraphError('invalid-input', `Unknown engine: ${String(engineId)}`)
  }
  const agentId = typeof input.agentId === 'string' && input.agentId.length > 0 ? input.agentId : undefined
  const config =
    input.config && typeof input.config === 'object' && !Array.isArray(input.config)
      ? { ...input.config }
      : undefined

  const taken = new Set(graph.nodes.map((node) => node.id))
  const nodeId = nextId('an', taken)
  const node: AssemblerNode = {
    id: nodeId,
    kind,
    label,
    x,
    y,
    ...(agentId !== undefined ? { agentId } : {}),
    ...(engineId !== undefined ? { engineId } : {}),
    ...(config !== undefined ? { config } : {})
  }
  return { graph: { ...graph, nodes: [...graph.nodes, node] }, nodeId }
}

/** Move a node to a new position. Only the target node changes. */
export function moveNode(
  graph: AssemblerGraph,
  id: AssemblerNodeId,
  x: number,
  y: number
): AssemblerGraph {
  requireGraph(graph)
  if (!graph.nodes.some((node) => node.id === id)) {
    throw new AssemblerGraphError('unknown-node', `No node with id "${id}"`)
  }
  const nextX = requireCoordinate(x, 'x')
  const nextY = requireCoordinate(y, 'y')
  return {
    ...graph,
    nodes: graph.nodes.map((node) => (node.id === id ? { ...node, x: nextX, y: nextY } : node))
  }
}

/**
 * Connect a source port to a target node. Refuses unknown nodes, self edges,
 * duplicates, cycles and ports the source kind does not expose.
 */
export function connect(
  graph: AssemblerGraph,
  from: { nodeId: AssemblerNodeId; port: AssemblerPortId },
  to: AssemblerNodeId
): { graph: AssemblerGraph; edgeId: string } {
  requireGraph(graph)
  const source = graph.nodes.find((node) => node.id === from?.nodeId)
  if (!source) {
    throw new AssemblerGraphError('unknown-node', `No source node with id "${String(from?.nodeId)}"`)
  }
  const target = graph.nodes.find((node) => node.id === to)
  if (!target) {
    throw new AssemblerGraphError('unknown-node', `No target node with id "${String(to)}"`)
  }
  if (source.id === target.id) {
    throw new AssemblerGraphError('self-edge', `Node "${source.id}" cannot connect to itself`)
  }
  const port = from.port
  if (!isAssemblerPort(port) || !allowedPorts(source.kind).has(port)) {
    throw new AssemblerGraphError(
      'invalid-port',
      `Node "${source.id}" (${source.kind}) has no source port "${String(port)}"`
    )
  }
  if (graph.edges.some((edge) => edge.from === source.id && edge.fromPort === port && edge.to === target.id)) {
    throw new AssemblerGraphError(
      'duplicate-edge',
      `"${source.id}" already connects its "${port}" port to "${target.id}"`
    )
  }
  if (reaches(graph, target.id, source.id)) {
    throw new AssemblerGraphError(
      'cycle',
      `Connecting "${source.id}" to "${target.id}" would close a cycle`
    )
  }

  const taken = new Set(graph.edges.map((edge) => edge.id))
  const edgeId = nextId('ae', taken)
  const edge: AssemblerEdge = { id: edgeId, from: source.id, to: target.id, fromPort: port }
  return { graph: { ...graph, edges: [...graph.edges, edge] }, edgeId }
}

/** Remove one edge by id. Unknown ids are a no-op. */
export function disconnect(graph: AssemblerGraph, edgeId: string): AssemblerGraph {
  requireGraph(graph)
  if (!graph.edges.some((edge) => edge.id === edgeId)) return graph
  return { ...graph, edges: graph.edges.filter((edge) => edge.id !== edgeId) }
}

/** Remove a node and every edge attached to it. Unknown ids are a no-op. */
export function removeNode(graph: AssemblerGraph, id: AssemblerNodeId): AssemblerGraph {
  requireGraph(graph)
  if (!graph.nodes.some((node) => node.id === id)) return graph
  return {
    ...graph,
    nodes: graph.nodes.filter((node) => node.id !== id),
    edges: graph.edges.filter((edge) => edge.from !== id && edge.to !== id)
  }
}

/**
 * Structural validation: exactly one trigger, no cycles, every node reachable
 * from the trigger, every edge endpoint present, and no dangling ends (an
 * output without input, or any other node without an outgoing edge).
 */
export function validateGraph(graph: AssemblerGraph): AssemblerGraphValidation {
  const problems: string[] = []
  if (!graph || typeof graph !== 'object' || !Array.isArray(graph.nodes) || !Array.isArray(graph.edges)) {
    return { ok: false, problems: ['graph must have nodes and edges arrays'] }
  }

  const nodes: AssemblerNode[] = []
  graph.nodes.forEach((value, index) => {
    if (isNodeLike(value)) nodes.push(value)
    else problems.push(`node at index ${index} is malformed`)
  })
  const edges: AssemblerEdge[] = []
  graph.edges.forEach((value, index) => {
    if (isEdgeLike(value)) edges.push(value)
    else problems.push(`edge at index ${index} is malformed`)
  })

  const ids = new Set(nodes.map((node) => node.id))
  const triggers = nodes.filter((node) => node.kind === 'trigger')
  if (triggers.length !== 1) {
    problems.push(`expected exactly one trigger node, found ${triggers.length}`)
  }

  for (const edge of edges) {
    if (!ids.has(edge.from)) problems.push(`edge "${edge.id}" starts at unknown node "${edge.from}"`)
    if (!ids.has(edge.to)) problems.push(`edge "${edge.id}" ends at unknown node "${edge.to}"`)
  }

  for (const cycle of findCycles(nodes, edges)) {
    problems.push(`cycle detected: ${cycle.join(' -> ')}`)
  }

  if (triggers.length > 0) {
    const reachable = new Set<AssemblerNodeId>()
    const stack = triggers.map((node) => node.id)
    while (stack.length > 0) {
      const id = stack.pop() as AssemblerNodeId
      if (reachable.has(id)) continue
      reachable.add(id)
      for (const edge of edges) {
        if (edge.from === id && !reachable.has(edge.to)) stack.push(edge.to)
      }
    }
    for (const node of nodes) {
      if (!reachable.has(node.id)) problems.push(`node "${node.id}" is not reachable from the trigger`)
    }
  }

  const hasIncoming = new Set(edges.map((edge) => edge.to))
  const hasOutgoing = new Set(edges.map((edge) => edge.from))
  for (const node of nodes) {
    if (node.kind === 'output') {
      if (!hasIncoming.has(node.id)) problems.push(`output node "${node.id}" has no incoming edge`)
    } else if (!hasOutgoing.has(node.id)) {
      problems.push(`node "${node.id}" has no outgoing edge`)
    }
  }

  return { ok: problems.length === 0, problems }
}

/**
 * Center of a port on the node box: `in` on the left edge, `out` on the right
 * edge center, and the gate branches at a third and two thirds of the height.
 */
export function portPosition(node: AssemblerNode, port: AssemblerPort): { x: number; y: number } {
  const x = typeof node?.x === 'number' && Number.isFinite(node.x) ? node.x : 0
  const y = typeof node?.y === 'number' && Number.isFinite(node.y) ? node.y : 0
  const { width, height } = NODE_SIZE
  switch (port) {
    case 'in':
      return { x, y: y + height / 2 }
    case 'out':
      return { x: x + width, y: y + height / 2 }
    case 'true':
      return { x: x + width, y: y + height / 3 }
    case 'false':
      return { x: x + width, y: y + (height * 2) / 3 }
    default:
      throw new AssemblerGraphError('invalid-port', `Unknown port: ${String(port)}`)
  }
}
