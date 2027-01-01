"use client";



import { cn } from "@/lib/utils";
import { useAppReducedMotion } from "@/lib/use-app-reduced-motion";

export interface GridLinesProps {
  /** Enable the ultra-slow diagonal camera drift. */
  drift?: boolean;
  className?: string;
}

const CROSSES = [
  { left: "18%", top: "26%", delay: "0s" },
  { left: "71%", top: "18%", delay: "1.1s" },
  { left: "33%", top: "67%", delay: "2.2s" },
  { left: "82%", top: "73%", delay: "3.3s" },
] as const;

/**
 * Blueprint line grid (56px cells) with an ultra-slow seamless diagonal drift
 * (one full cell per loop) and pulsing crosshair registration marks.
 */
export function GridLines({ drift = true, className }: GridLinesProps) {
  const reduced = useAppReducedMotion();
  const drifting = drift && !reduced;

  return (
    <div
      aria-hidden
      className={cn(
        "pointer-events-none absolute inset-0 overflow-hidden",
        drifting && "animate-grid-drift",
        className,
      )}
      style={{
        backgroundImage:
          "linear-gradient(var(--grid-line) 1px, transparent 1px), linear-gradient(90deg, var(--grid-line) 1px, transparent 1px)",
        backgroundSize: "56px 56px",
        animationDuration: "30s",
      }}
    >
      {CROSSES.map((cross) => (
        <span
          key={`${cross.left}-${cross.top}`}
          className="animate-pulse-dot absolute block h-3 w-3"
          style={{ left: cross.left, top: cross.top, animationDuration: "4s", animationDelay: cross.delay }}
        >
          <span className="absolute left-1/2 top-0 h-full w-px -translate-x-1/2 bg-primary/50" />
          <span className="absolute left-0 top-1/2 h-px w-full -translate-y-1/2 bg-primary/50" />
        </span>
      ))}
    </div>
  );
}
