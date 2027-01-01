/**
 * SelfImpulse — the org chart (coworkEngine).
 *
 * Pure, in-memory computations over the coworker records: the reporting tree
 * (who reports to whom), depth computation, direct-report counts and cycle
 * detection for `reportsTo` edits. Nothing here touches disk — the registry
 * feeds it a snapshot of the current records and publishes the result.
 *
 * ## Invariants
 *
 * - `reportsTo === null` means the coworker sits at the top of the tree; the
 *   set of all such coworkers is the chart's `roots`.
 * - A manager must always exist and must never be the coworker itself or one
 *   of its own descendants — otherwise the "reports to" chain stops being a
 *   tree. `wouldCreateCycle` answers exactly the question "does setting
 *   `id.reportsTo = manager` close a loop?", using a walk up the manager's
 *   own chain: if the walk reaches `id`, the new edge closes a cycle.
 * - Corrupted states (a `reportsTo` pointing at a deleted coworker, or a
 *   pre-existing cycle) cannot be produced through the registry — updates
 *   validate against the live record set — but the pure functions still
 *   behave deterministically on them: unreachable nodes get depth `-1` and
 *   are never listed as roots, and a chain that closes onto itself reports
 *   `cycle: true` so callers refuse to extend it further.
 *
 * ## Traversal order
 *
 * `buildOrgChart` emits nodes in **level order**: roots first (in insertion
 * order of the input snapshot, which the registry keeps sorted by creation
 * time), then their direct reports, breadth-first. `depth` is 0 for roots
 * and `parent depth + 1` below; `directReportCount` counts every record
 * whose `reportsTo` equals the node's id, including retired ones — the
 * structural fact and the employment fact are kept distinct on purpose
 * (`CoworkerRegistry.reports` filters retired coworkers out; the chart
 * shows the full tree with lifecycle markers for the renderer to dim).
 */

import type { CoworkerId } from '@shared/contracts'
import type { CoworkerLifecycle, CoworkerStatus, Role } from '@shared/contracts'
import type { CoworkerRecord } from './registry'

/** One node in the org-chart view. */
export interface OrgChartNode {
  id: CoworkerId
  name: string
  role: Role
  title: string
  reportsTo: CoworkerId | null
  status: CoworkerStatus
  lifecycle: CoworkerLifecycle
  /** Number of records whose `reportsTo` is this node (all lifecycles). */
  directReportCount: number
  /** 0 for roots, parent + 1 below; `-1` for unreachable (corrupt) records. */
  depth: number
}

/** The full org-chart projection consumed by the coworker hub. */
export interface OrgChartView {
  nodes: OrgChartNode[]
  /** Ids of coworkers with `reportsTo === null`, in snapshot order. */
  roots: CoworkerId[]
}

/** The minimal shape cycle detection needs from a node. */
interface ReportsEdge {
  id: string
  reportsTo: string | null
}

/**
 * Would setting `id`'s manager to `newReportsTo` close a loop in the
 * reporting tree?
 *
 * - `null` manager can never close a loop.
 * - A missing manager id cannot close a loop (it is an existence error the
 *   caller reports separately).
 * - Self-reporting (`newReportsTo === id`) is always a cycle.
 * - Otherwise walk up from the proposed manager through `reportsTo` links:
 *   reaching `id` means the new edge closes a cycle. A walk that revisits a
 *   node means the chain is *already* cyclic without `id`; that is reported
 *   as a cycle too, because attaching anyone to a broken chain cannot
 *   produce a tree.
 */
export function wouldCreateCycle(
  nodes: ReadonlyMap<string, ReportsEdge>,
  id: string,
  newReportsTo: string | null
): boolean {
  if (newReportsTo === null) return false
  let cursor: string | null = newReportsTo
  const visited = new Set<string>()
  while (cursor !== null) {
    if (cursor === id) return true
    if (visited.has(cursor)) return true // pre-existing cycle in the chain
    visited.add(cursor)
    const node: ReportsEdge | undefined = nodes.get(cursor)
    if (!node) return false // missing manager: existence error, not a cycle
    cursor = node.reportsTo
  }
  return false
}

/**
 * Build the org-chart view from a snapshot of records. `snapshot` order is
 * preserved within each BFS level (feed it creation-sorted records for a
 * stable chart). Unreachable records — whose `reportsTo` chain never ends at
 * a root — are appended at the end with `depth: -1` and are never roots.
 */
export function buildOrgChart(snapshot: Iterable<CoworkerRecord>): OrgChartView {
  const records = [...snapshot]
  const byId = new Map<string, CoworkerRecord>()
  const childrenOf = new Map<string, CoworkerId[]>()
  const roots: CoworkerId[] = []
  for (const record of records) {
    byId.set(record.id, record)
    if (record.reportsTo === null) {
      roots.push(record.id)
      continue
    }
    const bucket = childrenOf.get(record.reportsTo)
    if (bucket) bucket.push(record.id)
    else childrenOf.set(record.reportsTo, [record.id])
  }

  const nodes: OrgChartNode[] = []
  const visited = new Set<string>()
  const queue: Array<{ id: CoworkerId; depth: number }> = []
  for (const rootId of roots) {
    queue.push({ id: rootId, depth: 0 })
    visited.add(rootId)
  }
  while (queue.length > 0) {
    const current = queue.shift() as { id: CoworkerId; depth: number }
    const record = byId.get(current.id)
    if (!record) continue // unreachable in practice; Map is built from the same set
    const children = childrenOf.get(record.id) ?? []
    for (const childId of children) {
      if (!visited.has(childId)) {
        visited.add(childId)
        queue.push({ id: childId, depth: current.depth + 1 })
      }
    }
    nodes.push({
      id: record.id,
      name: record.name,
      role: record.role,
      title: record.title,
      reportsTo: record.reportsTo,
      status: record.status,
      lifecycle: record.lifecycle,
      directReportCount: children.length,
      depth: current.depth
    })
  }

  // Defensive tail: records in broken chains (orphaned or cyclic) that the
  // root-anchored BFS could not reach. The registry cannot produce these
  // states; a hand-edited state file can. They stay visible rather than
  // silently disappearing.
  for (const record of records) {
    if (visited.has(record.id)) continue
    nodes.push({
      id: record.id,
      name: record.name,
      role: record.role,
      title: record.title,
      reportsTo: record.reportsTo,
      status: record.status,
      lifecycle: record.lifecycle,
      directReportCount: (childrenOf.get(record.id) ?? []).length,
      depth: -1
    })
  }

  return { nodes, roots }
}

/**
 * The chain of managers above `id`, nearest first, ending before `null`.
 * Stops at a missing record or the first repeated id (defensive against a
 * corrupt cyclic chain). `id` itself is not included.
 */
export function managerChainOf(
  nodes: ReadonlyMap<string, ReportsEdge>,
  id: string
): string[] {
  const chain: string[] = []
  const visited = new Set<string>([id])
  let cursor = nodes.get(id)?.reportsTo ?? null
  while (cursor !== null && !visited.has(cursor)) {
    const node: ReportsEdge | undefined = nodes.get(cursor)
    if (!node) break
    chain.push(cursor)
    visited.add(cursor)
    cursor = node.reportsTo
  }
  return chain
}
