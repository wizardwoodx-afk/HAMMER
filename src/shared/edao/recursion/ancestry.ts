/**
 * recursion/ancestry.ts — The spawn forest: ancestry bookkeeping for
 * capability 4 (recursive agent spawning).
 *
 * Every realized spawn records one `SpawnEdge` (parent → child) in the
 * forest. The forest is BOTH an audit log (edges append monotonically,
 * `edgesSince` replays them) and a live topology index (parent/child
 * maps maintained as edges arrive, reparenting applied on orphan
 * rescue). Roots are edges with a null parent.
 *
 * Topology rules:
 * - a child's FIRST edge is its birth edge: it fixes parent, depth and
 *   birth order;
 * - a LATER edge for a known child is a topology MOVE (reparent): the
 *   child changes parent (or promotes to root when the new parent is
 *   null), depths of its whole subtree shift, and the edge stays in the
 *   audit log with `grantId: null` when synthetic;
 * - moves that would create a cycle throw `EDAO_INVALID`.
 *
 * `reparentOrphans` is the lifecycle plane's rescue hook: when parents
 * die, each orphaned child is re-attached to its nearest LIVING
 * ancestor (walking up the dead parent's chain), or promoted to a root
 * when nobody lives above it. Every rescue produces a
 * `ReparentRecord` and, when a bus is wired, a
 * `custom.forest.reparented` event.
 *
 * `restore` rebuilds the whole structure from an edge log by replaying
 * record() — birth edges re-record, reparent edges apply as moves — so
 * snapshot/restore round-trips exactly.
 */

import type { Iso8601, PrefixedId, SpawnEdge } from '../types';
import type { EventBusService, SwarmClock } from '../types';
import { EdaoError } from '../types';
import { newId, nextSeq } from '../core';

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

/** One orphan-rescue outcome. */
export interface ReparentRecord {
  /** The child that was moved. */
  readonly childAgentId: PrefixedId;
  /** The parent it lost. */
  readonly previousParentId: PrefixedId;
  /** The new parent (null ⇒ promoted to a root). */
  readonly newParentId: PrefixedId | null;
  /** Why this destination was chosen. */
  readonly reason: 'living_ancestor' | 'promoted_to_root';
  /** The synthetic edge written to the audit log (`grantId: null`). */
  readonly edgeId: PrefixedId;
  /** When the rescue happened. */
  readonly at: Iso8601;
}

/** Aggregate forest shape counters. */
export interface ForestStats {
  /** Edges in the audit log. */
  readonly edges: number;
  /** Distinct agents known to the forest. */
  readonly agents: number;
  /** Current roots (birth edges with a live topology at the top). */
  readonly roots: number;
  /** Deepest node depth. */
  readonly maxDepth: number;
}

/** Forest dependencies; the bus is optional (pure-index deployments). */
export interface SpawnForestDeps {
  /** The platform clock — synthetic edges are timestamped with it. */
  readonly clock: SwarmClock;
  /** Optional bus: reparent rescues publish `custom.forest.reparented`. */
  readonly bus?: EventBusService;
}

/** Payload of `custom.forest.reparented`. */
export interface ForestReparentedPayload {
  readonly childAgentId: PrefixedId;
  readonly previousParentId: PrefixedId;
  readonly newParentId: PrefixedId | null;
  readonly reason: ReparentRecord['reason'];
  readonly edgeId: PrefixedId;
}

/** Per-root shape counters (guard quota checks + forest dashboard). */
export interface SubtreeShape {
  /** The root of the measured tree. */
  readonly rootId: PrefixedId;
  /** Nodes including the root. */
  readonly size: number;
  /** Strict descendants (size - 1). */
  readonly descendants: number;
  /** Deepest node depth relative to the forest. */
  readonly maxDepth: number;
  /** Deepest chain length relative to the root. */
  readonly height: number;
  /** Width per level RELATIVE to the root (index 0 = the root itself). */
  readonly widthByLevel: readonly number[];
  /** Number of parents in the tree with more than one child. */
  readonly branchingNodes: number;
}

