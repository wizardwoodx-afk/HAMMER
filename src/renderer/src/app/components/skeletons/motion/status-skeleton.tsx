"use client";

import type { CSSProperties, HTMLAttributes } from "react";
import { cn } from "@/lib/utils";
import { ShimmerBone, type ShimmerBoneVariant } from "../ShimmerBone";
import { jitterStyle, pickVariant } from "./jitter";
import { useBoneMotion } from "./motion-context";

/* ============================================================================
   StatusSkeleton — a skeleton that SPEAKS while it loads.
   ----------------------------------------------------------------------------
   The AI-task-status pattern from the 2026 research: bones alone feel mute,
   and a spinner alone feels hollow — together, the wait reads as WORK.
   A short stack of living bones plus an inline pill carrying a pulsating
   dot and rotating status phrases ("Reading workspace… → Mapping agents…").

   The rotation is entirely CSS: every phrase shares one grid cell (the grid
   sizes to the widest, so the pill never jumps), every phrase carries the
   same slot keyframe — visible only in the first window of its cycle — and
   each is delayed by its slot share of one detuned period, so exactly one
   phrase is ever visible and the swap is a hard cut, the way real status
   lines change. Under prefers-reduced-motion the rotation stills on the
   first phrase (globals.css) — the status never goes silent, it just stops
   turning.
   ========================================================================= */

/** the house default — four beats of a session coming online */
export const DEFAULT_STATUS_PHRASES: readonly string[] = [
  "Reading workspace…",
  "Mapping agents…",
  "Warming tools…",
  "Opening the session…",
];

/** the bone vocabulary the stack draws from — mixed by the engine so
    no two lines speak the same dialect */
const LINE_VARIANTS: readonly ShimmerBoneVariant[] = [
  "wave",
  "tide",
  "sheen",
  "signal",
] as const;

export interface StatusSkeletonProps extends HTMLAttributes<HTMLDivElement> {
  /** up to four phrases; the rotation cycles through them (default: the
      session coming-online beats) */
  phrases?: readonly string[];
  /** bone lines above the pill (default 2) */
  lines?: number;
  /** stable identity for the detune engine */
  seed?: string;
  /** base rotation period, seconds (default 9.6 — unhurried) */
  duration?: number;
  /** organic desync on/off — default ON */
  living?: boolean;
}

export function StatusSkeleton({
  phrases = DEFAULT_STATUS_PHRASES,
  lines = 2,
  seed = "status-skeleton",
  duration = 9.6,
  living = true,
  className,
  style,
  ...props
}: StatusSkeletonProps) {
  /* the rotation — up to four phrases, each in its own quarter/third/half
     of one detuned period. The slot keyframes (status-slot-2/3/4) live in
     globals.css; --status-d and --status-slot ride the pill and cascade. */
  const slots = phrases.slice(0, 4);
  const slotCount = slots.length;
  const motionOn = useBoneMotion();
  const detunedPeriod = living && motionOn
    ? parseFloat(
        jitterStyle(seed, { duration, delay: 0, amount: 0.16, span: 0 })["--bone-d"],
      )
    : duration;

  return (
    <div
      className={cn("flex w-full flex-col gap-2.5", className)}
      style={style}
      role="status"
      {...props}
    >
      {/* the bones — mixed dialects, detuned clocks */}
      {Array.from({ length: lines }, (_, i) => (
        <ShimmerBone
          key={i}
          variant={pickVariant(`${seed}:line:${i}`, LINE_VARIANTS)}
          seed={`${seed}:bone:${i}`}
          rounded="sm"
          className={cn("h-2.5", i === 0 ? "w-3/5" : "w-4/5")}
        />
      ))}

      {/* the speaking pill */}
      <span
        className="status-pill inline-flex w-fit items-center gap-2 rounded-full px-2.5 py-1"
        style={
          {
            ["--status-d" as string]: `${detunedPeriod}s`,
            ["--status-slot" as string]:
              slotCount >= 2 && slotCount <= 4
                ? `status-slot-${slotCount}`
                : "status-slot-4",
          } as CSSProperties
        }
      >
        {/* the pulsating dot — the heartbeat of the line */}
        <span
          aria-hidden
          className={cn(
            "size-1.5 shrink-0 rounded-full bg-ring",
            motionOn && "animate-pulse-dot",
          )}
        />
        {/* the phrase stack — every phrase the same grid area, so the grid
            sizes to the widest and the pill never jumps mid-rotation. Under
            reduced motion only the first phrase exists: a stack without a
            clock would draw every phrase on top of every other. */}
        <span className="grid" style={{ gridTemplateAreas: '"stack"' }}>
          {(motionOn ? slots : slots.slice(0, 1)).map((phrase, i) => (
            <span
              key={phrase}
              className={cn(
                "text-left font-mono text-[length:var(--t-11)] leading-4",
                "text-[color-mix(in_oklch,var(--foreground)_52%,transparent)]",
                motionOn && "status-phrase",
              )}
              style={
                {
                  gridArea: "stack",
                  ...(motionOn
                    ? { animationDelay: `${((i * detunedPeriod) / slotCount).toFixed(2)}s` }
                    : null),
                } as CSSProperties
              }
            >
              {phrase}
            </span>
          ))}
        </span>
      </span>
    </div>
  );
}
