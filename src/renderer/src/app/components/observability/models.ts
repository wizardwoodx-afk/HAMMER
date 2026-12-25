/* ============================================================================
   OBSERVABILITY · pure models
   ----------------------------------------------------------------------------
   Deterministic, bounded transforms behind the trace, tree, timeline, gantt
   and windowing surfaces. Every entry point tolerates malformed input, sorts
   deterministically, and caps what it returns so a huge run can never turn
   into an unbounded DOM.
   ========================================================================= */

/* ————————————————————————————————————————————————————————
   Caps
   ———————————————————————————————————————————————————————— */

export const MAX_TRACE_SPANS = 400;
export const MAX_TREE_ROWS = 300;
export const MAX_TIMELINE_EVENTS = 400;
export const MAX_GANTT_LANES = 40;
export const MAX_GANTT_TASKS_PER_LANE = 120;
export const MIN_BAR_PERCENT = 0.6;

/* ————————————————————————————————————————————————————————
   Spans
   ———————————————————————————————————————————————————————— */

export type SpanKind = "model" | "tool" | "retrieval" | "subagent";
export type SpanStatus = "running" | "ok" | "error" | "waiting" | "cancelled";

export interface TraceSpan {
  id: string;
  parentId?: string | null;
  name: string;
  kind: SpanKind;
  status: SpanStatus;
  /** offset from the trace origin, in ms */
  startMs: number;
  durationMs: number;
  input?: string;
  output?: string;
  tokensIn?: number;
  tokensOut?: number;
  error?: string;
}

export const SPAN_KIND_LABEL: Record<SpanKind, string> = {
  model: "Model",
  tool: "Tool",
  retrieval: "Retrieval",
  subagent: "Sub-agent",
};

/** Chart token per span kind, so the waterfall legend and bars agree. */
export const SPAN_KIND_CHART: Record<SpanKind, string> = {
  model: "--chart-1",
  tool: "--chart-2",
  retrieval: "--chart-3",
  subagent: "--chart-6",
};

export function spanEnd(span: Pick<TraceSpan, "startMs" | "durationMs">): number {
  return span.startMs + Math.max(0, span.durationMs);
}

