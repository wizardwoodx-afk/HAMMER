"use client";

import { useId } from "react";


import { cn } from "@/lib/utils";
import { useAppReducedMotion } from "@/lib/use-app-reduced-motion";

export interface AnimatedBeamPoints {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export interface AnimatedBeamProps {
  /** Raw SVG path (`d`). Takes precedence over `points`. */
  path?: string;
  /** Endpoints in the component's 200×120 coordinate space. */
  points?: AnimatedBeamPoints;
  className?: string;
}

const VIEW_W = 200;
const VIEW_H = 120;

function curveFromPoints({ x1, y1, x2, y2 }: AnimatedBeamPoints): string {
  const bend = Math.abs(x2 - x1) * 0.55;
  return `M ${x1} ${y1} C ${x1 + bend} ${y1}, ${x2 - bend} ${y2}, ${x2} ${y2}`;
}

/**
 * SVG conduit with three gradient pulses traveling the path via SMIL
 * `animateMotion` (zero JS per frame) over a flowing dash overlay.
 */
export function AnimatedBeam({ path, points, className }: AnimatedBeamProps) {
  const reduced = useAppReducedMotion();
  const gradientId = useId();
  const d = path ?? curveFromPoints(points ?? { x1: 8, y1: 60, x2: 192, y2: 60 });

  return (
    <div aria-hidden className={cn("pointer-events-none absolute inset-0", className)}>
      <svg className="h-full w-full" viewBox={`0 0 ${VIEW_W} ${VIEW_H}`} fill="none">
        <defs>
          <linearGradient id={gradientId} x1="0" y1="0" x2="1" y2="0">
            <stop offset="0%" stopColor="var(--primary)" stopOpacity="0" />
            <stop offset="50%" stopColor="var(--primary)" />
            <stop offset="100%" stopColor="var(--primary)" stopOpacity="0" />
          </linearGradient>
        </defs>
        <path d={d} stroke="var(--border)" strokeWidth="1.5" />
        <path
          d={d}
          stroke="var(--primary)"
          strokeWidth="1"
          strokeDasharray="4 12"
          opacity="0.45"
          className={cn(!reduced && "animate-dash-flow")}
        />
        {!reduced &&
          [0, 1, 2].map((i) => (
            <circle key={i} r="3" fill={`url(#${gradientId})`}>
              <animateMotion dur="3s" begin={`${i}s`} repeatCount="indefinite" path={d} />
            </circle>
          ))}
      </svg>
    </div>
  );
}
