"use client";

import type { HTMLAttributes } from "react";
import { cn } from "@/lib/utils";
import { boneHash, organic } from "./motion/jitter";
import { useBoneMotion } from "./motion/motion-context";
import "./bone-motion.css";

/* ============================================================================
   ShimmerBone — the one primitive every skeleton composite is built from.
   ----------------------------------------------------------------------------
   One calm law for every bone: the fill breathes 1 → 0.55 → 1 on a 1.8s
   ease-in-out loop (`bone-calm` in globals.css). No sweeps, orbits, ripples or
   travelling packets — a skeleton is a quiet placeholder, not a light show.
   The seed only offsets the phase by a fraction of a second (≤ staggerSpan)
   so a group of bones reads as one surface. Under reduced motion the bone is
   a static fill.

   `variant` and `speed` remain in the prop contract so existing call sites
   keep compiling; every value now resolves to the same calm breathe.
   ========================================================================= */

export type ShimmerBoneVariant =
  | "wave"
  | "pulse"
  | "sheen"
  | "breathe"
  | "drift"
  | "blink"
  | "tide"
  | "cascade"
  | "signal";

export interface ShimmerBoneProps extends HTMLAttributes<HTMLDivElement> {
  variant?: ShimmerBoneVariant;
  speed?: "slow" | "normal" | "fast";
  /** extra stagger on top of the seed's phase offset, seconds */
  delay?: number;
  /** corner style */
  rounded?: "sm" | "md" | "lg" | "full";
  /** stable identity for the phase offset. identical seeds → identical
      motion (hydration-safe). omitted → derived from the bone's own shape. */
  seed?: string;
  /** phase offset on/off. default ON */
  living?: boolean;
  /** kept for call-site compatibility; the calm rhythm is fixed */
  detuneAmount?: number;
  /** ceiling for the seed's phase offset, seconds. default 0.12 */
  staggerSpan?: number;
}

/** the radius law — bones are SHARP: text lines carry a 2px edge, bigger
    blocks 4px, so every bone reads as a precise bar — never a floating
    capsule. Only true circles (dots, avatars) keep the full curve. */
const ROUNDED: Record<NonNullable<ShimmerBoneProps["rounded"]>, string> = {
  sm: "rounded-[2px]",
  md: "rounded-[4px]",
  lg: "rounded-lg",
  full: "rounded-full",
};

/* the same hash the clock uses, exposed so composites can derive stable
   per-child seeds without importing the engine */
export function boneIdentity(...parts: (string | number)[]): number {
  return boneHash(parts.join(":"));
}

export function ShimmerBone({
  variant: _variant = "wave",
  speed: _speed = "normal",
  delay = 0,
  rounded = "md",
  seed,
  living = true,
  detuneAmount: _detuneAmount = 0.18,
  staggerSpan = 0.12,
  className,
  style,
  children,
  "aria-hidden": ariaHidden = true,
  ...props
}: ShimmerBoneProps) {
  const motionOn = useBoneMotion();

  if (!motionOn) {
    return (
      <div
        data-component="shimmer-bone"
        aria-hidden={ariaHidden}
        className={cn("os-bone bg-[var(--skeleton-base)]", ROUNDED[rounded], className)}
        style={style}
        {...props}
      >
        {children}
      </div>
    );
  }

  const identity = seed ?? `${className ?? ""}|${rounded}|${delay}`;
  const offset = living
    ? organic(identity, { span: Math.min(Math.max(staggerSpan, 0), 0.12) })
    : 0;

  return (
    <div
      data-component="shimmer-bone"
      aria-hidden={ariaHidden}
      className={cn(
        "os-bone bone-calm bg-[var(--skeleton-base)]",
        ROUNDED[rounded],
        className,
      )}
      style={{
        ...style,
        animationDelay: `${Math.round((delay + offset) * 100) / 100}s`,
      }}
      {...props}
    >
      {children}
    </div>
  );
}
