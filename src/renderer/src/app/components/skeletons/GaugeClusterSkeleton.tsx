"use client";

import { cn } from "@/lib/utils";
import { ShimmerBone, type ShimmerBoneVariant } from "./ShimmerBone";
import { LivingBone, PulseRings, boneSeed, pickVariant } from "./motion";

/* ============================================================================
   SELFIMPULSE — GaugeCluster skeleton (living edition)
   ----------------------------------------------------------------------------
   Mirrors an instrument panel: a row of donut gauges, each breathing outward
   (a measurement being taken), with the value glowing from within beneath
   the ring and a label washing in tide above it, then a legend of mixed-
   dialect rows. The gauges detune against each other like real instruments —
   no two needles of light pulse on the same beat.
   ========================================================================= */

export interface GaugeClusterSkeletonProps {
  className?: string;
  /** how many gauges in the cluster (default 3, max 5) */
  gauges?: number;
}

const LEGEND_DIALECTS: readonly ShimmerBoneVariant[] = [
  "tide",
  "sheen",
  "wave",
  "signal",
] as const;

export function GaugeClusterSkeleton({
  className,
  gauges = 3,
}: GaugeClusterSkeletonProps) {
  const count = Math.max(1, Math.min(gauges, 5));

  return (
    <div
      className={cn("flex flex-col gap-4", className)}
      role="status"
      aria-label="Loading gauges"
    >
      {/* ——— the cluster — instruments detuned against each other ——— */}
      <div
        className="grid gap-3"
        style={{ gridTemplateColumns: `repeat(${count}, minmax(0, 1fr))` }}
      >
        {Array.from({ length: count }, (_, i) => (
          <div
            key={i}
            className="flex flex-col items-center gap-3 rounded-xl border border-border bg-card/45 p-4 shadow-[var(--shadow-tint)]"
          >
            {/* the gauge — a measurement in progress */}
            <PulseRings
              seed={boneSeed("gauge", "ring", i)}
              className={cn(
                "shrink-0",
                i % 2 === 0 ? "size-16" : "size-[4.25rem]"
              )}
            />
            {/* the value — glowing from within */}
            <LivingBone
              seed={boneSeed("gauge", "value", i)}
              className="h-4 w-14 rounded-[3px]"
            />
            {/* the label — washing in tide */}
            <ShimmerBone
              variant="tide"
              seed={boneSeed("gauge", "label", i)}
              className="h-2 w-16"
              rounded="sm"
            />
          </div>
        ))}
      </div>

      {/* ——— the legend — mixed-dialect rows under the instruments ——— */}
      <div className="rounded-xl border border-border bg-card/45 p-4 shadow-[var(--shadow-tint)]">
        <ShimmerBone
          variant="tide"
          seed={boneSeed("gauge", "legend:head", 0)}
          className="h-2.5 w-20"
          rounded="sm"
        />
        <div className="mt-3 space-y-2.5">
          {[0, 1, 2, 3].map((i) => {
            const rowSeed = boneSeed("gauge", "legend:row", i);
            const dialect = pickVariant(rowSeed, LEGEND_DIALECTS);
            return (
              <div key={i} className="flex items-center gap-2.5">
                <ShimmerBone
                  variant="blink"
                  seed={`${rowSeed}:dot`}
                  className="size-2 shrink-0"
                  rounded="full"
                />
                <ShimmerBone
                  variant={dialect}
                  seed={`${rowSeed}:label`}
                  className="h-2.5"
                  rounded="sm"
                  style={{ width: `${[38, 52, 44, 30][i]}%` }}
                />
                <ShimmerBone
                  variant="pulse"
                  seed={`${rowSeed}:value`}
                  className="ml-auto h-2.5 w-10 shrink-0"
                  rounded="sm"
                />
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
