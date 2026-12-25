/**
 * SelfImpulse — memory Layer 3: the entity & link graph.
 *
 * The graph layer answers the questions the other layers cannot:
 * "who/what is connected to what, and how". Entities (people,
 * projects, repos, orgs, decisions, documents, systems) are nodes;
 * typed, weighted, directional relations (`works_on`, `owns`,
 * `depends_on`, …) are links.
 *
 * The algorithms are pure functions over plain node/link data —
 * `graphNeighbors` (BFS with a cycle guard), `graphShortestPath`
 * (BFS over an adjacency built in insertion order), `graphSubgraph`,
 * `graphDegreeStats` — so the traversal logic is exhaustively
 * testable without touching persistence. `EntityGraph`, the store,
 * wires those pure functions to an `AtomicJsonFile` document plus
 * in-memory maps, and owns the operational invariants:
 *
 * - **Dedup.** `addNode` merges on (kind, normalized name): attrs
 *   shallow-merge (new wins), `firstSeenAt` never regresses.
 *   `addLink` merges on (from, to, rel): the weight takes the max —
 *   a repeated observation strengthens an edge, never duplicates it.
 * - **Alias chains.** `mergeEntities(keep, drop)` moves every link to
 *   the surviving node (re-merging weights), deletes the dropped
 *   node and records `drop → keep` in an alias table. `resolveEntity`
 *   follows the chain to the canonical id; lookups never break
 *   after a merge.
 * - **Dangling-link hygiene.** A link whose endpoint vanished (disk
 *   damage, or a node removal) is pruned by `cleanupDangling`, which
 *   reports what it removed.
 *
 * Public surface: `EntityGraph`, `GraphLink`, `GraphNeighbor`,
 * `GraphDegreeStats`, `graphNeighbors`, `graphShortestPath`,
 * `graphSubgraph`, `graphDegreeStats`, `linkKey`, `normalizeEntityName`.
 */

import { z } from 'zod'
import { newId } from '@shared/sovereign'
import { SelfImpulseError, zId, zIsoDate, zJson } from '../sovereign-support/contracts'
import type { EntityId, EntityLink, EntityNode } from '@shared/sovereign'
import { AtomicJsonFile } from '../sovereign-support'

/** The wire-compatible link shape (from/to/rel/weight). */
export type GraphLink = EntityLink

/** A node reached by traversal, with its hop distance from the seed. */
export interface GraphNeighbor {
  node: EntityNode
  distance: number
}

/** Degree statistics over the whole graph. */
export interface GraphDegreeStats {
  nodes: number
  links: number
  avgDegree: number
  maxDegree: number
  isolated: number
}

/** Link identity: (from, to, rel). Direction matters; rel is case-folded. */
export function linkKey(from: string, to: string, rel: string): string {
  return `${from}\u0000${to}\u0000${rel.trim().toLowerCase()}`
}

/** Entity name normalization: trimmed, whitespace-collapsed, case-folded. */
export function normalizeEntityName(name: string): string {
  return name.replace(/\s+/g, ' ').trim().toLowerCase()
}

// ---------------------------------------------------------------------------
// Pure algorithms
// ---------------------------------------------------------------------------

/**
 * Bidirectional adjacency of a link set, in link insertion order:
 * each undirected edge appears twice (a→b under a, b→a under b),
 * preserving the order the links were added in — BFS therefore
 * expands deterministically.
 */
function buildAdjacency(links: readonly GraphLink[]): Map<string, Array<{ other: string; link: GraphLink }>> {
  const adj = new Map<string, Array<{ other: string; link: GraphLink }>>()
  for (const link of links) {
    pushAdj(adj, link.from, link.to, link)
    pushAdj(adj, link.to, link.from, link)
  }
  return adj
}

function pushAdj(
  adj: Map<string, Array<{ other: string; link: GraphLink }>>,
  owner: string,
  other: string,
  link: GraphLink
): void {
  const list = adj.get(owner)
  if (list) list.push({ other, link })
  else adj.set(owner, [{ other, link }])
}

/**
 * BFS neighborhood: every node reachable from `startId` within
 * `depth` hops over undirected edges, with a visited-set cycle guard.
 * Returns the seed at distance 0 plus each reached node, ordered by
 * distance then by first contact (BFS discovery order).
 */
