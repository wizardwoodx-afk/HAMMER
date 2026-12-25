"use client";

import type { CSSProperties, ReactNode } from "react";

import { cn } from "@/lib/utils";
import { useAppReducedMotion } from "@/lib/use-app-reduced-motion";

/* ============================================================================
   CurtainReveal — children revealed by a sweeping mask.
   ----------------------------------------------------------------------------
   A clip-path inset wipe (curtain-open) pulls the stage open along the
   shared-axis glide, while a light band rides the leading edge
   (curtain-glint) on the same clock — the curtain isn't cut, it's drawn.
   Remount (key change) to replay. Use for section entrances.
   ========================================================================= */

export interface CurtainRevealProps {
  children: ReactNode;
  className?: string;
  style?: CSSProperties;
  /** Seconds before the curtain draws. Default 0. */
  delay?: number;
  /** Seconds of the sweep. Default 0.64. */
  duration?: number;
  /** Show the light band riding the edge. Default true. */
  glint?: boolean;
}

export function CurtainReveal({
  children,
  className,
  style,
  delay = 0,
  duration = 0.64,
  glint = true,
}: CurtainRevealProps) {
  const reduced = useAppReducedMotion();

  return (
    <div className={cn("relative", className)} style={style}>
      <div
        style={
          reduced
            ? { animation: `fade-in 0.3s var(--ease-smooth) ${delay}s both` }
            : { animation: `curtain-open ${duration}s var(--ease-glide) ${delay}s both` }
        }
      >
        {children}
      </div>

      {/* the glint — a light band riding the leading edge of the wipe */}
      {glint && !reduced && (
        <span
          aria-hidden
          className="pointer-events-none absolute inset-y-0 left-0 block w-[18%] rounded-full"
          style={{
            background:
              "linear-gradient(90deg, transparent, color-mix(in oklch, var(--foreground) 22%, transparent), transparent)",
            animation: `curtain-glint ${duration}s var(--ease-glide) ${delay}s both`,
          }}
        />
      )}
    </div>
  );
}
