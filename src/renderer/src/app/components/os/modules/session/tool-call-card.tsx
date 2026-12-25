"use client";

import { useEffect, useState } from "react";
import { ChevronDown, RotateCcw } from '@/components/ui/icons';
import {
  activityPhaseLabels,
  diffCountsFor,
  isEditActivity,
  resolveActivity,
  sumEditStats,
} from "@/components/chat/activity";
import { formatBytes } from "@/components/os/primitives";
import { Button } from "@/components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { cn } from "@/lib/utils";
import { useSelfImpulse } from "@/lib/stores/os-store";
import { parsePatchOutput } from "./edit-stats";
import { LedgerNode, PhaseWord, type LedgerStatus } from "./run-ledger";
import {
  formatToolCounter,
  formatToolDuration,
  toolCallInput,
} from "@/lib/tool-call-facts";
import type { LiveToolCall } from "./use-live-session";

/* ============================================================================
   SESSION MODULE — tool call step
   ----------------------------------------------------------------------------
   One row of the run ledger: a node on the rail (check / radar / alert),
   the real-time phase word from the activity registry ("Thinking",
   "Searching the web", "Running command" while live; "Thought", "Searched
   the web", "Ran command" once settled), and the input it happened to,
   truncated to one line. File-changing tools also carry a compact
   `Edit +N −M` badge whose counts come only from the call's own edit stats,
   a unified diff in its output, or the patch tool's summary line.
   While the tool runs the node is the activity radar and the phase word
   shimmers (.shine-text); it settles into the check the moment the output
   lands. A failed step stays open and shows what failed plus Retry — the
   receipts stay one click away for every other step: a spec header
   (OK / ERR · latency · payload · tool NN/MM) over the raw output pane.
   ========================================================================= */

const STATUS: Record<LiveToolCall["status"], LedgerStatus> = {
  done: "done",
  running: "running",
  error: "error",
};

/** Ticks once a second while a call runs, so its row shows the real elapsed
    time instead of a frozen 0. Returns undefined when there is nothing to
    measure (no start stamp, or the call already settled). */
function useLiveElapsed(startedAtMs: number | undefined, running: boolean): number | undefined {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running || startedAtMs === undefined) return;
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [running, startedAtMs]);
  if (!running || startedAtMs === undefined) return undefined;
  return Math.max(0, now - startedAtMs);
}

export interface ToolCallCardProps {
  call: LiveToolCall;
  /** auto-expand while the tool is running (live turns) */
  defaultOpen?: boolean;
  /** step index in the turn's receipt — 1-based (e.g. 2 of 5) */
  index?: number;
  /** total tool calls in the turn — rides the step index as 02/05 */
  total?: number;
  /** resolves a failed step — the Retry sits inside the open failure row */
  onRetry?: () => void;
}

