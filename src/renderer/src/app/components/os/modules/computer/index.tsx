"use client";

/* ============================================================================
   COMPUTER module
   ----------------------------------------------------------------------------
   The machine-list level: a top tab strip (Machines | Workflows), the fleet
   header with counts and the burn rate, and the grid of machine cards from
   the boot data. Clicking a card opens the machine detail (terminal · files ·
   processes · ports · workflows). The Workflows tab shows every swarm with
   the SVG graph. With no machines provisioned, the module shows the two real
   surfaces this computer has: computer use (status + a real screen capture)
   and a local PTY terminal.
   ========================================================================= */

import { useMemo, useState } from "react";
import { Cpu, LayoutGrid, SquareTerminal, Waypoints } from '@/components/ui/icons';
import type { OsAgent, OsComputer } from "@/lib/types/selfimpulse";
import { useSelfImpulse } from "@/lib/stores/os-store";
import { useBootData, useOsBoot } from "@/lib/stores/os-boot-store";
import { RealTerminal } from "./real-terminal";
import { ComputerUsePanel } from "./computer-use";
import { Grid, PageBody, PageHeader, formatCost } from "@/components/os/primitives";
import { MachineCard } from "./machine-card";
import { MachineDetail } from "./machine-detail";
import { WorkflowsView } from "./workflows-view";
import { AppAdaptersPanel } from "./app-adapters-panel";
import { cn } from "@/lib/utils";
import { rovingTabKeyDown } from "@/lib/roving-tabs";
import { PageSkeleton } from "@/components/skeletons/PageSkeleton";

type FleetTab = "machines" | "workflows" | "applications";

export function ComputerModule() {
  const { computers, agents, sessions, swarms } = useBootData();
  const computersReady = useOsBoot((s) => s.loaded.computers);
  const activeComputerId = useSelfImpulse((s) => s.activeComputerId);
  const activeSessionId = useSelfImpulse((s) => s.activeSessionId);
  const [fleetTab, setFleetTab] = useState<FleetTab>("machines");
  const [localTerminalOpen, setLocalTerminalOpen] = useState(false);

  /* the backend's computer capability is read by ComputerUsePanel from settings */

  /* ——— boot guard ——— */
  if (!computersReady) {
    return (
      <PageSkeleton kind="page" label="Loading this computer" />
    );
  }

  /* ——— no machines provisioned: show the two real surfaces this computer
         has (computer use + a real terminal) instead of an invented fleet ——— */
  if (computers.length === 0) {
    if (localTerminalOpen) {
      return (
        <div className="flex h-full min-h-0 flex-col gap-2 p-4">
          <button
            type="button"
            onClick={() => setLocalTerminalOpen(false)}
            className="self-start text-[length:var(--t-12)] font-medium text-muted-foreground transition-colors hover:text-foreground"
          >
            ← Back to this computer
          </button>
          <RealTerminal
            taskId={activeSessionId ?? "local-terminal"}
            title="This computer — local terminal"
            className="min-h-0 flex-1"
          />
        </div>
      );
    }
    return (
      <div className="scrollbar-minimal h-full min-h-0 overflow-y-auto overscroll-contain">
        <PageBody>
          <PageHeader
            title="This computer"
            subtitle="What your agents may open and run here."
          />
          <div className="mt-5 space-y-4 pb-8">
            <ComputerUsePanel taskId={activeSessionId} />

            <section className="panel-surface rounded-xl p-4" aria-label="Local terminal">
              <div className="flex flex-wrap items-center gap-3">
                <SquareTerminal className="size-4 text-muted-foreground" strokeWidth={1.7} aria-hidden />
                <div className="min-w-0 flex-1">
                  <h2 className="text-[length:var(--t-13)] font-medium text-foreground">Local terminal</h2>
                  <p className="mt-0.5 text-[length:var(--t-11)] leading-relaxed text-muted-foreground">
                    A command line in the folder your agents work in.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setLocalTerminalOpen(true)}
                  className="inline-flex h-8 items-center rounded-[var(--shape-control)] si-key-primary bg-primary px-4 text-[length:var(--t-13)] font-medium text-primary-foreground transition-transform active:scale-[0.97]"
                >
                  Open terminal
                </button>
              </div>
            </section>

            <AppAdaptersPanel />

            <div className="rounded-xl border border-dashed border-border px-4 py-6 text-center">
              <p className="text-[length:var(--t-12)] font-medium text-foreground/80">No remote machines</p>
              <p className="mx-auto mt-1 max-w-md text-[length:var(--t-11)] leading-relaxed text-muted-foreground">
                Other computers you connect get a card here.
              </p>
            </div>
          </div>
        </PageBody>
      </div>
    );
  }

  const active = computers.find((c) => c.id === activeComputerId) ?? null;
  if (active && fleetTab === "machines") {
    return (
      <MachineDetail
        computer={active}
        agent={agents.find((a) => a.id === active.agentId)}
        agents={agents}
        swarms={swarms}
      />
    );
  }

  return (
    <div className="scrollbar-minimal h-full min-h-0 overflow-y-auto overscroll-contain">
      <PageBody className="max-w-6xl">
        {/* ——— fleet tab strip ——— */}
        <div
          role="tablist"
          aria-label="Computer views"
          className="inline-flex items-center gap-0.5 rounded-[var(--shape-control)] border border-border bg-secondary/60 p-0.5"
        >
          <FleetTabButton
            active={fleetTab === "machines"}
            onClick={() => setFleetTab("machines")}
            count={computers.length}
            icon={<Cpu className="size-3.5" strokeWidth={1.7} aria-hidden />}
            label="Machines"
          />
          <FleetTabButton
            active={fleetTab === "workflows"}
            onClick={() => setFleetTab("workflows")}
            count={swarms.length}
            icon={<Waypoints className="size-3.5" strokeWidth={1.7} aria-hidden />}
            label="Workflows"
          />
          <FleetTabButton
            active={fleetTab === "applications"}
            onClick={() => setFleetTab("applications")}
            icon={<LayoutGrid className="size-3.5" strokeWidth={1.7} aria-hidden />}
            label="Applications"
          />
        </div>

        {fleetTab === "machines" ? (
          <MachinesList computers={computers} agents={agents} sessionsCount={sessions.length} />
        ) : fleetTab === "workflows" ? (
          <WorkflowsView swarms={swarms} agents={agents} />
        ) : (
          <div className="mt-4">
            <AppAdaptersPanel />
          </div>
        )}
      </PageBody>
    </div>
  );
}

