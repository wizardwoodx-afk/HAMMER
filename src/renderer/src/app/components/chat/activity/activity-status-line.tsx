"use client";

import { useEffect, useState } from "react";
import { cn } from "@/lib/utils";
import { ACTIVITY_META } from "./activity-registry";
import type { ActivityKind } from "./activity-registry";
import { FadeGlowText } from "@/components/loaders/fade-glow-text";

/* ============================================================================
   SELFIMPULSE — CHAT ACTIVITY · activity status line
   ----------------------------------------------------------------------------
   The live "what the agent is doing" line — TEXT ONLY, per the global
   loader rule: the label arrives with the shared fade + purple glow (see
   loaders/fade-glow-text) and a mono clock rides beside it. No glyph, no
   ellipsis animation, no shimmer — the same language every loader speaks.
   Settled rows render the plain label and a static duration.
   ========================================================================= */

export interface ActivityStatusLineProps {
  kind: ActivityKind;
  /** overrides the ACTIVITY_META label */
  label?: string;
  /** epoch ms — when the activity began (drives the live clock) */
  startedAt?: number;
  /** OR a precomputed duration (settled turns) */
  elapsedMs?: number;
  /** default true — clock ticks every 300ms, label breathes */
  live?: boolean;
  className?: string;
}

/** "0.4s" → "12.3s" → "1:04" (s under a minute, m:ss above). */
export function formatElapsed(ms: number): string {
  const totalSec = Math.max(0, ms) / 1000;
  if (totalSec < 60) return `${totalSec.toFixed(1)}s`;
  const min = Math.floor(totalSec / 60);
  const sec = Math.floor(totalSec % 60);
  return `${min}:${String(sec).padStart(2, "0")}`;
}

/**
 * Live elapsed-ms clock. Ticks every 300ms while `live` (and startedAt is
 * known); returns undefined otherwise. The first render is hydration-stable
 * (it seeds from startedAt, not Date.now, so server and client agree).
 */
export function useLiveElapsed(
  startedAt: number | undefined,
  live: boolean,
): number | undefined {
  const [now, setNow] = useState<number>(() => startedAt ?? 0);

  useEffect(() => {
    if (!live || startedAt === undefined) return;
    /* prime the clock on the next tick (async — no cascading render),
       then keep it ticking every 300ms */
    const prime = window.setTimeout(() => setNow(Date.now()), 0);
    const id = window.setInterval(() => setNow(Date.now()), 300);
    return () => {
      window.clearTimeout(prime);
      window.clearInterval(id);
    };
  }, [live, startedAt]);

  return live && startedAt !== undefined
    ? Math.max(0, now - startedAt)
    : undefined;
}

export function ActivityStatusLine({
  kind,
  label,
  startedAt,
  elapsedMs,
  live = true,
  className,
}: ActivityStatusLineProps) {
  const text = label ?? ACTIVITY_META[kind].label;
  const liveElapsed = useLiveElapsed(startedAt, live);
  const elapsed = live ? liveElapsed : elapsedMs;

  return (
    <span
      className={cn(
        "inline-flex w-fit items-center gap-1.5 text-[length:var(--t-12)]",
        live ? "text-foreground/85" : "text-muted-foreground",
        className,
      )}
    >
      {live ? (
        <FadeGlowText text={text} className="whitespace-nowrap" />
      ) : (
        <span className="whitespace-nowrap">{text}</span>
      )}
      {elapsed !== undefined && (
        <span className="shrink-0 pl-0.5 font-mono text-[length:var(--t-11)] tabular-nums text-muted-foreground">
          {formatElapsed(elapsed)}
        </span>
      )}
    </span>
  );
}
