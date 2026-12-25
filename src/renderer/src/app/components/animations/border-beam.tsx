"use client";

import type { CSSProperties, ReactNode } from "react";


import { cn } from "@/lib/utils";
import { useAppReducedMotion } from "@/lib/use-app-reduced-motion";

export interface BorderBeamProps {
  /** Ring thickness in px (default 1.5). */
  thickness?: number;
  /** Full revolution time in seconds (default 6). */
  duration?: number;
  className?: string;
  children?: ReactNode;
}

/** Border-ring mask (padding-box xor) so only the outer `thickness` band shows. */
function ringMask(thickness: number): CSSProperties {
  return {
    padding: `${thickness}px`,
    WebkitMask: "linear-gradient(rgb(255 255 255) 0 0) content-box, linear-gradient(rgb(255 255 255) 0 0)",
    WebkitMaskComposite: "xor",
    mask: "linear-gradient(rgb(255 255 255) 0 0) content-box, linear-gradient(rgb(255 255 255) 0 0)",
    maskComposite: "exclude",
  };
}

/**
 * Wraps children in a rounded container; a molten conic beam travels the
 * border ring via the global `--border-angle` @property animation, over a
 * static hairline underlay.
 */
export function BorderBeam({ thickness = 1.5, duration = 6, className, children }: BorderBeamProps) {
  const reduced = useAppReducedMotion();

  return (
    <div className={cn("relative rounded-xl", className)}>
      {children}
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0 rounded-[inherit]"
        style={{ background: "var(--border)", ...ringMask(thickness) }}
      />
      <div
        aria-hidden
        className={cn("pointer-events-none absolute inset-0 rounded-[inherit]", !reduced && "animate-border-spin")}
        style={{
          background:
            "conic-gradient(from var(--border-angle), transparent 0 84%, var(--primary) 92%, transparent 100%)",
          animationDuration: `${duration}s`,
          ...ringMask(thickness),
        }}
      />
    </div>
  );
}
