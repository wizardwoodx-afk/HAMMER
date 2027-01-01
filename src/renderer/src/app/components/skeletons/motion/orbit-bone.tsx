"use client";

import type { CSSProperties, HTMLAttributes } from "react";
import { cn } from "@/lib/utils";
import { jitterStyle } from "./jitter";
import { useBoneMotion } from "./motion-context";

/* ============================================================================
   OrbitBone — a round bone with a satellite.
   ----------------------------------------------------------------------------
   A small bright moon circles a circular bone on a slow, slightly detuned
   orbit (≈6.4s ± swing). Where PulseRings says "connecting," OrbitBone says
   "working — something circles this identity." For avatar wells, profile
   chips, agent portraits: the moon is a 22% satellite riding the rim with a
   soft 6px halo. It counter-rotates so it never appears to slide.
   ========================================================================= */

export interface OrbitBoneProps extends HTMLAttributes<HTMLDivElement> {
  /** stable identity for the detune engine */
  seed?: string;
  /** base orbit period, seconds (default 6.4) */
  duration?: number;
  /** organic desync on/off — default ON */
  living?: boolean;
  /** show the inner bone fill too (default true) */
  fill?: boolean;
}

export function OrbitBone({
  seed = "orbit-bone",
  duration = 6.4,
  living = true,
  fill = true,
  className,
  style,
  children,
  "aria-hidden": ariaHidden = true,
  ...props
}: OrbitBoneProps) {
  const motionOn = useBoneMotion();
  const clock: CSSProperties = living && motionOn
    ? jitterStyle(seed, { duration, delay: 0, amount: 0.26, span: 0.3 })
    : { "--bone-d": `${duration}s`, animationDelay: "0s" };

  return (
    <div
      data-slot="skeleton-media"
      aria-hidden={ariaHidden}
      className={cn("relative shrink-0", className)}
      style={style}
      {...props}
    >
      {children}
      {fill && (
        <div
          aria-hidden
          className="os-bone absolute inset-0 rounded-full bg-[var(--skeleton-base)]"
        />
      )}
      {/* the satellite — orbit radius tuned to ride just inside the rim */}
      {motionOn && (
        <span
          aria-hidden
          className="bone-moon"
          style={{ ...clock, ["--orbit-r" as string]: "40%" }}
        />
      )}
    </div>
  );
}
