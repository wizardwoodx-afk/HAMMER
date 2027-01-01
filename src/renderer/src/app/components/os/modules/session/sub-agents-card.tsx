"use client";

import { useEffect, useId, useMemo, useState } from "react";
import { motion } from "framer-motion";
import { Ban, Check, ChevronDown, CircleAlert } from '@/components/ui/icons';
import { ACTIVITY_META } from "@/components/chat/activity";
import { cn } from "@/lib/utils";
import { OsLoader } from "@/components/loaders";
import { SoftRadar } from "@/components/loaders/soft-radar";
import type { SubagentRun } from "@shared/types";
import type { LiveToolCall } from "./use-live-session";
import { runStatusWord } from "./run-record-row";
import {
  SubagentRunDetail,
  runDurationMs,
  subagentRoleLabel,
} from "./inspector/views/sub-agents-view";

/* ============================================================================
   SESSION MODULE — the sub-agents card
   ----------------------------------------------------------------------------
   The crew sweep in the thread, rendered from REAL registry runs only
   (`SubagentRun` records): role, instruction snippet, run.status verbatim,
   and elapsed computed from the record's own startedAt/endedAt stamps.
   No client-side schedule, staggered clock budget or inferred worker state
   exists here — a row says "running" only when the backend record does.

   Data sources, in order:
     1. the `runs` prop (a caller holding live runs for the session),
     2. `call.subagentRuns` — the registry snapshots the live-session hook
        attaches to this crew call from backend push events,
     3. a fail-soft `subagentsList(taskId)` poll (the same 1.5s beat the
        session view polls on) for calls that carry neither.
   Clicking a row expands the run's detail in place (shared
   `SubagentRunDetail`): full instruction, result/error verbatim, and the
   recorded transcript when the backend kept one.
   ========================================================================= */

/* ——— the elapsed ticker (display only — ticks the clock for RUNNING rows;
       it never influences any row's state) ——— */

function useNowTick(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [active]);
  return now;
}

/* ——— registry poll fallback (mirrors the session view's useLiveCounts:
       immediate read, then every 1.5s; failures keep the last known runs) ——— */

function usePolledRuns(taskId: string | undefined): SubagentRun[] | null {
  const [runs, setRuns] = useState<SubagentRun[] | null>(null);
  useEffect(() => {
    if (!taskId) return;
    let active = true;
    let held: SubagentRun[] | null = null;
    let first = true;
    const poll = async () => {
      try {
        const api = window.selfimpulse;
        const list = await api?.subagentsList?.(taskId);
        if (!active) return;
        const next = list ?? [];
        /* the registry hands back fresh objects every beat: identical data
           must not repaint the card (and re-run its motion rows) */
        if (!first && JSON.stringify(next) === JSON.stringify(held)) return;
        first = false;
        held = next;
        setRuns(next);
      } catch {
        /* the registry read is a hint here — keep the last known runs */
      }
    };
    void poll();
    const id = window.setInterval(() => void poll(), 1500);
    return () => {
      active = false;
      window.clearInterval(id);
    };
  }, [taskId]);
  return runs;
}

/* ——— the worker avatar — a mono chip tinted by the run's real status ——— */

function statusTint(status: SubagentRun["status"]): string {
  switch (status) {
    case "completed":
      return "border-success/30 bg-success/10 text-success";
    case "running":
      return "border-ring/40 bg-accent/50 text-foreground";
    case "failed":
      return "border-destructive/30 bg-destructive/10 text-destructive";
    default: // cancelled
      return "border-border/70 bg-secondary/30 text-muted-foreground";
  }
}

function WorkerAvatar({ run }: { run: SubagentRun }) {
  return (
    <span
      aria-hidden
      className={cn(
        "flex size-6 shrink-0 items-center justify-center rounded-lg border font-mono text-[length:var(--t-11)] font-semibold transition-[background-color,border-color,color] duration-200 ease-out",
        statusTint(run.status),
      )}
    >
      {subagentRoleLabel(run.role).slice(0, 1)}
    </span>
  );
}