/** One agent's whole lineage in a single projection (dashboard/guard). */
export interface SpawnLineage {
  readonly agentId: PrefixedId;
  readonly parentId: PrefixedId | null;
  readonly rootId: PrefixedId | null;
  readonly depth: number;
  /** Root-first chain including the agent itself. */
  readonly chain: readonly PrefixedId[];
  readonly children: readonly PrefixedId[];
  readonly siblingCount: number;
  readonly descendantCount: number;
}

// ---------------------------------------------------------------------------
// The spawn forest
// ---------------------------------------------------------------------------

/**
 * The ancestry forest: append-only edge log + live topology index with
 * orphan rescue, cycle defense and snapshot/restore.
 */
export class SpawnForest {
  private readonly clock: SwarmClock;
  private readonly bus: EventBusService | undefined;

  /** Append-only audit log (birth + reparent edges, arrival order). */
  private readonly edgeLog: SpawnEdge[] = [];
  /** Forest-internal sequence per edge (1-based, arrival order). */
  private readonly edgeSeq = new Map<PrefixedId, number>();
  /** Live topology: child → current parent (null ⇒ root). */
  private readonly parentIndex = new Map<PrefixedId, PrefixedId | null>();
  /** Live topology: parent → children (birth order; moves append). */
  private readonly childrenIndex = new Map<PrefixedId, PrefixedId[]>();
  /** Cached depth per agent (0 for roots). */
  private readonly depthIndex = new Map<PrefixedId, number>();
  /** Birth order per agent (arrival sequence, stable for listing). */
  private readonly birthOrder = new Map<PrefixedId, number>();
  private seqCounter = 0;

  /** Construct with an injected clock and an optional bus. */
  constructor(deps: SpawnForestDeps) {
    this.clock = deps.clock;
    this.bus = deps.bus;
  }

  // -------------------------------------------------------------------------
  // Recording
  // -------------------------------------------------------------------------

  /**
   * Record one edge. Unknown child ⇒ birth edge (fixes parent, depth,
   * birth order). Known child ⇒ topology move (reparent; null parent
   * promotes the child to a root). Idempotent per `edgeId`. Throws
   * `EDAO_INVALID` on unknown parents or cycle-creating moves.
   */
  record(edge: SpawnEdge): void {
    if (this.edgeSeq.has(edge.edgeId)) return; // idempotent replay
    if (edge.parentAgentId !== null && !this.parentIndex.has(edge.parentAgentId)) {
      throw new EdaoError('EDAO_INVALID', `forest edge ${edge.edgeId} references unknown parent ${edge.parentAgentId}`, {
        edgeId: edge.edgeId,
        parentAgentId: edge.parentAgentId,
      });
    }
    if (edge.parentAgentId !== null && this.wouldCreateCycle(edge.parentAgentId, edge.childAgentId)) {
      throw new EdaoError(
        'EDAO_INVALID',
        `forest edge ${edge.edgeId} (${edge.parentAgentId} → ${edge.childAgentId}) would create a cycle`,
        { edgeId: edge.edgeId, parentAgentId: edge.parentAgentId, childAgentId: edge.childAgentId },
      );
    }

    this.seqCounter += 1;
    this.edgeLog.push(edge);
    this.edgeSeq.set(edge.edgeId, this.seqCounter);

    if (!this.parentIndex.has(edge.childAgentId)) {
      // Birth edge.
      const depth = edge.parentAgentId === null ? 0 : (this.depthIndex.get(edge.parentAgentId) ?? 0) + 1;
      this.parentIndex.set(edge.childAgentId, edge.parentAgentId);
      this.birthOrder.set(edge.childAgentId, this.seqCounter);
      this.depthIndex.set(edge.childAgentId, depth);
      if (edge.parentAgentId !== null) this.appendChild(edge.parentAgentId, edge.childAgentId);
    } else {
      // Topology move (reparent or root promotion).
      this.moveChild(edge.childAgentId, edge.parentAgentId);
    }
  }

