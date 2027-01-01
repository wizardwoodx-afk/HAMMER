"use client";

import { useEffect, useState } from "react";
import { cn } from "@/lib/utils";
import { useAppReducedMotion } from "@/lib/use-app-reduced-motion";

/* ============================================================================
   TextFadeSwap — a word leaving, then the next one arriving.
   The outgoing text fades out and lifts 3px; when it has left, the incoming
   text takes its place and settles back. One element is on stage at a time
   (no overlap, no layout jump from two words sharing a line).
   Reduced motion keeps the opacity crossfade and drops the travel.
   Use for: phase labels, status words, counters that rename themselves.
   ========================================================================= */

/** One swap's clock: the leave lasts this long, then the new text settles. */
export const TEXT_SWAP_MS = 150;

/**
 * The classes one swap state wears. Exported so the reduced-motion branch is
 * testable without reading animated inline styles.
 */
export function textSwapClasses(leaving: boolean, reduced: boolean): string {
  if (!leaving) return "";
  return reduced ? "opacity-0" : "-translate-y-[3px] opacity-0";
}

export interface TextFadeSwapProps {
  /** The current word; changing it runs the swap. */
  text: string;
  /** Announce the change politely (for a status line that renames itself). */
  announce?: boolean;
  className?: string;
}

export function TextFadeSwap({ text, announce = false, className }: TextFadeSwapProps) {
  const reduceMotion = useAppReducedMotion();
  const [shown, setShown] = useState(text);
  const [leaving, setLeaving] = useState(false);

  useEffect(() => {
    if (text === shown) return;
    setLeaving(true);
    const timer = window.setTimeout(
      () => {
        setShown(text);
        setLeaving(false);
      },
      reduceMotion ? 0 : TEXT_SWAP_MS,
    );
    return () => window.clearTimeout(timer);
  }, [text, shown, reduceMotion]);

  return (
    <span
      className={cn("inline-flex min-w-0 items-baseline", className)}
      aria-live={announce ? "polite" : undefined}
    >
      <span
        className={cn(
          "inline-block min-w-0 truncate transition-[opacity,transform] duration-150 ease-out",
          reduceMotion && "transition-none",
          textSwapClasses(leaving, reduceMotion),
        )}
      >
        {shown}
      </span>
    </span>
  );
}
