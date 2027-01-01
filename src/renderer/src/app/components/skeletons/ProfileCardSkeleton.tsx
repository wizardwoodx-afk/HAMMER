"use client";

import { cn } from "@/lib/utils";
import { ShimmerBone, type ShimmerBoneVariant } from "./ShimmerBone";
import {
  LivingBone,
  OrbitBone,
  boneSeed,
  pickVariant,
} from "./motion";

/* ============================================================================
   SELFIMPULSE — ProfileCard skeleton (living edition)
   ----------------------------------------------------------------------------
   Mirrors a member profile: a banner washing in tide, the portrait in orbit
   (an identity at work), the name and role in mixed dialects, a row of stat
   blocks glowing from within, and a footer of tag chips blinking like
   distant lights. Where the old card was a photograph of a person, this one
   is a person mid-arrival — the banner develops, the stats inhale, the
   chips shimmer at their own stubborn frequencies.
   ========================================================================= */

export interface ProfileCardSkeletonProps {
  className?: string;
}

const STAT_DIALECTS: readonly ShimmerBoneVariant[] = [
  "tide",
  "sheen",
  "wave",
] as const;

export function ProfileCardSkeleton({ className }: ProfileCardSkeletonProps) {
  return (
    <div
      className={cn(
        "overflow-hidden rounded-xl border border-border bg-card/45 shadow-[var(--shadow-tint)]",
        className
      )}
      role="status"
      aria-label="Loading profile"
    >
      {/* ——— the banner — a wash of tide, still developing ——— */}
      <ShimmerBone
        variant="tide"
        seed={boneSeed("profile", "banner", 0)}
        className="h-20 w-full rounded-none"
        rounded="sm"
      />

      <div className="flex flex-col items-center px-5 pb-5">
        {/* ——— the portrait — an identity in orbit ——— */}
        <div className="-mt-9 flex size-[4.5rem] items-center justify-center rounded-full border border-border bg-card shadow-[var(--shadow-tint)]">
          <OrbitBone
            seed={boneSeed("profile", "portrait", 0)}
            className="size-14"
          />
        </div>

        {/* ——— the name + role — mixed dialects ——— */}
        <ShimmerBone
          variant="sheen"
          seed={boneSeed("profile", "name", 0)}
          className="mt-3 h-4 w-32"
          rounded="md"
        />
        <ShimmerBone
          variant="tide"
          seed={boneSeed("profile", "role", 0)}
          className="mt-2 h-2 w-24"
          rounded="sm"
        />

        {/* ——— the stat row — each number glowing from within ——— */}
        <div className="mt-5 grid w-full grid-cols-3 gap-2">
          {[0, 1, 2].map((i) => (
            <div
              key={i}
              className="flex flex-col items-center gap-1.5 rounded-lg border border-border/60 bg-background/40 px-2 py-2.5"
            >
              <LivingBone
                seed={boneSeed("profile", `stat${i}:value`, 0)}
                className="h-5 w-10 rounded-[3px]"
              />
              <ShimmerBone
                variant={pickVariant(boneSeed("profile", "stat", i), STAT_DIALECTS)}
                seed={boneSeed("profile", `stat${i}:label`, 0)}
                className="h-1.5 w-12"
                rounded="sm"
              />
            </div>
          ))}
        </div>

        {/* ——— the tag chips — blinking at their own stubborn frequencies ——— */}
        <div className="mt-4 flex flex-wrap justify-center gap-1.5">
          {[0, 1, 2, 3].map((i) => (
            <ShimmerBone
              key={i}
              variant="blink"
              seed={boneSeed("profile", "chip", i)}
              className="h-5 rounded-full"
              rounded="full"
              style={{ width: `${[52, 64, 44, 58][i]}px` }}
            />
          ))}
        </div>
      </div>
    </div>
  );
}
