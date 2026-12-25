"use client";

import type { CSSProperties, HTMLAttributes } from "react";
import { cn } from "@/lib/utils";
import { jitterStyle } from "./jitter";
import { useBoneMotion } from "./motion-context";

/* ============================================================================
   LivingBone — the hero treatment.
   ----------------------------------------------------------------------------
   For the one bone in a room that matters: display numbers, big avatars,
   headline bars. A wide warm aurora band breathes across the bone on a slow
   detuned clock (≈4.6s ± swing), riding a base fill that carries the
   dimensional os-bone edge. Where ShimmerBone's sheen reads as "scanning,"
   the aurora reads as "glowing from within" — the difference between a
   photocopier and a sunrise.
   ========================================================================= */

export interface LivingBoneProps extends HTMLAttributes<HTMLDivElement> {
  /** stable identity for the detune engine (see ./jitter.ts) */
  seed?: string;
  /** base duration in seconds before detuning (default 4.6) */
  duration?: number;
  /** organic desync on/off — default ON */
  living?: boolean;
}

export function LivingBone({
  seed = "living-bone",
  duration = 4.6,
  living = true,
  className,
  style,
  children,
  "aria-hidden": ariaHidden = true,
  ...props
}: LivingBoneProps) {
  const motionOn = useBoneMotion();
  const clock: CSSProperties = living && motionOn
    ? jitterStyle(seed, { duration, delay: 0, amount: 0.22, span: 0.18 })
    : { "--bone-d": `${duration}s`, animationDelay: "0s" };
  /* the glare rides a co-prime period — the glint and the aurora beneath
     it never land on the same beat, so the hero bone never repeats itself */
  const glarePeriod = duration * 1.59;

  return (
    <div
      data-slot="skeleton-hero"
      aria-hidden={ariaHidden}
      className={cn("os-bone relative overflow-hidden", motionOn && "bone-aurora", className)}
      style={{ ...clock, ...style }}
      {...props}
    >
      {children}
      {motionOn && (
        <span
          aria-hidden
          className="bone-glare"
          style={{ ["--glare-d" as string]: `${glarePeriod.toFixed(2)}s` }}
        />
      )}
    </div>
  );
}