export function graphNeighbors(
  nodes: ReadonlyMap<string, EntityNode>,
  links: readonly GraphLink[],
  startId: string,
  depth: number
): GraphNeighbor[] {
  const start = nodes.get(startId)
  if (start === undefined || depth < 0) return []
  const adj = buildAdjacency(links)
  const visited = new Set<string>([startId])
  const out: GraphNeighbor[] = [{ node: start, distance: 0 }]
  let frontier: string[] = [startId]
  for (let d = 1; d <= depth; d++) {
    const next: string[] = []
    for (const current of frontier) {
      for (const edge of adj.get(current) ?? []) {
        if (visited.has(edge.other)) continue
        if (!nodes.has(edge.other)) continue
        visited.add(edge.other)
        const node = nodes.get(edge.other)
        if (node === undefined) continue
        out.push({ node, distance: d })
        next.push(edge.other)
      }
    }
    if (next.length === 0) break
    frontier = next
  }
  return out
}

/**
 * Shortest path from `fromId` to `toId` over undirected edges (BFS —
 * every edge has unit cost, so BFS is optimal). Returns the node id
 * sequence `[from, …, to]`, or `null` when no path exists or either
 * endpoint is unknown. Deterministic: neighbors expand in link
 * insertion order, so equal-length paths resolve stably.
 */
export function graphShortestPath(
  nodes: ReadonlyMap<string, EntityNode>,
  links: readonly GraphLink[],
  fromId: string,
  toId: string
): string[] | null {
  if (!nodes.has(fromId) || !nodes.has(toId)) return null
  if (fromId === toId) return [fromId]
  const adj = buildAdjacency(links)
  const prev = new Map<string, string>()
  const visited = new Set<string>([fromId])
  let frontier: string[] = [fromId]
  let found = false
  while (frontier.length > 0 && !found) {
    const next: string[] = []
    for (const current of frontier) {
      for (const edge of adj.get(current) ?? []) {
        if (visited.has(edge.other)) continue
        if (!nodes.has(edge.other)) continue
        visited.add(edge.other)
        prev.set(edge.other, current)
        if (edge.other === toId) {
          found = true
          break
        }
        next.push(edge.other)
      }
      if (found) break
    }
    frontier = next
  }
  if (!found) return null
  const path: string[] = [toId]
  let cursor = toId
  while (cursor !== fromId) {
    const step = prev.get(cursor)
    if (step === undefined) return null
    path.unshift(step)
    cursor = step
  }
  return path
}

/**
 * The connected subgraph around `seedId`, grown by BFS over
 * undirected edges until `maxNodes` nodes are collected (the seed
 * counts). Links are filtered to those with both endpoints inside the
 * collected set, in insertion order.
 */
export function graphSubgraph(
  nodes: ReadonlyMap<string, EntityNode>,
  links: readonly GraphLink[],
  seedId: string,
  maxNodes: number
): { nodes: EntityNode[]; links: GraphLink[] } {
  const outNodes: EntityNode[] = []
  const collected = new Set<string>()
  if (!nodes.has(seedId) || maxNodes <= 0) {
    return { nodes: outNodes, links: [] }
  }
  const adj = buildAdjacency(links)
  const visited = new Set<string>([seedId])
  const order: string[] = [seedId]
  let frontier: string[] = [seedId]
  while (frontier.length > 0 && order.length < maxNodes) {
    const next: string[] = []
    for (const current of frontier) {
      for (const edge of adj.get(current) ?? []) {
        if (order.length >= maxNodes) break
        if (visited.has(edge.other)) continue
        if (!nodes.has(edge.other)) continue
        visited.add(edge.other)
        order.push(edge.other)
        next.push(edge.other)
      }
    }
    frontier = next
  }
  for (const id of order) {
    const node = nodes.get(id)
    if (node !== undefined) {
      outNodes.push(node)
      collected.add(id)
    }
  }
  const outLinks = links.filter((l) => collected.has(l.from) && collected.has(l.to))
  return { nodes: outNodes, links: outLinks }
}

/**
 * Degree statistics: per-node degree counts incident links in both
 * directions (undirected view). `avgDegree` is the mean over nodes
 * that exist; `isolated` counts nodes with zero links.
 */
