"use client";

import { cn } from "@/lib/utils";
import { ShimmerBone, type ShimmerBoneVariant } from "./ShimmerBone";
import { boneSeed, pickVariant } from "./motion";

/* ============================================================================
   SELFIMPULSE — Inspector rail skeleton (living edition)
   ----------------------------------------------------------------------------
   Mirrors the session inspector rail: a tab pill strip whose first tab is
   active-tinted, then the content well — a header bone and four property
   rows, each an icon square, a growing text bone, and a trailing chip.
   MOTION WAVE IV — the active tab breathes, the header washes in tide, the
   property icons inhale, and the row texts speak mixed dialects with the
   occasional cascade falling down a rail-like row.
   ========================================================================= */

export interface InspectorRailSkeletonProps {
  className?: string;
}

const TABS = [56, 44, 64, 48] as const;
const ROWS = [82, 64, 74, 58] as const;

/* the dialects a rail text may speak — tide-leaning, the occasional cascade */
const RAIL_DIALECTS: readonly ShimmerBoneVariant[] = [
  "tide",
  "sheen",
  "cascade",
  "wave",
  "breathe",
] as const;

export function InspectorRailSkeleton({ className }: InspectorRailSkeletonProps) {
  return (
    <div className={cn("flex h-full w-full flex-col gap-4", className)} role="status" aria-label="Loading inspector">
      {/* tab pill strip */}
      <div className="flex items-center gap-1.5 border-b border-border pb-2.5">
        {TABS.map((w, i) => {
          const active = i === 0;
          return (
            <ShimmerBone
              key={i}
              variant={active ? "breathe" : "tide"}
              seed={boneSeed("inspectorrail", "tab", i)}
              className={cn("h-6 shrink-0", active && "border border-primary/30 bg-primary/15")}
              rounded="md"
              delay={i * 0.05}
              style={{ width: w }}
            />
          );
        })}
      </div>

      {/* content well */}
      <div className="fade-edges-y min-h-0 flex-1 space-y-4 overflow-hidden">
        {/* header */}
        <ShimmerBone
          variant="tide"
          seed={boneSeed("inspectorrail", "header", 0)}
          className="h-4 w-40"
          rounded="md"
          delay={0.12}
        />

        {/* property rows */}
        <div className="space-y-2.5">
          {ROWS.map((w, i) => {
            const rowSeed = boneSeed("inspectorrail", "row", i);
            const dialect = pickVariant(rowSeed, RAIL_DIALECTS);
            return (
              <div key={i} className="flex items-center gap-2.5">
                <ShimmerBone
                  variant="breathe"
                  seed={`${rowSeed}:icon`}
                  className="size-6 shrink-0"
                  rounded="md"
                  delay={0.16 + i * 0.06}
                />
                <ShimmerBone
                  variant={dialect}
                  seed={`${rowSeed}:text`}
                  className="h-2.5 shrink-0"
                  rounded="sm"
                  delay={0.18 + i * 0.06}
                  style={{ width: w * 3 }}
                />
                <ShimmerBone
                  variant="pulse"
                  seed={`${rowSeed}:chip`}
                  className="ml-auto h-4 w-12 shrink-0"
                  rounded="sm"
                  delay={0.22 + i * 0.06}
                />
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
