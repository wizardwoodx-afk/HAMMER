"use client";

import type { CSSProperties, ReactNode } from "react";

import { cn } from "@/lib/utils";
import { useAppReducedMotion } from "@/lib/use-app-reduced-motion";

/* ============================================================================
   GlassMorph — the frosted glass condensing on mount.
   ----------------------------------------------------------------------------
   Children arrive inside a pane of glass that is still cooling: the surface
   is blurred and 3.5% large, then resolves to focus and settles home
   (glass-settle) while the backdrop blur fades in through opacity. Remount
   (key change) to replay. Pair with `.os-glass-panel` styles on ancestors
   when the pane should keep its frost after landing.
   ========================================================================= */

export interface GlassMorphProps {
  children: ReactNode;
  className?: string;
  style?: CSSProperties;
  /** Seconds before the condensation begins. Default 0. */
  delay?: number;
  /** Seconds until fully condensed. Default 0.5. */
  duration?: number;
}

export function GlassMorph({
  children,
  className,
  style,
  delay = 0,
  duration = 0.5,
}: GlassMorphProps) {
  const reduced = useAppReducedMotion();

  return (
    <div
      className={cn("os-glass-panel rounded-2xl", className)}
      style={{
        ...style,
        ...(reduced
          ? { animation: `fade-in 0.24s var(--ease-smooth) ${delay}s both` }
          : {
              animation: `glass-settle ${duration}s var(--ease-smooth) ${delay}s both`,
              willChange: "transform, filter",
            }),
      }}
    >
      {children}
    </div>
  );
}
