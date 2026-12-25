/**
 * Flamegraph projections from a flat span list.
 *
 * Two render formats: JSON layers (depth-normalized rectangles with x and
 * width in [0, 1]) for an interactive viewer, and folded stacks
 * (`frame;frame;leaf value`) for external profilers. Self time subtracts the
 * union of child intervals so parallel children never double-count.
 */

import type {
  FlameNode,
  FlamegraphLayer,
  FlamegraphOptions,
  FlamegraphResult,
  FoldedLine,
  FoldedResult,
  SpanRecord,
  SpanStatus,
  SpanTreeNode,
} from "./types";

/**
 * Build the parent-child forest from a flat span list. Spans whose parent is
 * absent attach at the root level marked orphaned so no time is lost.
 */
export function buildSpanTree(spans: readonly SpanRecord[]): readonly SpanTreeNode[] {
  const byId = new Map<string, SpanRecord>();
  for (const span of spans) byId.set(span.spanId, span);

  const childrenOf = new Map<string, SpanRecord[]>();
  const roots: SpanRecord[] = [];
  for (const span of spans) {
    const parentKey = span.parentSpanId;
    if (parentKey !== null && byId.has(parentKey)) {
      const siblings = childrenOf.get(parentKey);
      if (siblings !== undefined) siblings.push(span);
      else childrenOf.set(parentKey, [span]);
    } else {
      roots.push(span);
    }
  }

  const build = (span: SpanRecord, orphaned: boolean): SpanTreeNode => {
    const kids = childrenOf.get(span.spanId) ?? [];
    return {
      span,
      children: kids
        .slice()
        .sort((a, b) => a.startedAt - b.startedAt)
        .map((child) => build(child, false)),
      orphaned,
      selfMs: selfTimeMs(span, kids),
    };
  };

  return roots
    .slice()
    .sort((a, b) => a.startedAt - b.startedAt)
    .map((root) => build(root, root.parentSpanId !== null));
}

/**
 * Self time is the span duration minus the union of its children's intervals
 * clamped into the parent interval.
 */
export function selfTimeMs(span: SpanRecord, children: readonly SpanRecord[]): number {
  if (span.durationMs === null) return 0;
  const start = span.startedAt;
  const end = span.endedAt ?? span.startedAt;
  const intervals = children
    .map((child) => ({
      from: Math.max(start, child.startedAt),
      to: Math.min(end, child.endedAt ?? child.startedAt),
    }))
    .filter((interval) => interval.to > interval.from)
    .sort((a, b) => a.from - b.from);

  let busy = 0;
  let cursor = start;
  for (const interval of intervals) {
    const mergedFrom = Math.max(cursor, interval.from);
    if (interval.to > mergedFrom) busy += interval.to - mergedFrom;
    cursor = Math.max(cursor, interval.to);
  }
  return Math.max(0, span.durationMs - busy);
}

/** Union length of a set of intervals. */
export function unionLengthMs(intervals: readonly { readonly from: number; readonly to: number }[]): number {
  const sorted = [...intervals].sort((a, b) => a.from - b.from);
  let total = 0;
  let cursor = Number.NEGATIVE_INFINITY;
  for (const interval of sorted) {
    const from = Math.max(cursor, interval.from);
    if (interval.to > from) total += interval.to - from;
    cursor = Math.max(cursor, interval.to);
  }
  return total;
}

/** Wall-clock envelope of a span list (zero when empty). */
function wallClockEnvelope(spans: readonly SpanRecord[]): number {
  if (spans.length === 0) return 0;
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  for (const span of spans) {
    min = Math.min(min, span.startedAt);
    max = Math.max(max, span.endedAt ?? span.startedAt);
  }
  return Math.max(0, max - min);
}

/** Latest end (or start) in a span list, zero when empty. */
function wallClockEnd(spans: readonly SpanRecord[]): number {
  if (spans.length === 0) return 0;
  let max = Number.NEGATIVE_INFINITY;
  for (const span of spans) {
    max = Math.max(max, span.endedAt ?? span.startedAt);
  }
  return max;
}

