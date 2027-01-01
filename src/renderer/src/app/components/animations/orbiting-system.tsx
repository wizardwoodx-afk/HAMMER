"use client";

import type { CSSProperties, ReactNode } from "react";


import { cn } from "@/lib/utils";
import { useAppReducedMotion } from "@/lib/use-app-reduced-motion";

export interface OrbitingSystemProps {
  /** Number of orbiters (ignored when `items` is provided). */
  count?: number;
  /** Base orbit radius in px (default 34); each orbit adds 13px. */
  radius?: number;
  /** Custom orbiter nodes (e.g. lucide icons) — length overrides count. */
  items?: ReactNode[];
  /** Center glyph; defaults to a live-ringed dot. */
  children?: ReactNode;
  className?: string;
}

/**
 * Decorative orbital system — dashed ring traces plus counter-rotated bodies
 * riding the global `orbit` keyframes via a per-orbit `--orbit-r` custom
 * property (varying radius, speed, direction and phase).
 */
export function OrbitingSystem({ count = 3, radius = 34, items, children, className }: OrbitingSystemProps) {
  const reduced = useAppReducedMotion();
  const total = items?.length ?? Math.max(1, count);

  const orbits = Array.from({ length: total }, (_, i) => ({
    id: i,
    r: radius + i * 13,
    duration: 8 + i * 3.2,
    delay: -(i * 2.6),
    reverse: i % 2 === 1,
    angle: -90 + (i * 360) / total,
    node: items?.[i],
  }));

  const size = (radius + (total - 1) * 13) * 2 + 56;

  return (
    <div className={cn("relative", className)} style={{ width: size, height: size }}>
      <svg aria-hidden className="absolute inset-0 h-full w-full" viewBox={`0 0 ${size} ${size}`} fill="none">
        {orbits.map((orbit) => (
          <circle
            key={`ring-${orbit.id}`}
            cx={size / 2}
            cy={size / 2}
            r={orbit.r}
            stroke="var(--border)"
            strokeDasharray="2 7"
            opacity="0.55"
          />
        ))}
      </svg>

      <div className="absolute inset-0 flex items-center justify-center">
        {children ?? <span className="live-ring size-2 rounded-full bg-primary" />}
      </div>

      {orbits.map((orbit) => (
        <div key={`orbit-${orbit.id}`} className="pointer-events-none absolute inset-0 grid place-items-center">
          <div
            className="flex items-center justify-center"
            style={
              reduced
                ? { transform: `rotate(${orbit.angle}deg) translateX(${orbit.r}px) rotate(${-orbit.angle}deg)` }
                : ({
                    "--orbit-r": `${orbit.r}px`,
                    animationDuration: `${orbit.duration}s`,
                    animationDelay: `${orbit.delay}s`,
                    animationDirection: orbit.reverse ? "reverse" : "normal",
                  } as CSSProperties)
            }
          >
            {orbit.node ?? <span className="size-1.5 rounded-full bg-primary" />}
          </div>
        </div>
      ))}
    </div>
  );
}