export function graphDegreeStats(
  nodes: ReadonlyMap<string, EntityNode>,
  links: readonly GraphLink[]
): GraphDegreeStats {
  const degrees = new Map<string, number>()
  for (const id of nodes.keys()) degrees.set(id, 0)
  for (const link of links) {
    if (degrees.has(link.from)) degrees.set(link.from, (degrees.get(link.from) ?? 0) + 1)
    if (degrees.has(link.to) && link.to !== link.from) {
      degrees.set(link.to, (degrees.get(link.to) ?? 0) + 1)
    }
  }
  let sum = 0
  let max = 0
  let isolated = 0
  for (const d of degrees.values()) {
    sum += d
    if (d > max) max = d
    if (d === 0) isolated++
  }
  const n = degrees.size
  return {
    nodes: n,
    links: links.length,
    avgDegree: n === 0 ? 0 : Math.round((sum / n) * 1e6) / 1e6,
    maxDegree: max,
    isolated
  }
}

// ---------------------------------------------------------------------------
// The store
// ---------------------------------------------------------------------------

/** Persisted document: nodes, links, and the merge-alias table. */
interface GraphDoc {
  nodes: EntityNode[]
  links: GraphLink[]
  /** alias → canonical. Chains are followed by `resolveEntity`. */
  aliases: Array<{ alias: string; canonical: string }>
}

const zEntityKind = z.enum(['person', 'project', 'repo', 'org', 'decision', 'document', 'system'])

const zGraphDoc = z.object({
  nodes: z.array(
    z.object({
      id: zId('ent'),
      kind: zEntityKind,
      name: z.string().min(1).max(200),
      attrs: zJson,
      firstSeenAt: zIsoDate
    })
  ),
  links: z.array(
    z.object({
      from: zId('ent'),
      to: zId('ent'),
      rel: z.string().min(1).max(64),
      weight: z.number().min(0).max(1)
    })
  ),
  aliases: z.array(z.object({ alias: zId('ent'), canonical: zId('ent') }))
})

function validateGraphDoc(raw: unknown): GraphDoc {
  const parsed = zGraphDoc.safeParse(raw)
  if (!parsed.success) {
    throw new SelfImpulseError('STORAGE_CORRUPT', 'graph document failed validation', {
      details: { issues: parsed.error.issues.map((i: { path: PropertyKey[]; message: string }) => ({ path: i.path.join('.'), message: i.message })) }
    })
  }
  return parsed.data
}

/**
 * Layer 3 store: entity nodes, typed weighted links, alias-aware
 * lookups, dangling-link hygiene — all persisted atomically and
 * rebuilt in memory on first use.
 */
export class EntityGraph {
  private readonly file: AtomicJsonFile<GraphDoc>
  private readonly now: () => number
  private nodes: EntityNode[] = []
  private links: GraphLink[] = []
  private aliases: Array<{ alias: string; canonical: string }> = []
  private readonly nodeById: Map<string, EntityNode> = new Map()
  private readonly linkByKey: Map<string, GraphLink> = new Map()
  /** (kind, normalized name) → node id. */
  private readonly nodeByKindName: Map<string, string> = new Map()
  /** alias → canonical (transitive chains resolved on read). */
  private readonly aliasMap: Map<string, string> = new Map()
  private ready: Promise<void> | null = null

  constructor(opts: { file: string; now?: () => number }) {
    this.file = new AtomicJsonFile<GraphDoc>(opts.file, validateGraphDoc, () => ({
      nodes: [],
      links: [],
      aliases: []
    }))
    this.now = opts.now ?? (() => Date.now())
  }

  /** Load (or lazily create) the document; prune dangling links defensively. */
  async initialize(): Promise<void> {
    if (this.ready === null) {
      const loading = this.load()
      loading.catch(() => undefined)
      this.ready = loading
    }
    await this.ready
  }

  private async load(): Promise<void> {
    const doc = await this.file.read()
    this.nodes = doc.nodes
    this.links = doc.links
    this.aliases = doc.aliases
    this.rebuildMaps()
    // Defensive heal: a hand-edited or partially damaged document may
    // reference missing endpoints. Prune and re-persist so the stored
    // document is always internally consistent.
    if (this.cleanupDanglingLocked() > 0) await this.persist()
  }

  private rebuildMaps(): void {
    this.nodeById.clear()
    this.nodeByKindName.clear()
    for (const node of this.nodes) {
      this.nodeById.set(node.id, node)
      this.nodeByKindName.set(`${node.kind}\u0000${normalizeEntityName(node.name)}`, node.id)
    }
    this.linkByKey.clear()
    for (const link of this.links) {
      this.linkByKey.set(linkKey(link.from, link.to, link.rel), link)
    }
    this.aliasMap.clear()
    for (const { alias, canonical } of this.aliases) {
      this.aliasMap.set(alias, canonical)
    }
  }