  /** Append a child to a parent's list (moves append after births). */
  private appendChild(parentId: PrefixedId, childId: PrefixedId): void {
    const list = this.childrenIndex.get(parentId);
    if (list === undefined) this.childrenIndex.set(parentId, [childId]);
    else if (!list.includes(childId)) list.push(childId);
  }

  /** Move a known child under a new parent (null ⇒ promote to root). */
  private moveChild(childId: PrefixedId, newParentId: PrefixedId | null): void {
    const oldParent = this.parentIndex.get(childId) ?? null;
    if (oldParent !== null) {
      const siblings = this.childrenIndex.get(oldParent);
      if (siblings !== undefined) {
        const at = siblings.indexOf(childId);
        if (at >= 0) siblings.splice(at, 1);
      }
    }
    this.parentIndex.set(childId, newParentId);
    if (newParentId !== null) this.appendChild(newParentId, childId);
    this.recomputeDepth(childId, newParentId === null ? 0 : (this.depthIndex.get(newParentId) ?? 0) + 1);
  }

  /** Recompute depths for a child and its whole moved subtree. */
  private recomputeDepth(agentId: PrefixedId, depth: number): void {
    this.depthIndex.set(agentId, depth);
    for (const child of this.childrenIndex.get(agentId) ?? []) {
      this.recomputeDepth(child, depth + 1);
    }
  }

  // -------------------------------------------------------------------------
  // Topology queries
  // -------------------------------------------------------------------------

  /** Current children of an agent, birth order first then move order. */
  childrenOf(agentId: PrefixedId): readonly PrefixedId[] {
    return [...(this.childrenIndex.get(agentId) ?? [])];
  }

  /** Current parent of an agent (null for roots and unknown agents). */
  parentOf(agentId: PrefixedId): PrefixedId | null {
    return this.parentIndex.get(agentId) ?? null;
  }

  /** Ancestors of an agent, ROOT FIRST, nearest parent last (self excluded). */
  ancestorsOf(agentId: PrefixedId): readonly PrefixedId[] {
    const chain: PrefixedId[] = [];
    let cursor = this.parentIndex.get(agentId) ?? null;
    const guard = new Set<PrefixedId>([agentId]);
    while (cursor !== null) {
      if (guard.has(cursor)) break; // defensive: corrupted chains cannot loop
      guard.add(cursor);
      chain.push(cursor);
      cursor = this.parentIndex.get(cursor) ?? null;
    }
    return chain.reverse();
  }

  /** The root of an agent's tree (the agent itself when it IS the root). */
  rootOf(agentId: PrefixedId): PrefixedId | null {
    if (!this.parentIndex.has(agentId)) return null;
    const ancestors = this.ancestorsOf(agentId);
    return ancestors.length === 0 ? agentId : (ancestors[0] as PrefixedId);
  }

  /** Depth of an agent (roots = 0); -1 for unknown agents. */
  depthOf(agentId: PrefixedId): number {
    return this.depthIndex.get(agentId) ?? -1;
  }

  /** Pre-order subtree walk (self first, children in listing order). */
  subtreeOf(agentId: PrefixedId): readonly PrefixedId[] {
    if (!this.parentIndex.has(agentId)) return [];
    const out: PrefixedId[] = [];
    const walk = (id: PrefixedId): void => {
      out.push(id);
      for (const child of this.childrenIndex.get(id) ?? []) walk(child);
    };
    walk(agentId);
    return out;
  }

  /** Number of siblings sharing this agent's parent (self excluded). */
  siblingCount(agentId: PrefixedId): number {
    const parent = this.parentIndex.get(agentId);
    if (parent === null || parent === undefined) return 0;
    return Math.max(0, (this.childrenIndex.get(parent)?.length ?? 0) - 1);
  }

  /** Number of strict descendants (subtree minus self). */
  descendantCount(agentId: PrefixedId): number {
    return Math.max(0, this.subtreeOf(agentId).length - 1);
  }

  /** Children of an agent that pass the liveness predicate. */
  activeChildrenOf(agentId: PrefixedId, isAlive: (agentId: PrefixedId) => boolean): readonly PrefixedId[] {
    return this.childrenOf(agentId).filter((child) => isAlive(child));
  }

