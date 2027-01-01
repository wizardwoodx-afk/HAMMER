"use client";

import { useEffect, useMemo, useState } from "react";
import { Check, CircleAlert, Target as TargetIcon } from "@/components/ui/icons";
import { SoftRadar } from "@/components/loaders/soft-radar";
import { cn } from "@/lib/utils";
import type { SubagentRun, SubagentStaffRole, Task } from "@shared/types";
import { subagentRoleLabel } from "./inspector/views/sub-agents-view";

/* ============================================================================
   SESSION MODULE — the target card
   ----------------------------------------------------------------------------
   The `/target` run, drawn from real records only: the target the owner
   stated, the stage ladder, and the sub-agent runs the backend registry
   actually holds.

   Data sources, in order:
     1. the hidden `target_state` message the main process keeps in the task
        transcript (read through the ordinary `getTask` bridge — no new
        channel), parsed defensively across the process boundary;
     2. while that record does not exist yet, the last visible `/target` line
        the owner sent, so the card appears the moment it is submitted.
   Runs are attributed by their own `startedAt` stamps and their statuses are
   the registry's verbatim words. The ladder is the same rule as
   `deriveTargetStage` in src/main/services/targetMode.ts, mirrored here
   because renderer code cannot import the main process; the record JSON is
   the contract between them. Nothing on this card advances on its own.
   ========================================================================= */

/* The record marker, kept in sync with TARGET_STATE in targetMode.ts. */
const TARGET_STATE_MARKER = "target_state";

export type TargetLadder = "researching" | "building" | "verifying" | "done";

const LADDER: readonly { stage: TargetLadder; label: string }[] = [
  { stage: "researching", label: "Research" },
  { stage: "building", label: "Build" },
  { stage: "verifying", label: "Verify" },
  { stage: "done", label: "Done" },
];

export interface TargetRunView {
  id: string;
  role: SubagentStaffRole;
  instruction: string;
  status: SubagentRun["status"];
  startedAt: string;
  endedAt?: string;
  error?: string;
}

export interface TargetOutcomeView {
  stage: "done" | "failed";
  reason: string;
  at: string;
}

export interface TargetRecordView {
  target: string;
  startedAt: string;
  runs: TargetRunView[];
  turns: number;
  paused?: boolean;
  outcome?: TargetOutcomeView;
}

/* ——— reading the record off the task, defensively (the bridge hands it over as JSON) ——— */

function isRunView(value: unknown): value is TargetRunView {
  if (!value || typeof value !== "object") return false;
  const run = value as Record<string, unknown>;
  return (
    typeof run.id === "string" &&
    typeof run.role === "string" &&
    typeof run.startedAt === "string" &&
    (run.status === "running" ||
      run.status === "completed" ||
      run.status === "failed" ||
      run.status === "cancelled")
  );
}

function parseTargetRecord(content: string): TargetRecordView | null {
  try {
    const value = JSON.parse(content) as Record<string, unknown>;
    if (!value || typeof value !== "object") return null;
    if (typeof value.target !== "string" || typeof value.startedAt !== "string") return null;
    const record: TargetRecordView = {
      target: value.target,
      startedAt: value.startedAt,
      runs: Array.isArray(value.runs)
        ? value.runs.filter(isRunView).map((run) => ({
            id: run.id,
            role: run.role,
            instruction: typeof run.instruction === "string" ? run.instruction : "",
            status: run.status,
            startedAt: run.startedAt,
            ...(run.endedAt ? { endedAt: run.endedAt } : {}),
            ...(run.error ? { error: run.error } : {}),
          }))
        : [],
      turns: typeof value.turns === "number" ? value.turns : 0,
    };
    if (value.paused === true) record.paused = true;
    const outcome = value.outcome as Record<string, unknown> | undefined;
    if (
      outcome &&
      (outcome.stage === "done" || outcome.stage === "failed") &&
      typeof outcome.reason === "string" &&
      typeof outcome.at === "string"
    ) {
      record.outcome = { stage: outcome.stage, reason: outcome.reason, at: outcome.at };
    }
    return record;
  } catch {
    return null;
  }
}

/** The newest target record, else the newest visible `/target` line. A later
 *  control word with no record means the target was cleared: nothing shows. */
