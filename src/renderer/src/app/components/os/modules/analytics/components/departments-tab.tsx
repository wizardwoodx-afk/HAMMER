"use client";

/* ============================================================================
   ANALYTICS — Departments tab
   ----------------------------------------------------------------------------
   Department load: the 30-day table joined with the roster's headcount, one
   card per department — sessions / tokens / cost as meters against the
   heaviest department, the success rate as a tone-graded badge, and the
   humans-plus-agents headcount. Sorted by sessions, descending; a totals
   strip runs across the top.
   ========================================================================= */

import { useMemo } from "react";
import type { Department, DepartmentLoad } from "@/lib/types/selfimpulse";
import { MeterRow, formatNumber, formatTokens } from "@/components/os/primitives";
import { useBootData } from "@/lib/stores/os-boot-store";
import { cn } from "@/lib/utils";
import { DataGate, fmtUsd } from "./shared";

/* ————————————————————————————————————————————————————————
   Success badge — tone by rate: ≥95 success, ≥90 muted, else warning
   ———————————————————————————————————————————————————————— */

function SuccessBadge({ rate }: { rate: number }) {
  const pct = (rate * 100).toFixed(1);
  const tone =
    rate >= 0.95
      ? "bg-success/12 text-success border-success/25"
      : rate >= 0.9
        ? "bg-muted text-muted-foreground border-border"
        : "bg-warning/12 text-warning border-warning/25";
  const dot = rate >= 0.95 ? "bg-success" : rate >= 0.9 ? "bg-muted-foreground/60" : "bg-warning";
  return (
    <span
      title={`Success rate ${pct}%`}
      className={cn(
        "inline-flex shrink-0 items-center gap-1.5 rounded-[var(--shape-control)] border px-2 py-0.5 text-[length:var(--t-11)] font-medium tabular-nums",
        tone,
      )}
    >
      <span className={cn("size-1.5 rounded-full", dot)} aria-hidden />
      {pct}%
    </span>
  );
}

/* ————————————————————————————————————————————————————————
   Departments tab
   ———————————————————————————————————————————————————————— */

export function DepartmentsTab() {
  const { departments, departmentLoad } = useBootData();

  /* join the load table with the roster, sorted by sessions descending */
  const rows = useMemo(() => {
    const byId = new Map(departments.map((d) => [d.id, d]));
    return departmentLoad
      .map((load) => ({ load, dept: byId.get(load.departmentId) }))
      .filter((row): row is { load: DepartmentLoad; dept: Department } => row.dept != null)
      .sort((a, b) => b.load.sessions - a.load.sessions);
  }, [departments, departmentLoad]);

  const totals = useMemo(() => {
    const sessions = rows.reduce((acc, r) => acc + r.load.sessions, 0);
    const tokens = rows.reduce((acc, r) => acc + r.load.tokens, 0);
    const cost = rows.reduce((acc, r) => acc + r.load.cost, 0);
    const success = sessions > 0 ? rows.reduce((acc, r) => acc + r.load.successRate * r.load.sessions, 0) / sessions : 0;
    return { sessions, tokens, cost, success };
  }, [rows]);

  const max = useMemo(
    () => ({
      sessions: Math.max(0, ...rows.map((r) => r.load.sessions)),
      tokens: Math.max(0, ...rows.map((r) => r.load.tokens)),
      cost: Math.max(0, ...rows.map((r) => r.load.cost)),
    }),
    [rows],
  );

  return (
    <DataGate ready={rows.length > 0}>
      <div className="space-y-3 sm:space-y-4">
        {/* ——— totals strip ——— */}
        <div className="grid grid-cols-2 gap-px overflow-hidden rounded-xl border border-border bg-border lg:grid-cols-4">
          <TotalBlock label="Sessions (30d)" value={formatNumber(totals.sessions)} />
          <TotalBlock label="Tokens (30d)" value={formatTokens(totals.tokens)} />
          <TotalBlock label="Cost (30d)" value={fmtUsd(totals.cost)} />
          <TotalBlock
            label="Success (weighted)"
            value={`${(totals.success * 100).toFixed(1)}%`}
          />
        </div>

        {/* ——— department cards ——— */}
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
          {rows.map(({ load, dept }, i) => (
            <article
              key={dept.id}
              style={{ animationDelay: `${Math.min(i * 40, 200)}ms` }}
              className="panel-surface animate-fade-in p-4 transition-colors duration-200 hover:border-foreground/15 sm:p-5"
            >
              <header className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <h3 className="truncate text-[length:var(--t-13)] font-semibold tracking-tight text-foreground">
                    {dept.name}
                  </h3>
                  <p className="mt-0.5 text-[length:var(--t-11)] tabular-nums text-muted-foreground">
                    {dept.headcountAgents} agents · {dept.headcountHumans} humans
                  </p>
                </div>
                <SuccessBadge rate={load.successRate} />
              </header>

              <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-3">
                <MeterRow
                  label="Sessions"
                  value={load.sessions}
                  max={max.sessions}
                  right={formatNumber(load.sessions)}
                />
                <MeterRow
                  label="Tokens"
                  value={load.tokens}
                  max={max.tokens}
                  right={formatTokens(load.tokens)}
                  colorToken="chart-2"
                />
                <MeterRow
                  label="Cost"
                  value={load.cost}
                  max={max.cost}
                  right={fmtUsd(load.cost)}
                  colorToken="chart-3"
                />
              </div>
            </article>
          ))}
        </div>

        <p className="pt-1 text-center text-[length:var(--t-11)] text-muted-foreground">
          Meters are drawn against the heaviest department — {rows[0]?.dept.name ?? "—"} sets the
          scale.
        </p>
      </div>
    </DataGate>
  );
}

/* ——— one hairline-divided block of the totals strip ——— */

function TotalBlock({ label, value }: { label: string; value: string }) {
  return (
    <div className="bg-card px-4 py-3">
      <p className="text-[length:var(--t-11)] font-medium text-muted-foreground">
        {label}
      </p>
      <p className="mt-1 text-[length:var(--t-18)] font-semibold tabular-nums tracking-tight text-foreground">
        {value}
      </p>
    </div>
  );
}