  /** All current roots, in birth order. */
  roots(): readonly PrefixedId[] {
    const out: PrefixedId[] = [];
    for (const [agentId, parent] of this.parentIndex) {
      if (parent === null) out.push(agentId);
    }
    return out.sort((a, b) => (this.birthOrder.get(a) ?? 0) - (this.birthOrder.get(b) ?? 0));
  }

  /** Does the forest know this agent at all? */
  has(agentId: PrefixedId): boolean {
    return this.parentIndex.has(agentId);
  }

  /** Look up one audit edge by id. */
  edgeById(edgeId: PrefixedId): SpawnEdge | null {
    for (const edge of this.edgeLog) {
      if (edge.edgeId === edgeId) return edge;
    }
    return null;
  }

  /** The BIRTH edge of an agent — the first edge that introduced it. */
  birthEdgeOf(agentId: PrefixedId): SpawnEdge | null {
    for (const edge of this.edgeLog) {
      if (edge.childAgentId === agentId) return edge;
    }
    return null;
  }

  /**
   * The root-first ancestry chain INCLUDING the agent itself — the exact
   * shape carried by `AgentAncestry.chain`. Unknown agents yield null.
   */
  chainOf(agentId: PrefixedId): readonly PrefixedId[] | null {
    if (!this.parentIndex.has(agentId)) return null;
    return [...this.ancestorsOf(agentId), agentId];
  }

  /** Strict descendants of an agent, optionally filtered (e.g. living only). */
  descendantsOf(agentId: PrefixedId, filter?: (agentId: PrefixedId) => boolean): readonly PrefixedId[] {
    const strict = this.subtreeOf(agentId).slice(1);
    return filter === undefined ? strict : strict.filter((id) => filter(id));
  }

  /** Every audit edge that concerns one child (birth edge first, then moves). */
  edgesForChild(agentId: PrefixedId): readonly SpawnEdge[] {
    return this.edgeLog.filter((edge) => edge.childAgentId === agentId);
  }

  /** The most recently recorded edge (or null on an empty forest). */
  mostRecentEdge(): SpawnEdge | null {
    return this.edgeLog.length === 0 ? null : (this.edgeLog[this.edgeLog.length - 1] as SpawnEdge);
  }

  /** One-call lineage projection for dashboards and guard diagnostics. */
  lineageOf(agentId: PrefixedId): SpawnLineage | null {
    if (!this.parentIndex.has(agentId)) return null;
    const chain = this.chainOf(agentId);
    return {
      agentId,
      parentId: this.parentOf(agentId),
      rootId: this.rootOf(agentId),
      depth: this.depthOf(agentId),
      chain: chain === null ? [] : [...chain],
      children: this.childrenOf(agentId),
      siblingCount: this.siblingCount(agentId),
      descendantCount: this.descendantCount(agentId),
    };
  }

  /**
   * Would adding parent → child create a cycle? True for self-loops and
   * for parents that already sit inside the child's subtree (i.e. the
   * child is an ancestor of the prospective parent).
   */
  wouldCreateCycle(parentId: PrefixedId, childId: PrefixedId): boolean {
    if (parentId === childId) return true;
    if (!this.parentIndex.has(childId)) return false;
    return this.subtreeOf(childId).includes(parentId);
  }

  /** Is `candidate` a strict descendant of `ancestor`? */
  isDescendantOf(candidate: PrefixedId, ancestor: PrefixedId): boolean {
    if (candidate === ancestor) return false;
    return this.ancestorsOf(candidate).includes(ancestor);
  }

  /**
   * The chain from `ancestor` down to `descendant` (both inclusive),
   * or null when `ancestor` is not an ancestor of `descendant`.
   */
  pathBetween(ancestor: PrefixedId, descendant: PrefixedId): readonly PrefixedId[] | null {
    if (ancestor === descendant) return this.parentIndex.has(ancestor) ? [ancestor] : null;
    const up = this.ancestorsOf(descendant);
    const at = up.indexOf(ancestor);
    if (at < 0) return null;
    // up is root-first; the path from ancestor to descendant is the
    // slice from `at` onward, plus the descendant itself.
    return [...up.slice(at), descendant];
  }

