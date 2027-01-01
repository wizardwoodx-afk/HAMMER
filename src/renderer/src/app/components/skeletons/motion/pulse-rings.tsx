"use client";

import type { CSSProperties, HTMLAttributes } from "react";
import { cn } from "@/lib/utils";
import { jitterStyle } from "./jitter";
import { useBoneMotion } from "./motion-context";

/* ============================================================================
   PulseRings — a round bone that breathes outward.
   ----------------------------------------------------------------------------
   Two concentric rings ripple from behind a circular bone, one chasing the
   other half a beat behind — the universal sign language for "a presence is
   coming online." For avatars, status dots, live-session badges. The rings
   are whisper-thin (1px, 16% foreground) so the effect reads as breath, not
   as sonar.
   ========================================================================= */

export interface PulseRingsProps extends HTMLAttributes<HTMLDivElement> {
  /** stable identity for the detune engine */
  seed?: string;
  /** base ripple period, seconds (default 2.8) */
  duration?: number;
  /** organic desync on/off — default ON */
  living?: boolean;
  /** show the inner bone fill too (default true) */
  fill?: boolean;
}

export function PulseRings({
  seed = "pulse-rings",
  duration = 2.8,
  living = true,
  fill = true,
  className,
  style,
  children,
  ...props
}: PulseRingsProps) {
  const motionOn = useBoneMotion();
  const clockA: CSSProperties = living && motionOn
    ? jitterStyle(`${seed}:a`, { duration, delay: 0, amount: 0.22, span: 0.24 })
    : { "--bone-d": `${duration}s`, animationDelay: "0s" };
  const clockB: CSSProperties = living && motionOn
    ? jitterStyle(`${seed}:b`, {
        duration,
        delay: duration * 0.42,
        amount: 0.22,
        span: 0.24,
      })
    : { "--bone-d": `${duration}s`, animationDelay: `${duration * 0.42}s` };

  return (
    <div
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
      {/* ring A leads, ring B follows half a beat behind */}
      {motionOn && (
        <>
          <span aria-hidden className="bone-ripple" style={clockA} />
          <span aria-hidden className="bone-ripple" style={clockB} />
        </>
      )}
    </div>
  );
}
