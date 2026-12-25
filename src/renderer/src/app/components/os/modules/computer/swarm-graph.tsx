"use client";

/* ============================================================================
   COMPUTER module — swarm graph
   ----------------------------------------------------------------------------
   The workflow DAG as a 640×360 SVG canvas: rounded-rect nodes color-coded by
   kind (lead=ring, agent=foreground, tool=muted, handoff=chart-6), status
   glyph inside each rect (idle ○ · running ◐ pulsing · done ✓ · error ×),
   label beneath the glyph, curved edges with arrowheads and tiny labels, a
   legend, and a detail side panel for the selected node.
   ========================================================================= */

import { useMemo } from "react";
import { GitBranch, User } from '@/components/ui/icons';
import type { OsAgent, OsSwarm, SwarmNode, SwarmNodeKind } from "@/lib/types/selfimpulse";
import { StatusBadge, timeAgo } from "@/components/os/primitives";
import { cn } from "@/lib/utils";
import { AgentFace } from "@/components/os/modules/session/agent-face";

/* ——— canvas geometry ——— */

const VB_W = 640;
const VB_H = 360;
const NODE_H = 46;
const NODE_RX = 10;

const KIND_STYLE: Record<SwarmNodeKind, { stroke: string; text: string; label: string }> = {
  lead: { stroke: "var(--ring)", text: "var(--ring)", label: "lead" },
  agent: { stroke: "var(--foreground)", text: "var(--foreground)", label: "agent" },
  tool: { stroke: "var(--muted-foreground)", text: "var(--muted-foreground)", label: "tool" },
  handoff: { stroke: "var(--chart-6)", text: "var(--chart-6)", label: "handoff" },
};

const EDGE_STYLE = {
  active: { stroke: "var(--ring)", dash: undefined as string | undefined, marker: "arrowActive" },
  done: { stroke: "var(--success)", dash: undefined as string | undefined, marker: "arrowDone" },
  queued: { stroke: "var(--muted-foreground)", dash: "4 4", marker: "arrowQueued" },
} as const;

const STATUS_GLYPH: Record<SwarmNode["status"], string> = {
  idle: "○",
  running: "◐",
  done: "✓",
  error: "×",
};

/* ——— helpers ——— */

function nodeCenter(n: SwarmNode): { cx: number; cy: number } {
  return { cx: (n.x / 100) * VB_W, cy: (n.y / 100) * VB_H };
}

function nodeWidth(n: SwarmNode): { w: number; display: string } {
  let text = n.label;
  while (text.length > 6 && text.length * 6.4 + 34 > 176) {
    text = `${text.slice(0, -2)}…`;
  }
  return { w: Math.max(96, Math.min(176, n.label.length * 6.4 + 34)), display: text };
}

/** Point where the center→target ray exits the node rect (plus padding). */
function edgePoint(
  from: { cx: number; cy: number },
  to: { cx: number; cy: number },
  hw: number,
  hh: number,
  pad: number,
): { x: number; y: number } {
  const dx = to.cx - from.cx;
  const dy = to.cy - from.cy;
  const sx = dx === 0 ? Infinity : hw / Math.abs(dx);
  const sy = dy === 0 ? Infinity : hh / Math.abs(dy);
  const s = Math.min(sx, sy) || 0;
  const len = Math.hypot(dx, dy) || 1;
  const t = Math.min(s + pad / len, 0.48);
  return { x: from.cx + dx * t, y: from.cy + dy * t };
}

/* ——— the graph ——— */

