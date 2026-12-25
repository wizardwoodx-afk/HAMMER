"use client";

import type { CSSProperties, HTMLAttributes } from "react";
import { cn } from "@/lib/utils";
import { jitterStyle, pickVariant } from "./jitter";
import { useBoneMotion } from "./motion-context";

/* ============================================================================
   SignalLine — a wire with traffic on it.
   ----------------------------------------------------------------------------
   A thin line bone carrying TWO travelling packets: a primary light packet
   and a smaller, slower chaser behind it — the visual grammar of a wire with
   live traffic, not a scanner bar. The two packets ride detuned clocks so
   they drift apart and catch each other, overtake and fall back: the line
   reads as busy, never as looped.
   ========================================================================= */

export interface SignalLineProps extends HTMLAttributes<HTMLDivElement> {
  /** stable identity for the detune engine */
  seed?: string;
  /** primary packet period, seconds (default 2.6) */
  duration?: number;
  /** chaser packet period, seconds (default 3.8 — slower, so they trade places) */
  chaserDuration?: number;
  /** organic desync on/off — default ON */
  living?: boolean;
}

export function SignalLine({
  seed = "signal-line",
  duration = 2.6,
  chaserDuration = 3.8,
  living = true,
  className,
  style,
  children,
  ...props
}: SignalLineProps) {
  const motionOn = useBoneMotion();
  const clockPrimary: CSSProperties = living && motionOn
    ? jitterStyle(`${seed}:p`, { duration, delay: 0, amount: 0.2, span: 0.24 })
    : { "--bone-d": `${duration}s`, animationDelay: "0s" };
  const clockChaser: CSSProperties = living && motionOn
    ? jitterStyle(`${seed}:c`, {
        duration: chaserDuration,
        delay: 0.3,
        amount: 0.2,
        span: 0.24,
      })
    : { "--bone-d": `${chaserDuration}s`, animationDelay: "0.3s" };

  return (
    <div
      className={cn(
        "os-bone relative overflow-hidden bg-[var(--skeleton-base)]",
        className
      )}
      style={style}
      {...props}
    >
      {children}
      {motionOn && (
        <>
          {/* the primary packet — broad, bright, first */}
          <span aria-hidden className="bone-signal" style={clockPrimary} />
          {/* the chaser — slimmer, dimmer, hunting the primary forever */}
          <span
            aria-hidden
            className="bone-signal"
            style={{
              ...clockChaser,
              top: "28%",
              bottom: "28%",
              width: "14%",
              opacity: 0.55,
            }}
          />
        </>
      )}
    </div>
  );
}

/* ——— SignalWire — a run of SignalLines stacked like a wiring loom, each on
    its own dialect, so a cable-rail reads as a trunk full of live traffic ——— */

export interface SignalWireProps extends HTMLAttributes<HTMLDivElement> {
  /** how many wires in the loom (default 3) */
  lines?: number;
  /** stable identity for the detune engine */
  seed?: string;
  /** organic desync on/off — default ON */
  living?: boolean;
}

const WIRE_WIDTHS = ["w-11/12", "w-4/5", "w-full", "w-3/4", "w-5/6"] as const;

export function SignalWire({
  lines = 3,
  seed = "signal-wire",
  living = true,
  className,
  style,
  ...props
}: SignalWireProps) {
  const count = Math.max(1, Math.min(lines, 5));
  return (
    <div className={cn("flex flex-col gap-2", className)} style={style} {...props}>
      {Array.from({ length: count }, (_, i) => (
        <SignalLine
          key={i}
          seed={`${seed}:${i}`}
          living={living}
          className={cn(
            "h-2 rounded-[2px]",
            WIRE_WIDTHS[i % WIRE_WIDTHS.length]
          )}
        />
      ))}
    </div>
  );
}

/* ——— breathing re-export so looms can mix dialects without extra imports ——— */
export { pickVariant };