/** Worst status across a set, used to color merged nodes. */
function worstStatus(statuses: readonly SpanStatus[]): SpanStatus {
  if (statuses.includes("error")) return "error";
  if (statuses.includes("cancelled")) return "cancelled";
  if (statuses.includes("ok")) return "ok";
  return "unset";
}

/** Group sibling nodes by name, preserving first-seen order. */
function groupByName(nodes: readonly SpanTreeNode[]): readonly { key: string; nodes: SpanTreeNode[] }[] {
  const groups = new Map<string, SpanTreeNode[]>();
  for (const node of nodes) {
    const list = groups.get(node.span.name);
    if (list !== undefined) list.push(node);
    else groups.set(node.span.name, [node]);
  }
  return [...groups.entries()].map(([key, grouped]) => ({ key, nodes: grouped }));
}

/**
 * Build width-normalized layers. The root layer spans [0, 1]; each child's
 * width is its share of the parent's width, computed from relative total time.
 */
export function buildFlamegraphLayers(
  traceId: string,
  spans: readonly SpanRecord[],
  options: FlamegraphOptions = {},
): FlamegraphResult {
  const groupSiblings = options.groupSiblings ?? true;
  const minWidth = options.minWidth ?? 0.002;
  const maxDepth = options.maxDepth ?? 64;

  const tree = buildSpanTree(spans);
  const envelope = Math.max(wallClockEnvelope(spans), 1);
  const envelopeEnd = wallClockEnd(spans);
  const layers: FlameNode[][] = [];

  const totalOf = (node: SpanTreeNode): number =>
    node.span.durationMs ?? Math.max(0, envelopeEnd - node.span.startedAt);

  const pushNode = (
    group: { key: string; nodes: readonly SpanTreeNode[] },
    depth: number,
    x: number,
    width: number,
  ): void => {
    const primary = group.nodes[0];
    if (primary === undefined) return;
    while (layers.length <= depth) layers.push([]);
    const totalMs = group.nodes.reduce((sum, node) => sum + totalOf(node), 0);
    const selfMs = group.nodes.reduce((sum, node) => sum + node.selfMs, 0);
    layers[depth]?.push({
      spanId: primary.span.spanId,
      name: primary.span.name,
      depth,
      x,
      width,
      totalMs,
      selfMs,
      status: worstStatus(group.nodes.map((node) => node.span.status)),
      childCount: group.nodes.reduce((sum, node) => sum + node.children.length, 0),
      percentOfTrace: (totalMs / envelope) * 100,
      mergedCount: group.nodes.length > 1 ? group.nodes.length : null,
      collapsedChildren: null,
    });
  };

  const pushCollapsedNode = (
    depth: number,
    x: number,
    width: number,
    collapsedCount: number,
    timeMs: number,
  ): void => {
    while (layers.length <= depth) layers.push([]);
    layers[depth]?.push({
      spanId: `collapsed:${depth}:${x.toFixed(6)}`,
      name: `… ${collapsedCount} more`,
      depth,
      x,
      width,
      totalMs: timeMs,
      selfMs: timeMs,
      status: "unset",
      childCount: 0,
      percentOfTrace: (timeMs / envelope) * 100,
      mergedCount: null,
      collapsedChildren: collapsedCount,
    });
  };

  const place = (nodes: readonly SpanTreeNode[], depth: number, x: number, width: number): void => {
    if (depth > maxDepth || nodes.length === 0 || width <= 0) return;
    const grouped = groupSiblings ? groupByName(nodes) : nodes.map((node) => ({ key: node.span.spanId, nodes: [node] }));
    const groupTimes = grouped.map((group) => group.nodes.reduce((sum, node) => sum + totalOf(node), 0));
    const totalGroupTime = groupTimes.reduce((sum, time) => sum + time, 0);

    if (totalGroupTime <= 0) {
      const evenWidth = width / Math.max(1, grouped.length);
      let cursor = x;
      for (const group of grouped) {
        pushNode(group, depth, cursor, evenWidth);
        cursor += evenWidth;
      }
      return;
    }

    let cursor = x;
    let collapsedCount = 0;
    let collapsedTimeMs = 0;
    let hasCollapsed = false;

    for (let i = 0; i < grouped.length; i++) {
      const group = grouped[i];
      const groupTime = groupTimes[i] ?? 0;
      if (group === undefined) continue;
      const groupWidth = width * (groupTime / totalGroupTime);
      if (groupWidth < minWidth && i > 0) {
        hasCollapsed = true;
        collapsedCount += 1;
        collapsedTimeMs += groupTime;
        cursor += groupWidth;
        continue;
      }
      pushNode(group, depth, cursor, groupWidth);
      cursor += groupWidth;
    }

    if (hasCollapsed) {
      const rectWidth = Math.max(0, x + width - cursor);
      if (rectWidth > 0) pushCollapsedNode(depth, cursor, rectWidth, collapsedCount, collapsedTimeMs);
    }

    for (let i = 0; i < grouped.length; i++) {
      const group = grouped[i];
      const groupTime = groupTimes[i] ?? 0;
      if (group === undefined) continue;
      const groupWidth = width * (groupTime / totalGroupTime);
      if (groupWidth < minWidth && groupTime > 0 && i > 0) continue;
      let groupX = x;
      for (let j = 0; j < i; j++) groupX += width * ((groupTimes[j] ?? 0) / totalGroupTime);
      const children = group.nodes.flatMap((node) => node.children);
      if (children.length === 0) continue;
      place(children, depth + 1, groupX, groupWidth);
    }
  };

  place(tree, 0, 0, 1);

  return {
    format: "json",
    traceId,
    rootName: tree[0]?.span.name ?? "(no spans)",
    totalMs: envelope,
    layers: layers.map((nodes, depth) => ({
      depth,
      nodes: [...nodes].sort((a, b) => a.x - b.x),
    })),
    spanCount: spans.length,
    orphanCount: tree.filter((node) => node.orphaned).length,
    grouped: groupSiblings,
  };
}