export function targetViewFromTask(task: Task | null): TargetRecordView | null {
  const messages = task?.messages ?? [];
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]!;
    if (message.role === "user" && message.hidden && message.name === TARGET_STATE_MARKER) {
      const record = parseTargetRecord(message.content);
      if (record) return record;
    }
  }
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]!;
    if (message.role !== "user" || message.hidden) continue;
    const match = /^\/target(?:\s+([\s\S]*))?$/i.exec(message.content.trim());
    if (!match) continue;
    const first = (match[1] ?? "").split(/\r?\n/)[0]?.trim() ?? "";
    if (!first) continue;
    if (/^(pause|resume|clear)$/i.test(first)) return null;
    return { target: first, startedAt: message.createdAt, runs: [], turns: 0 };
  }
  return null;
}

/* ——— the ladder: real runs only (mirror of targetMode.ts deriveTargetStage) ——— */

function phaseForRole(role: SubagentStaffRole): TargetLadder {
  switch (role) {
    case "verify":
    case "security":
      return "verifying";
    case "engineering":
    case "operations":
      return "building";
    default:
      // research, analyze, lead, product, design, finance, legal
      return "researching";
  }
}

function attributedRuns(
  record: TargetRecordView,
  runs: readonly SubagentRun[],
): TargetRunView[] {
  const byId = new Map<string, TargetRunView>();
  for (const held of record.runs) byId.set(held.id, held);
  const openedAt = Date.parse(record.startedAt);
  for (const run of runs) {
    if (!byId.has(run.id) && !(Date.parse(run.startedAt) >= openedAt)) continue;
    byId.set(run.id, {
      id: run.id,
      role: run.role,
      instruction: run.instruction,
      status: run.status,
      startedAt: run.startedAt,
      ...(run.endedAt ? { endedAt: run.endedAt } : {}),
      ...(run.error ? { error: run.error } : {}),
    });
  }
  return [...byId.values()].sort(
    (a, b) => a.startedAt.localeCompare(b.startedAt) || a.id.localeCompare(b.id),
  );
}

interface StageView {
  stage: TargetLadder;
  failed: boolean;
  running: number;
}

export function stageViewOf(
  record: TargetRecordView,
  runs: readonly SubagentRun[],
  taskRunning: boolean,
): StageView {
  const views = attributedRuns(record, runs);
  const running = views.filter((run) => run.status === "running");
  const newest = views[views.length - 1];
  const reached = views.reduce<TargetLadder>((furthest, run) => {
    const phase = phaseForRole(run.role);
    return LADDER.findIndex((rung) => rung.stage === phase) >
      LADDER.findIndex((rung) => rung.stage === furthest)
      ? phase
      : furthest;
  }, "researching");

  if (record.outcome?.stage === "done") return { stage: "done", failed: false, running: 0 };
  if (record.outcome?.stage === "failed") {
    return { stage: reached, failed: true, running: running.length };
  }
  if (running.length) {
    return {
      stage: phaseForRole(running[running.length - 1]!.role),
      failed: false,
      running: running.length,
    };
  }
  if (views.length === 0) return { stage: "researching", failed: false, running: 0 };
  if (newest?.status === "failed") {
    return { stage: phaseForRole(newest.role), failed: true, running: 0 };
  }
  const verified = views.some(
    (run) => run.status === "completed" && phaseForRole(run.role) === "verifying",
  );
  if (verified) {
    return { stage: taskRunning ? "verifying" : "done", failed: false, running: 0 };
  }
  const completed = views.some((run) => run.status === "completed");
  if (!completed) return { stage: "researching", failed: false, running: 0 };
  return { stage: taskRunning ? "building" : "verifying", failed: false, running: 0 };
}

/* ——— small display helpers ——— */

function runWord(status: SubagentRun["status"]): string {
  switch (status) {
    case "running":
      return "Working";
    case "completed":
      return "Completed";
    case "failed":
      return "Failed";
    case "cancelled":
      return "Cancelled";
  }
}