/** the elapsed readout — mono, tabular, from the record's own stamps */
function formatElapsed(ms: number): string {
  if (ms <= 0) return "0s";
  const s = Math.floor(ms / 1000);
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m${s % 60}`;
}

function StatusGlyph({ run }: { run: SubagentRun }) {
  switch (run.status) {
    case "completed":
      return <Check className="size-3 text-success/70" strokeWidth={2.2} aria-hidden />;
    case "failed":
      return <CircleAlert className="size-3 text-destructive/70" strokeWidth={1.8} aria-hidden />;
    case "cancelled":
      return <Ban className="size-3 text-muted-foreground/70" strokeWidth={1.8} aria-hidden />;
    default:
      return null; // running rows show their live elapsed instead
  }
}

/** the backend task behind a crew call, from the hook's `subagents:<taskId>` id */
function taskIdFromCall(call: LiveToolCall | undefined): string | undefined {
  if (!call?.id.startsWith("subagents:")) return undefined;
  const taskId = call.id.slice("subagents:".length);
  return taskId || undefined;
}

export interface SubAgentsCardProps {
  /** the crew tool call in the turn log (kept for the existing thread wiring) */
  call?: LiveToolCall;
  /** live registry runs for the session — wins over every other source */
  runs?: SubagentRun[];
  /** backend task id for the `subagentsList` poll fallback */
  taskId?: string;
}

export function SubAgentsCard({ call, runs, taskId }: SubAgentsCardProps) {
  const [open, setOpen] = useState(true);
  const [expandedRunId, setExpandedRunId] = useState<string | null>(null);
  const detailId = useId();

  const pollTaskId = runs === undefined && !call?.subagentRuns ? (taskId ?? taskIdFromCall(call)) : undefined;
  const polledRuns = usePolledRuns(pollTaskId);
  const loading = runs === undefined && !call?.subagentRuns && pollTaskId !== undefined && polledRuns === null;

  const effectiveRuns = useMemo<SubagentRun[]>(() => {
    const source = runs ?? call?.subagentRuns ?? polledRuns ?? [];
    return [...source].sort(
      (a, b) => a.startedAt.localeCompare(b.startedAt) || a.id.localeCompare(b.id),
    );
  }, [runs, call?.subagentRuns, polledRuns]);

  const runningCount = effectiveRuns.filter((r) => r.status === "running").length;
  const settledCount = effectiveRuns.length - runningCount;
  const anyFailed = effectiveRuns.some((r) => r.status === "failed");
  const now = useNowTick(runningCount > 0);

  return (
    <motion.section
      initial={{ opacity: 0, y: 4 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.18, ease: [0.23, 1, 0.32, 1] }}
      aria-label="Sub-agents"
      className="relative overflow-hidden rounded-2xl border border-border/70 bg-secondary/20"
    >
      {/* header — the crew's real phase word (dispatching while any run is
          live, dispatched once settled) + the live pulse */}
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className={cn(
          "flex w-full items-center gap-2 px-3.5 py-2.5 text-left transition-colors duration-150 hover:bg-accent/20 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-inset focus-visible:ring-ring/30",
          open && "border-b border-border/50",
        )}
      >
        {runningCount > 0 ? (
          <SoftRadar size={14} className="text-ring" />
        ) : (
          <span
            aria-hidden
            className={cn(
              "size-1.5 shrink-0 rounded-full",
              anyFailed
                ? "bg-destructive/70"
                : effectiveRuns.length > 0
                  ? "bg-success/70"
                  : "bg-muted-foreground/50",
            )}
          />
        )}
        <p className="min-w-0 flex-1 text-[length:var(--t-11)] font-medium text-foreground/70">
          {runningCount > 0
            ? `${ACTIVITY_META["sub-agents"].label} · ${runningCount} running`
            : loading
              ? ACTIVITY_META["sub-agents"].label
              : effectiveRuns.length > 0
                ? ACTIVITY_META["sub-agents"].pastLabel
                : "Sub-agents"}
        </p>
        {effectiveRuns.length > 0 && (
          <span className="shrink-0 font-mono text-[length:var(--t-11)] tabular-nums text-muted-foreground">
            {settledCount}/{effectiveRuns.length}
          </span>
        )}
        <ChevronDown
          className={cn(
            "size-3 shrink-0 text-muted-foreground/80 transition-transform duration-200",
            !open && "-rotate-90",
          )}
          strokeWidth={1.8}
          aria-hidden
        />
      </button>

      {open && (
        <div className="px-3.5 py-1.5">
          {loading ? (
            <div className="py-2">
              <OsLoader label={ACTIVITY_META["sub-agents"].label} />
            </div>
          ) : effectiveRuns.length === 0 ? (
            <p className="py-2 text-[length:var(--t-12)] text-muted-foreground">
              No sub-agents yet
            </p>
          ) : (
            effectiveRuns.map((run, i) => {
              const running = run.status === "running";
              const elapsedMs = runDurationMs(run, running ? now : undefined);
              const snippet = run.instruction.replace(/\s+/g, " ").trim();
              const expanded = expandedRunId === run.id;
              return (
                <motion.div
                  key={run.id}
                  initial={{ opacity: 0, y: 3 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{
                    delay: Math.min(i, 6) * 0.025,
                    duration: 0.18,
                    ease: [0.23, 1, 0.32, 1],
                  }}
                  className={cn(
                    "border-b border-border/40 last:border-b-0",
                    expanded && "bg-accent/15",
                  )}
                >
                  <button
                    type="button"
                    onClick={() => setExpandedRunId(expanded ? null : run.id)}
                    aria-expanded={expanded}
                    aria-controls={expanded ? `${detailId}-${run.id}` : undefined}
                    aria-label={`${subagentRoleLabel(run.role)} sub-agent — ${runStatusWord(run)}. ${expanded ? "Hide" : "Show"} run detail`}
                    className="-mx-1.5 flex w-[calc(100%+0.75rem)] items-center gap-2.5 rounded-lg px-1.5 py-2 text-left transition-colors duration-150 hover:bg-accent/25 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-inset focus-visible:ring-ring/30"
                  >
                    <WorkerAvatar run={run} />
                    <span className="min-w-0 flex-1">
                      <span className="flex items-baseline gap-2">
                        <span className="shrink-0 font-mono text-[length:var(--t-12)] font-semibold text-foreground/90">
                          {subagentRoleLabel(run.role)}
                        </span>
                        <span
                          className={cn(
                            "inline-flex shrink-0 items-center gap-1 text-[length:var(--t-11)] font-medium",
                            run.status === "completed" && "text-success",
                            run.status === "failed" && "text-destructive",
                            run.status === "running" && "text-ring",
                            run.status === "cancelled" && "text-muted-foreground",
                          )}
                        >
                          {running && <SoftRadar size={11} className="text-ring" />}
                          {runStatusWord(run)}
                        </span>
                        <span
                          className="min-w-0 flex-1 truncate text-[length:var(--t-12)] text-muted-foreground"
                          title={run.instruction}
                        >
                          {snippet}
                        </span>
                      </span>
                      {/* the work track — a calm breathing rule while the
                          record says running; a settled line otherwise */}
                      <span className="mt-1.5 flex h-0.5 items-center overflow-hidden rounded-full bg-secondary/60">
                        {running ? (
                          <span className="bone-calm h-full w-full bg-ring/45" aria-hidden />
                        ) : (
                          <span
                            className={cn(
                              "h-full w-full origin-left rounded-full",
                              run.status === "completed" && "bg-success/50",
                              run.status === "failed" && "bg-destructive/50",
                              run.status === "cancelled" && "bg-muted-foreground/40",
                            )}
                          />
                        )}
                      </span>
                    </span>
                    <span className="flex w-10 shrink-0 items-center justify-end gap-1 self-start pt-0.5 font-mono text-[length:var(--t-11)] tabular-nums text-muted-foreground">
                      {elapsedMs !== undefined ? formatElapsed(elapsedMs) : <StatusGlyph run={run} />}
                    </span>
                    <ChevronDown
                      className={cn(
                        "size-3 shrink-0 text-muted-foreground/60 transition-transform duration-200 ease-out motion-reduce:transition-none",
                        !expanded && "-rotate-90",
                      )}
                      strokeWidth={1.8}
                      aria-hidden
                    />
                  </button>
                  {expanded && (
                    <div id={`${detailId}-${run.id}`} className="pb-2">
                      <SubagentRunDetail run={run} />
                    </div>
                  )}
                </motion.div>
              );
            })
          )}
        </div>
      )}
    </motion.section>
  );
}