  /**
   * Add (or merge) an entity. An existing node of the same kind and
   * normalized name absorbs the call: `attrs` shallow-merge (new
   * values win), `firstSeenAt` keeps the original. Returns the node
   * and whether a new node was created.
   */
  async addNode(
    kind: EntityNode['kind'],
    name: string,
    attrs: Record<string, unknown> = {}
  ): Promise<{ node: EntityNode; created: boolean }> {
    await this.initialize()
    this.assertName(name)
    const existingId = this.nodeByKindName.get(`${kind}\u0000${normalizeEntityName(name)}`)
    if (existingId !== undefined) {
      const existing = this.nodeById.get(existingId)
      if (existing !== undefined) {
        existing.attrs = { ...(existing.attrs as Record<string, unknown>), ...attrs }
        await this.persist()
        return { node: this.cloneNode(existing), created: false }
      }
    }
    const node: EntityNode = {
      id: newId<EntityId>('ent'),
      kind,
      name: name.replace(/\s+/g, ' ').trim(),
      attrs,
      firstSeenAt: this.isoNow()
    }
    this.nodes.push(node)
    this.nodeById.set(node.id, node)
    this.nodeByKindName.set(`${kind}\u0000${normalizeEntityName(node.name)}`, node.id)
    await this.persist()
    return { node: this.cloneNode(node), created: true }
  }

  /**
   * Add (or strengthen) a link. A repeated (from, to, rel) takes the
   * max of the weights — observations accumulate, duplicates do not.
   * Both endpoints must exist (`NOT_FOUND` otherwise, after alias
   * resolution).
   */
  async addLink(from: string, to: string, rel: string, weight = 1): Promise<GraphLink> {
    await this.initialize()
    this.assertRel(rel)
    this.assertWeight(weight)
    const fromId = this.resolveEntity(from)
    const toId = this.resolveEntity(to)
    if (fromId === null || !this.nodeById.has(fromId)) {
      throw new SelfImpulseError('NOT_FOUND', `link source ${from} is not a known entity`)
    }
    if (toId === null || !this.nodeById.has(toId)) {
      throw new SelfImpulseError('NOT_FOUND', `link target ${to} is not a known entity`)
    }
    const key = linkKey(fromId, toId, rel)
    const existing = this.linkByKey.get(key)
    if (existing !== undefined) {
      existing.weight = Math.max(existing.weight, weight)
      await this.persist()
      return { ...existing }
    }
    const link: GraphLink = { from: fromId, to: toId, rel: rel.trim().toLowerCase(), weight }
    this.links.push(link)
    this.linkByKey.set(key, link)
    await this.persist()
    return { ...link }
  }

  /** A node by id, following alias chains (a merged id resolves to its survivor). */
  async node(id: string): Promise<EntityNode | null> {
    await this.initialize()
    const resolved = this.resolveEntity(id)
    if (resolved === null) return null
    const node = this.nodeById.get(resolved)
    return node === undefined ? null : this.cloneNode(node)
  }

  /** Find a node by kind + name (normalized match). */
  async findNode(kind: EntityNode['kind'], name: string): Promise<EntityNode | null> {
    await this.initialize()
    const id = this.nodeByKindName.get(`${kind}\u0000${normalizeEntityName(name)}`)
    if (id === undefined) return null
    const node = this.nodeById.get(id)
    return node === undefined ? null : this.cloneNode(node)
  }

  /** All nodes (optionally of one kind), insertion order. */
  async listNodes(kind?: EntityNode['kind']): Promise<EntityNode[]> {
    await this.initialize()
    const out =
      kind === undefined ? this.nodes : this.nodes.filter((n) => n.kind === kind)
    return out.map((n) => this.cloneNode(n))
  }

  /**
   * The BFS neighborhood of `id` within `depth` hops (undirected,
   * cycle-guarded). Alias-resolved. Seed included at distance 0.
   */
  async neighbors(id: string, depth: number): Promise<GraphNeighbor[]> {
    await this.initialize()
    const resolved = this.resolveEntity(id)
    if (resolved === null) return []
    return graphNeighbors(this.nodeById, this.links, resolved, depth)
  }

  /** Shortest path `a → b` over undirected edges, or null. */
  async path(a: string, b: string): Promise<string[] | null> {
    await this.initialize()
    const fromId = this.resolveEntity(a)
    const toId = this.resolveEntity(b)
    if (fromId === null || toId === null) return null
    return graphShortestPath(this.nodeById, this.links, fromId, toId)
  }

