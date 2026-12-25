/**
 * @cowork/engine — skillforge: lineage tracking.
 *
 * Fork/derivation/translation/upgrade/composition relationships are immutable
 * edges in an in-memory graph. The tree query walks edges in both directions
 * with a bounded depth and cycle protection, decorating each node with its
 * relation, direction and distance. Time and id generation are injected.
 */

import type { JsonObject } from "./types";
import {
  LINEAGE_RELATIONS,
  type LineageEdgeRecord,
  type LineageRelation,
  type LineageTreeNode,
  type PublishStage,
} from "./types";
import { DEFAULT_SKILLFORGE_CONFIG, type SkillForgeConfig } from "./config";
import { skillforgeError, SKILLFORGE_ERROR_CODES } from "./errors";

/** Input for recording a lineage edge. */
export interface LineageEdgeInput {
  readonly childSkillId: string;
  readonly childVersion: string;
  readonly parentSkillId: string;
  readonly parentVersion: string;
  readonly relation: LineageRelation;
  readonly note?: string;
}

/** Metadata the caller can attach to decorate tree nodes. */
export type LineageMetadata = Readonly<Record<string, { readonly name: string; readonly version: string; readonly stage: PublishStage }>>;

/** Dependencies for a lineage graph. */
export interface LineageDeps {
  readonly now: () => number;
  readonly newId: (prefix: string) => string;
  readonly config?: SkillForgeConfig;
}

/** Pure, bounded lineage graph. */
export class LineageGraph {
  private readonly edges: LineageEdgeRecord[] = [];
  private readonly maxDepth: number;

  constructor(private readonly deps: LineageDeps) {
    this.maxDepth = (deps.config ?? DEFAULT_SKILLFORGE_CONFIG).maxLineageDepth;
  }

  /** Record an immutable derivation edge. */
  record(input: LineageEdgeInput): LineageEdgeRecord {
    if (!LINEAGE_RELATIONS.includes(input.relation)) {
      throw skillforgeError(SKILLFORGE_ERROR_CODES.validation, `unknown lineage relation '${input.relation}'`);
    }
    const edge: LineageEdgeRecord = {
      id: this.deps.newId("lin"),
      childSkillId: input.childSkillId,
      childVersion: input.childVersion,
      parentSkillId: input.parentSkillId,
      parentVersion: input.parentVersion,
      relation: input.relation,
      note: input.note ?? "",
      createdAt: this.deps.now(),
    };
    this.edges.push(edge);
    return edge;
  }

  /** Every edge touching a skill, in either direction. */
  edgesFor(skillId: string): readonly LineageEdgeRecord[] {
    return this.edges.filter(
      (edge) => edge.childSkillId === skillId || edge.parentSkillId === skillId,
    );
  }

  /** Total edge count. */
  count(): number {
    return this.edges.length;
  }

  /** Skills with no parent among recorded edges. */
  roots(): readonly { readonly skillId: string; readonly name: string; readonly version: string }[] {
    const children = new Set(this.edges.map((edge) => edge.childSkillId));
    const parents = new Set(this.edges.map((edge) => edge.parentSkillId));
    return [...parents]
      .filter((parent) => !children.has(parent))
      .map((parent) => {
        const edge = this.edges.find((entry) => entry.parentSkillId === parent);
        return { skillId: parent, name: parent, version: edge?.parentVersion ?? "" };
      });
  }

  /** True when two skills are connected within `maxDepth` hops. */
  related(firstSkillId: string, secondSkillId: string, maxDepth = 4): boolean {
    const limit = Math.min(maxDepth, this.maxDepth);
    const frontier = new Set<string>([firstSkillId]);
    const seen = new Set<string>([firstSkillId]);
    for (let hop = 0; hop < limit && frontier.size > 0; hop++) {
      const next = new Set<string>();
      for (const node of frontier) {
        if (node === secondSkillId) return true;
        for (const edge of this.edgesFor(node)) {
          for (const neighbor of [edge.childSkillId, edge.parentSkillId]) {
            if (neighbor === secondSkillId) return true;
            if (!seen.has(neighbor)) {
              seen.add(neighbor);
              next.add(neighbor);
            }
          }
        }
      }
      frontier.clear();
      for (const node of next) frontier.add(node);
    }
    return false;
  }

  /**
   * Lineage tree rooted at a skill: ancestors and descendants, depth-limited
   * and cycle-safe. Nodes are ordered root first, then by depth and id.
   */
  tree(
    skillId: string,
    metadata: LineageMetadata = {},
    maxDepth = this.maxDepth,
  ): readonly LineageTreeNode[] {
    const limit = Math.min(maxDepth, this.maxDepth);
    const depthOf = new Map<string, number>([[skillId, 0]]);
    const relationOf = new Map<string, LineageRelation | null>();
    const directionOf = new Map<string, LineageTreeNode["direction"]>([[skillId, "root"]]);
    const queue: string[] = [skillId];

    while (queue.length > 0) {
      const current = queue.shift();
      if (current === undefined) continue;
      const depth = depthOf.get(current) ?? 0;
      if (depth >= limit) continue;
      for (const edge of this.edges) {
        if (edge.childSkillId === current) this.visit(edge.parentSkillId, depth, edge.relation, "ancestor", depthOf, relationOf, directionOf, queue);
        if (edge.parentSkillId === current) this.visit(edge.childSkillId, depth, edge.relation, "descendant", depthOf, relationOf, directionOf, queue);
      }
    }

    return [...depthOf.entries()]
      .map(([id, depth]) => {
        const meta = metadata[id];
        const version = meta?.version ?? this.versionFor(id);
        return {
          skillId: id,
          name: meta?.name ?? id,
          version,
          stage: meta?.stage ?? "published",
          relation: id === skillId ? null : (relationOf.get(id) ?? null),
          direction: directionOf.get(id) ?? "root",
          depth,
        } satisfies LineageTreeNode;
      })
      .sort((a, b) => {
        if (a.direction === "root") return -1;
        if (b.direction === "root") return 1;
        return a.depth - b.depth || a.skillId.localeCompare(b.skillId);
      });
  }

  private visit(
    neighbor: string,
    currentDepth: number,
    relation: LineageRelation,
    direction: LineageTreeNode["direction"],
    depthOf: Map<string, number>,
    relationOf: Map<string, LineageRelation | null>,
    directionOf: Map<string, LineageTreeNode["direction"]>,
    queue: string[],
  ): void {
    const known = depthOf.get(neighbor);
    if (known !== undefined && known <= currentDepth + 1) return;
    depthOf.set(neighbor, currentDepth + 1);
    relationOf.set(neighbor, relation);
    directionOf.set(neighbor, direction);
    queue.push(neighbor);
  }

  private versionFor(skillId: string): string {
    const edge = this.edges.find((entry) => entry.childSkillId === skillId);
    return edge?.childVersion ?? "";
  }
}

/** Convert a lineage tree to a JSON-safe view (for wire responses). */
export function lineageTreeJson(nodes: readonly LineageTreeNode[]): readonly JsonObject[] {
  return nodes.map((node) => ({
    skillId: node.skillId,
    name: node.name,
    version: node.version,
    stage: node.stage,
    relation: node.relation,
    direction: node.direction,
    depth: node.depth,
  }));
}
