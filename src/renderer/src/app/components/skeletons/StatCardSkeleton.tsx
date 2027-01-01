"use client";

import { cn } from "@/lib/utils";
import { ShimmerBone } from "./ShimmerBone";
import { BreatheBars, LivingBone, boneSeed } from "./motion";

/* ============================================================================
   SELFIMPULSE — StatCard skeleton (living edition)
   ----------------------------------------------------------------------------
   Mirrors a KPI card: micro label, big number glowing from within (a hero
   bone on its own detuned clock), a delta pill blinking on the number's
   baseline, and a five-bar sparkline breathing like live telemetry at the
   bottom edge. MOTION WAVE IV — the number is no longer scanned, it lives.
   ========================================================================= */

export interface StatCardSkeletonProps {
  className?: string;
}

export function StatCardSkeleton({ className }: StatCardSkeletonProps) {
  return (
    <div
      className={cn(
        "rounded-xl border border-border bg-card/45 shadow-[var(--shadow-tint)] p-4",
        className
      )}
    >
      {/* label — .text-micro sized, washing in tide */}
      <ShimmerBone
        variant="tide"
        seed={boneSeed("stat", "label", 0)}
        className="h-2.5 w-[70px]"
        rounded="sm"
      />

      {/* number + delta — the hero glows, the delta blinks */}
      <div className="mt-3 flex items-end gap-3">
        <LivingBone
          seed={boneSeed("stat", "number", 0)}
          className="h-8 w-24 shrink-0 rounded-[4px]"
        />
        <ShimmerBone
          variant="blink"
          seed={boneSeed("stat", "delta", 0)}
          className="h-5 w-12 shrink-0"
          rounded="sm"
        />
      </div>

      {/* sparkline — live telemetry, every column on its own breath */}
      <div className="mt-4">
        <BreatheBars
          seed={boneSeed("stat", "bars", 0)}
          heights={[10, 16, 8, 20, 13]}
          barWidth="6px"
          gap="6px"
        />
      </div>
    </div>
  );
}