  /** The BFS-grown subgraph around `seedId`, capped at `maxNodes`. */
  async subgraph(seedId: string, maxNodes: number): Promise<{ nodes: EntityNode[]; links: GraphLink[] }> {
    await this.initialize()
    const resolved = this.resolveEntity(seedId)
    if (resolved === null) return { nodes: [], links: [] }
    const { nodes, links } = graphSubgraph(this.nodeById, this.links, resolved, maxNodes)
    return { nodes: nodes.map((n) => this.cloneNode(n)), links: links.map((l) => ({ ...l })) }
  }

  /** Every link touching `id` (either direction). */
  async linksOf(id: string): Promise<GraphLink[]> {
    await this.initialize()
    const resolved = this.resolveEntity(id)
    if (resolved === null) return []
    return this.links
      .filter((l) => l.from === resolved || l.to === resolved)
      .map((l) => ({ ...l }))
  }

  /** Every link with relation `rel` — the "all X rel Y" query. */
  async byRelation(rel: string): Promise<GraphLink[]> {
    await this.initialize()
    const normalized = rel.trim().toLowerCase()
    return this.links.filter((l) => l.rel === normalized).map((l) => ({ ...l }))
  }

  /** Degree of one node (incident links, both directions). */
  async degreeOf(id: string): Promise<number> {
    await this.initialize()
    const resolved = this.resolveEntity(id)
    if (resolved === null) return 0
    let count = 0
    for (const link of this.links) {
      if (link.from === resolved) count++
      if (link.to === resolved && link.from !== resolved) count++
    }
    return count
  }

  /** Whole-graph degree statistics. */
  async degreeStats(): Promise<GraphDegreeStats> {
    await this.initialize()
    return graphDegreeStats(this.nodeById, this.links)
  }

  /**
   * Merge `dropId` into `keepId`: every link moves to the survivor,
   * colliding (from, to, rel) triples re-merge by max weight; the
   * dropped node is deleted and `dropId → keepId` recorded in the
   * alias table (forever — history stays resolvable). Self-merges and
   * unknown ids throw.
   */
  async mergeEntities(keepId: string, dropId: string): Promise<EntityNode> {
    await this.initialize()
    const keepResolved = this.resolveEntity(keepId)
    const dropResolved = this.resolveEntity(dropId)
    if (keepResolved === null || !this.nodeById.has(keepResolved)) {
      throw new SelfImpulseError('NOT_FOUND', `merge target ${keepId} is not a known entity`)
    }
    if (dropResolved === null || !this.nodeById.has(dropResolved)) {
      throw new SelfImpulseError('NOT_FOUND', `merge source ${dropId} is not a known entity`)
    }
    if (keepResolved === dropResolved) {
      throw new SelfImpulseError('INVALID_INPUT', 'cannot merge an entity into itself')
    }
    const keepNode = this.nodeById.get(keepResolved)
    const dropNode = this.nodeById.get(dropResolved)
    if (keepNode === undefined || dropNode === undefined) {
      throw new SelfImpulseError('INTERNAL', 'merge nodes vanished mid-operation')
    }

    // 1. Rewrite every link touching the dropped node onto the survivor.
    const rewritten: GraphLink[] = []
    for (const link of this.links) {
      const from: string = link.from === dropResolved ? keepResolved : link.from
      const to: string = link.to === dropResolved ? keepResolved : link.to
      if (from === keepResolved && to === keepResolved) {
        // A self-edge would be an artifact of the merge; drop it.
        continue
      }
      rewritten.push({ from, to, rel: link.rel, weight: link.weight })
    }
    // 2. Re-merge duplicates by (from, to, rel), max weight.
    this.links = []
    this.linkByKey.clear()
    for (const link of rewritten) {
      const key = linkKey(link.from, link.to, link.rel)
      const existing = this.linkByKey.get(key)
      if (existing !== undefined) {
        existing.weight = Math.max(existing.weight, link.weight)
        continue
      }
      this.links.push(link)
      this.linkByKey.set(key, link)
    }
    // 3. Delete the dropped node, re-point the name index, record the alias.
    this.nodes = this.nodes.filter((n) => n.id !== dropResolved)
    this.nodeById.delete(dropResolved)
    const dropKey = `${dropNode.kind}\u0000${normalizeEntityName(dropNode.name)}`
    if (this.nodeByKindName.get(dropKey) === dropResolved) {
      this.nodeByKindName.delete(dropKey)
    }
    this.aliasMap.set(dropResolved, keepResolved)
    this.aliases.push({ alias: dropResolved, canonical: keepResolved })
    await this.persist()
    return this.cloneNode(keepNode)
  }

