"use client";

import type { CSSProperties, ReactNode } from "react";

import { cn } from "@/lib/utils";
import { useAppReducedMotion } from "@/lib/use-app-reduced-motion";

/* ============================================================================
   ElasticPop — the elastic arrival.
   ----------------------------------------------------------------------------
   Children scale in from 0.6 on a real elastic curve
   (cubic-bezier(.34,1.56,.64,1)) with the settle wobble baked into the
   keyframes — one overshoot, one undershoot, a whisper of correction, home.
   Remount (key change) to replay. For things that should land like they
   have mass.
   ========================================================================= */

export interface ElasticPopProps {
  children: ReactNode;
  className?: string;
  style?: CSSProperties;
  /** Seconds before the pop begins. Default 0. */
  delay?: number;
  /** Total pop duration in seconds. Default 0.72. */
  duration?: number;
  as?: "span" | "div";
}

export function ElasticPop({
  children,
  className,
  style,
  delay = 0,
  duration = 0.72,
  as = "span",
}: ElasticPopProps) {
  const reduced = useAppReducedMotion();
  const Tag = as;

  return (
    <Tag
      className={cn("inline-block", className)}
      style={{
        ...style,
        ...(reduced
          ? { animation: `fade-in 0.3s var(--ease-smooth) ${delay}s both` }
          : {
              animation: `fade-in ${duration}s var(--ease-smooth) ${delay}s both`,
              transformOrigin: "center",
              willChange: "transform",
            }),
      }}
    >
      {children}
    </Tag>
  );
}