function formatElapsed(ms: number): string {
  if (ms <= 0) return "0s";
  const seconds = Math.floor(ms / 1000);
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m${seconds % 60}`;
}

function runElapsed(run: TargetRunView, now: number): number | undefined {
  const start = Date.parse(run.startedAt);
  if (!Number.isFinite(start)) return undefined;
  const end = run.endedAt ? Date.parse(run.endedAt) : run.status === "running" ? now : undefined;
  if (end === undefined || !Number.isFinite(end)) return undefined;
  return Math.max(0, end - start);
}

function useNowTick(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active]);
  return now;
}

function rungState(
  view: StageView,
  index: number,
): "reached" | "current" | "pending" | "failed" {
  const current = LADDER.findIndex((rung) => rung.stage === view.stage);
  if (index < current) return "reached";
  if (index > current) return "pending";
  if (view.failed) return "failed";
  return view.stage === "done" ? "reached" : "current";
}

/* ============================================================================
   THE CARD
   ========================================================================= */

export interface TargetCardProps {
  record: TargetRecordView;
  /** live registry runs for the task (the same list the sub-agents card reads) */
  runs?: readonly SubagentRun[];
  /** whether the task's turn is live right now, when the caller knows */
  taskRunning?: boolean;
  className?: string;
}

const MAX_RUN_ROWS = 6;

export function TargetCard({ record, runs = [], taskRunning = false, className }: TargetCardProps) {
  const view = useMemo(() => stageViewOf(record, runs, taskRunning), [record, runs, taskRunning]);
  const views = useMemo(() => attributedRuns(record, runs), [record, runs]);
  const now = useNowTick(view.running > 0);
  const shown = views.length > MAX_RUN_ROWS ? views.slice(-MAX_RUN_ROWS) : views;

  return (
    <section
      aria-label="Target"
      className={cn(
        "animate-fade-in overflow-hidden rounded-2xl border border-border/80 bg-card/80 shadow-[0_1px_2px_-1px_var(--elev-shade)]",
        className,
      )}
    >
      {/* header: the target in the owner's own words, and the honest state */}
      <div className="flex items-center gap-2.5 px-3.5 pb-2 pt-3">
        <span
          aria-hidden
          className="flex size-7 shrink-0 items-center justify-center rounded-[var(--shape-control)] border border-border/70 bg-secondary/60 text-foreground"
        >
          <TargetIcon className="size-3.5" strokeWidth={1.8} />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-[length:var(--t-11)] text-muted-foreground">Target</p>
          <p
            title={record.target}
            className="truncate text-[length:var(--t-13)] font-medium text-foreground"
          >
            {record.target}
          </p>
        </div>
        {record.paused && (
          <span className="shrink-0 rounded-[var(--shape-chip)] border border-border/70 bg-secondary/60 px-1.5 py-0.5 text-[length:var(--t-11)] font-medium text-muted-foreground">
            Paused
          </span>
        )}
        {view.failed && !record.paused && (
          <span className="inline-flex shrink-0 items-center gap-1 text-[length:var(--t-11)] font-medium text-destructive">
            <CircleAlert className="size-3" strokeWidth={1.8} aria-hidden />
            Failed
          </span>
        )}
        {!view.failed && view.stage === "done" && (
          <span className="inline-flex shrink-0 items-center gap-1 text-[length:var(--t-11)] font-medium text-success">
            <Check className="size-3" strokeWidth={2.4} aria-hidden />
            Done
          </span>
        )}
        {views.length > 0 && (
          <span className="shrink-0 font-mono text-[length:var(--t-11)] tabular-nums text-muted-foreground">
            {views.length} run{views.length === 1 ? "" : "s"}
          </span>
        )}
      </div>

      {/* the ladder */}
      <ol
        aria-label="Target progress"
        className="mx-3.5 mb-2.5 flex items-center gap-1 rounded-[var(--shape-control)] border border-border/60 bg-background/50 px-2 py-1.5"
      >
        {LADDER.map((rung, index) => {
          const state = rungState(view, index);
          return (
            <li
              key={rung.stage}
              aria-current={state === "current" ? "step" : undefined}
              aria-label={`${rung.label}: ${state === "pending" ? "not reached" : state === "failed" ? "failed" : state === "current" ? "in progress" : "reached"}`}
              className={cn(
                "flex min-w-0 items-center gap-1",
                index < LADDER.length - 1 && "flex-1",
              )}
            >
              <span
                aria-hidden
                className={cn(
                  "size-1.5 shrink-0 rounded-full transition-colors duration-300",
                  state === "reached" && "bg-success/70",
                  state === "current" && "bg-ring orbit-pulse",
                  state === "failed" && "bg-destructive/80",
                  state === "pending" && "bg-muted-foreground/40",
                )}
              />
              <span
                aria-hidden
                className={cn(
                  "shrink-0 text-[length:var(--t-11)] transition-colors duration-300",
                  state === "reached" && "font-medium text-success/80",
                  state === "current" && "font-semibold text-foreground",
                  state === "failed" && "font-medium text-destructive",
                  state === "pending" && "text-muted-foreground",
                )}
              >
                {rung.label}
              </span>
              {index < LADDER.length - 1 && (
                <span
                  aria-hidden
                  className={cn(
                    "mx-0.5 h-px min-w-2 flex-1",
                    index < LADDER.findIndex((r) => r.stage === view.stage)
                      ? "bg-success/40"
                      : "bg-border/70",
                  )}
                />
              )}
            </li>
          );
        })}
      </ol>

      {/* the sub-agent runs the registry recorded */}
      <div className="border-t border-border/50 px-3.5 py-1">
        {views.length === 0 ? (
          <p className="py-2 text-[length:var(--t-11)] text-muted-foreground">
            No sub-agents have run for this target yet.
          </p>
        ) : (
          <ul aria-label="Sub-agent runs" className="divide-y divide-border/40">
            {shown.map((run) => {
              const running = run.status === "running";
              const elapsed = runElapsed(run, now);
              return (
                <li key={run.id} className="flex items-center gap-2 py-1.5">
                  <span className="shrink-0 text-[length:var(--t-11)] font-semibold text-foreground/90">
                    {subagentRoleLabel(run.role)}
                  </span>
                  <span
                    title={run.instruction}
                    className="min-w-0 flex-1 truncate text-[length:var(--t-11)] text-muted-foreground"
                  >
                    {run.instruction || "No instruction recorded"}
                  </span>
                  <span
                    className={cn(
                      "inline-flex shrink-0 items-center gap-1 text-[length:var(--t-11)] font-medium",
                      running && "text-foreground",
                      run.status === "completed" && "text-success",
                      run.status === "failed" && "text-destructive",
                      run.status === "cancelled" && "text-muted-foreground",
                    )}
                  >
                    {running && <SoftRadar size={10} className="text-foreground" />}
                    {runWord(run.status)}
                  </span>
                  <span className="w-9 shrink-0 text-right font-mono text-[length:var(--t-11)] tabular-nums text-muted-foreground">
                    {elapsed !== undefined ? formatElapsed(elapsed) : ""}
                  </span>
                </li>
              );
            })}
          </ul>
        )}
        {views.length > shown.length && (
          <p className="pb-1.5 text-[length:var(--t-11)] text-muted-foreground">
            {views.length - shown.length} older run{views.length - shown.length === 1 ? "" : "s"} not shown
          </p>
        )}
        {view.failed && record.outcome?.reason && (
          <p
            title={record.outcome.reason}
            className="truncate border-t border-border/40 py-1.5 text-[length:var(--t-11)] text-destructive"
          >
            {record.outcome.reason}
          </p>
        )}
      </div>
    </section>
  );
}

/* ============================================================================
   THE STRIP — the card fed from the task itself
   ========================================================================= */

export interface TargetModeStripProps {
  /** the backend task this session is attached to */
  taskId?: string;
  className?: string;
}

/**
 * Reads the target record and the registry runs through the existing bridges
 * (`getTask`, `subagentsList`) on the session's 1.5s beat and renders the
 * card. Identical reads keep the previous objects, so an idle session never
 * repaints. Renders nothing when the task carries no target.
 */
export function TargetModeStrip({ taskId, className }: TargetModeStripProps) {
  const [task, setTask] = useState<Task | null>(null);
  const [runs, setRuns] = useState<SubagentRun[]>([]);

  useEffect(() => {
    if (!taskId) {
      setTask(null);
      setRuns([]);
      return;
    }
    let active = true;
    let held = "";
    const poll = async () => {
      try {
        const api = typeof window !== "undefined" ? window.selfimpulse : undefined;
        if (!api) return;
        const [nextTask, nextRuns] = await Promise.all([
          api.getTask(taskId),
          api.subagentsList(taskId),
        ]);
        if (!active) return;
        const key = `${nextTask?.status ?? ""}|${JSON.stringify(targetViewFromTask(nextTask))}|${JSON.stringify(nextRuns)}`;
        if (key === held) return;
        held = key;
        setTask(nextTask);
        setRuns(nextRuns ?? []);
      } catch {
        /* the strip is a hint, never a correctness input: keep the last read */
      }
    };
    void poll();
    const id = window.setInterval(() => void poll(), 1500);
    return () => {
      active = false;
      window.clearInterval(id);
    };
  }, [taskId]);

  const view = useMemo(() => targetViewFromTask(task), [task]);
  if (!view) return null;
  const taskRunning = task?.status === "running" || task?.status === "waiting";
  return <TargetCard record={view} runs={runs} taskRunning={taskRunning} className={className} />;
}