  /**
   * Lowest common ancestor of two agents (null when either is unknown).
   * Deterministic: walks both ancestor chains root-first and returns
   * the last shared prefix node.
   */
  commonAncestor(a: PrefixedId, b: PrefixedId): PrefixedId | null {
    if (!this.parentIndex.has(a) || !this.parentIndex.has(b)) return null;
    const chainA = [a, ...this.ancestorsOf(a)];
    const chainB = new Set([b, ...this.ancestorsOf(b)]);
    for (const node of chainA) {
      if (chainB.has(node)) return node;
    }
    return null;
  }

  /**
   * Pre-rescue accounting: children of DEAD parents that have not been
   * reparented yet. The lifecycle/tombstone planes call this before
   * `reparentOrphans` to report orphan pressure.
   */
  orphansOf(isAlive: (agentId: PrefixedId) => boolean): readonly PrefixedId[] {
    const out: PrefixedId[] = [];
    for (const [childId, parent] of this.parentIndex) {
      if (parent === null) continue;
      if (!isAlive(parent) && isAlive(childId)) out.push(childId);
    }
    return out.sort((a, b) => (this.birthOrder.get(a) ?? 0) - (this.birthOrder.get(b) ?? 0));
  }

  /**
   * Width of each depth level across the whole forest (index = depth,
   * value = node count). The dashboard renders it as a spawn "shape".
   */
  breadthByLevel(): readonly number[] {
    const widths: number[] = [];
    for (const depth of this.depthIndex.values()) {
      while (widths.length <= depth) widths.push(0);
      widths[depth] = (widths[depth] ?? 0) + 1;
    }
    return widths;
  }

  /**
   * All strict descendants of an agent that sit at exactly `depth`
   * relative to the FOREST root (not relative to the agent).
   */
  descendantsAtDepth(agentId: PrefixedId, depth: number): readonly PrefixedId[] {
    return this.subtreeOf(agentId)
      .slice(1)
      .filter((id) => this.depthOf(id) === depth);
  }

  /**
   * Shape report of one root's tree: size, height, per-level widths and
   * branching count. The recursion dashboard renders it as the spawn
   * pyramid; the guard can pre-compute quota pressure from it.
   */
  subtreeShapeOf(rootId: PrefixedId): SubtreeShape | null {
    if (!this.parentIndex.has(rootId)) return null;
    const subtree = this.subtreeOf(rootId);
    const baseDepth = this.depthOf(rootId);
    let maxDepth = baseDepth;
    const widthByLevel: number[] = [];
    const childCounts = new Map<PrefixedId, number>();
    for (const id of subtree) {
      const relative = this.depthOf(id) - baseDepth;
      maxDepth = Math.max(maxDepth, this.depthOf(id));
      while (widthByLevel.length <= relative) widthByLevel.push(0);
      widthByLevel[relative] = (widthByLevel[relative] ?? 0) + 1;
      const parent = this.parentIndex.get(id) ?? null;
      if (parent !== null) childCounts.set(parent, (childCounts.get(parent) ?? 0) + 1);
    }
    let branchingNodes = 0;
    for (const count of childCounts.values()) {
      if (count > 1) branchingNodes += 1;
    }
    return {
      rootId,
      size: subtree.length,
      descendants: subtree.length - 1,
      maxDepth,
      height: widthByLevel.length - 1,
      widthByLevel,
      branchingNodes,
    };
  }