export function SwarmGraph({
  swarm,
  selectedNodeId,
  onSelectNode,
  className,
}: {
  swarm: OsSwarm;
  selectedNodeId: string | null;
  onSelectNode: (id: string | null) => void;
  className?: string;
}) {
  const layout = useMemo(() => {
    const nodes = new Map<string, { node: SwarmNode; cx: number; cy: number; w: number; display: string }>();
    for (const n of swarm.nodes ?? []) {
      const { cx, cy } = nodeCenter(n);
      const { w, display } = nodeWidth(n);
      nodes.set(n.id, { node: n, cx, cy, w, display });
    }
    const edges = (swarm.edges ?? []).map((e) => {
      const a = nodes.get(e.from);
      const b = nodes.get(e.to);
      if (!a || !b) return null;
      const start = edgePoint({ cx: a.cx, cy: a.cy }, { cx: b.cx, cy: b.cy }, a.w / 2, NODE_H / 2, 3);
      const end = edgePoint({ cx: b.cx, cy: b.cy }, { cx: a.cx, cy: a.cy }, b.w / 2, NODE_H / 2, 9);
      // perpendicular bow — keeps parallel edges from overlapping
      const mx = (start.x + end.x) / 2;
      const my = (start.y + end.y) / 2;
      const dx = end.x - start.x;
      const dy = end.y - start.y;
      const len = Math.hypot(dx, dy) || 1;
      const k = 16;
      const qx = mx + (-dy / len) * k;
      const qy = my + (dx / len) * k;
      // quadratic midpoint (t = 0.5) for the label anchor
      const lx = 0.25 * start.x + 0.5 * qx + 0.25 * end.x;
      const ly = 0.25 * start.y + 0.5 * qy + 0.25 * end.y;
      return { edge: e, start, end, qx, qy, lx, ly };
    });
    return { nodes: [...nodes.values()], edges: edges.filter((x) => x !== null) };
  }, [swarm]);

  return (
    <div className={cn("space-y-3", className)}>
      <div
        role="img"
        aria-label={`Swarm graph — ${swarm.name}`}
        className="overflow-hidden rounded-xl border border-border bg-card"
      >
        <svg
          viewBox={`0 0 ${VB_W} ${VB_H}`}
          className="block h-auto w-full select-none bg-card"
          onClick={() => onSelectNode(null)}
        >
          <defs>
            <marker
              id="arrowActive" viewBox="0 0 10 10" refX="8" refY="5"
              markerWidth="7" markerHeight="7" orient="auto-start-reverse"
            >
              <path d="M0,0 L10,5 L0,10 z" fill="var(--ring)" />
            </marker>
            <marker
              id="arrowDone" viewBox="0 0 10 10" refX="8" refY="5"
              markerWidth="7" markerHeight="7" orient="auto-start-reverse"
            >
              <path d="M0,0 L10,5 L0,10 z" fill="var(--success)" />
            </marker>
            <marker
              id="arrowQueued" viewBox="0 0 10 10" refX="8" refY="5"
              markerWidth="7" markerHeight="7" orient="auto-start-reverse"
            >
              <path d="M0,0 L10,5 L0,10 z" fill="var(--muted-foreground)" />
            </marker>
          </defs>

          {/* ——— edges (painted first, nodes cover the joins) ——— */}
          {layout.edges.map(({ edge, start, end, qx, qy, lx, ly }) => {
            const style = EDGE_STYLE[edge.status];
            return (
              <g key={`${edge.from}-${edge.to}-${edge.label}`}>
                <path
                  d={`M ${start.x} ${start.y} Q ${qx} ${qy} ${end.x} ${end.y}`}
                  fill="none"
                  stroke={style.stroke}
                  strokeWidth={1.4}
                  strokeDasharray={style.dash}
                  strokeOpacity={edge.status === "queued" ? 0.45 : 0.7}
                  markerEnd={`url(#${style.marker})`}
                />
                <g>
                  <rect
                    x={lx - (edge.label.length * 2.6 + 4)}
                    y={ly - 8}
                    width={edge.label.length * 5.2 + 8}
                    height={13}
                    rx={3.5}
                    fill="var(--card)"
                    stroke="var(--border)"
                    strokeWidth={0.8}
                  />
                  <text
                    x={lx}
                    y={ly + 1.5}
                    textAnchor="middle"
                    fontSize={8.4}
                    fill="var(--muted-foreground)"
                    fontFamily="var(--font-mono)"
                  >
                    {edge.label}
                  </text>
                </g>
              </g>
            );
          })}

          {/* ——— nodes ——— */}
          {layout.nodes.map(({ node, cx, cy, w, display }) => {
            const kind = KIND_STYLE[node.kind];
            const selected = node.id === selectedNodeId;
            const x = cx - w / 2;
            const y = cy - NODE_H / 2;
            return (
              <g
                key={node.id}
                role="button"
                tabIndex={0}
                aria-label={`${node.label}, ${node.kind}, ${node.status}`}
                className="cursor-pointer focus-visible:outline-none"
                onClick={(e) => {
                  e.stopPropagation();
                  onSelectNode(selected ? null : node.id);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    onSelectNode(selected ? null : node.id);
                  }
                }}
              >
                {selected && (
                  <rect
                    x={x - 4}
                    y={y - 4}
                    width={w + 8}
                    height={NODE_H + 8}
                    rx={NODE_RX + 3}
                    fill="none"
                    stroke="var(--ring)"
                    strokeOpacity={0.65}
                    strokeWidth={1.2}
                    strokeDasharray="3 3"
                  />
                )}
                <rect
                  x={x}
                  y={y}
                  width={w}
                  height={NODE_H}
                  rx={NODE_RX}
                  fill={kind.stroke}
                  fillOpacity={0.08}
                  stroke={kind.stroke}
                  strokeOpacity={selected ? 0.95 : 0.55}
                  strokeWidth={selected ? 1.5 : 1.1}
                />
                {/* status glyph inside */}
                <text
                  x={cx}
                  y={y + 16}
                  textAnchor="middle"
                  fontSize={11.5}
                  fill={
                    node.status === "error"
                      ? "var(--destructive)"
                      : node.status === "done"
                        ? "var(--success)"
                        : kind.text
                  }
                  className={cn(node.status === "running" && "os-breathe")}
                  aria-hidden
                >
                  {STATUS_GLYPH[node.status]}
                </text>
                {/* label under the glyph */}
                <text
                  x={cx}
                  y={y + 35}
                  textAnchor="middle"
                  fontSize={9.6}
                  fontWeight={node.kind === "lead" ? 600 : 500}
                  fill={kind.text}
                  fillOpacity={node.kind === "agent" ? 0.85 : 1}
                >
                  {display}
                </text>
              </g>
            );
          })}
        </svg>
      </div>

      <SwarmLegend />
    </div>
  );
}

