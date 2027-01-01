"use client";

import { cn } from "@/lib/utils";
import { ShimmerBone, type ShimmerBoneVariant } from "./ShimmerBone";
import { OrbitBone, boneSeed, pickVariant } from "./motion";

/* ============================================================================
   SELFIMPULSE — Sub-agents view skeleton (living edition)
   ----------------------------------------------------------------------------
   Mirrors the swarm view: three sub-agent cards in a grid, each with a glyph
   square, a name line + sub line, a status chip, and a progress bar bone.
   MOTION WAVE IV — the agent glyphs carry orbiting satellites (identities
   at work), the status chips breathe, the line of work in flight is a live
   wire with a travelling packet, and the names speak mixed dialects.
   ========================================================================= */

export interface SubAgentsViewSkeletonProps {
  className?: string;
}

/* the dialects a sub-agent line may speak — mixed deterministically */
const SWARM_DIALECTS: readonly ShimmerBoneVariant[] = [
  "tide",
  "sheen",
  "wave",
  "breathe",
] as const;

/* ——— one swarm card ——— */

function SwarmCardBone({ delay, card }: { delay: number; card: number }) {
  const cardSeed = boneSeed("subagents", "card", card);
  return (
    <div className="space-y-3 rounded-lg border border-border p-4">
      {/* identity */}
      <div className="flex items-start gap-3">
        <OrbitBone seed={`${cardSeed}:glyph`} className="size-10 shrink-0" />
        <div className="min-w-0 flex-1 space-y-1.5 pt-1">
          <ShimmerBone
            variant={pickVariant(`${cardSeed}:name`, SWARM_DIALECTS)}
            seed={`${cardSeed}:name`}
            className="h-3 w-[68%]"
            rounded="sm"
            delay={delay + 0.04}
          />
          <ShimmerBone
            variant="sheen"
            seed={`${cardSeed}:sub`}
            className="h-2.5 w-[44%]"
            rounded="sm"
            delay={delay + 0.08}
          />
        </div>
        <ShimmerBone
          variant="breathe"
          seed={`${cardSeed}:status`}
          className="h-5 w-16 shrink-0"
          rounded="sm"
          delay={delay + 0.12}
        />
      </div>
      {/* the work in flight — a live wire */}
      <ShimmerBone
        variant="signal"
        seed={`${cardSeed}:work`}
        className="h-2.5 w-[86%]"
        rounded="sm"
        delay={delay + 0.16}
      />
      {/* progress */}
      <div className="space-y-1.5 pt-0.5">
        <ShimmerBone
          variant="tide"
          seed={`${cardSeed}:track`}
          className="h-1.5 w-full"
          rounded="sm"
          delay={delay + 0.2}
        />
        <ShimmerBone
          variant="breathe"
          seed={`${cardSeed}:fill`}
          className="h-1.5 w-[58%]"
          rounded="sm"
          delay={delay + 0.22}
        />
      </div>
    </div>
  );
}

export function SubAgentsViewSkeleton({ className }: SubAgentsViewSkeletonProps) {
  return (
    <div
      className={cn("grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3", className)}
      role="status"
      aria-label="Loading sub-agents"
    >
      {[0, 0.18, 0.36].map((delay, i) => (
        <SwarmCardBone key={delay} delay={delay} card={i} />
      ))}
    </div>
  );
}
