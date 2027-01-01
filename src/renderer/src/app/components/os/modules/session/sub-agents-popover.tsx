"use client";

import { useEffect, useMemo, useState } from "react";
import { Activity, Ban, Bot, Check, ChevronDown, ChevronRight, CircleAlert } from "@/components/ui/icons";
import { SoftRadar } from "@/components/loaders/soft-radar";
import { cn } from "@/lib/utils";
import type { SubagentRun } from "@shared/types";
import {
  runDurationMs,
  subagentRoleLabel,
} from "./inspector/views/sub-agents-view";

/* ============================================================================
   SESSION · SUB-AGENTS VIEWER
   ----------------------------------------------------------------------------
   The compact popover behind the activity island's sub-agent count: one row
   per REAL registry run (`SubagentRun`), never a synthesized worker.
     · tile    the run's status as a SHAPE (radar / check / alert / ban) on a
               status-tinted square — the icon differs per status, so the
               state is never carried by colour alone
     · name    the run's real role label ("Research", "Lead", …)
     · line    a one-line snippet of the instruction the run was given
     · right   the duration from the record's own startedAt/endedAt stamps
               (a running run ticks; both readouts are tabular-nums)
   Running runs lead the list; the rest keep the registry's order. The list
   caps at SUBAGENT_ROW_LIMIT with "Show N more" and scrolls once open. A row
   click hands the run id to the view, which opens the Task monitor focused
   on that record.
   ========================================================================= */

/** rows shown before the "Show more" expander */
export const SUBAGENT_ROW_LIMIT = 6;

/** "26m 06s" / "42s" / "1h 04m" — a run span, from real millis only. */
export function formatRunSpan(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  if (total < 60) return `${total}s`;
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  if (minutes < 60) return `${minutes}m ${String(seconds).padStart(2, "0")}s`;
  const hours = Math.floor(minutes / 60);
  return `${hours}h ${String(minutes % 60).padStart(2, "0")}m`;
}

/** The status word the tile shape stands for (also the row's spoken state). */
export function popoverStatusWord(
  status: SubagentRun["status"],
): "Running" | "Done" | "Error" | "Cancelled" {
  switch (status) {
    case "running":
      return "Running";
    case "completed":
      return "Done";
    case "failed":
      return "Error";
    case "cancelled":
      return "Cancelled";
  }
}

/** Running first (the live work leads), every other run in registry order. */
export function orderRuns(runs: SubagentRun[]): SubagentRun[] {
  const running: SubagentRun[] = [];
  const settled: SubagentRun[] = [];
  for (const run of runs) (run.status === "running" ? running : settled).push(run);
  return [...running, ...settled];
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/* the elapsed ticker (display only): ticks while any run is still running */
function useNowTick(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [active]);
  return now;
}

function statusTile(status: SubagentRun["status"]): string {
  switch (status) {
    case "running":
      return "border-ring/40 bg-ring/10 text-ring";
    case "completed":
      return "border-success/30 bg-success/10 text-success";
    case "failed":
      return "border-destructive/30 bg-destructive/10 text-destructive";
    case "cancelled":
      return "border-border/70 bg-secondary/40 text-muted-foreground";
  }
}

/** The tile's shape cue: a different glyph per status, never colour alone. */
function StatusGlyph({ run }: { run: SubagentRun }) {
  switch (run.status) {
    case "running":
      return <SoftRadar size={11} className="text-ring" />;
    case "completed":
      return <Check className="size-3" strokeWidth={2.4} aria-hidden />;
    case "failed":
      return <CircleAlert className="size-3" strokeWidth={1.8} aria-hidden />;
    case "cancelled":
      return <Ban className="size-3" strokeWidth={1.8} aria-hidden />;
  }
}

const ROW_CLASS =
  "group flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left transition-colors duration-150 hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-inset focus-visible:ring-ring/30 motion-reduce:transition-none";