/* ——— legend ——— */

export function SwarmLegend({ className }: { className?: string }) {
  return (
    <div
      className={cn(
        "flex flex-wrap items-center gap-x-4 gap-y-1.5 rounded-xl border border-border bg-card px-3 py-2",
        className,
      )}
      aria-label="Graph legend"
    >
      {(Object.keys(KIND_STYLE) as SwarmNodeKind[]).map((kind) => (
        <span key={kind} className="flex items-center gap-1.5 text-[length:var(--t-11)] text-muted-foreground">
          <span
            className="size-2.5 rounded-[3px] border"
            style={{
              borderColor: KIND_STYLE[kind].stroke,
              background: `color-mix(in oklch, ${KIND_STYLE[kind].stroke} 10%, transparent)`,
            }}
            aria-hidden
          />
          {KIND_STYLE[kind].label}
        </span>
      ))}
      <span className="h-3 w-px bg-border" aria-hidden />
      {(
        [
          ["idle", "○", "waiting"],
          ["running", "◐", "in flight"],
          ["done", "✓", "complete"],
          ["error", "×", "failed"],
        ] as const
      ).map(([status, glyph, words]) => (
        <span key={status} className="flex items-center gap-1.5 text-[length:var(--t-11)] text-muted-foreground">
          <span
            className={cn(
              "text-[length:var(--t-11)] tabular-nums",
              status === "running" && "os-breathe text-ring",
              status === "done" && "text-success",
              status === "error" && "text-destructive",
              status === "idle" && "text-muted-foreground",
            )}
            aria-hidden
          >
            {glyph}
          </span>
          {words}
        </span>
      ))}
    </div>
  );
}

/* ——— the node detail side panel ——— */

