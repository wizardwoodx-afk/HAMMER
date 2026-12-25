"use client";

import { cn } from "@/lib/utils";
import { ShimmerBone, type ShimmerBoneVariant } from "./ShimmerBone";
import { boneSeed, pickVariant } from "./motion";

/* ============================================================================
   SELFIMPULSE — Sources view skeleton (living edition)
   ----------------------------------------------------------------------------
   Mirrors the sources panel: two grouped stacks, each a label bone and three
   source rows — a kind icon square, a title bone, and a preview line.
   MOTION WAVE IV — the kind icons inhale, the group labels wash in tide,
   and the titles speak mixed dialects (some carry a travelling packet, like
   a source still being fetched).
   ========================================================================= */

export interface SourcesViewSkeletonProps {
  className?: string;
}

/* the dialects a source title may speak — mixed deterministically per row */
const SOURCE_DIALECTS: readonly ShimmerBoneVariant[] = [
  "wave",
  "tide",
  "sheen",
  "signal",
] as const;

/* ——— one source row: kind icon + two text bones ——— */

function SourceRowBone({
  delay,
  width,
  seed,
}: {
  delay: number;
  width: string;
  seed: string;
}) {
  const dialect = pickVariant(seed, SOURCE_DIALECTS);
  return (
    <div className="flex items-center gap-2.5 px-1 py-1.5">
      <ShimmerBone
        variant="breathe"
        seed={`${seed}:icon`}
        className="size-6 shrink-0"
        rounded="md"
        delay={delay}
      />
      <div className="min-w-0 flex-1 space-y-1.5">
        <ShimmerBone
          variant={dialect}
          seed={`${seed}:title`}
          className="h-2.5"
          rounded="sm"
          delay={delay + 0.04}
          style={{ width }}
        />
        <ShimmerBone
          variant={dialect === "signal" ? "tide" : dialect}
          seed={`${seed}:sub`}
          className="h-2 w-[46%]"
          rounded="sm"
          delay={delay + 0.08}
        />
      </div>
    </div>
  );
}

/* ——— one group: label + its rows ——— */

function SourceGroupBone({ delay, group }: { delay: number; group: number }) {
  const groupSeed = boneSeed("sources", "group", group);
  return (
    <div className="space-y-2">
      <ShimmerBone
        variant="tide"
        seed={`${groupSeed}:label`}
        className="h-2 w-20"
        rounded="sm"
        delay={delay}
      />
      <div className="space-y-1.5">
        {[
          { width: "72%", offset: 0.05 },
          { width: "58%", offset: 0.12 },
          { width: "66%", offset: 0.19 },
        ].map((row, i) => (
          <SourceRowBone
            key={i}
            delay={delay + row.offset}
            width={row.width}
            seed={`${groupSeed}:row:${i}`}
          />
        ))}
      </div>
    </div>
  );
}

export function SourcesViewSkeleton({ className }: SourcesViewSkeletonProps) {
  return (
    <div
      className={cn("flex h-full w-full flex-col gap-5 overflow-hidden", className)}
      role="status"
      aria-label="Loading sources"
    >
      <SourceGroupBone delay={0} group={0} />
      <SourceGroupBone delay={0.28} group={1} />
    </div>
  );
}
