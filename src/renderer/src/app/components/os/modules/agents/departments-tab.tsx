"use client";

/* ============================================================================
   AGENTS module — the departments tab
   ----------------------------------------------------------------------------
   Top: the org strip — your company, its departments, and the lead agent under
   each one. Three levels, pure flex columns and hairline connector lines
   (border-colored spans), no diagram library, horizontal scroll on narrow
   viewports.
   Bottom: one card per department — who leads it, how big it is in agents
   and humans, and what its sessions cost. Clicking anything hands the
   department to the roster tab as a live filter.
   ========================================================================= */

import { useMemo } from "react";
import { Building2, ChevronRight, Landmark, UserRound } from '@/components/ui/icons';
import type { Department, OsAgent, OsSessionSummary } from "@/lib/types/selfimpulse";
import {
  SectionHeading,
  formatCost,
} from "@/components/os/primitives";
import { cn } from "@/lib/utils";
import { MicroLabel } from "./shared";
import { AgentAvatar } from "./agent-avatar";
import { colourAtIndex, shapeForSeed } from "./agent-avatar-data";

export interface DepartmentsTabProps {
  agents: OsAgent[];
  departments: Department[];
  sessions: OsSessionSummary[];
  onPickDepartment: (dept: Department["id"] | "all") => void;
}

interface DeptFigures {
  dept: Department;
  lead: OsAgent | undefined;
  rosterCount: number;
  sessionCount: number;
  sessionCost: number;
}

export function DepartmentsTab({
  agents,
  departments,
  sessions,
  onPickDepartment,
}: DepartmentsTabProps) {
  const figures = useMemo<DeptFigures[]>(() => {
    const deptOfAgent = new Map<string, string>();
    for (const a of agents) deptOfAgent.set(a.id, a.department);
    const byDept = new Map<string, { count: number; cost: number }>();
    for (const s of sessions) {
      const deptId = deptOfAgent.get(s.agentId);
      if (!deptId) continue;
      const bucket = byDept.get(deptId) ?? { count: 0, cost: 0 };
      bucket.count += 1;
      bucket.cost += s.usage.cost;
      byDept.set(deptId, bucket);
    }
    return departments.map((dept) => {
      const bucket = byDept.get(dept.id) ?? { count: 0, cost: 0 };
      return {
        dept,
        lead: agents.find((a) => a.id === dept.leadAgentId),
        rosterCount: agents.filter((a) => a.department === dept.id).length,
        sessionCount: bucket.count,
        sessionCost: bucket.cost,
      };
    });
  }, [agents, departments, sessions]);

  return (
    <div className="space-y-6">
      {/* ——— org strip ——— */}
      <section aria-label="Organization — the workspace and its departments">
        <SectionHeading
          label="Org strip"
          count={`${departments.length} ${departments.length === 1 ? "department" : "departments"}`}
          className="mb-3"
        />
        <div className="panel-surface overflow-x-auto p-5">
          <div className="mx-auto min-w-[920px]">
            {/* level 1 — the company */}
            <div className="flex justify-center">
              <button
                type="button"
                onClick={() => onPickDepartment("all")}
                aria-label="All agents — show the whole roster"
                className={cn(
                  "inline-flex items-center gap-2 rounded-full border border-ring/25 bg-ring/10 px-3 py-1.5",
                  "text-[length:var(--t-12)] font-semibold text-ring transition-[background-color,color,box-shadow,transform] duration-200 ease-out hover:bg-ring/15 active:scale-[0.97]",
                  "focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30",
                )}
              >
                <Landmark className="size-3.5" strokeWidth={1.7} aria-hidden />
                All agents
              </button>
            </div>

            {/* connector — root drop line */}
            <div className="flex justify-center" aria-hidden>
              <span className="h-5 w-px bg-border" />
            </div>

            {/* connector — rail between the first and last department centers */}
            <div className="relative" aria-hidden>
              <span className="absolute inset-x-[5%] top-0 h-px bg-border" />
              <div className="flex">
                {figures.map((f) => (
                  <div key={f.dept.id} className="flex flex-1 justify-center">
                    <span className="h-5 w-px bg-border" />
                  </div>
                ))}
              </div>
            </div>

            {/* levels 2 & 3 — departments and their leads */}
            <div className="flex items-start">
              {figures.map((f) => (
                <div
                  key={f.dept.id}
                  className="flex min-w-0 flex-1 flex-col items-center gap-2"
                >
                  <button
                    type="button"
                    onClick={() => onPickDepartment(f.dept.id)}
                    title={`Show ${f.dept.name} in the roster`}
                    className={cn(
                      "flex max-w-full flex-col items-center gap-0.5 rounded-xl border border-border bg-card px-2.5 py-2 text-center transition-[border-color,background-color,box-shadow] duration-200 ease-out",
                      "hover:border-foreground/20 hover:bg-accent/60",
                      "focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30",
                    )}
                  >
                    <span className="max-w-full truncate text-[length:var(--t-12)] font-medium text-foreground">
                      {f.dept.name}
                    </span>
                    <span className="text-[length:var(--t-11)] tabular-nums text-muted-foreground">
                      {f.rosterCount} agent{f.rosterCount === 1 ? "" : "s"}
                    </span>
                  </button>
                  <span className="h-3 w-px bg-border" aria-hidden />
                  {f.lead ? (
                    <span className="flex flex-col items-center gap-1">
                      <span className="flex max-w-full items-center gap-1.5">
                        <AgentAvatar
                          size={18}
                          colour={colourAtIndex(f.lead.accentIndex).id}
                          shape={shapeForSeed(f.lead.id)}
                          seed={f.lead.id}
                        />
                        <span className="max-w-[76px] truncate text-[length:var(--t-11)] text-muted-foreground">
                          {f.lead.name}
                        </span>
                      </span>
                      <span className="text-[length:var(--t-11)] text-muted-foreground">
                        lead
                      </span>
                    </span>
                  ) : (
                    <span className="text-[length:var(--t-11)] italic text-muted-foreground">—</span>
                  )}
                </div>
              ))}
            </div>
          </div>
        </div>
      </section>

      {/* ——— department cards ——— */}
      <section aria-label="Departments">
        <SectionHeading label="Departments" count={String(departments.length)} className="mb-3" />
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {figures.map((f) => (
            <DepartmentCard key={f.dept.id} figure={f} onPick={onPickDepartment} />
          ))}
        </div>
      </section>
    </div>
  );
}