/**
 * Produce folded-stack lines. Each span contributes a `total` line and, when
 * it has alone-time, a `self` line. Identical stacks merge by summing values.
 */
export function buildFoldedStacks(traceId: string, spans: readonly SpanRecord[]): FoldedResult {
  const tree = buildSpanTree(spans);
  const merged = new Map<string, { totalMs: number; selfMs: number }>();

  const walk = (node: SpanTreeNode, ancestors: readonly string[]): void => {
    const stack = [...ancestors, node.span.name].join(";");
    const total = node.span.durationMs ?? 0;
    const entry = merged.get(stack);
    if (entry === undefined) {
      merged.set(stack, { totalMs: total, selfMs: node.selfMs });
    } else {
      entry.totalMs += total;
      entry.selfMs += node.selfMs;
    }
    for (const child of node.children) walk(child, [...ancestors, node.span.name]);
  };
  for (const root of tree) walk(root, []);

  const lines: FoldedLine[] = [];
  for (const [stack, values] of merged) {
    lines.push({ stack, valueMs: values.totalMs, kind: "total" });
    if (values.selfMs > 0) lines.push({ stack, valueMs: values.selfMs, kind: "self" });
  }
  lines.sort((a, b) => b.valueMs - a.valueMs);

  return {
    format: "folded",
    traceId,
    lines,
    totalMs: wallClockEnvelope(spans),
    spanCount: spans.length,
  };
}

/** Render folded stacks as flamegraph.pl-style text (`stack value`). */
export function foldedToText(folded: FoldedResult): string {
  return folded.lines
    .map((line) => `${line.stack} ${Math.max(0, Math.round(line.valueMs * 1000))}`)
    .join("\n");
}

/** One depth row of the JSON result (re-exported as a named type here). */
export function flamegraphDepth(result: FlamegraphResult): readonly FlamegraphLayer[] {
  return result.layers;
}
