"use client";

import { useMemo } from "react";
import { useTeammates } from "@/components/os/modules/agents/teammates";
import { useWorkRuns } from "@/lib/work-record";
import { useOrgStore } from "@/components/os/modules/organizations/org-store";
import { useSelfImpulse } from "@/lib/stores/os-store";
import { cn } from "@/lib/utils";

/* ============================================================================
   HOME · Live Matrix (Quiet Instrument signature element)
   ----------------------------------------------------------------------------
   Replaces the decorative static 3x3 dot logo with a calm real-time readout
   of up to 9 agents driven strictly by real backend state:
     - empty    : faint hollow dot (open slot)
     - idle     : calm solid neutral dot (ready)
     - working  : gentle opacity pulse (running a task)
     - waiting  : amber ring (needs approval / decision)
     - failed   : hollow danger square (stopped with error)
   Reduced motion keeps every state legible without pulsing.
   ========================================================================= */

type CellState = "empty" | "idle" | "working" | "waiting" | "failed";

interface MatrixCell {
  index: number;
  state: CellState;
  agentId?: string;
  label: string;
}

const MAX_SLOTS = 9;

export function LiveMatrix({
  compact = false,
  className,
}: {
  compact?: boolean;
  className?: string;
}) {
  const { teammates } = useTeammates();
  const { runs } = useWorkRuns();
  const pendingApprovals = useOrgStore((s) =>
    s.approvals.reduce((n, a) => n + (a.status === "pending" ? 1 : 0), 0),
  );
  const setModule = useSelfImpulse((s) => s.setModule);
  const setActiveAgentId = useSelfImpulse((s) => s.setActiveAgentId);

  const { cells, workingCount, waitingCount, failedCount } = useMemo(() => {
    const runningByAgent = new Set<string>();
    const failedByAgent = new Set<string>();
    const waitingByAgent = new Set<string>();

    for (const run of runs) {
      if (!run.agentId) continue;
      if (run.status === "running") runningByAgent.add(run.agentId);
      else if (run.status === "failed") failedByAgent.add(run.agentId);
      else if (run.status === "waiting") waitingByAgent.add(run.agentId);
    }

    const built: MatrixCell[] = [];
    for (let i = 0; i < MAX_SLOTS; i++) {
      const agent = teammates[i];
      if (!agent) {
        built.push({ index: i, state: "empty", label: "Open slot" });
        continue;
      }
      let state: CellState = "idle";
      if (waitingByAgent.has(agent.id) || (i === 0 && pendingApprovals > 0)) {
        state = "waiting";
      } else if (failedByAgent.has(agent.id)) {
        state = "failed";
      } else if (runningByAgent.has(agent.id) || agent.status === "working") {
        state = "working";
      }
      built.push({
        index: i,
        state,
        agentId: agent.id,
        label: `${agent.name} · ${state}`,
      });
    }

    return {
      cells: built,
      workingCount: built.filter((c) => c.state === "working").length,
      waitingCount: pendingApprovals + built.filter((c) => c.state === "waiting" && pendingApprovals === 0).length,
      failedCount: built.filter((c) => c.state === "failed").length,
    };
  }, [teammates, runs, pendingApprovals]);

  const statusLine = useMemo(() => {
    if (teammates.length === 0) return "No agents created yet";
    const parts: string[] = [];
    if (waitingCount > 0) parts.push(`${waitingCount} waiting`);
    if (workingCount > 0) parts.push(`${workingCount} working`);
    if (failedCount > 0) parts.push(`${failedCount} failed`);
    if (parts.length === 0) {
      return `${teammates.length} ${teammates.length === 1 ? "agent" : "agents"} ready`;
    }
    return parts.join(" · ");
  }, [teammates.length, waitingCount, workingCount, failedCount]);

  const handleCellClick = (cell: MatrixCell) => {
    if (!cell.agentId) return;
    if (cell.state === "waiting") {
      setModule("organizations");
      return;
    }
    if (cell.state === "working" || cell.state === "failed") {
      setModule("live");
      return;
    }
    setActiveAgentId(cell.agentId);
    setModule("agents");
  };

  if (compact) {
    return (
      <button
        type="button"
        onClick={() => setModule(waitingCount > 0 ? "organizations" : "live")}
        title={statusLine}
        aria-label={`Signal Field: ${statusLine}`}
        className={cn(
          "inline-flex h-7 items-center gap-2 rounded-[var(--shape-control)] px-2 text-[length:var(--t-11)] font-medium text-muted-foreground transition-colors duration-150 hover:bg-foreground/[0.06] hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring [-webkit-app-region:no-drag]",
          className,
        )}
      >
        <span className="grid grid-cols-3 gap-[3px]" aria-hidden>
          {cells.map((cell) => (
            <span
              key={cell.index}
              className={cn(
                "block size-[4px] rounded-full transition-opacity duration-200",
                cell.state === "empty" && "border border-border/80 bg-transparent",
                cell.state === "idle" && "bg-foreground/65",
                cell.state === "working" && "si-signal-pulse bg-[var(--accent-signal,var(--primary))]",
                cell.state === "waiting" && "bg-[var(--accent-signal,var(--warning))]",
                cell.state === "failed" && "rounded-[1px] bg-destructive",
              )}
            />
          ))}
        </span>
        <span className="si-telemetry hidden text-[length:var(--t-11)] sm:inline">{statusLine}</span>
      </button>
    );
  }

  /* 3x3 precision reticle coordinates inside a 148x148 drafting frame */
  const step = 36;
  const origin = 38;
  const coords = (index: number) => ({
    x: origin + (index % 3) * step,
    y: origin + Math.floor(index / 3) * step,
  });

  return (
    <div className={cn("flex flex-col items-center gap-5", className)}>
      <div
        role="group"
        aria-label={`Live agent signal field: ${statusLine}`}
        className="relative grid size-[148px] place-items-center"
      >
        {/* Procedural Swiss telemetry reticle echoing the Impulse Mark */}
        <svg
          width="148"
          height="148"
          viewBox="0 0 148 148"
          fill="none"
          aria-hidden
          className="pointer-events-none absolute inset-0 text-foreground"
        >
          <circle cx="74" cy="74" r="68" stroke="currentColor" strokeOpacity="0.15" strokeWidth="1" />
          <circle
            cx="74"
            cy="74"
            r="56"
            stroke="currentColor"
            strokeOpacity="0.09"
            strokeWidth="1"
            strokeDasharray="2 5"
          />
          {/* Crosshair calibration ticks */}
          <line x1="74" y1="2" x2="74" y2="10" stroke="currentColor" strokeOpacity="0.38" strokeWidth="1" />
          <line x1="74" y1="138" x2="74" y2="146" stroke="currentColor" strokeOpacity="0.38" strokeWidth="1" />
          <line x1="2" y1="74" x2="10" y2="74" stroke="currentColor" strokeOpacity="0.38" strokeWidth="1" />
          <line x1="138" y1="74" x2="146" y2="74" stroke="currentColor" strokeOpacity="0.38" strokeWidth="1" />
          {/* Hairline grid guide connecting the 9 calibrated wells */}
          <line x1="38" y1="38" x2="110" y2="38" stroke="currentColor" strokeOpacity="0.075" strokeWidth="1" />
          <line x1="38" y1="74" x2="110" y2="74" stroke="currentColor" strokeOpacity="0.075" strokeWidth="1" />
          <line x1="38" y1="110" x2="110" y2="110" stroke="currentColor" strokeOpacity="0.075" strokeWidth="1" />
          <line x1="38" y1="38" x2="38" y2="110" stroke="currentColor" strokeOpacity="0.075" strokeWidth="1" />
          <line x1="74" y1="38" x2="74" y2="110" stroke="currentColor" strokeOpacity="0.075" strokeWidth="1" />
          <line x1="110" y1="38" x2="110" y2="110" stroke="currentColor" strokeOpacity="0.075" strokeWidth="1" />
          {/* Diagonal impulse conduit from anchor (01) to beacon (09) */}
          <line
            x1="38"
            y1="38"
            x2="110"
            y2="110"
            stroke="var(--accent-signal, currentColor)"
            strokeOpacity={workingCount > 0 || waitingCount > 0 ? "0.55" : "0.26"}
            strokeWidth="1"
          />
          {/* Corner calibration numerals */}
          <text
            x="21"
            y="24"
            fill="currentColor"
            fillOpacity="0.48"
            fontSize="8"
            fontFamily="Spline Sans Mono, ui-monospace, monospace"
          >
            01
          </text>
          <text
            x="116"
            y="130"
            fill="currentColor"
            fillOpacity="0.48"
            fontSize="8"
            fontFamily="Spline Sans Mono, ui-monospace, monospace"
          >
            09
          </text>
        </svg>

        {cells.map((cell) => {
          const { x, y } = coords(cell.index);
          const interactive = Boolean(cell.agentId);
          const dotClass = cn(
            "block transition-[transform,opacity,background-color,border-color] duration-150",
            cell.state === "empty" &&
              "size-[7px] rounded-full border border-foreground/28 bg-transparent",
            cell.state === "idle" &&
              "size-[9px] rounded-full bg-foreground/78 shadow-[0_0_0_3px_color-mix(in_oklab,var(--foreground)_7%,transparent)]",
            cell.state === "working" &&
              "si-signal-pulse size-[10px] rounded-full bg-[var(--accent-signal,var(--primary))] shadow-[0_0_0_4px_var(--accent-soft,transparent)]",
            cell.state === "waiting" &&
              "size-[10px] rounded-full border-2 border-[var(--accent-signal,var(--warning))] bg-[var(--accent-soft,transparent)] ring-2 ring-[var(--accent-signal,var(--warning))]/25 ring-offset-2 ring-offset-[var(--bg-canvas,var(--background))]",
            cell.state === "failed" &&
              "size-[9px] rounded-[2px] border-2 border-destructive bg-transparent",
          );
          const posStyle = { left: x - 14, top: y - 14 };
          if (!interactive) {
            return (
              <span
                key={cell.index}
                aria-hidden
                style={posStyle}
                className="absolute grid size-7 place-items-center"
              >
                <span className={dotClass} />
              </span>
            );
          }
          return (
            <button
              key={cell.index}
              type="button"
              onClick={() => handleCellClick(cell)}
              title={cell.label}
              aria-label={cell.label}
              style={posStyle}
              className="absolute grid size-7 place-items-center rounded-full transition-colors duration-150 hover:bg-foreground/[0.08] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <span className={dotClass} />
            </button>
          );
        })}
      </div>

      <div className="flex flex-col items-center gap-1.5 text-center">
        <h1 className="si-editorial-title text-[40px] leading-[1.08] text-foreground">
          SelfImpulse
        </h1>
        <p className="si-telemetry text-[length:var(--t-12)] tracking-[0.01em] text-muted-foreground">
          {statusLine}
        </p>
      </div>
    </div>
  );
}
