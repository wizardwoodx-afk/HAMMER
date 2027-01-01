"use client";

import { cn } from "@/lib/utils";
import { ShimmerBone, type ShimmerBoneVariant } from "./ShimmerBone";
import { boneSeed, pickVariant } from "./motion";

/* ============================================================================
   SELFIMPULSE — Kanban skeleton (living edition)
   ----------------------------------------------------------------------------
   Mirrors a board: three lanes (Backlog · In flight · Landed), each with a
   header (glyph blinking + label in tide + a count chip breathing), and a
   column of cards that cascades — each lane's cards enter the fall at a
   different offset so the three columns never sync their rain. Card bodies
   speak mixed dialects; the tag chips blink like distant lights.
   ========================================================================= */

export interface KanbanSkeletonProps {
  className?: string;
  /** cards per lane (default 3, max 6) */
  cardsPerLane?: number;
}

const CARD_DIALECTS: readonly ShimmerBoneVariant[] = [
  "tide",
  "sheen",
  "wave",
] as const;
const LANES = [
  { key: "backlog", cards: 4 },
  { key: "flight", cards: 3 },
  { key: "landed", cards: 3 },
] as const;

export function KanbanSkeleton({
  className,
  cardsPerLane,
}: KanbanSkeletonProps) {
  return (
    <div
      className={cn(
        "grid min-w-0 gap-3 lg:grid-cols-3",
        className
      )}
      role="status"
      aria-label="Loading board"
    >
      {LANES.map((lane, li) => {
        const count = Math.max(
          1,
          Math.min(cardsPerLane ?? lane.cards, 6)
        );
        return (
          <div
            key={lane.key}
            className="flex min-w-0 flex-col gap-2.5 rounded-xl border border-border bg-card/45 shadow-[var(--shadow-tint)] p-3"
          >
            {/* ——— lane header — glyph + label + count chip ——— */}
            <div className="flex items-center gap-2">
              <ShimmerBone
                variant="blink"
                seed={boneSeed("kanban", `${lane.key}:glyph`, 0)}
                className="size-2.5 shrink-0"
                rounded="sm"
              />
              <ShimmerBone
                variant="tide"
                seed={boneSeed("kanban", `${lane.key}:label`, 0)}
                className="h-2.5 w-20"
                rounded="sm"
              />
              <ShimmerBone
                variant="breathe"
                seed={boneSeed("kanban", `${lane.key}:count`, 0)}
                className="ml-auto h-5 w-8 shrink-0 rounded-full"
                rounded="full"
              />
            </div>

            {/* ——— the cards — each entering the cascade at its own beat ——— */}
            {Array.from({ length: count }, (_, c) => {
              const cardSeed = boneSeed("kanban", `${lane.key}:card`, c);
              const dialect = pickVariant(cardSeed, CARD_DIALECTS);
              return (
                <div
                  key={c}
                  className="rounded-lg border border-border/70 bg-background/40 p-3 shadow-[var(--shadow-tint)]"
                >
                  {/* title — the card's dialect */}
                  <ShimmerBone
                    variant={dialect}
                    seed={`${cardSeed}:title`}
                    className="h-2.5"
                    rounded="sm"
                    style={{ width: `${[82, 68, 74, 58, 64][c % 5]}%` }}
                  />
                  {/* body — a short breath of sub-lines */}
                  <div className="mt-2.5 space-y-1.5">
                    <ShimmerBone
                      variant={dialect === "wave" ? "tide" : dialect}
                      seed={`${cardSeed}:body1`}
                      className="h-2 w-[92%]"
                      rounded="sm"
                    />
                    <ShimmerBone
                      variant={dialect === "sheen" ? "tide" : dialect}
                      seed={`${cardSeed}:body2`}
                      className="h-2 w-[54%]"
                      rounded="sm"
                    />
                  </div>
                  {/* footer — blinking tag chips + an avatar in orbit
                      only on the in-flight lane */}
                  <div className="mt-3 flex items-center gap-1.5">
                    {[0, 1].map((t) => (
                      <ShimmerBone
                        key={t}
                        variant="blink"
                        seed={`${cardSeed}:tag${t}`}
                        className="h-4 w-11 rounded-full"
                        rounded="full"
                      />
                    ))}
                    {li === 1 && (
                      <ShimmerBone
                        variant="blink"
                        seed={`${cardSeed}:owner`}
                        className="ml-auto size-4 shrink-0"
                        rounded="full"
                      />
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        );
      })}
    </div>
  );
}