/* ————————————————————————————————————————————————————————
   The fleet grid
   ———————————————————————————————————————————————————————— */

function MachinesList({
  computers,
  agents,
  sessionsCount,
}: {
  computers: OsComputer[];
  agents: OsAgent[];
  sessionsCount: number;
}) {
  const activeComputerId = useSelfImpulse((s) => s.activeComputerId);

  const running = computers.filter((c) => c.status === "running").length;
  const sleeping = computers.filter((c) => c.status === "sleeping").length;
  const burn = useMemo(
    () =>
      computers
        .filter((c) => c.status === "running" || c.status === "waking")
        .reduce((sum, c) => sum + c.costPerHour, 0),
    [computers],
  );

  return (
    <div className="space-y-5">
      <PageHeader
        className="mt-4"
        title="Computer"
        subtitle="Separate computers your agents can work on."
        meta={
          <span className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[length:var(--t-11)] tabular-nums text-muted-foreground">
            <span>
              <span className="font-medium text-foreground/80">{running}</span> running
            </span>
            <span>
              <span className="font-medium text-foreground/80">{sleeping}</span> sleeping
            </span>
            <span>
              <span className="font-medium text-foreground/80">{formatCost(burn)}</span>/hr total
            </span>
          </span>
        }
      />

      <Grid cols={3}>
        {computers.map((computer) => (
          <MachineCard
            key={computer.id}
            computer={computer}
            agent={agents.find((a) => a.id === computer.agentId)}
            active={computer.id === activeComputerId}
          />
        ))}
      </Grid>

      <p className="flex items-center justify-center gap-1.5 pt-4 text-center text-[length:var(--t-11)] text-muted-foreground">
        <Cpu className="size-3.5" strokeWidth={1.6} aria-hidden />
        {computers.length} machines · {sessionsCount} sessions this workspace ·
        sleeping machines keep their disk and bill nothing
      </p>
    </div>
  );
}

/* ————————————————————————————————————————————————————————
   Tab strip button
   ———————————————————————————————————————————————————————— */

function FleetTabButton({
  active,
  onClick,
  count,
  icon,
  label,
}: {
  active: boolean;
  onClick: () => void;
  count?: number;
  icon: React.ReactNode;
  label: string;
}) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={active}
      tabIndex={active ? 0 : -1}
      onKeyDown={rovingTabKeyDown}
      onClick={onClick}
      className={cn(
        "inline-flex items-center gap-1.5 rounded-[var(--shape-control)] px-2.5 py-1 text-[length:var(--t-12)] font-medium transition duration-200 ease-out active:scale-[0.97]",
        "focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30",
        active
          ? "border border-ring/25 bg-card text-foreground shadow-sm"
          : "border border-transparent text-muted-foreground hover:text-foreground",
      )}
    >
      {icon}
      {label}
      {count !== undefined && (
        <span className="tabular-nums text-muted-foreground">{count}</span>
      )}
    </button>
  );
}

export default ComputerModule;