/* ————————————————————————————————————————————————————————
   One department card
   ———————————————————————————————————————————————————————— */

function DepartmentCard({
  figure: { dept, lead, rosterCount, sessionCount, sessionCost },
  onPick,
}: {
  figure: DeptFigures;
  onPick: (dept: Department["id"] | "all") => void;
}) {
  return (
    <button
      type="button"
      onClick={() => onPick(dept.id)}
      aria-label={`Show ${dept.name} agents in the roster`}
      className={cn(
        "panel-surface group flex h-full flex-col gap-3 p-4 text-left transition-[border-color,background-color,box-shadow] duration-200 ease-out",
        "hover:border-foreground/20 hover:bg-accent/60",
        "focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30",
      )}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className="flex size-7 shrink-0 items-center justify-center rounded-full border border-border bg-secondary/50 text-muted-foreground transition-colors duration-200">
            <Building2 className="size-3.5" strokeWidth={1.7} aria-hidden />
          </span>
          <span className="truncate text-[length:var(--t-14)] font-semibold tracking-tight text-foreground">
            {dept.name}
          </span>
        </div>
        <span className="flex shrink-0 items-center gap-0.5 text-[length:var(--t-11)] font-medium text-muted-foreground transition-colors duration-200 group-hover:text-foreground">
          roster
          <ChevronRight className="size-3 transition-transform duration-200 ease-out group-hover:translate-x-0.5" strokeWidth={1.8} aria-hidden />
        </span>
      </div>

      <p className="line-clamp-2 text-[length:var(--t-13)] leading-relaxed text-muted-foreground">
        {dept.description}
      </p>

      {/* lead agent */}
      <div className="flex items-center gap-2">
        {lead ? (
          <>
            <AgentAvatar
              size={24}
              colour={colourAtIndex(lead.accentIndex).id}
              shape={shapeForSeed(lead.id)}
              seed={lead.id}
            />
            <span className="min-w-0">
              <span className="block truncate text-[length:var(--t-12)] font-medium text-foreground">
                {lead.name}
              </span>
              <span className="block truncate text-[length:var(--t-11)] text-muted-foreground">
                {lead.title}
              </span>
            </span>
          </>
        ) : (
          <span className="text-[length:var(--t-12)] italic text-muted-foreground">no lead assigned</span>
        )}
      </div>

      {/* the numbers: headcount + sessions */}
      <div className="mt-auto space-y-2 border-t border-border pt-2.5">
        <div className="flex items-center justify-between gap-2 text-[length:var(--t-11)] tabular-nums">
          <span className="flex items-center gap-1.5 text-muted-foreground">
            <UserRound className="size-3 text-muted-foreground/80" strokeWidth={1.6} aria-hidden />
            {dept.headcountAgents} agent seats · {dept.headcountHumans} human
            {dept.headcountHumans === 1 ? "" : "s"}
          </span>
          <span className="font-medium text-foreground/80">{rosterCount} on roster</span>
        </div>
        <div className="flex items-center justify-between gap-2 text-[length:var(--t-11)] tabular-nums">
          <MicroLabel>sessions</MicroLabel>
          <span className="text-muted-foreground">
            <span className="font-medium text-foreground/80">{sessionCount}</span> recorded ·{" "}
            {formatCost(sessionCost)}
          </span>
        </div>
      </div>
    </button>
  );
}
