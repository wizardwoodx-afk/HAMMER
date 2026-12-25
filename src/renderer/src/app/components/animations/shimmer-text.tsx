"use client";

import type { ReactNode } from "react";

import { cn } from "@/lib/utils";
import { useAppReducedMotion } from "@/lib/use-app-reduced-motion";

export interface ShimmerTextProps {
  as?: "span" | "div";
  /** Seconds per shine sweep (default 2.8). */
  durationSec?: number;
  className?: string;
  children?: ReactNode;
}

/**
 * Text with a diagonal molten shine sweeping through a gradient-clipped
 * foreground→primary→foreground ramp (rides the global `sheen` keyframes).
 */
export function ShimmerText({ as = "span", durationSec = 2.8, className, children }: ShimmerTextProps) {
  const reduced = useAppReducedMotion();
  const Comp = as;
  return (
    <Comp
      className={cn(
        !reduced && "animate-sheen bg-clip-text text-transparent",
        className,
      )}
      style={
        reduced
          ? undefined
          : {
              backgroundImage:
                "linear-gradient(100deg, var(--foreground) 38%, var(--primary) 50%, var(--foreground) 62%)",
              backgroundSize: "220% 100%",
              animationDuration: `${durationSec}s`,
            }
      }
    >
      {children}
    </Comp>
  );
}
