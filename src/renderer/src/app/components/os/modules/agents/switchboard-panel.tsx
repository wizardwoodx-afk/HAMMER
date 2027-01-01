"use client";

import { useCallback, useEffect, useState } from "react";
import { Clock3, RefreshCw } from "@/components/ui/icons";
import type {
  SubagentSwitchboardRole,
  SubagentSwitchboardRunStatus,
  SubagentSwitchboardRunView,
  SubagentSwitchboardView,
} from "@shared/types";
import { Button } from "@/components/ui/button";
import { SectionHeading } from "@/components/os/primitives";
import { SiGeoLoader } from "@/components/loaders/impulse-geo-loader";
import { cn } from "@/lib/utils";
import { EventSwarmPanel } from "./event-swarm-panel";

/* ============================================================================
   AGENTS module — Sub-agent Switchboard panel
   ----------------------------------------------------------------------------
   Surfaces the background runs the switchboard started through
   `window.selfimpulse.subagentsSwitchboard()`. The view is lifecycle metadata
   only: the bridge intentionally withholds mandates, briefs and results, so a
   row names the slot and role (when remembered) and never invents a goal.
   Active runs can be stopped through `window.selfimpulse.subagentCancel(id)`.
   ========================================================================= */

type LoadState = "loading" | "ready" | "error" | "unavailable";

const STATUS_STYLE: Record<SubagentSwitchboardRunStatus, string> = {
  spawning: "border-ring/30 bg-ring/10 text-ring",
  running: "border-ring/35 bg-ring/12 text-ring",
  succeeded: "border-success/30 bg-success/10 text-success",
  failed: "border-destructive/30 bg-destructive/10 text-destructive",
  timed_out: "border-warning/30 bg-warning/10 text-warning",
  cancelled: "border-border bg-secondary/60 text-muted-foreground",
  reaped: "border-border bg-secondary/50 text-muted-foreground",
};

const STATUS_LABEL: Record<SubagentSwitchboardRunStatus, string> = {
  spawning: "Starting",
  running: "Running",
  succeeded: "Succeeded",
  failed: "Failed",
  timed_out: "Timed out",
  cancelled: "Cancelled",
  reaped: "Reaped",
};

const ROLE_LABEL: Record<SubagentSwitchboardRole, string> = {
  researcher: "Researcher",
  analyst: "Analyst",
  engineer: "Engineer",
  writer: "Writer",
  reviewer: "Reviewer",
  operator: "Operator",
};

const MAX_VISIBLE_RUNS = 12;

function isCancellable(status: SubagentSwitchboardRunStatus): boolean {
  return status === "spawning" || status === "running";
}

function isLiveCall(state: SubagentSwitchboardView["calls"][number]["state"]): boolean {
  return state === "ringing" || state === "answered";
}

