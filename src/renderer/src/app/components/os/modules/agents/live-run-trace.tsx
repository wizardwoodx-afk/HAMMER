"use client";

/* ============================================================================
   LIVE RUN TRACE — an agent run streaming into the workforce panel.
   History loads through coworkAgentTrace; from there the engine's mirrored
   events arrive live over coworkRunSubscribe/onCoworkRunEvent and append
   in seq order. Chat-mode sessions have no engine record — the trace says
   so honestly instead of inventing steps.
   ========================================================================= */

import { useEffect, useRef, useState } from "react";
import type { CoWorkTraceEvent } from "@shared/coworkEngine";
import { cn } from "@/lib/utils";

function clockOf(iso: string): string {
  const d = new Date(iso);
  return Number.isFinite(d.getTime())
    ? d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit" })
    : "";
}

export function LiveRunTrace({ taskId, title }: { taskId: string; title: string }) {
  const [events, setEvents] = useState<CoWorkTraceEvent[]>([]);
  const [live, setLive] = useState(false);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    let cancelled = false;
    const api = window.selfimpulse;
    if (!api?.coworkAgentTrace) return;
    void api
      .coworkAgentTrace({ taskId })
      .then((initial) => {
        if (!cancelled) setEvents(initial.slice(-120));
      })
      .catch(() => undefined);
    void api.coworkRunSubscribe?.(taskId)?.catch(() => undefined);
    const off = api.onCoworkRunEvent?.((view) => {
      if (view.taskId !== taskId) return;
      setLive(true);
      setEvents((prev) => {
        if (prev.some((e) => e.seq === view.seq)) return prev;
        const next = [...prev, view];
        return next.length > 160 ? next.slice(-160) : next;
      });
    });
    return () => {
      cancelled = true;
      off?.();
    };
  }, [taskId]);

  useEffect(() => {
    const node = scrollRef.current;
    if (node) node.scrollTop = node.scrollHeight;
  }, [events.length]);

  return (
    <div className="rounded-lg border border-border bg-background p-3">
      <div className="flex items-center gap-2">
        <span className="min-w-0 flex-1 truncate text-[length:var(--t-12)] font-medium text-foreground">
          {title}
        </span>
        <span
          className={cn(
            "shrink-0 rounded-full border px-2 py-0.5 font-mono text-[length:var(--t-11)]",
            live
              ? "border-ring/35 bg-ring/10 text-ring"
              : "border-border bg-secondary/40 text-muted-foreground",
          )}
        >
          {live ? "streaming" : "history"}
        </span>
      </div>
      <div ref={scrollRef} className="scrollbar-minimal mt-2 max-h-56 space-y-1 overflow-y-auto pr-1">
        {events.length === 0 ? (
          <p className="text-[length:var(--t-12)] text-muted-foreground">
            No run events yet — this session's engine steps will stream here live.
          </p>
        ) : (
          events.map((event) => (
            <div key={event.seq} className="flex items-baseline gap-2 text-[length:var(--t-12)]">
              <span className="shrink-0 font-mono text-[length:var(--t-11)] tabular-nums text-muted-foreground">
                {clockOf(event.at)}
              </span>
              <span className="min-w-0 flex-1">
                <span className="font-medium text-foreground">{event.summary}</span>
                {event.detail && (
                  <span className="block truncate text-muted-foreground">{event.detail}</span>
                )}
              </span>
              <span className="shrink-0 font-mono text-[length:var(--t-11)] text-muted-foreground">
                #{event.seq}
              </span>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
