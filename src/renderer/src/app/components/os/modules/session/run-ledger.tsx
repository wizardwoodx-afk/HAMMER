"use client";

import { useEffect, useState, type ReactNode } from "react";
import { CircleAlert, CircleCheck } from "@/components/ui/icons";
import { SoftRadar } from "@/components/loaders/soft-radar";
import { cn } from "@/lib/utils";

/* ============================================================================
   SESSION MODULE — run ledger
   ----------------------------------------------------------------------------
   The run is the interface: every agent turn's steps (notes, reasoning,
   tool calls) sit on one continuous 1px rail with one node per step. Node
   shape and the status word carry the state — never colour alone:
     done     outlined check
     running  the soft radar sweep, label shimmers (.shine-text)
     error    alert circle, row stays open with what failed
   Geometry lives in globals.css (.run-ledger / .ledger-row): rail at x=7,
   16px node slot, 28px row height, text starts at x=24.
   ========================================================================= */

export type LedgerStatus = "done" | "running" | "error";

const STATUS_WORD: Record<LedgerStatus, string> = {
  done: "Done",
  running: "Running",
  error: "Failed",
};

export function LedgerNode({
  status,
  label,
}: {
  status: LedgerStatus;
  /** overrides the default status word for screen readers */
  label?: string;
}) {
  const word = label ?? STATUS_WORD[status];
  return (
    <span className="ledger-node">
      <span className="ledger-node-mask">
        {status === "running" ? (
          <SoftRadar size={14} className="text-[var(--live)]" label={word} />
        ) : status === "error" ? (
          <CircleAlert
            className="size-3.5 text-destructive"
            strokeWidth={1.9}
            role="img"
            aria-label={word}
          />
        ) : (
          <CircleCheck
            className="size-3.5 text-success/85"
            strokeWidth={1.8}
            role="img"
            aria-label={word}
          />
        )}
      </span>
    </span>
  );
}

export function LedgerRow({
  status,
  statusLabel,
  className,
  children,
}: {
  status: LedgerStatus;
  statusLabel?: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={cn("ledger-row", className)}>
      <LedgerNode status={status} label={statusLabel} />
      <div className="ledger-body">{children}</div>
    </div>
  );
}

/** The one phase word a ledger row speaks: live wording ("Searching the
    web…") while the step runs, settled wording ("Searched the web") after,
    destructive when it failed. Same slot, same size, so the row never
    shifts between states. */
export function PhaseWord({
  active,
  live,
  past,
  error = false,
  className,
}: {
  active: boolean;
  live: string;
  past: string;
  error?: boolean;
  className?: string;
}) {
  return (
    <span
      className={cn(
        "shrink-0 text-[length:var(--t-12)] font-medium",
        active
          ? "shine-text text-foreground"
          : error
            ? "text-destructive"
            : "text-foreground/80",
        className,
      )}
    >
      {active ? `${live}…` : past}
    </span>
  );
}

/* the rail only draws between two or more rows — a single step needs no line */
export function RunLedger({
  rows,
  className,
  children,
}: {
  rows: number;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div
      className={cn("run-ledger", className)}
      data-single={rows < 2 ? "true" : undefined}
    >
      {children}
    </div>
  );
}

/** Seconds since the turn began, ticking once a second while active.
    0 until `minMs` (default 3s) has passed — a wait under 3s gets no timer. */
export function useElapsedSeconds(
  startedAt: string | undefined,
  active: boolean,
  minMs = 3000,
): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [active]);
  if (!active || !startedAt) return 0;
  const started = new Date(startedAt).getTime();
  if (!Number.isFinite(started)) return 0;
  const elapsed = now - started;
  return elapsed >= minMs ? Math.floor(elapsed / 1000) : 0;
}
