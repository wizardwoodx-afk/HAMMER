"use client";

import type { CSSProperties, ReactNode } from "react";

import { cn } from "@/lib/utils";
import { useAppReducedMotion } from "@/lib/use-app-reduced-motion";

/* ============================================================================
   DepthFloat — the hero object drift.
   ----------------------------------------------------------------------------
   Children ride a slow 3D float — translateY with micro rotateX/rotateY —
   while a three-layer shadow breathes in sync (depth-float + depth-shadow,
   same clock): tight when the object sits, soft and wide when it rises.
   Wrap the one hero artifact per view. Pair with a perspective on an
   ancestor for the full effect.
   ========================================================================= */

export interface DepthFloatProps {
  children: ReactNode;
  className?: string;
  style?: CSSProperties;
  /** Seconds per drift cycle. Default 7. */
  period?: number;
}

export function DepthFloat({
  children,
  className,
  style,
  period = 7,
}: DepthFloatProps) {
  const reduced = useAppReducedMotion();

  return (
    <span
      className={cn("relative inline-block", className)}
      style={{ ...style, transformStyle: "preserve-3d" }}
    >
      <span
        className="block will-change-transform"
        style={{
          ...(reduced
            ? /* reduced: still elevated — a resting hero keeps its shadow */
              { boxShadow: "0 2px 4px oklch(0 0 0 / 0.2), 0 12px 24px -8px oklch(0 0 0 / 0.22), 0 28px 56px -18px oklch(0 0 0 / 0.26)" }
            : {
                animation: `depth-float ${period}s ease-in-out infinite, depth-shadow ${period}s ease-in-out infinite`,
                transformOrigin: "center",
              }),
        }}
      >
        {children}
      </span>
    </span>
  );
}