  /**
   * Follow an alias chain to the canonical entity id. Returns the id
   * itself when it is not an alias; null when the chain is unknown,
   * cyclic, or ends at a removed node.
   */
  resolveEntity(id: string): string | null {
    const seen = new Set<string>()
    let cursor = id
    while (this.aliasMap.has(cursor)) {
      if (seen.has(cursor)) return null
      seen.add(cursor)
      const next = this.aliasMap.get(cursor)
      if (next === undefined) break
      cursor = next
    }
    return this.nodeById.has(cursor) ? cursor : null
  }

  /** The alias table (audit view). */
  async listAliases(): Promise<Array<{ alias: string; canonical: string }>> {
    await this.initialize()
    return this.aliases.map((a) => ({ alias: a.alias, canonical: a.canonical }))
  }

  /**
   * Remove a node. Its links become dangling on purpose (removal is a
   * destructive act); `cleanupDangling` prunes them. Alias chains
   * through the removed id break to null at resolution time.
   */
  async removeNode(id: string): Promise<void> {
    await this.initialize()
    const resolved = this.resolveEntity(id)
    if (resolved === null || !this.nodeById.has(resolved)) {
      throw new SelfImpulseError('NOT_FOUND', `node ${id} is not a known entity`)
    }
    const node = this.nodeById.get(resolved)
    if (node === undefined) return
    this.nodes = this.nodes.filter((n) => n.id !== resolved)
    this.nodeById.delete(resolved)
    this.nodeByKindName.delete(`${node.kind}\u0000${normalizeEntityName(node.name)}`)
    this.aliasMap.delete(resolved)
    this.aliases = this.aliases.filter((a) => a.alias !== resolved && a.canonical !== resolved)
    await this.persist()
  }

  /**
   * Prune links whose endpoints no longer exist. Returns the number
   * of dangling links removed. Also run defensively at load time.
   */
  async cleanupDangling(): Promise<number> {
    await this.initialize()
    const removed = this.cleanupDanglingLocked()
    if (removed > 0) await this.persist()
    return removed
  }

  private cleanupDanglingLocked(): number {
    const before = this.links.length
    this.links = this.links.filter((l) => this.nodeById.has(l.from) && this.nodeById.has(l.to))
    this.linkByKey.clear()
    for (const link of this.links) {
      this.linkByKey.set(linkKey(link.from, link.to, link.rel), link)
    }
    return before - this.links.length
  }

  /** Node/link counts. */
  async stats(): Promise<{ nodes: number; links: number; aliases: number }> {
    await this.initialize()
    return { nodes: this.nodes.length, links: this.links.length, aliases: this.aliases.length }
  }

  // -----------------------------------------------------------------------
  // internals
  // -----------------------------------------------------------------------

  private cloneNode(node: EntityNode): EntityNode {
    return { id: node.id, kind: node.kind, name: node.name, attrs: node.attrs, firstSeenAt: node.firstSeenAt }
  }

  private assertName(name: string): void {
    if (typeof name !== 'string' || name.trim().length === 0) {
      throw new SelfImpulseError('INVALID_INPUT', 'entity name must be a non-empty string')
    }
    if (name.length > 200) {
      throw new SelfImpulseError('INVALID_INPUT', 'entity name exceeds 200 characters')
    }
  }

  private assertRel(rel: string): void {
    if (typeof rel !== 'string' || rel.trim().length === 0) {
      throw new SelfImpulseError('INVALID_INPUT', 'link rel must be a non-empty string')
    }
    if (rel.length > 64) {
      throw new SelfImpulseError('INVALID_INPUT', 'link rel exceeds 64 characters')
    }
  }

  private assertWeight(weight: number): void {
    if (typeof weight !== 'number' || Number.isNaN(weight) || weight < 0 || weight > 1) {
      throw new SelfImpulseError('INVALID_INPUT', 'link weight must be within [0, 1]')
    }
  }

  private isoNow(): string {
    return new Date(this.now()).toISOString()
  }

  private async persist(): Promise<void> {
    const doc: GraphDoc = {
      nodes: this.nodes.map((n) => this.cloneNode(n)),
      links: this.links.map((l) => ({ ...l })),
      aliases: this.aliases.map((a) => ({ ...a }))
    }
    await this.file.write(doc)
  }
}
