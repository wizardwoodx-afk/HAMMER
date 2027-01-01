"use client";

/* ============================================================================
   SOFT RADAR — the SelfImpulse activity spinner
   ----------------------------------------------------------------------------
   A 5×5 dot grid whose lit head sweeps clockwise around the square rings,
   leaving a fading trail, with the centre dot steady. One element per
   instance: a static 25-dot mask over a single rotating conic sweep, so a
   list of twenty running rows stays cheap. 1.8s loop; slows to 3.6s under
   the app's Reduced motion setting instead of freezing — a stopped spinner
   says nothing while work is in flight.
   ========================================================================= */

import type { CSSProperties } from "react";
import { cn } from "../../lib/utils";
import "./soft-radar.css";

export interface SoftRadarProps {
  /** Square box in px. 16 is the inline activity-spinner size. */
  size?: number;
  className?: string;
  style?: CSSProperties;
  /** Accessible name when the radar stands alone; omit beside a text label. */
  label?: string;
}

export function SoftRadar({ size = 16, className, style, label }: SoftRadarProps) {
  return (
    <span
      data-component="soft-radar"
      data-motion="essential"
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      className={cn("soft-radar text-muted-foreground", className)}
      style={{ width: size, height: size, ...style }}
    />
  );
}
