"use client";

import type { CSSProperties } from "react";

import { cn } from "@/lib/utils";
import { useAppReducedMotion } from "@/lib/use-app-reduced-motion";

/* ============================================================================
   GradientOrbit — a circular orbit with a conic-gradient comet riding it.
   ----------------------------------------------------------------------------
   A faint hairline track; a comet whose trail is a conic gradient sweeping
   through ring → warning → success hues, head bright and tail dissolving to
   nothing (whirl). A breathing core sits at the focus. The idle ornament
   for "the system is circling something".
   ========================================================================= */

export interface GradientOrbitProps {
  /** Orbit diameter in px. Default 64. */
  size?: number;
  /** Seconds per revolution. Default 6. */
  period?: number;
  className?: string;
  style?: CSSProperties;
}

export function GradientOrbit({
  size = 64,
  period = 6,
  className,
  style,
}: GradientOrbitProps) {
  const reduced = useAppReducedMotion();
  const cometWidth = Math.max(2, size * 0.05);

  return (
    <span
      role="img"
      aria-label="gradient orbit"
      className={cn("relative inline-block", className)}
      style={{ width: size, height: size, ...style }}
    >
      {/* the orbit track — a hairline */}
      <span className="absolute inset-0 rounded-full border border-border/80" />

      {/* the comet + trail — a conic gradient masked to an annulus */}
      <span
        className="absolute inset-0 block rounded-full"
        style={{
          background:
            "conic-gradient(from 0deg, transparent 0deg, color-mix(in oklch, var(--ring) 26%, transparent) 195deg, color-mix(in oklch, var(--warning) 55%, transparent) 312deg, var(--ring) 352deg, color-mix(in oklch, var(--success) 70%, transparent) 360deg)",
          ...(reduced
            ? { transform: "rotate(45deg)" }
            : { animation: `whirl ${period}s linear infinite` }),
          maskImage: `radial-gradient(farthest-side, transparent calc(100% - ${cometWidth}px), black calc(100% - ${cometWidth - 1}px))`,
          WebkitMaskImage: `radial-gradient(farthest-side, transparent calc(100% - ${cometWidth}px), black calc(100% - ${cometWidth - 1}px))`,
        }}
      />

      {/* the bloom behind the comet head — a soft glow riding the same clock */}
      {!reduced && (
        <span
          className="absolute inset-0 block rounded-full"
          style={{
            background:
              "conic-gradient(from 0deg, transparent 0deg 340deg, var(--accent-glow) 358deg, transparent 360deg)",
            animation: `whirl ${period}s linear infinite`,
            filter: `blur(${Math.max(1.5, size * 0.03)}px)`,
          }}
        />
      )}

      {/* the focus — a breathing core dot */}
      <span
        className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full"
        style={{
          width: Math.max(4, size * 0.11),
          height: Math.max(4, size * 0.11),
          background: "var(--primary)",
          boxShadow: "0 0 10px 1px var(--accent-glow)",
          ...(reduced ? null : { animation: "breathe 4.5s ease-in-out infinite" }),
        }}
      />
    </span>
  );
}