  /**
   * Forget a subtree from the LIVE topology (GC hook: the tombstone
   * plane purges old tombstones and releases the corresponding forest
   * nodes). The audit log is untouched — restores can always rebuild.
   * Unknown ids are a no-op. Returns the forgotten agent ids.
   */
  forgetSubtree(agentId: PrefixedId): readonly PrefixedId[] {
    if (!this.parentIndex.has(agentId)) return [];
    const subtree = this.subtreeOf(agentId);
    const parent = this.parentIndex.get(agentId) ?? null;
    if (parent !== null) {
      const siblings = this.childrenIndex.get(parent);
      if (siblings !== undefined) {
        const at = siblings.indexOf(agentId);
        if (at >= 0) siblings.splice(at, 1);
      }
    }
    for (const id of subtree) {
      this.parentIndex.delete(id);
      this.childrenIndex.delete(id);
      this.depthIndex.delete(id);
      this.birthOrder.delete(id);
    }
    return subtree;
  }

  /**
   * Integrity audit (the probes plane runs it after restores): parent
   * and child indexes must agree, depths must match parent depth + 1,
   * and no ancestry walk may cycle. Returns problem strings.
   */
  validateIntegrity(): readonly string[] {
    const problems: string[] = [];
    for (const [childId, parent] of this.parentIndex) {
      if (parent === null) continue;
      const siblings = this.childrenIndex.get(parent);
      if (siblings === undefined || !siblings.includes(childId)) {
        problems.push(`child ${childId} lists parent ${parent} but the parent's child list does not contain it`);
      }
      const expectedDepth = (this.depthIndex.get(parent) ?? -2) + 1;
      if ((this.depthIndex.get(childId) ?? -1) !== expectedDepth) {
        problems.push(`child ${childId} depth ${this.depthIndex.get(childId) ?? -1} does not match parent depth + 1 (${expectedDepth})`);
      }
    }
    for (const [parentId, children] of this.childrenIndex) {
      for (const childId of children) {
        if ((this.parentIndex.get(childId) ?? undefined) !== parentId) {
          problems.push(`parent ${parentId} lists child ${childId} but the child points elsewhere`);
        }
      }
    }
    for (const agentId of this.parentIndex.keys()) {
      const seen = new Set<PrefixedId>([agentId]);
      let cursor = this.parentIndex.get(agentId) ?? null;
      let steps = 0;
      while (cursor !== null) {
        steps += 1;
        if (seen.has(cursor)) {
          problems.push(`ancestry walk from ${agentId} cycles at ${cursor}`);
          break;
        }
        seen.add(cursor);
        if (steps > this.parentIndex.size + 1) {
          problems.push(`ancestry walk from ${agentId} exceeded the node count (chain corruption)`);
          break;
        }
        cursor = this.parentIndex.get(cursor) ?? null;
      }
    }
    return problems;
  }

  // -------------------------------------------------------------------------
  // Orphan rescue
  // -------------------------------------------------------------------------

  /**
   * Rescue the children of dead agents: each orphan is re-attached to
   * the nearest LIVING ancestor of its dead parent (walking upward);
   * when nobody above is alive the orphan is promoted to a root. The
   * liveness predicate is evaluated at rescue time and reflects every
   * death in the batch. Synthetic edges carry `grantId: null`. When a
   * bus is wired, each rescue publishes `custom.forest.reparented`.
   */
  reparentOrphans(
    deadAgentIds: readonly PrefixedId[],
    isAlive: (agentId: PrefixedId) => boolean,
  ): readonly ReparentRecord[] {
    const records: ReparentRecord[] = [];
    for (const deadId of deadAgentIds) {
      const children = this.childrenOf(deadId); // snapshot before mutation
      for (const childId of children) {
        if (isAlive(childId) === false && deadAgentIds.includes(childId)) {
          // The child died too — nothing to rescue for it.
          continue;
        }
        const nearestLiving = this.ancestorsOf(deadId).find((ancestor) => isAlive(ancestor)) ?? null;
        const reason: ReparentRecord['reason'] = nearestLiving === null ? 'promoted_to_root' : 'living_ancestor';
        const at = this.clock.now();
        const edgeId = newId('edge', nextSeq());
        const edge: SpawnEdge = {
          edgeId,
          parentAgentId: nearestLiving,
          childAgentId: childId,
          grantId: null,
          at,
          depth: nearestLiving === null ? 0 : (this.depthIndex.get(nearestLiving) ?? 0) + 1,
        };
        this.record(edge);
        const record: ReparentRecord = {
          childAgentId: childId,
          previousParentId: deadId,
          newParentId: nearestLiving,
          reason,
          edgeId,
          at,
        };
        records.push(record);
        if (this.bus !== undefined) {
          const payload: ForestReparentedPayload = {
            childAgentId: childId,
            previousParentId: deadId,
            newParentId: nearestLiving,
            reason,
            edgeId,
          };
          this.bus.publish('custom.forest.reparented', payload);
        }
      }
    }
    return records;
  }