function formatStarted(iso: string | null): string {
  if (!iso) return "start time not recorded";
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "start time not recorded";
  return new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function SwitchboardRunRow({
  run,
  onCancel,
  cancelling,
}: {
  run: SubagentSwitchboardRunView;
  onCancel: (run: SubagentSwitchboardRunView) => void;
  cancelling: boolean;
}) {
  const active = isCancellable(run.status);
  return (
    <li className={cn("flex flex-wrap items-center gap-2 px-3.5 py-2.5", active && "bg-ring/[0.03]")}>
      <div className="min-w-0 flex-1">
        <p className="truncate text-[length:var(--t-13)] font-medium text-foreground">{run.slot}</p>
        <p className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[length:var(--t-11)] text-muted-foreground">
          <span>{run.role ? ROLE_LABEL[run.role] : "Role not recorded"}</span>
          <span aria-hidden>·</span>
          <span className="inline-flex items-center gap-1 tabular-nums">
            <Clock3 className="size-3" strokeWidth={1.7} aria-hidden />
            Started {formatStarted(run.started)}
          </span>
        </p>
      </div>

      <span
        className={cn(
          "inline-flex items-center gap-1.5 rounded-[var(--shape-control)] border px-1.5 py-0.5 text-[length:var(--t-11)] font-medium",
          STATUS_STYLE[run.status],
        )}
      >
        {active && <SiGeoLoader size={11} label={STATUS_LABEL[run.status]} tone="accent" />}
        {STATUS_LABEL[run.status]}
      </span>

      {active && (
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={cancelling}
          aria-label={`Cancel ${run.slot}`}
          onClick={() => onCancel(run)}
          className="h-6 px-2 text-[length:var(--t-11)] text-muted-foreground hover:text-destructive"
        >
          {cancelling ? "Cancelling…" : "Cancel"}
        </Button>
      )}
    </li>
  );
}

export function SwitchboardPanel() {
  const [view, setView] = useState<SubagentSwitchboardView | null>(null);
  const [state, setState] = useState<LoadState>("loading");
  const [error, setError] = useState<string | null>(null);
  const [cancelError, setCancelError] = useState<string | null>(null);
  const [cancellingId, setCancellingId] = useState<string | null>(null);

  const load = useCallback(async (quiet = false) => {
    const api = typeof window !== "undefined" ? window.selfimpulse : undefined;
    if (typeof api?.subagentsSwitchboard !== "function") {
      setView(null);
      setError(null);
      setState("unavailable");
      return;
    }
    if (!quiet) setState("loading");
    try {
      const next = await api.subagentsSwitchboard();
      const runs = Array.isArray(next?.runs) ? next.runs : [];
      const calls = Array.isArray(next?.calls) ? next.calls : [];
      setView({ runs, calls });
      setError(null);
      setState("ready");
    } catch (err) {
      setError(err instanceof Error ? err.message : "The switchboard did not answer.");
      setState("error");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleCancel = async (run: SubagentSwitchboardRunView) => {
    const api = typeof window !== "undefined" ? window.selfimpulse : undefined;
    if (typeof api?.subagentCancel !== "function") {
      setCancelError("Cancelling a subagent is unavailable outside the desktop bridge.");
      return;
    }
    setCancelError(null);
    setCancellingId(run.id);
    try {
      const cancelled = await api.subagentCancel(run.id);
      if (!cancelled) {
        setCancelError(`${run.slot} was not cancelled. It may have already finished.`);
      }
      await load(true);
    } catch (err) {
      setCancelError(err instanceof Error ? err.message : `Could not cancel ${run.slot}.`);
    } finally {
      setCancellingId(null);
    }
  };

  const runs = view?.runs ?? [];
  const calls = view?.calls ?? [];
  const activeRuns = runs.filter((run) => isCancellable(run.status)).length;
  const liveCalls = calls.filter((call) => isLiveCall(call.state)).length;
  const visibleRuns = runs.slice(0, MAX_VISIBLE_RUNS);

  return (
    <section aria-label="Subagent switchboard" className="space-y-2">
      <SectionHeading
        label="Subagent switchboard"
        actions={
          <div className="flex items-center gap-2">
            {state === "ready" && (
              <span className="rounded-full border border-border bg-secondary/50 px-2 py-0.5 font-mono text-[length:var(--t-11)] tabular-nums text-muted-foreground">
                {activeRuns} active
              </span>
            )}
            <Button
              type="button"
              size="sm"
              variant="ghost"
              aria-label="Refresh subagent switchboard"
              disabled={state === "loading" || state === "unavailable"}
              onClick={() => void load()}
              className="h-7 px-2 text-muted-foreground hover:text-foreground"
            >
              <RefreshCw className="size-3.5" strokeWidth={1.8} aria-hidden />
            </Button>
          </div>
        }
      />
      <p className="text-[length:var(--t-12)] text-muted-foreground">
        Background subagents started through the switchboard. Lifecycle status only.
      </p>

      <div className="panel-surface si-depth-card overflow-hidden" aria-busy={state === "loading"}>
        {state === "loading" && !view ? (
          <p role="status" className="px-4 py-5 text-[length:var(--t-12)] text-muted-foreground">
            Loading background subagents…
          </p>
        ) : state === "unavailable" ? (
          <p role="status" className="px-4 py-5 text-[length:var(--t-12)] text-muted-foreground">
            The subagent switchboard is unavailable outside the desktop bridge.
          </p>
        ) : state === "error" ? (
          <div role="alert" className="flex flex-wrap items-center justify-between gap-2 px-4 py-4">
            <p className="text-[length:var(--t-12)] text-muted-foreground">
              Could not load the switchboard.{error ? ` ${error}` : ""}
            </p>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => void load()}
              className="h-7 px-2.5 text-[length:var(--t-12)]"
            >
              Try again
            </Button>
          </div>
        ) : runs.length === 0 ? (
          <p className="px-4 py-5 text-[length:var(--t-12)] text-muted-foreground">
            {liveCalls > 0
              ? `${liveCalls} live ${liveCalls === 1 ? "call" : "calls"} on the switchboard, no background runs.`
              : "No background subagents have been started yet."}
          </p>
        ) : (
          <>
            <ul aria-label="Background subagents" className="divide-y divide-border/50">
              {visibleRuns.map((run) => (
                <SwitchboardRunRow
                  key={run.id}
                  run={run}
                  onCancel={(entry) => void handleCancel(entry)}
                  cancelling={cancellingId === run.id}
                />
              ))}
            </ul>
            {runs.length > visibleRuns.length && (
              <p className="border-t border-border/50 px-3.5 py-2 text-[length:var(--t-11)] text-muted-foreground">
                Showing {visibleRuns.length} of {runs.length} runs.
              </p>
            )}
          </>
        )}
      </div>

      {state === "ready" && liveCalls > 0 && (
        <p className="text-[length:var(--t-11)] text-muted-foreground">
          {liveCalls} live {liveCalls === 1 ? "call" : "calls"} on the switchboard.
        </p>
      )}

      {cancelError && (
        <p
          role="alert"
          className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-[length:var(--t-12)] text-destructive"
        >
          {cancelError}
        </p>
      )}

      <EventSwarmPanel />
    </section>
  );
}
