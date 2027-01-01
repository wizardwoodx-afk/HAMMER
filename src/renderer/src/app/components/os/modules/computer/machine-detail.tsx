"use client";

/* ============================================================================
   COMPUTER module — machine detail
   ----------------------------------------------------------------------------
   One machine, five tabs. The header carries the owner agent, template,
   region, cost, and status. Tabs: Terminal (the real PTY) · Files · Processes
   · Ports (the machine record's sockets) · Workflows (this agent's swarms).
   Files and Processes have no backend source in this build, so they say so
   instead of painting a virtual machine.
   ========================================================================= */

import { useState } from "react";
import {
  ArrowLeft,
  ArrowUpRight,
  Clock3,
  MapPin,
  ServerCog,
  Timer,
  Wrench,
} from '@/components/ui/icons';
import type { OsAgent, OsComputer, OsSwarm } from "@/lib/types/selfimpulse";
import { useSelfImpulse } from "@/lib/stores/os-store";
import {
  AgentAvatar,
  KeyValue,
  PageBody,
  StatusBadge,
  formatCost,
} from "@/components/os/primitives";
import { RealTerminal } from "./real-terminal";
import { FilesPanel } from "./files-panel";
import { ProcessesPanel } from "./processes-panel";
import { PortsPanel } from "./ports-panel";
import { MachineWorkflowsTab } from "./workflows-view";
import { formatUptime } from "./machine-card";
import { cn } from "@/lib/utils";

type DetailTab = "terminal" | "files" | "processes" | "ports" | "workflows";

const TABS: { id: DetailTab; label: string }[] = [
  { id: "terminal", label: "Terminal" },
  { id: "files", label: "Files" },
  { id: "processes", label: "Processes" },
  { id: "ports", label: "Ports" },
  { id: "workflows", label: "Workflows" },
];

export function MachineDetail({
  computer,
  agent,
  agents,
  swarms,
}: {
  computer: OsComputer;
  agent: OsAgent | undefined;
  agents: OsAgent[];
  swarms: OsSwarm[];
}) {
  const setActiveComputerId = useSelfImpulse((s) => s.setActiveComputerId);
  const openSession = useSelfImpulse((s) => s.openSession);

  const [tab, setTab] = useState<DetailTab>("terminal");

  const status = computer.status;

  return (
    <div className="scrollbar-minimal h-full min-h-0 overflow-y-auto overscroll-contain">
      <PageBody className="max-w-5xl">
        {/* ——— back ——— */}
        <button
          type="button"
          onClick={() => setActiveComputerId(null)}
          className="inline-flex items-center gap-1.5 rounded-[var(--shape-control)] text-[length:var(--t-13)] font-medium text-muted-foreground transition-colors duration-150 hover:bg-accent/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30 px-2 py-1"
        >
          <ArrowLeft className="size-3.5" strokeWidth={1.8} aria-hidden />
          Machines
        </button>

        {/* ——— header ——— */}
        <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div className="flex min-w-0 items-center gap-3">
            <AgentAvatar
              glyph={agent?.glyph ?? "?"}
              name={agent?.name ?? "no agent"}
              accentIndex={agent?.accentIndex ?? 0}
              size="lg"
              status={agent?.status}
            />
            <div className="min-w-0">
              <h1 className="truncate text-lg font-semibold tracking-tight text-foreground">
                {agent?.name ?? "Unassigned machine"}
              </h1>
              <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1">
                <span className="inline-flex items-center gap-1 rounded-[var(--shape-control)] border border-border bg-secondary/60 px-1.5 py-0.5 font-mono text-[length:var(--t-11)] font-medium text-foreground/80">
                  <ServerCog className="size-3 text-muted-foreground" strokeWidth={1.7} aria-hidden />
                  {computer.template}
                </span>
                <span className="inline-flex items-center gap-1 rounded-[var(--shape-control)] border border-border bg-secondary/60 px-1.5 py-0.5 font-mono text-[length:var(--t-11)] text-muted-foreground">
                  <MapPin className="size-3" strokeWidth={1.7} aria-hidden />
                  {computer.region}
                </span>
                <span className="font-mono text-[length:var(--t-11)] tabular-nums text-muted-foreground">
                  {computer.specs.vcpu} vCPU · {computer.specs.ramGb} GB · {computer.specs.diskGb} GB
                </span>
              </div>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <StatusBadge status={status} pulse={status === "running" || status === "waking"} />
          </div>
        </div>

        {/* ——— facts ——— */}
        <KeyValue
          className="mt-4"
          columns={2}
          items={[
            {
              key: "Machine",
              value: <span className="font-mono text-[length:var(--t-12)]">{computer.id}</span>,
            },
            {
              key: "Cost",
              value: <span className="tabular-nums">{formatCost(computer.costPerHour)}/hr</span>,
            },
            {
              key: "Uptime",
              value: (
                <span className="inline-flex items-center gap-1.5 tabular-nums">
                  <Clock3 className="size-3 text-muted-foreground" strokeWidth={1.7} aria-hidden />
                  {status === "sleeping" || status === "stopped"
                    ? "asleep"
                    : formatUptime(computer.uptimeMinutes)}
                </span>
              ),
            },
            {
              key: "Sleeps after",
              value: (
                <span className="inline-flex items-center gap-1.5 tabular-nums">
                  <Timer className="size-3 text-muted-foreground" strokeWidth={1.7} aria-hidden />
                  {computer.idleSleepMin}m idle
                </span>
              ),
            },
            {
              key: "Tools installed",
              value: (
                <span className="inline-flex items-center gap-1.5 tabular-nums">
                  <Wrench className="size-3 text-muted-foreground" strokeWidth={1.7} aria-hidden />
                  {(computer.installedTools ?? []).join(" · ")}
                </span>
              ),
            },
            {
              key: "Session",
              value: computer.sessionId ? (
                <button
                  type="button"
                  onClick={() => openSession(computer.sessionId!)}
                  className="inline-flex items-center gap-0.5 rounded-[var(--shape-control)] font-medium text-ring underline-offset-2 transition-colors duration-150 hover:underline focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
                >
                  view session
                  <ArrowUpRight className="size-3" strokeWidth={1.8} aria-hidden />
                </button>
              ) : (
                <span className="text-muted-foreground">none — parked between sessions</span>
              ),
            },
          ]}
        />

        {/* ——— tabs ——— */}
        <div
          role="tablist"
          aria-label="Machine views"
          className="scrollbar-minimal mt-6 flex gap-1 overflow-x-auto border-b border-border"
        >
          {TABS.map((t) => {
            const active = tab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setTab(t.id)}
                className={cn(
                  "shrink-0 rounded-[var(--shape-control)] px-3 py-2 text-[length:var(--t-13)] font-medium transition-colors duration-150",
                  "focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30",
                  active
                    ? "border-b-2 border-ring text-foreground"
                    : "border-b-2 border-transparent text-muted-foreground hover:text-foreground",
                )}
              >
                {t.label}
              </button>
            );
          })}
        </div>

        {/* ——— tab bodies ——— */}
        <div className="mt-5 pb-8" role="tabpanel" aria-label={tab}>
          {tab === "terminal" && (
            <RealTerminal taskId={computer.sessionId ?? computer.id} title="Terminal" />
          )}
          {tab === "files" && <FilesPanel />}
          {tab === "processes" && <ProcessesPanel />}
          {tab === "ports" && <PortsPanel computer={computer} status={status} />}
          {tab === "workflows" && (
            <MachineWorkflowsTab computer={computer} swarms={swarms} agents={agents} />
          )}
        </div>
      </PageBody>
    </div>
  );
}
