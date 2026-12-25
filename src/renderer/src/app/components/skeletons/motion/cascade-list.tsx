"use client";

import type { CSSProperties, HTMLAttributes } from "react";
import { cn } from "@/lib/utils";
import { jitterStyle, pickVariant } from "./jitter";
import { useBoneMotion } from "./motion-context";
import { ShimmerBone, type ShimmerBoneVariant } from "../ShimmerBone";

/* ============================================================================
   CascadeList — wind in the wheat.
   ----------------------------------------------------------------------------
   A column of rows that takes the wind together: a soft opacity+drift ripple
   passes down the list on organic strides, each row also carrying its own
   dialect of bone motion (deterministically mixed from the living
   vocabulary). Where a list of shimmering rows reads as "waiting," a
   cascading list reads as "thinking through its items, one by one."
   ========================================================================= */

/* the dialects a row may speak — mixed deterministically per row */
const ROW_DIALECTS: readonly ShimmerBoneVariant[] = [
  "sheen",
  "tide",
  "wave",
  "breathe",
] as const;

export interface CascadeListProps extends HTMLAttributes<HTMLDivElement> {
  /** how many rows (default 4, max 12) */
  rows?: number;
  /** lines of text per row — 1 or 2 (default 2) */
  lines?: 1 | 2;
  /** stable identity for the detune engine */
  seed?: string;
  /** base sheaf period, seconds (default 3.1) */
  duration?: number;
  /** organic desync on/off — default ON */
  living?: boolean;
  /** render a leading avatar dot per row (default true) */
  avatars?: boolean;
}

const TITLE_WIDTHS = [78, 62, 71, 55, 66, 74, 58, 69, 61, 73, 57, 64] as const;

export function CascadeList({
  rows = 4,
  lines = 2,
  seed = "cascade-list",
  duration = 3.1,
  living = true,
  avatars = true,
  className,
  style,
  ...props
}: CascadeListProps) {
  const count = Math.max(1, Math.min(rows, 12));
  const motionOn = useBoneMotion();

  return (
    <div
      className={cn("flex flex-col", className)}
      style={{ gap: "0.72rem", ...style }}
      role="presentation"
      {...props}
    >
      {Array.from({ length: count }, (_, i) => {
        const rowSeed = `${seed}:row:${i}`;
        /* the wind — a ripple that walks down the list on organic strides */
        const sheafClock: CSSProperties = living && motionOn
          ? jitterStyle(rowSeed, {
              duration,
              delay: i * 0.14,
              amount: 0.3,
              span: 0.3,
            })
          : {
              "--bone-d": `${duration}s`,
              animationDelay: `${i * 0.14}s`,
            };
        const dialect = pickVariant(rowSeed, ROW_DIALECTS);

        return (
          <div
            key={i}
            className={cn("flex items-start gap-2.5", motionOn && "bone-sheaf")}
            style={sheafClock}
          >
            {avatars && (
              <ShimmerBone
                variant="blink"
                seed={`${rowSeed}:a`}
                rounded="full"
                className="mt-0.5 size-[7px] shrink-0"
              />
            )}
            <div className="min-w-0 flex-1 space-y-1.5">
              <ShimmerBone
                variant={dialect}
                seed={`${rowSeed}:t`}
                rounded="sm"
                className="h-2.5"
                style={{
                  width: `${TITLE_WIDTHS[i % TITLE_WIDTHS.length]}%`,
                }}
              />
              {lines === 2 && (
                <ShimmerBone
                  variant={dialect === "breathe" ? "tide" : dialect}
                  seed={`${rowSeed}:s`}
                  rounded="sm"
                  className="h-2 w-1/2"
                />
              )}
            </div>
            <ShimmerBone
              variant="pulse"
              seed={`${rowSeed}:m`}
              rounded="sm"
              className="h-2 w-9 shrink-0"
            />
          </div>
        );
      })}
    </div>
  );
}