export function normalizeSpans(spans: readonly TraceSpan[]): TraceSpan[] {
  const seen = new Set<string>();
  const out: TraceSpan[] = [];
  for (const span of spans) {
    if (!span || typeof span.id !== "string" || span.id.length === 0) continue;
    if (seen.has(span.id)) continue;
    seen.add(span.id);
    out.push({
      ...span,
      startMs: Number.isFinite(span.startMs) ? Math.max(0, span.startMs) : 0,
      durationMs: Number.isFinite(span.durationMs) ? Math.max(0, span.durationMs) : 0,
    });
  }
  return out.sort(
    (a, b) =>
      a.startMs - b.startMs ||
      spanEnd(a) - spanEnd(b) ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
}

export interface TraceBounds {
  startMs: number;
  endMs: number;
  durationMs: number;
}

export function traceBounds(spans: readonly TraceSpan[]): TraceBounds {
  if (spans.length === 0) return { startMs: 0, endMs: 0, durationMs: 1 };
  let startMs = Number.POSITIVE_INFINITY;
  let endMs = 0;
  for (const span of spans) {
    startMs = Math.min(startMs, span.startMs);
    endMs = Math.max(endMs, spanEnd(span));
  }
  const safeStart = Number.isFinite(startMs) ? startMs : 0;
  const safeEnd = Number.isFinite(endMs) ? Math.max(endMs, safeStart) : safeStart;
  return { startMs: safeStart, endMs: safeEnd, durationMs: Math.max(1, safeEnd - safeStart) };
}

export interface WaterfallRow {
  span: TraceSpan;
  leftPct: number;
  widthPct: number;
}

export interface WaterfallLayout {
  rows: WaterfallRow[];
  hidden: number;
  startMs: number;
  endMs: number;
  durationMs: number;
}

export function layoutWaterfall(
  spans: readonly TraceSpan[],
  options: { maxRows?: number } = {},
): WaterfallLayout {
  const normalized = normalizeSpans(spans);
  const bounds = traceBounds(normalized);
  const maxRows = Math.max(1, options.maxRows ?? MAX_TRACE_SPANS);
  const shown = normalized.slice(0, maxRows);
  const rows = shown.map((span) => {
    const rawLeft = ((span.startMs - bounds.startMs) / bounds.durationMs) * 100;
    const leftPct = Math.min(Math.max(rawLeft, 0), 100 - MIN_BAR_PERCENT);
    const rawWidth = (span.durationMs / bounds.durationMs) * 100;
    const widthPct = Math.max(MIN_BAR_PERCENT, Math.min(rawWidth || MIN_BAR_PERCENT, 100 - leftPct));
    return { span, leftPct, widthPct };
  });
  return {
    rows,
    hidden: Math.max(0, normalized.length - shown.length),
    startMs: bounds.startMs,
    endMs: bounds.endMs,
    durationMs: bounds.durationMs,
  };
}

/* ————————————————————————————————————————————————————————
   Span tree
   ———————————————————————————————————————————————————————— */

export interface SpanTreeNode extends TraceSpan {
  children: SpanTreeNode[];
}

export function buildSpanTree(spans: readonly TraceSpan[]): SpanTreeNode[] {
  const normalized = normalizeSpans(spans);
  const byId = new Map<string, SpanTreeNode>();
  for (const span of normalized) byId.set(span.id, { ...span, children: [] });

  /** Would linking `node` under `parent` close a parent-pointer cycle? */
  const isAncestor = (parent: SpanTreeNode, nodeId: string): boolean => {
    const seen = new Set<string>();
    let current: SpanTreeNode | undefined = parent;
    while (current && !seen.has(current.id)) {
      if (current.id === nodeId) return true;
      seen.add(current.id);
      current = current.parentId ? byId.get(current.parentId) : undefined;
    }
    return false;
  };

  const roots: SpanTreeNode[] = [];
  for (const span of normalized) {
    const node = byId.get(span.id);
    if (!node) continue;
    const parent = span.parentId ? byId.get(span.parentId) : undefined;
    if (!parent || parent.id === node.id || isAncestor(parent, node.id)) roots.push(node);
    else parent.children.push(node);
  }
  return roots;
}

/* ————————————————————————————————————————————————————————
   Generic bounded tree flattening
   ———————————————————————————————————————————————————————— */

export interface FlatTreeRow<T> {
  node: T;
  depth: number;
  parentId: string | null;
  hasChildren: boolean;
  expanded: boolean;
}

export function flattenTree<T>(
  roots: readonly T[],
  options: {
    getId: (node: T) => string;
    getChildren: (node: T) => readonly T[];
    expanded: ReadonlySet<string>;
    maxRows?: number;
  },
): { rows: Array<FlatTreeRow<T>>; hidden: number } {
  const maxRows = Math.max(1, options.maxRows ?? MAX_TREE_ROWS);
  const rows: Array<FlatTreeRow<T>> = [];
  let hidden = 0;

  const walk = (
    nodes: readonly T[],
    depth: number,
    parentId: string | null,
    trail: ReadonlySet<string>,
  ): void => {
    for (const node of nodes) {
      const id = options.getId(node);
      if (trail.has(id)) {
        // A malformed cyclic tree must not recurse forever.
        hidden += 1;
        continue;
      }
      const children = options.getChildren(node);
      const hasChildren = children.length > 0;
      const expanded = hasChildren && options.expanded.has(id);
      if (rows.length >= maxRows) {
        hidden += 1;
        continue;
      }
      rows.push({ node, depth, parentId, hasChildren, expanded });
      if (hasChildren && expanded) {
        const nextTrail = new Set(trail);
        nextTrail.add(id);
        walk(children, depth + 1, id, nextTrail);
      }
    }
  };

  walk(roots, 0, null, new Set());
  return { rows, hidden };
}

export function flattenSpanTree(
  roots: readonly SpanTreeNode[],
  expanded: ReadonlySet<string>,
  maxRows: number = MAX_TREE_ROWS,
): { rows: Array<FlatTreeRow<SpanTreeNode>>; hidden: number } {
  return flattenTree(roots, {
    getId: (node) => node.id,
    getChildren: (node) => node.children,
    expanded,
    maxRows,
  });
}

/** Every ancestor id of a node, root first. */
export function spanAncestors(span: TraceSpan, spans: readonly TraceSpan[]): TraceSpan[] {
  const byId = new Map(spans.map((candidate) => [candidate.id, candidate]));
  const chain: TraceSpan[] = [];
  const seen = new Set<string>([span.id]);
  let current = span.parentId ? byId.get(span.parentId) : undefined;
  while (current && !seen.has(current.id)) {
    seen.add(current.id);
    chain.unshift(current);
    current = current.parentId ? byId.get(current.parentId) : undefined;
  }
  return chain;
}

/* ————————————————————————————————————————————————————————
   Agent timeline
   ———————————————————————————————————————————————————————— */

export type TimelineEventKind = "thinking" | "tool" | "file" | "approval" | "result";
export type TimelineEventStatus = "running" | "done" | "error" | "waiting";

export interface TimelineEvent {
  id: string;
  turnId: string;
  turnLabel?: string;
  kind: TimelineEventKind;
  status: TimelineEventStatus;
  atMs: number;
  label: string;
  detail?: string;
  durationMs?: number;
}

export interface TimelineTurn {
  id: string;
  label?: string;
  events: TimelineEvent[];
}

export const TIMELINE_KIND_LABEL: Record<TimelineEventKind, string> = {
  thinking: "Thinking",
  tool: "Tool",
  file: "File",
  approval: "Approval",
  result: "Result",
};

export interface TimelineGrouping {
  turns: TimelineTurn[];
  hidden: number;
  total: number;
}

export function groupTimelineByTurn(
  events: readonly TimelineEvent[],
  options: { maxEvents?: number } = {},
): TimelineGrouping {
  const maxEvents = Math.max(1, options.maxEvents ?? MAX_TIMELINE_EVENTS);
  const seen = new Set<string>();
  const ordered: TimelineEvent[] = [];
  for (const event of events) {
    if (!event || typeof event.id !== "string" || event.id.length === 0) continue;
    if (seen.has(event.id)) continue;
    seen.add(event.id);
    ordered.push(event);
  }
  ordered.sort(
    (a, b) =>
      (Number.isFinite(a.atMs) ? a.atMs : 0) - (Number.isFinite(b.atMs) ? b.atMs : 0) ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );

  const hidden = Math.max(0, ordered.length - maxEvents);
  // A live feed keeps its newest events; older ones fall out of the window.
  const kept = hidden > 0 ? ordered.slice(hidden) : ordered;

  const turns = new Map<string, TimelineTurn>();
  for (const event of kept) {
    const turnId = event.turnId || "turn";
    let turn = turns.get(turnId);
    if (!turn) {
      turn = { id: turnId, label: event.turnLabel, events: [] };
      turns.set(turnId, turn);
    }
    turn.events.push(event);
  }
  return { turns: [...turns.values()], hidden, total: ordered.length };
}

export interface TurnStats {
  total: number;
  byKind: Record<TimelineEventKind, number>;
  errors: number;
  running: number;
  startMs: number;
  endMs: number;
}

export function turnStats(turn: TimelineTurn): TurnStats {
  const byKind: Record<TimelineEventKind, number> = {
    thinking: 0,
    tool: 0,
    file: 0,
    approval: 0,
    result: 0,
  };
  let errors = 0;
  let running = 0;
  let startMs = Number.POSITIVE_INFINITY;
  let endMs = 0;
  for (const event of turn.events) {
    byKind[event.kind] += 1;
    if (event.status === "error") errors += 1;
    if (event.status === "running") running += 1;
    const at = Number.isFinite(event.atMs) ? event.atMs : 0;
    const end = at + Math.max(0, event.durationMs ?? 0);
    startMs = Math.min(startMs, at);
    endMs = Math.max(endMs, end);
  }
  if (!Number.isFinite(startMs)) startMs = 0;
  return { total: turn.events.length, byKind, errors, running, startMs, endMs };
}

/* ————————————————————————————————————————————————————————
   Swimlane Gantt
   ———————————————————————————————————————————————————————— */

export interface GanttTask {
  id: string;
  agentId: string;
  agentLabel?: string;
  label: string;
  startMs: number;
  durationMs: number;
  status?: SpanStatus;
}

export interface GanttWaitingGap {
  startMs: number;
  endMs: number;
  durationMs: number;
}

export interface GanttLane {
  agentId: string;
  label: string;
  tasks: GanttTask[];
  waiting: GanttWaitingGap[];
  startMs: number;
  endMs: number;
}

export interface GanttLayout {
  lanes: GanttLane[];
  startMs: number;
  endMs: number;
  hiddenLanes: number;
  hiddenTasks: number;
}

export function buildGanttLanes(
  tasks: readonly GanttTask[],
  options: { maxLanes?: number; maxTasksPerLane?: number } = {},
): GanttLayout {
  const maxLanes = Math.max(1, options.maxLanes ?? MAX_GANTT_LANES);
  const maxTasksPerLane = Math.max(1, options.maxTasksPerLane ?? MAX_GANTT_TASKS_PER_LANE);

  const seen = new Set<string>();
  const byAgent = new Map<string, GanttTask[]>();
  for (const task of tasks) {
    if (!task || typeof task.id !== "string" || task.id.length === 0 || seen.has(task.id)) continue;
    if (!Number.isFinite(task.startMs) || !Number.isFinite(task.durationMs)) continue;
    seen.add(task.id);
    const agentId = task.agentId || "main";
    const list = byAgent.get(agentId);
    const normalized: GanttTask = {
      ...task,
      agentId,
      startMs: Math.max(0, task.startMs),
      durationMs: Math.max(0, task.durationMs),
    };
    if (list) list.push(normalized);
    else byAgent.set(agentId, [normalized]);
  }

  let hiddenLanes = 0;
  let hiddenTasks = 0;
  const lanes: GanttLane[] = [];

  for (const [agentId, agentTasks] of byAgent) {
    if (lanes.length >= maxLanes) {
      hiddenLanes += 1;
      hiddenTasks += agentTasks.length;
      continue;
    }
    const sorted = [...agentTasks].sort(
      (a, b) =>
        a.startMs - b.startMs ||
        spanEnd(a) - spanEnd(b) ||
        (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    );
    if (sorted.length > maxTasksPerLane) hiddenTasks += sorted.length - maxTasksPerLane;
    const kept = sorted.slice(0, maxTasksPerLane);
    if (kept.length === 0) continue;

    const waiting: GanttWaitingGap[] = [];
    let cursor = kept[0].startMs;
    for (const task of kept) {
      if (task.startMs > cursor) {
        waiting.push({ startMs: cursor, endMs: task.startMs, durationMs: task.startMs - cursor });
      }
      cursor = Math.max(cursor, spanEnd(task));
    }

    lanes.push({
      agentId,
      label: kept.find((task) => task.agentLabel)?.agentLabel ?? agentId,
      tasks: kept,
      waiting,
      startMs: Math.min(...kept.map((task) => task.startMs)),
      endMs: Math.max(...kept.map(spanEnd)),
    });
  }

  lanes.sort((a, b) => a.startMs - b.startMs || a.label.localeCompare(b.label));
  const startMs = lanes.length > 0 ? Math.min(...lanes.map((lane) => lane.startMs)) : 0;
  const endMs = lanes.length > 0 ? Math.max(...lanes.map((lane) => lane.endMs)) : 0;
  return { lanes, startMs, endMs, hiddenLanes, hiddenTasks };
}

/* ————————————————————————————————————————————————————————
   Virtual windowing
   ———————————————————————————————————————————————————————— */

export interface WindowRange {
  start: number;
  end: number;
  offsetTop: number;
  totalHeight: number;
  count: number;
}

export function virtualWindow(
  total: number,
  scrollTop: number,
  viewportHeight: number,
  rowHeight: number,
  overscan = 6,
): WindowRange {
  const count = Math.max(0, Math.floor(Number.isFinite(total) ? total : 0));
  const row = Number.isFinite(rowHeight) && rowHeight > 0 ? rowHeight : 1;
  const viewport = Number.isFinite(viewportHeight) ? Math.max(0, viewportHeight) : 0;
  const top = Number.isFinite(scrollTop) ? Math.max(0, scrollTop) : 0;
  const pad = Math.max(0, Math.floor(overscan));

  if (count === 0) {
    return { start: 0, end: 0, offsetTop: 0, totalHeight: 0, count: 0 };
  }

  const first = Math.floor(top / row);
  const visible = Math.ceil(viewport / row) + 1;
  const start = Math.max(0, Math.min(count, first - pad));
  const end = Math.max(start, Math.min(count, first + visible + pad));
  return {
    start,
    end,
    offsetTop: start * row,
    totalHeight: count * row,
    count,
  };
}