function SubAgentRunRow({
  run,
  now,
  onOpen,
}: {
  run: SubagentRun;
  now: number;
  onOpen: () => void;
}) {
  const running = run.status === "running";
  const duration = runDurationMs(run, running ? now : undefined);
  const snippet = oneLine(run.instruction);
  const name = subagentRoleLabel(run.role);
  const word = popoverStatusWord(run.status);
  return (
    <button
      type="button"
      onClick={onOpen}
      title={run.instruction}
      aria-label={`${name} sub-agent, ${word}${
        duration !== undefined ? `, ${formatRunSpan(duration)}` : ""
      } — open in task monitor`}
      className={ROW_CLASS}
    >
      <span
        aria-hidden
        className={cn(
          "flex size-6 shrink-0 items-center justify-center rounded-md border",
          statusTile(run.status),
        )}
      >
        <StatusGlyph run={run} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[length:var(--t-12)] font-medium leading-tight text-foreground/90">
          {name}
        </span>
        {snippet && (
          <span className="block truncate text-[length:var(--t-11)] leading-tight text-muted-foreground">
            {snippet}
          </span>
        )}
      </span>
      <span className="shrink-0 self-start pt-0.5 font-mono text-[length:var(--t-11)] tabular-nums text-muted-foreground">
        {duration !== undefined ? formatRunSpan(duration) : "—"}
      </span>
    </button>
  );
}

export interface SubAgentsPopoverProps {
  /** the session's real registry runs (merged, newest first) */
  runs: SubagentRun[];
  /** a row was chosen: open the Task monitor focused on this run id */
  onOpenRun: (runId: string) => void;
  /** the footer action: open the Task monitor with no run focused */
  onOpenMonitor?: () => void;
}

export function SubAgentsPopover({ runs, onOpenRun, onOpenMonitor }: SubAgentsPopoverProps) {
  const [expanded, setExpanded] = useState(false);
  const ordered = useMemo(() => orderRuns(runs), [runs]);
  const runningCount = ordered.filter((run) => run.status === "running").length;
  const now = useNowTick(runningCount > 0);
  const shown = expanded ? ordered : ordered.slice(0, SUBAGENT_ROW_LIMIT);
  const hidden = ordered.length - shown.length;

  return (
    <div className="flex min-h-0 flex-col">
      <div className="flex items-center gap-2 px-2.5 pb-1.5 pt-2">
        <Bot className="size-3.5 shrink-0 text-muted-foreground/80" strokeWidth={1.8} aria-hidden />
        <p className="min-w-0 flex-1 text-[length:var(--t-11)] font-medium text-muted-foreground">
          Sub-agents
        </p>
        <span className="shrink-0 font-mono text-[length:var(--t-11)] tabular-nums text-muted-foreground">
          {runningCount > 0 ? `${runningCount} running` : `${ordered.length}`}
        </span>
      </div>

      {ordered.length === 0 ? (
        <p className="border-t border-border/50 px-2.5 py-3 text-[length:var(--t-12)] text-muted-foreground">
          No sub-agent runs yet
        </p>
      ) : (
        <div className="scrollbar-minimal max-h-[min(18rem,45vh)] overflow-y-auto overscroll-contain border-t border-border/50 p-1">
          {shown.map((run) => (
            <SubAgentRunRow
              key={run.id}
              run={run}
              now={now}
              onOpen={() => onOpenRun(run.id)}
            />
          ))}
          {hidden > 0 && (
            <button
              type="button"
              onClick={() => setExpanded(true)}
              className="flex h-7 w-full items-center justify-center gap-1 rounded-md text-[length:var(--t-11)] font-medium text-muted-foreground transition-colors duration-150 hover:bg-accent/40 hover:text-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-inset focus-visible:ring-ring/30 motion-reduce:transition-none"
            >
              Show {hidden} more
              <ChevronDown
                className="size-3"
                strokeWidth={1.8}
                aria-hidden
              />
            </button>
          )}
        </div>
      )}

      {onOpenMonitor && (
        <button
          type="button"
          onClick={onOpenMonitor}
          className="flex h-8 items-center gap-2 border-t border-border/50 px-2.5 text-[length:var(--t-11)] font-medium text-muted-foreground transition-colors duration-150 hover:bg-accent/40 hover:text-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-inset focus-visible:ring-ring/30 motion-reduce:transition-none"
        >
          <Activity className="size-3.5 shrink-0" strokeWidth={1.8} aria-hidden />
          Task monitor
          <ChevronRight className="ml-auto size-3 shrink-0" strokeWidth={1.8} aria-hidden />
        </button>
      )}
    </div>
  );
}
