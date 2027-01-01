"use client";

import { cn } from "@/lib/utils";
import { ShimmerBone, type ShimmerBoneVariant } from "./ShimmerBone";
import { boneSeed, pickVariant } from "./motion";

/* ============================================================================
   SELFIMPULSE — Artifacts view skeleton (living edition)
   ----------------------------------------------------------------------------
   Mirrors the artifacts panel: five rows, each a type icon square, a name
   bone, a mono path bone (the operator's face, hinted via font-mono), and a
   size chip on the trailing edge. MOTION WAVE IV — the type icons inhale,
   the names speak mixed dialects, the mono paths drift and occasionally
   carry a travelling packet (a path still being resolved), and the size
   chips blink.
   ========================================================================= */

export interface ArtifactsViewSkeletonProps {
  className?: string;
}

const ROW_WIDTHS = ["64%", "52%", "70%", "46%", "58%"] as const;

/* the dialects an artifact name may speak — mixed deterministically per row */
const NAME_DIALECTS: readonly ShimmerBoneVariant[] = [
  "tide",
  "sheen",
  "wave",
] as const;

/* what a mono path may do — drift, or carry a travelling packet of light */
const PATH_DIALECTS: readonly ShimmerBoneVariant[] = [
  "drift",
  "signal",
  "tide",
] as const;

export function ArtifactsViewSkeleton({ className }: ArtifactsViewSkeletonProps) {
  return (
    <div
      className={cn("flex h-full w-full flex-col gap-1 overflow-hidden", className)}
      role="status"
      aria-label="Loading artifacts"
    >
      {ROW_WIDTHS.map((w, i) => {
        const rowSeed = boneSeed("artifacts", "row", i);
        return (
          <div key={i} className="flex items-center gap-3 rounded-md px-1 py-2">
            {/* type icon — inhaling */}
            <ShimmerBone
              variant="breathe"
              seed={`${rowSeed}:icon`}
              className="size-7 shrink-0"
              rounded="md"
              delay={i * 0.07}
            />
            {/* name + mono path */}
            <div className="min-w-0 flex-1 space-y-1.5">
              <ShimmerBone
                variant={pickVariant(`${rowSeed}:name`, NAME_DIALECTS)}
                seed={`${rowSeed}:name`}
                className="h-2.5"
                rounded="sm"
                delay={i * 0.07 + 0.04}
                style={{ width: w }}
              />
              <ShimmerBone
                variant={pickVariant(`${rowSeed}:path`, PATH_DIALECTS)}
                seed={`${rowSeed}:path`}
                className="h-2 w-[72%] font-mono"
                rounded="sm"
                delay={i * 0.07 + 0.08}
              />
            </div>
            {/* size chip — blinking */}
            <ShimmerBone
              variant="blink"
              seed={`${rowSeed}:size`}
              className="h-4 w-11 shrink-0"
              rounded="sm"
              delay={i * 0.07 + 0.12}
            />
          </div>
        );
      })}
    </div>
  );
}
