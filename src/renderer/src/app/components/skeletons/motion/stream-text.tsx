"use client";

import type { CSSProperties, HTMLAttributes } from "react";
import { cn } from "@/lib/utils";
import { jitterStyle } from "./jitter";
import { useBoneMotion } from "./motion-context";

/* ============================================================================
   StreamText — a line that is still being written.
   ----------------------------------------------------------------------------
   A text-width bone with a bright hairline caret breathing at its right edge
   (1.14s hard-step blink — the rhythm of an insertion point, not a fade).
   Use it wherever the real UI will stream content token by token: message
   drafts, terminal echoes, note bodies. The eye reads "still forming," not
   "waiting."
   ========================================================================= */

export interface StreamTextProps extends HTMLAttributes<HTMLDivElement> {
  /** stable identity for the detune engine */
  seed?: string;
  /** base duration of the underlying tide sweep, seconds (default 3.4) */
  duration?: number;
  /** organic desync for the sweep; the caret always keeps typing time */
  living?: boolean;
}

export function StreamText({
  seed = "stream-text",
  duration = 3.4,
  living = true,
  className,
  style,
  children,
  "aria-hidden": ariaHidden = true,
  ...props
}: StreamTextProps) {
  const motionOn = useBoneMotion();
  const clock: CSSProperties = living && motionOn
    ? jitterStyle(seed, { duration, delay: 0, amount: 0.2, span: 0.3 })
    : { "--bone-d": `${duration}s`, animationDelay: "0s" };

  return (
    <div
      data-slot="skeleton-text"
      aria-hidden={ariaHidden}
      className={cn(
        "os-bone relative overflow-hidden",
        motionOn && "bone-tide",
        className
      )}
      style={{ backgroundColor: "var(--skeleton-base)", ...clock, ...style }}
      {...props}
    >
      {children}
      {/* the caret — a thin bright edge typing at the line's end */}
      {motionOn && <span aria-hidden className="bone-caret" />}
    </div>
  );
}
