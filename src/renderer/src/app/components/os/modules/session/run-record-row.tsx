"use client";

import { useEffect, useId, useRef, useState } from "react";
import { Ban, Check, ChevronDown, CircleAlert } from "@/components/ui/icons";
import { formatElapsed, useLiveElapsed } from "@/components/chat/activity";
import { SoftRadar } from "@/components/loaders/soft-radar";
import { formatTime } from "@/components/os/primitives";
import { cn } from "@/lib/utils";
import type { SubagentRun } from "@shared/types";
import {
  SubagentRunDetail,
  runDurationMs,
  runStartedMs,
  subagentRoleLabel,
} from "./inspector/views/sub-agents-view";

/* ============================================================================
   SESSION · RUN RECORD ROW
   ----------------------------------------------------------------------------
   One persisted SubagentRun as a real disclosure. The header speaks the
   record's own state: a muted "Started <time>" stamp, a live "Working" with
   the running indicator (and the ticking clock) while status is running, a
   green "Completed" with its check once it is, and the failure / cancellation
   words verbatim when those are what the record says. The open body is the
   record itself — result text, error, duration and the run's own transcript
   when the backend kept one. No tool/step list exists on the record (see
   runStore.ts), so none is shown or invented; a run without a transcript
   says exactly that.
   Keyboard accessible by construction: the header is a button carrying
   aria-expanded / aria-controls, and the focus ring is the house one.
   ========================================================================= */

export function runStatusWord(run: SubagentRun): string {
  switch (run.status) {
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

function statusTone(run: SubagentRun): string {
  switch (run.status) {
    case "running":
      return "text-ring";
    case "completed":
      return "text-success";
    case "failed":
      return "text-destructive";
    default:
      return "text-muted-foreground";
  }
}

/** The role tile behind the row, tinted by the record's own status. */
function statusTileTone(run: SubagentRun): string {
  switch (run.status) {
    case "running":
      return "border-ring/30 bg-ring/10 text-ring";
    case "completed":
      return "border-success/25 bg-success/10 text-success";
    case "failed":
      return "border-destructive/25 bg-destructive/10 text-destructive";
    default:
      return "border-border/60 bg-secondary/40 text-muted-foreground";
  }
}

export function RunStatusIcon({ run }: { run: SubagentRun }) {
  if (run.status === "running") {
    /* the word "Working" sits beside it: the radar is the indicator, not a
       second label */
    return <SoftRadar size={12} className="text-ring" />;
  }
  if (run.status === "completed") {
    return <Check className="size-3 text-success/80" strokeWidth={2.2} aria-hidden />;
  }
  if (run.status === "failed") {
    return <CircleAlert className="size-3 text-destructive/80" strokeWidth={1.8} aria-hidden />;
  }
  return <Ban className="size-3 text-muted-foreground/80" strokeWidth={1.8} aria-hidden />;
}

export interface RunRecordRowProps {
  run: SubagentRun;
  /** open the record detail on mount */
  defaultOpen?: boolean;
  /** a changing number that opens the record (the roster focusing this run);
      the id alone would not reopen a row the reader had closed */
  openSignal?: number;
  className?: string;
}

export function RunRecordRow({
  run,
  defaultOpen = false,
  openSignal,
  className,
}: RunRecordRowProps) {
  const [open, setOpen] = useState(defaultOpen);
  const seenSignal = useRef<number | undefined>(openSignal);
  useEffect(() => {
    if (openSignal === undefined || openSignal === seenSignal.current) return;
    seenSignal.current = openSignal;
    setOpen(true);
  }, [openSignal]);
  const panelId = useId();
  const running = run.status === "running";
  const startMs = runStartedMs(run);
  const liveElapsed = useLiveElapsed(running ? startMs : undefined, running);
  const duration = runDurationMs(
    run,
    running && liveElapsed !== undefined && startMs !== undefined
      ? startMs + liveElapsed
      : undefined,
  );
  const instruction = run.instruction.replace(/\s+/g, " ").trim();
  const statusWord = runStatusWord(run);

  return (
    <div
      data-run-id={run.id}
      className={cn(
        "overflow-hidden rounded-xl border border-border/60 bg-foreground/[0.02] transition-colors duration-150",
        open && "border-border/80 bg-accent/10",
        className,
      )}
    >
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        aria-label={`${subagentRoleLabel(run.role)} sub-agent — ${statusWord}. ${open ? "Hide" : "Show"} run record`}
        className="flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left transition-colors duration-150 hover:bg-accent/30 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-inset focus-visible:ring-ring/30 motion-reduce:transition-none"
      >
        <span
          aria-hidden
          className={cn(
            "flex size-6 shrink-0 items-center justify-center rounded-lg border font-mono text-[length:var(--t-11)] font-semibold",
            statusTileTone(run),
          )}
        >
          {subagentRoleLabel(run.role).slice(0, 1)}
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex items-baseline gap-2">
            <span className="shrink-0 truncate font-mono text-[length:var(--t-12)] font-semibold text-foreground/90">
              {subagentRoleLabel(run.role)}
            </span>
            <span
              className={cn(
                "inline-flex shrink-0 items-center gap-1 text-[length:var(--t-11)] font-medium",
                statusTone(run),
              )}
            >
              <RunStatusIcon run={run} />
              {statusWord}
            </span>
            {duration !== undefined && (
              <span className="ml-auto shrink-0 font-mono text-[length:var(--t-11)] tabular-nums text-muted-foreground">
                {formatElapsed(duration)}
              </span>
            )}
          </span>
          {(instruction || startMs !== undefined) && (
            <span className="mt-0.5 flex items-baseline gap-2">
              {instruction && (
                <span
                  className="min-w-0 flex-1 truncate text-[length:var(--t-11)] text-muted-foreground"
                  title={run.instruction}
                >
                  {instruction}
                </span>
              )}
              {startMs !== undefined && (
                <span
                  className="shrink-0 font-mono text-[length:var(--t-11)] tabular-nums text-muted-foreground"
                  title={run.startedAt}
                >
                  Started {formatTime(run.startedAt)}
                </span>
              )}
            </span>
          )}
        </span>
        <ChevronDown
          className={cn(
            "size-3 shrink-0 text-muted-foreground/80 transition-transform duration-200 ease-out motion-reduce:transition-none",
            !open && "-rotate-90",
          )}
          strokeWidth={1.8}
          aria-hidden
        />
      </button>
      {open && (
        <div id={panelId} className="px-2.5 pb-2.5">
          <SubagentRunDetail run={run} />
        </div>
      )}
    </div>
  );
}
