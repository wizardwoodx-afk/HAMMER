"use client";

import { useCallback, useEffect, useState } from "react";
import { CircleDot, Cpu } from '@/components/ui/icons';
import { useBootData } from "@/lib/stores/os-boot-store";
import { useSelfImpulse } from "@/lib/stores/os-store";
import { useWindowStore } from "@/lib/stores/window-store";
import { isLive, useWorkRuns } from "@/lib/work-record";
import { cn } from "@/lib/utils";

/* ============================================================================
   SELFIMPULSE — Status bar
   The 32px line under everything: the version, a problem when there is one,
   and the live telemetry that actually exists. Counts appear only when they are nonzero
   and open their module; a quiet count is no count at all. The db health
   check runs exactly once on mount and speaks only when it fails, no polling: a status line reports, it doesn't nag.
   ========================================================================= */

/** What the one-shot health probe learned about the dynamic store. */
type DbHealth = "checking" | "ok" | "down";

export function StatusBar() {
  const data = useBootData();
  const setModule = useSelfImpulse((s) => s.setModule);
  const [dbHealth, setDbHealth] = useState<DbHealth>("checking");

  /* ——— one health probe on mount: green or muted, never a polling loop.
         The real source is the engine's own status over the desktop bridge.
         A failed probe is retryable from the bar itself — a backend that
         was merely slow at launch must not read "unreachable" forever. ——— */
  const probe = useCallback(async () => {
    const api = window.selfimpulse;
    if (!api || typeof api.listTasks !== "function") {
      setDbHealth("down");
      return;
    }
    setDbHealth("checking");
    try {
      /* a real round trip to the dynamic store (tasks live there), not a
         proxy through the engine's lifecycle state: internal mode answers
         even while the execution engine reports itself stopped */
      await api.listTasks();
      setDbHealth("ok");
    } catch {
      setDbHealth("down");
    }
  }, []);

  useEffect(() => {
    void probe();
  }, [probe]);

  const live = useWorkRuns().runs.filter(isLive).length;
  const computers = data.computers.filter((c) => c.status === "running").length;

  /* the bar is there when it has something to say; the version lives in
     Settings, General */
  if (dbHealth !== "down" && live === 0 && computers === 0) return null;

  return (
    <footer
      role="contentinfo"
      className="relative z-10 flex h-8 shrink-0 items-center gap-3 px-4 text-[length:var(--t-11)] text-muted-foreground"
    >
      {dbHealth === "down" && (
        <button
          type="button"
          onClick={() => void probe()}
          className="flex min-h-7 items-center gap-1.5 rounded-[var(--shape-control)] px-1.5 text-warning transition-[background-color,color,transform] duration-150 ease-out hover:bg-accent/60 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30 active:scale-[0.97]"
        >
          <span className="size-1.5 rounded-full bg-warning" aria-hidden />
          Saved chats can&apos;t be reached. Try again
        </button>
      )}

      <div className="flex-1" />

      {/* telemetry: only a real, nonzero count earns a seat — and every
          seat opens its module */}
      {live > 0 && (
        <button
          type="button"
          onClick={() => {
            useWindowStore.getState().setWindowsMode(false);
            setModule("live");
          }}
          aria-label={`Open Live: ${live} working`}
          title="See who is working"
          className="hidden min-h-7 items-center gap-1.5 rounded-[var(--shape-control)] px-1.5 py-0.5 transition-[background-color,color,transform] duration-150 ease-out hover:bg-accent/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30 active:scale-[0.97] md:flex"
        >
          <CircleDot className="size-3 text-ring" strokeWidth={1.8} aria-hidden />
          <span className="tabular-nums">
            {live} working
          </span>
        </button>
      )}
      {computers > 0 && (
        <button
          type="button"
          onClick={() => {
            useWindowStore.getState().setWindowsMode(false);
            setModule("computer");
          }}
          aria-label={`Open computer fleet — ${computers} running`}
          title="Open computer fleet"
          className="hidden min-h-7 items-center gap-1.5 rounded-[var(--shape-control)] px-1.5 py-0.5 transition-[background-color,color,transform] duration-150 ease-out hover:bg-accent/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30 active:scale-[0.97] md:flex"
        >
          <Cpu className="size-3" strokeWidth={1.6} aria-hidden />
          <span className="tabular-nums">
            {computers} computer{computers === 1 ? "" : "s"}
          </span>
        </button>
      )}
    </footer>
  );
}

/* ——— thin inline sparkline used by several modules ——— */

export function Sparkline({
  values,
  className,
  stroke = "currentColor",
  width = 72,
  height = 20,
}: {
  values: number[];
  className?: string;
  stroke?: string;
  width?: number;
  height?: number;
}) {
  if (values.length < 2) return null;
  const max = Math.max(...values);
  const min = Math.min(...values);
  const span = max - min || 1;
  const pts = values.map((v, i) => {
    const x = (i / (values.length - 1)) * width;
    const y = height - ((v - min) / span) * (height - 2) - 1;
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });
  return (
    <svg
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      className={cn("overflow-visible", className)}
      aria-hidden
    >
      <polyline
        points={pts.join(" ")}
        fill="none"
        stroke={stroke}
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