export function SwarmNodePanel({
  node,
  swarm,
  agents,
  onClear,
}: {
  node: SwarmNode;
  swarm: OsSwarm;
  agents: OsAgent[];
  onClear: () => void;
}) {
  const agent = node.agentId ? agents.find((a) => a.id === node.agentId) : undefined;
  const incoming = (swarm.edges ?? []).filter((e) => e.to === node.id);
  const outgoing = (swarm.edges ?? []).filter((e) => e.from === node.id);

  return (
    <aside
      aria-label={`Node detail — ${node.label}`}
      className="panel-surface flex h-full min-h-0 flex-col overflow-hidden rounded-xl"
    >
      <div className="flex items-start justify-between gap-2 border-b border-border px-3.5 py-2.5">
        <div className="min-w-0">
          <p className="truncate text-[length:var(--t-13)] font-semibold text-foreground">{node.label}</p>
          <p className="mt-0.5 text-[length:var(--t-11)] text-muted-foreground">
            {node.kind} node · {swarm.name}
          </p>
        </div>
        <StatusBadge status={node.status} />
      </div>

      <div className="scrollbar-minimal min-h-0 flex-1 space-y-3.5 overflow-y-auto p-3.5">
        {/* who runs it */}
        {agent ? (
          <div className="flex items-center gap-2.5 rounded-xl border border-border bg-card px-3 py-2.5">
            <AgentFace agent={agent} size={24} />
            <div className="min-w-0">
              <p className="truncate text-[length:var(--t-13)] font-medium text-foreground">{agent.name}</p>
              <p className="truncate font-mono text-[length:var(--t-11)] text-muted-foreground">@{agent.slug}</p>
            </div>
          </div>
        ) : (
          <div className="flex items-center gap-2.5 rounded-xl border border-border bg-card px-3 py-2.5">
            <span className="flex size-6 items-center justify-center rounded-full bg-secondary text-muted-foreground">
              <User className="size-3.5" strokeWidth={1.7} aria-hidden />
            </span>
            <p className="text-[length:var(--t-12)] text-muted-foreground">
              {node.kind === "handoff" ? "a human on the other side" : "no agent bound"}
            </p>
          </div>
        )}

        {/* what it does */}
        <div>
          <p className="text-[length:var(--t-11)] font-medium text-muted-foreground">Detail</p>
          <p className="mt-1 text-[length:var(--t-13)] leading-relaxed text-foreground/90">{node.detail}</p>
        </div>

        {/* wiring */}
        {(incoming.length > 0 || outgoing.length > 0) && (
          <div className="space-y-2">
            <p className="flex items-center gap-1.5 text-[length:var(--t-11)] font-medium text-muted-foreground">
              <GitBranch className="size-3" strokeWidth={1.7} aria-hidden />
              wiring
            </p>
            {incoming.map((e, i) => (
              <EdgeRow
                key={`in-${i}`}
                dir="in"
                label={e.label}
                status={e.status}
                other={(swarm.nodes ?? []).find((n) => n.id === e.from)?.label ?? e.from}
              />
            ))}
            {outgoing.map((e, i) => (
              <EdgeRow
                key={`out-${i}`}
                dir="out"
                label={e.label}
                status={e.status}
                other={(swarm.nodes ?? []).find((n) => n.id === e.to)?.label ?? e.to}
              />
            ))}
          </div>
        )}

        <p className="text-[length:var(--t-11)] text-muted-foreground">
          swarm started {timeAgo(swarm.startedAt)}
        </p>
      </div>

      <div className="border-t border-border p-2.5">
        <button
          type="button"
          onClick={onClear}
          className="w-full rounded-[var(--shape-control)] px-3 py-1.5 text-[length:var(--t-12)] font-medium text-muted-foreground transition duration-200 ease-out hover:bg-accent/60 hover:text-foreground active:scale-[0.98] focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
        >
          Clear selection
        </button>
      </div>
    </aside>
  );
}

function EdgeRow({
  dir,
  label,
  status,
  other,
}: {
  dir: "in" | "out";
  label: string;
  status: string;
  other: string;
}) {
  return (
    <div className="flex items-baseline justify-between gap-2 rounded-xl border border-border bg-card px-2.5 py-1.5">
      <span className="min-w-0 truncate text-[length:var(--t-12)] text-foreground/85">
        <span className="font-mono text-[length:var(--t-11)] text-muted-foreground">{dir === "in" ? "←" : "→"} </span>
        {other}
      </span>
      <span className="shrink-0 font-mono text-[length:var(--t-11)] text-muted-foreground">
        {label} · {status}
      </span>
    </div>
  );
}
