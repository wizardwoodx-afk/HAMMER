"use client";

import { cn } from "@/lib/utils";
import { ShimmerBone, type ShimmerBoneVariant } from "./ShimmerBone";
import { boneSeed, jitterStyle, pickVariant } from "./motion";

/* ============================================================================
   SELFIMPULSE — Timeline skeleton (living edition)
   ----------------------------------------------------------------------------
   Mirrors the run timeline: a 1px vertical spine with five event rows.
   Each event = pulsing status dot riding the spine, title bone, detail
   line, and a right-aligned relative-time bone. MOTION WAVE IV — light
   now falls down the spine like traffic on a live wire, the event dots
   blink like distant lights, and the detail lines speak mixed dialects.
   ========================================================================= */

export interface TimelineSkeletonProps {
  className?: string;
}

/* the dialects an event detail may speak — mixed deterministically per event */
const DETAIL_DIALECTS: readonly ShimmerBoneVariant[] = [
  "tide",
  "sheen",
  "wave",
] as const;

export function TimelineSkeleton({ className }: TimelineSkeletonProps) {
  return (
    <div className={cn("relative", className)}>
      {/* vertical spine — a band of light falls down it on a detuned clock */}
      <span
        aria-hidden
        className="absolute bottom-2 left-[4.5px] top-2 w-px overflow-hidden bg-border"
      >
        <span
          aria-hidden
          className="bone-cascade"
          style={jitterStyle(boneSeed("timeline", "spine", 0), { duration: 2.9 })}
        />
      </span>
      <div className="space-y-4">
        {Array.from({ length: 5 }, (_, i) => {
          const eventSeed = boneSeed("timeline", "event", i);
          const detail = pickVariant(eventSeed, DETAIL_DIALECTS);
          return (
            <div key={i} className="relative pl-6">
              {/* event dot on the spine — blinking like a distant light */}
              <ShimmerBone
                variant="blink"
                seed={`${eventSeed}:dot`}
                className="absolute left-0 top-1 h-2.5 w-2.5"
                rounded="sm"
                delay={i * 0.12}
              />
              <div className="flex items-center justify-between gap-3">
                {/* event title */}
                <ShimmerBone
                  variant="tide"
                  seed={`${eventSeed}:title`}
                  className="h-2.5 w-[130px] shrink-0"
                  rounded="sm"
                  delay={i * 0.06}
                />
                {/* relative time */}
                <ShimmerBone
                  variant="pulse"
                  seed={`${eventSeed}:time`}
                  className="h-2 w-10 shrink-0"
                  rounded="sm"
                  delay={i * 0.06 + 0.08}
                />
              </div>
              {/* event detail */}
              <ShimmerBone
                variant={detail}
                seed={`${eventSeed}:detail`}
                className="mt-2 h-2 w-[60%]"
                rounded="sm"
                delay={i * 0.06 + 0.16}
              />
            </div>
          );
        })}
      </div>
    </div>
  );
}
