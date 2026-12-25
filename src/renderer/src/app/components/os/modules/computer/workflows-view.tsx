"use client";

/* ============================================================================
   COMPUTER module — workflows
   ----------------------------------------------------------------------------
   Two views over the same swarms: the fleet-level Workflows tab (all 12
   swarms as a selectable list plus the SVG graph for the selected one) and
   the machine-level Workflows tab (the swarms whose nodes reference this
   machine's agent, chips to pick one, same graph). Clicking a node opens its
   detail in the side panel.
   ========================================================================= */

import { useMemo, useState } from "react";
import { GitBranch, Network, Sparkles } from '@/components/ui/icons';
import type { OsAgent, OsComputer, OsSwarm } from "@/lib/types/selfimpulse";
import {
  EmptyState,
  PageHeader,
  StatusBadge,
  timeAgo,
} from "@/components/os/primitives";
import { SwarmGraph, SwarmNodePanel } from "./swarm-graph";
import { cn } from "@/lib/utils";

/* ————————————————————————————————————————————————————————
   The workbench — selector + graph + node side panel
   ———————————————————————————————————————————————————————— */

function SwarmWorkbench({
  swarms,
  agents,
  variant,
}: {
  swarms: OsSwarm[];
  agents: OsAgent[];
  variant: "list" | "chips";
}) {
  const [swarmId, setSwarmId] = useState<string | null>(null);
  const [nodeId, setNodeId] = useState<string | null>(null);

  const selected = useMemo(
    () => swarms.find((s) => s.id === swarmId) ?? swarms[0] ?? null,
    [swarms, swarmId],
  );
  const selectedNode = useMemo(
    () => (selected?.nodes ?? []).find((n) => n.id === nodeId) ?? null,
    [selected, nodeId],
  );

  const pickSwarm = (id: string) => {
    setSwarmId(id);
    setNodeId(null);
  };

  if (!selected) {
    return (
      <EmptyState
        icon={Network}
        title="No swarms running"
        description="Swarms appear when a session fans work out across several agents at once."
      />
    );
  }

  return (
    <div className={cn("grid gap-4", variant === "list" && "lg:grid-cols-[280px_minmax(0,1fr)]")}>
      {/* ——— the selector ——— */}
      {variant === "list" ? (
        <div className="panel-surface overflow-hidden rounded-xl">
          <p className="border-b border-border px-3.5 py-2.5 text-[length:var(--t-11)] font-medium text-muted-foreground">
            Swarms · {swarms.length}
          </p>
          <div className="scrollbar-minimal max-h-[420px] divide-y divide-border overflow-y-auto lg:max-h-[560px]">
            {swarms.map((s) => {
              const active = s.id === selected.id;
              return (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => pickSwarm(s.id)}
                  aria-pressed={active}
                  className={cn(
                    "flex w-full flex-col items-start gap-1 px-3.5 py-2.5 text-left transition-colors duration-150",
                    "focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30",
                    active ? "bg-ring/8" : "hover:bg-accent/40",
                  )}
                >
                  <span className="flex w-full items-center justify-between gap-2">
                    <span
                      className={cn(
                        "truncate text-[length:var(--t-13)] font-medium",
                        active ? "text-ring" : "text-foreground/90",
                      )}
                    >
                      {s.name}
                    </span>
                    <StatusBadge status={s.status} pulse={s.status === "running"} />
                  </span>
                  <span className="text-[length:var(--t-11)] tabular-nums text-muted-foreground">
                    {s.nodes.length} nodes · {s.edges.length} edges · {timeAgo(s.startedAt)}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      ) : (
        swarms.length > 1 && (
          <div className="scrollbar-minimal -mx-1 flex gap-1.5 overflow-x-auto px-1 py-1 lg:col-span-2">
            {swarms.map((s) => {
              const active = s.id === selected.id;
              return (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => pickSwarm(s.id)}
                  aria-pressed={active}
                  className={cn(
                    "shrink-0 rounded-[var(--shape-control)] border px-2.5 py-1 text-[length:var(--t-12)] transition duration-200 ease-out active:scale-[0.97]",
                    "focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30",
                    active
                      ? "border-ring/25 bg-ring/10 text-foreground"
                      : "border-border bg-secondary/50 text-muted-foreground hover:bg-accent/60 hover:text-foreground",
                  )}
                >
                  {s.name}
                  <span className="ml-1.5 tabular-nums text-muted-foreground">{s.nodes.length}</span>
                </button>
              );
            })}
          </div>
        )
      )}

      {/* ——— the graph + node panel ——— */}
      <div className="min-w-0 space-y-4">
        <div className="panel-surface rounded-xl p-4">
          <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
            <div className="min-w-0">
              <p className="flex flex-wrap items-center gap-2">
                <span className="truncate text-[length:var(--t-14)] font-semibold text-foreground">{selected.name}</span>
                <StatusBadge status={selected.status} pulse={selected.status === "running"} />
              </p>
              <p className="mt-1 max-w-xl text-[length:var(--t-13)] leading-relaxed text-muted-foreground">
                {selected.description}
              </p>
            </div>
            <p className="shrink-0 text-[length:var(--t-11)] tabular-nums text-muted-foreground">
              started {timeAgo(selected.startedAt)} · {(selected.nodes ?? []).length} nodes
            </p>
          </div>
          <div className="mt-4">
            <SwarmGraph
              swarm={selected}
              selectedNodeId={nodeId}
              onSelectNode={setNodeId}
            />
          </div>
        </div>

        {selectedNode ? (
          <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_280px]">
            <p className="hidden items-center gap-1.5 text-[length:var(--t-11)] text-muted-foreground xl:flex">
              <GitBranch className="size-3" strokeWidth={1.7} aria-hidden />
              click another node to switch the detail
            </p>
            <SwarmNodePanel
              node={selectedNode}
              swarm={selected}
              agents={agents}
              onClear={() => setNodeId(null)}
            />
          </div>
        ) : (
          <p className="flex items-center justify-center gap-1.5 text-[length:var(--t-11)] text-muted-foreground">
            <Sparkles className="size-3.5" strokeWidth={1.6} aria-hidden />
            select a node on the graph to inspect its agent, status, and wiring
          </p>
        )}
      </div>
    </div>
  );
}

/* ————————————————————————————————————————————————————————
   The fleet-level view — every swarm
   ———————————————————————————————————————————————————————— */

export function WorkflowsView({ swarms, agents }: { swarms: OsSwarm[]; agents: OsAgent[] }) {
  return (
    <div className="space-y-5">
      <PageHeader
        title="Workflows"
        subtitle="Jobs that several agents are doing together."
        meta={
          <span className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[length:var(--t-11)] tabular-nums text-muted-foreground">
            <span>
              <span className="font-medium text-foreground/80">{swarms.length}</span> swarms
            </span>
            <span>
              <span className="font-medium text-foreground/80">
                {swarms.filter((s) => s.status === "running").length}
              </span>{" "}
              running
            </span>
            <span>
              <span className="font-medium text-foreground/80">
                {swarms.reduce((sum, s) => sum + s.nodes.filter((n) => n.agentId).length, 0)}
              </span>{" "}
              agent nodes
            </span>
          </span>
        }
      />
      <SwarmWorkbench swarms={swarms} agents={agents} variant="list" />
    </div>
  );
}

/* ————————————————————————————————————————————————————————
   The machine-level tab — this agent's swarms
   ———————————————————————————————————————————————————————— */

export function MachineWorkflowsTab({
  computer,
  swarms,
  agents,
}: {
  computer: OsComputer;
  swarms: OsSwarm[];
  agents: OsAgent[];
}) {
  const agent = agents.find((a) => a.id === computer.agentId);
  const mine = swarms.filter((s) => (s.nodes ?? []).some((n) => n.agentId === computer.agentId));

  return (
    <div className="space-y-4">
      <p className="text-[length:var(--t-13)] leading-relaxed text-muted-foreground">
        {mine.length > 0 ? (
          <>
            The workflows with{" "}
            <span className="font-medium text-foreground">{agent?.name ?? computer.agentId}</span> on
            the graph — the machine runs wherever its agent has a node.
          </>
        ) : (
          <>
            No workflow references <span className="font-medium text-foreground">{agent?.name ?? computer.agentId}</span>{" "}
            right now — showing the fleet's swarms instead.
          </>
        )}
      </p>
      <SwarmWorkbench swarms={mine.length > 0 ? mine : swarms} agents={agents} variant="chips" />
    </div>
  );
}
