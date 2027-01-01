"use client";

import { cn } from "@/lib/utils";
import { ShimmerBone, type ShimmerBoneVariant } from "./ShimmerBone";
import { boneSeed, pickVariant } from "./motion";

/* ============================================================================
   SELFIMPULSE — Code-viewer skeleton (living edition)
   ----------------------------------------------------------------------------
   Mirrors the code viewer: window chrome (traffic dots + file tab), a
   right-aligned gutter column, and 12 code lines — a few of them indented
   "token" pairs where the second bone carries a primary tint, like a
   highlighted identifier in the real syntax theme. MOTION WAVE IV — the
   gutter numbers pulse like live line counters and every code line speaks
   its own dialect, tinted tokens keeping their tint under any treatment.
   ========================================================================= */

export interface CodeViewerSkeletonProps {
  className?: string;
}

interface CodeSegment {
  /** width in % of the code column */
  w: number;
  /** highlighted token */
  tint?: boolean;
}

const CODE_LINES: { indent?: boolean; segments: CodeSegment[] }[] = [
  { segments: [{ w: 86 }] },
  { segments: [{ w: 58 }] },
  { indent: true, segments: [{ w: 30 }, { w: 42, tint: true }] },
  { segments: [{ w: 74 }] },
  { segments: [{ w: 46 }] },
  { indent: true, segments: [{ w: 36 }, { w: 26, tint: true }] },
  { segments: [{ w: 80 }] },
  { segments: [{ w: 52 }] },
  { segments: [{ w: 66 }, { w: 28, tint: true }] },
  { segments: [{ w: 44 }] },
  { segments: [{ w: 60 }] },
  { segments: [{ w: 24 }] },
];

const TRAFFIC_DOTS = [
  "bg-destructive/50",
  "bg-warning/50",
  "bg-success/50",
] as const;

/* the dialects a code line may speak — mixed deterministically per line */
const CODE_DIALECTS: readonly ShimmerBoneVariant[] = [
  "wave",
  "sheen",
  "tide",
  "drift",
] as const;

/* tint-safe dialects — tide and sheen repaint the fill, which would swallow
   the primary tint, so tinted tokens pick from these instead */
const TINT_DIALECTS: readonly ShimmerBoneVariant[] = [
  "wave",
  "drift",
  "blink",
] as const;

export function CodeViewerSkeleton({ className }: CodeViewerSkeletonProps) {
  return (
    <div className={cn("overflow-hidden rounded-lg border border-border", className)}>
      {/* window chrome */}
      <div className="flex h-9 items-center gap-2 border-b border-border px-3">
        <div className="flex items-center gap-1.5">
          {TRAFFIC_DOTS.map((dot) => (
            <span
              key={dot}
              aria-hidden
              className={cn("h-2 w-2 rounded-full", dot)}
            />
          ))}
        </div>
        {/* open file tab — washing in tide */}
        <ShimmerBone
          variant="tide"
          seed={boneSeed("codeviewer", "tab", 0)}
          className="ml-2 h-4 w-[90px]"
          rounded="sm"
        />
      </div>

      {/* code body — gutter column + 12 lines */}
      <div className="space-y-[7px] p-3">
        {CODE_LINES.map((line, i) => {
          const lineSeed = boneSeed("codeviewer", "line", i);
          return (
            <div
              key={i}
              className="flex items-center gap-3"
              style={line.indent ? { paddingLeft: 18 } : undefined}
            >
              <ShimmerBone
                variant="pulse"
                seed={`${lineSeed}:gutter`}
                className="h-2 w-4 shrink-0"
                rounded="sm"
                delay={i * 0.05}
              />
              <div className="flex min-w-0 flex-1 items-center gap-1.5">
                {line.segments.map((seg, s) => {
                  const segSeed = `${lineSeed}:seg:${s}`;
                  return (
                    <ShimmerBone
                      key={s}
                      variant={pickVariant(
                        segSeed,
                        seg.tint ? TINT_DIALECTS : CODE_DIALECTS
                      )}
                      seed={segSeed}
                      className={cn(
                        "h-2.5 shrink-0",
                        seg.tint && "bg-primary/25"
                      )}
                      rounded="sm"
                      delay={i * 0.03 + s * 0.06}
                      style={{ width: `${seg.w}%` }}
                    />
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