export function ToolCallCard({
  call,
  defaultOpen = false,
  index,
  total,
  onRetry,
}: ToolCallCardProps) {
  /* compact timeline detail collapses tool cards by default — the caller’s
     defaultOpen is only the starting state, so a card the operator expands
     by hand stays expanded either way. A failed step always stays open. */
  const timelineDetail = useSelfImpulse((s) => s.timelineDetail);
  const isError = call.status === "error";
  const [open, setOpen] = useState(
    () => (defaultOpen && timelineDetail !== "compact") || isError,
  );
  const isOpen = isError || open;
  const kind = resolveActivity(call.tool);
  /* the real phase, never a blanket label: live words while the tool runs
     ("Searching the web…"), settled words once it lands ("Searched the web") */
  const phase = activityPhaseLabels(call.tool);
  const bytes = (call.output ?? "").length;
  /* edit counts from real data only: parsed per-file stats, a unified diff
     in the output, or the patch tool's own report line */
  const diff =
    diffCountsFor(call) ?? sumEditStats(parsePatchOutput(call.output ?? ""));
  const showEdit = isEditActivity(kind) || diff !== undefined;
  const editTitle = call.edits?.length
    ? `${call.title ?? call.tool} · ${call.edits
        .map((edit) => `${edit.path} +${edit.added} −${edit.removed}`)
        .join(", ")}`
    : (call.title ?? call.tool);
  /* the row's honest facts: a readable input (never "{}"), a counter only
     when there is more than one call, and a duration only when measured */
  const input = toolCallInput(call.input);
  const counter = formatToolCounter(index, total);
  const liveElapsed = useLiveElapsed(call.startedAtMs, call.status === "running");
  const measured = formatToolDuration(call.durationMs);
  const duration =
    call.status === "running" ? formatToolDuration(liveElapsed) : measured;

  return (
    <Collapsible open={isOpen} onOpenChange={setOpen} className="ledger-row group/tool">
      <LedgerNode
        status={STATUS[call.status]}
        label={
          call.status === "running"
            ? phase.live
            : isError
              ? "Failed"
              : phase.past
        }
      />
      <div className="ledger-body">
        <CollapsibleTrigger
          title={call.title ?? call.tool}
          aria-expanded={isOpen}
          className="group/trigger -mx-1.5 flex min-h-7 w-[calc(100%+0.75rem)] items-center gap-2 rounded-lg px-1.5 py-1 text-left transition-colors duration-150 ease-out hover:bg-accent/40 active:bg-accent/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-offset-2 focus-visible:ring-offset-background motion-reduce:transition-none"
        >
          {/* the phase word — live while the tool runs, settled after */}
          <PhaseWord
            active={call.status === "running"}
            live={phase.live}
            past={phase.past}
            error={isError}
          />
          {/* what it changed — the compact Edit badge; counts appear only
              when the call really carries them, and hide when zero */}
          {showEdit && (
            <span
              title={editTitle}
              className="inline-flex shrink-0 items-center gap-1 font-mono text-[length:var(--t-11)] tabular-nums"
            >
              <span className="text-muted-foreground">Edit</span>
              {diff !== undefined && diff.added > 0 && (
                <span className="text-success">+{diff.added}</span>
              )}
              {diff !== undefined && diff.removed > 0 && (
                <span className="text-destructive">−{diff.removed}</span>
              )}
            </span>
          )}
          {isError && (
            <span className="shrink-0 text-[length:var(--t-11)] font-medium text-destructive">
              Failed
            </span>
          )}
          {/* the input it happened to — quiet, truncated, no box; absent
              when the call carries no readable arguments */}
          {input && (
            <span className="min-w-0 flex-1 truncate text-[length:var(--t-12)] text-muted-foreground">
              {input}
            </span>
          )}
          {!input && <span className="min-w-0 flex-1" />}
          {/* the step index — where this call rides in the turn's receipt;
              a lone call has nothing to count, so "01/01" never renders */}
          {counter && (
            <span className="shrink-0 font-mono text-[length:var(--t-11)] tabular-nums text-muted-foreground">
              {counter}
            </span>
          )}
          {/* how long — the real span only, never a hardcoded 0 */}
          {duration && (
            <span className="shrink-0 font-mono text-[length:var(--t-11)] tabular-nums text-muted-foreground">
              {duration}
            </span>
          )}
          <ChevronDown
            className={cn(
              "size-3 shrink-0 text-muted-foreground transition-transform duration-150 ease-out",
              isOpen && "rotate-180",
            )}
            strokeWidth={1.8}
            aria-hidden
          />
        </CollapsibleTrigger>
        <CollapsibleContent>
          <div className="mb-1.5 mt-0.5">
            {/* the spec header — the receipt over the raw pane */}
            <div className="flex items-center gap-x-2 rounded-t-lg border border-b-0 border-border/60 bg-secondary/20 px-2.5 py-1 font-mono text-[length:var(--t-11)] tabular-nums text-muted-foreground">
              <span
                className={cn(
                  call.status === "error"
                    ? "text-destructive"
                    : "text-success/90",
                )}
              >
                {call.status === "error" ? "ERR" : call.status === "done" ? "OK" : "RUN"}
              </span>
              <span aria-hidden className="text-muted-foreground/40">·</span>
              <span>{measured ? `${measured} latency` : "latency not recorded"}</span>
              {bytes > 0 && (
                <>
                  <span aria-hidden className="text-muted-foreground/40">·</span>
                  <span>{formatBytes(bytes)} payload</span>
                </>
              )}
              {counter && (
                <>
                  <span aria-hidden className="text-muted-foreground/40">·</span>
                  <span>tool {counter}</span>
                </>
              )}
            </div>
            <pre
              className={cn(
                "scrollbar-minimal max-h-56 overflow-auto rounded-b-lg border border-border/60 bg-secondary/30 px-2.5 py-2 font-mono text-[length:var(--t-11)] leading-relaxed",
                isError ? "text-destructive" : "text-muted-foreground",
              )}
            >
              <span className="whitespace-pre-wrap break-words">
                {call.output || "…"}
              </span>
            </pre>
            {isError && onRetry && (
              <div className="mt-1.5 flex items-center gap-2">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={onRetry}
                  className="h-6 shrink-0 gap-1 rounded-md px-1.5 text-[length:var(--t-11)] text-destructive hover:bg-destructive/10 hover:text-destructive"
                >
                  <RotateCcw className="size-3" strokeWidth={1.8} />
                  Retry
                </Button>
              </div>
            )}
          </div>
        </CollapsibleContent>
      </div>
    </Collapsible>
  );
}
