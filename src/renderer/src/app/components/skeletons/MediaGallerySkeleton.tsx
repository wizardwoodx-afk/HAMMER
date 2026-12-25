"use client";

import { cn } from "@/lib/utils";
import { ShimmerBone, type ShimmerBoneVariant } from "./ShimmerBone";
import { OrbitBone, boneSeed, pickVariant } from "./motion";

/* ============================================================================
   SELFIMPULSE — MediaGallery skeleton (living edition)
   ----------------------------------------------------------------------------
   Mirrors a gallery wall: a header (title in tide + blinking view doors),
   then a masonry-ish wall of media cards — each cover washing in its own
   dialect, a tall one here, a wide one there, one card pinned with an
   avatar in orbit. The covers stagger at different spans so the wall loads
   like a developing photograph, corner by corner, never in rows.
   ========================================================================= */

export interface MediaGallerySkeletonProps {
  className?: string;
  /** how many media cards (default 9, max 15) */
  items?: number;
}

const COVER_DIALECTS: readonly ShimmerBoneVariant[] = [
  "tide",
  "sheen",
  "wave",
  "cascade",
] as const;
/* cover heights cycling — a masonry rhythm without a real masonry engine */
const COVER_HEIGHTS = [
  "h-40",
  "h-28",
  "h-44",
  "h-24",
  "h-36",
  "h-30",
] as const;

export function MediaGallerySkeleton({
  className,
  items = 9,
}: MediaGallerySkeletonProps) {
  const count = Math.max(1, Math.min(items, 15));

  return (
    <div
      className={cn("flex min-w-0 flex-col gap-4", className)}
      role="status"
      aria-label="Loading gallery"
    >
      {/* ——— header — title + blinking view doors ——— */}
      <div className="flex items-center gap-3">
        <ShimmerBone
          variant="tide"
          seed={boneSeed("gallery", "header:title", 0)}
          className="h-4 w-32"
          rounded="md"
        />
        <div className="ml-auto flex items-center gap-1.5">
          {[0, 1].map((i) => (
            <ShimmerBone
              key={i}
              variant="blink"
              seed={boneSeed("gallery", "header:door", i)}
              className="h-6 w-14 rounded-full"
              rounded="full"
            />
          ))}
        </div>
      </div>

      {/* ——— the wall — cards that develop at their own pace ——— */}
      <div className="grid min-w-0 grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
        {Array.from({ length: count }, (_, i) => {
          const itemSeed = boneSeed("gallery", "item", i);
          const dialect = pickVariant(itemSeed, COVER_DIALECTS);
          return (
            <div
              key={i}
              className="flex min-w-0 flex-col overflow-hidden rounded-xl border border-border bg-card/45 shadow-[var(--shadow-tint)]"
            >
              {/* the cover — its own dialect, its own height */}
              <ShimmerBone
                variant={dialect}
                seed={`${itemSeed}:cover`}
                rounded="sm"
                className={cn(
                  "m-1.5 mb-0 w-[calc(100%-12px)] shrink-0",
                  COVER_HEIGHTS[i % COVER_HEIGHTS.length]
                )}
              />
              {/* the caption — author (one in orbit) + title + meta */}
              <div className="flex min-w-0 items-center gap-2 p-2.5">
                {i % 4 === 1 ? (
                  <OrbitBone
                    seed={`${itemSeed}:author`}
                    className="size-5 shrink-0"
                  />
                ) : (
                  <ShimmerBone
                    variant="blink"
                    seed={`${itemSeed}:author`}
                    className="size-5 shrink-0"
                    rounded="full"
                  />
                )}
                <div className="min-w-0 flex-1 space-y-1.5">
                  <ShimmerBone
                    variant={dialect === "cascade" ? "tide" : dialect}
                    seed={`${itemSeed}:title`}
                    className="h-2"
                    rounded="sm"
                    style={{ width: `${[76, 92, 64, 84, 70][i % 5]}%` }}
                  />
                  <ShimmerBone
                    variant="pulse"
                    seed={`${itemSeed}:meta`}
                    className="h-1.5 w-1/2"
                    rounded="sm"
                  />
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