  // -------------------------------------------------------------------------
  // Audit + persistence
  // -------------------------------------------------------------------------

  /** Edges recorded after the given forest sequence number (replay API). */
  edgesSince(seq: number): readonly SpawnEdge[] {
    const out: SpawnEdge[] = [];
    for (const edge of this.edgeLog) {
      if ((this.edgeSeq.get(edge.edgeId) ?? 0) > seq) out.push(edge);
    }
    return out;
  }

  /** The current forest sequence number (feeds `edgesSince`). */
  currentSeq(): number {
    return this.seqCounter;
  }

  /** Full edge log (snapshot for persistence). */
  snapshotEdges(): readonly SpawnEdge[] {
    return [...this.edgeLog];
  }

  /** Edge count. */
  edgeCount(): number {
    return this.edgeLog.length;
  }

  /**
   * Rebuild the forest from an edge log. The log replays through
   * `record()`: birth edges re-record (ids and order preserved), later
   * edges for known children apply as topology moves. Forest sequence
   * numbers restart at 1..n in log order.
   */
  restore(edges: readonly SpawnEdge[]): void {
    this.edgeLog.length = 0;
    this.edgeSeq.clear();
    this.parentIndex.clear();
    this.childrenIndex.clear();
    this.depthIndex.clear();
    this.birthOrder.clear();
    this.seqCounter = 0;
    for (const edge of edges) this.record(edge);
  }

  /** Aggregate shape counters. */
  stats(): ForestStats {
    let maxDepth = 0;
    for (const depth of this.depthIndex.values()) maxDepth = Math.max(maxDepth, depth);
    let roots = 0;
    for (const parent of this.parentIndex.values()) if (parent === null) roots += 1;
    return { edges: this.edgeLog.length, agents: this.parentIndex.size, roots, maxDepth };
  }

  /** Render the forest as a deterministic indented tree (dashboard/CLI). */
  render(): string {
    const lines: string[] = ['spawn forest:'];
    const renderNode = (id: PrefixedId, indent: number): void => {
      lines.push(`${'  '.repeat(indent)}- ${id}${this.parentIndex.get(id) === null ? ' (root)' : ''}`);
      for (const child of this.childrenIndex.get(id) ?? []) renderNode(child, indent + 1);
    };
    for (const root of this.roots()) renderNode(root, 1);
    return lines.join('\n');
  }

  /** Render one agent's ancestry chain root-first on a single line. */
  renderChainOf(agentId: PrefixedId): string {
    if (!this.parentIndex.has(agentId)) return `${agentId} (unknown to the forest)`;
    const chain = [...this.ancestorsOf(agentId), agentId];
    return `${chain.join(' → ')} (depth ${this.depthOf(agentId)})`;
  }
}

/** Render a rescue batch as an operator-facing block (CLI/dashboard). */
export function renderReparentRecords(records: readonly ReparentRecord[]): string {
  if (records.length === 0) return 'no orphans needed rescuing';
  const lines = records.map((record) => {
    const destination =
      record.newParentId === null ? 'promoted to root' : `re-attached to living ancestor ${record.newParentId}`;
    return `- ${record.childAgentId}: lost ${record.previousParentId} → ${destination} (${record.reason}, edge ${record.edgeId})`;
  });
  return [`orphan rescue: ${records.length} record(s):`, ...lines].join('\n');
}

/** Factory: build a spawn forest over an injected clock (+ optional bus). */
export function createSpawnForest(deps: SpawnForestDeps): SpawnForest {
  return new SpawnForest(deps);
}
