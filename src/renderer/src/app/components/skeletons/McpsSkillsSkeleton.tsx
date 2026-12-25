"use client";

import { cn } from "@/lib/utils";
import { ShimmerBone, type ShimmerBoneVariant } from "./ShimmerBone";
import { OrbitBone, boneSeed, pickVariant } from "./motion";

/* ============================================================================
   SELFIMPULSE — MCPs & skills skeleton (living edition)
   ----------------------------------------------------------------------------
   Mirrors the servers/skills catalog: six cards in a grid, each an icon
   square, a name bone, a meta chip, and a toggle pill on the trailing edge.
   MOTION WAVE IV — every server icon carries an orbiting satellite (six
   identities at work, never in phase), the names speak mixed dialects, the
   meta chips pulse, and the toggle pills blink like distant lights.
   ========================================================================= */

export interface McpsSkillsSkeletonProps {
  className?: string;
}

/* the dialects a server name may speak — mixed deterministically per card */
const MCPS_DIALECTS: readonly ShimmerBoneVariant[] = [
  "tide",
  "sheen",
  "wave",
  "breathe",
] as const;

/* ——— one server/skill card ——— */

function ServerCardBone({ delay, card }: { delay: number; card: number }) {
  const cardSeed = boneSeed("mcps", "card", card);
  return (
    <div className="flex items-center gap-3 rounded-lg border border-border p-3.5">
      <OrbitBone seed={`${cardSeed}:icon`} className="size-8 shrink-0" />
      <div className="min-w-0 flex-1 space-y-1.5">
        <ShimmerBone
          variant={pickVariant(`${cardSeed}:name`, MCPS_DIALECTS)}
          seed={`${cardSeed}:name`}
          className="h-2.5 w-[62%]"
          rounded="sm"
          delay={delay + 0.04}
        />
        <ShimmerBone
          variant="pulse"
          seed={`${cardSeed}:meta`}
          className="h-3.5 w-[48%]"
          rounded="sm"
          delay={delay + 0.08}
        />
      </div>
      <ShimmerBone
        variant="blink"
        seed={`${cardSeed}:toggle`}
        className="h-4.5 w-8 shrink-0"
        rounded="sm"
        delay={delay + 0.12}
      />
    </div>
  );
}

export function McpsSkillsSkeleton({ className }: McpsSkillsSkeletonProps) {
  return (
    <div
      className={cn("grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3", className)}
      role="status"
      aria-label="Loading servers and skills"
    >
      {Array.from({ length: 6 }, (_, i) => (
        <ServerCardBone key={i} delay={i * 0.09} card={i} />
      ))}
    </div>
  );
}
