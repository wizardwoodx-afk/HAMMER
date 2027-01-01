"use client";

import type { CSSProperties, HTMLAttributes } from "react";
import { cn } from "@/lib/utils";
import { jitterStyle } from "./jitter";
import { useBoneMotion } from "./motion-context";

/* ============================================================================
   BreatheBars — a chart that is still measuring.
   ----------------------------------------------------------------------------
   A row of columns rising and falling, each on its own detuned clock
   (≈3.3s ± 26%), bottom-anchored like a real bar chart. Because every bar
   breathes at a different period, the ensemble never repeats — it reads as
   live telemetry, a city's skyline breathing at night, not as a static
   image of a chart. Drop it anywhere the real UI will carry sparklines,
   KPI mini-charts, or histogram previews.
   ========================================================================= */

export interface BreatheBarsProps extends HTMLAttributes<HTMLDivElement> {
  /** relative column heights, 4–40 works best (default telemetry series) */
  heights?: readonly number[];
  /** width of each column — any CSS length (default 6px) */
  barWidth?: string;
  /** gap between columns (default 6px) */
  gap?: string;
  /** stable identity for the detune engine */
  seed?: string;
  /** base breath period, seconds (default 3.3) */
  duration?: number;
  /** organic desync on/off — default ON. THE whole point of this component */
  living?: boolean;
  /** color override — defaults to the warm bone fill */
  barClassName?: string;
}

const TELEMETRY = [12, 19, 9, 24, 15, 28, 20, 33, 26, 17, 22, 13] as const;

export function BreatheBars({
  heights = TELEMETRY,
  barWidth = "6px",
  gap = "6px",
  seed = "breathe-bars",
  duration = 3.3,
  living = true,
  barClassName,
  className,
  style,
  ...props
}: BreatheBarsProps) {
  const motionOn = useBoneMotion();
  return (
    <div
      className={cn("flex items-end", className)}
      style={{ gap, ...style }}
      role="presentation"
      {...props}
    >
      {heights.map((height, i) => {
        const clock: CSSProperties = living && motionOn
          ? jitterStyle(`${seed}:${i}`, {
              duration,
              delay: 0,
              amount: 0.26,
              span: 0.36,
            })
          : { "--bone-d": `${duration}s`, animationDelay: "0s" };
        return (
          <span
            key={i}
            aria-hidden
            className={cn(
              "os-bone shrink-0 rounded-[2px] bg-[var(--skeleton-base)]",
              motionOn && "bone-bar",
              barClassName
            )}
            style={{
              width: barWidth,
              height,
              ...clock,
            }}
          />
        );
      })}
    </div>
  );
}
