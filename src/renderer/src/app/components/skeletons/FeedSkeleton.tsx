"use client";

import { cn } from "@/lib/utils";
import { ShimmerBone, type ShimmerBoneVariant } from "./ShimmerBone";
import { OrbitBone, StreamText, boneSeed, pickVariant } from "./motion";

/* ============================================================================
   SELFIMPULSE — Feed skeleton (living edition)
   ----------------------------------------------------------------------------
   Mirrors a social feed: post cards stacking with staggered spans — the
   second card entering the fall before the first has landed — each with a
   header (avatar in orbit + name in mixed dialect + time settled), a cover
   washing in its own dialect, body lines that still carry the wind, and a
   footer row of reaction pills blinking at their own frequencies. The feed
   is not loading; it is arriving.
   ========================================================================= */

export interface FeedSkeletonProps {
  className?: string;
  /** post cards (default 3, max 6) */
  posts?: number;
  /** which posts carry a media cover (indices modulo 3) */
  covers?: readonly number[];
}

const NAME_DIALECTS: readonly ShimmerBoneVariant[] = [
  "tide",
  "sheen",
  "wave",
] as const;
const BODY_DIALECTS: readonly ShimmerBoneVariant[] = [
  "tide",
  "wave",
  "sheen",
  "signal",
] as const;

export function FeedSkeleton({
  className,
  posts = 3,
  covers = [0, 2],
}: FeedSkeletonProps) {
  const count = Math.max(1, Math.min(posts, 6));

  return (
    <div
      className={cn("flex min-w-0 flex-col", className)}
      style={{ gap: "0.875rem" }}
      role="status"
      aria-label="Loading feed"
    >
      {Array.from({ length: count }, (_, p) => {
        const postSeed = boneSeed("feed", "post", p);
        const hasCover = covers.includes(p % 3);
        return (
          <div
            key={p}
            className="overflow-hidden rounded-xl border border-border bg-card/45 shadow-[var(--shadow-tint)]"
          >
            {/* ——— header — an identity in orbit + name in dialect + time ——— */}
            <div className="flex items-center gap-2.5 p-3">
              <OrbitBone
                seed={`${postSeed}:avatar`}
                className="size-8 shrink-0"
              />
              <div className="min-w-0 flex-1 space-y-1.5">
                <ShimmerBone
                  variant={pickVariant(`${postSeed}:n`, NAME_DIALECTS)}
                  seed={`${postSeed}:name`}
                  className="h-2.5 w-28"
                  rounded="sm"
                />
                <ShimmerBone
                  variant="pulse"
                  seed={`${postSeed}:time`}
                  className="h-1.5 w-14"
                  rounded="sm"
                />
              </div>
              <ShimmerBone
                variant="blink"
                seed={`${postSeed}:menu`}
                className="size-4 shrink-0"
                rounded="sm"
              />
            </div>

            {/* ——— the cover — washing in its own dialect ——— */}
            {hasCover && (
              <ShimmerBone
                variant={pickVariant(`${postSeed}:c`, ["tide", "cascade", "wave"] as const)}
                seed={`${postSeed}:cover`}
                className="mx-3 h-32 w-[calc(100%-24px)] rounded-lg"
                rounded="md"
              />
            )}

            {/* ——— the body — lines that still carry the wind ——— */}
            <div className="space-y-2 p-3">
              {[0, 1].map((i) => {
                const lineSeed = `${postSeed}:body${i}`;
                const dialect = pickVariant(lineSeed, BODY_DIALECTS);
                return (
                  <ShimmerBone
                    key={i}
                    variant={dialect}
                    seed={`${lineSeed}:line`}
                    className="h-2.5 rounded-[2px]"
                    style={{ width: `${[94, 68][i]}%` }}
                  />
                );
              })}
              {/* the last line — still being composed */}
              <StreamText
                seed={`${postSeed}:typing`}
                className="h-2.5 w-2/5 rounded-[2px]"
              />
            </div>

            {/* ——— the footer — reaction pills blinking, a reply wire live ——— */}
            <div className="flex items-center gap-3 border-t border-border px-3 py-2.5">
              {[0, 1, 2].map((i) => (
                <ShimmerBone
                  key={i}
                  variant="blink"
                  seed={`${postSeed}:pill${i}`}
                  className="h-5 w-12 rounded-full"
                  rounded="full"
                />
              ))}
              <ShimmerBone
                variant="signal"
                seed={`${postSeed}:reply`}
                className="ml-auto h-2 w-16 rounded-full"
                rounded="full"
              />
            </div>
          </div>
        );
      })}
    </div>
  );
}
