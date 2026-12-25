"use client";

import { cn } from "@/lib/utils";
import { ShimmerBone, type ShimmerBoneVariant } from "./ShimmerBone";
import { boneSeed, jitterStyle, pickVariant } from "./motion";

/* ============================================================================
   SELFIMPULSE — Thinking skeleton (living edition)
   ----------------------------------------------------------------------------
   Mirrors the live "thinking" block: a real mono micro label (not a bone —
   the label is cheap and instant), three receding wave lines, and a molten
   accent bar on the left edge. MOTION WAVE IV — the molten glyph breathes on
   its own detuned clock while the reasoning lines speak mixed dialects, so
   the block reads as mid-thought, never as a metronome.
   ========================================================================= */

export interface ThinkingSkeletonProps {
  className?: string;
}

/* the dialects a reasoning line may speak — mixed deterministically per line */
const THINK_DIALECTS: readonly ShimmerBoneVariant[] = [
  "wave",
  "tide",
  "sheen",
  "drift",
] as const;

export function ThinkingSkeleton({ className }: ThinkingSkeletonProps) {
  return (
    <div className={cn("relative pl-3.5", className)}>
      {/* molten accent bar — breathing on its own clock, full height of the block */}
      <span
        aria-hidden
        className="bone-breathe absolute left-0 top-0 h-full w-0.5 rounded-full bg-primary/40"
        style={jitterStyle(boneSeed("thinking", "glyph", 0), { duration: 3.8 })}
      />
      <p className="text-micro mb-2.5 text-muted-foreground">
        {"◇ REASONING"}
      </p>
      <div className="space-y-2">
        {[85, 70, 50].map((w, i) => {
          const lineSeed = boneSeed("thinking", "line", i);
          return (
            <ShimmerBone
              key={i}
              variant={pickVariant(lineSeed, THINK_DIALECTS)}
              seed={lineSeed}
              className="h-2.5"
              rounded="sm"
              delay={i * 0.08}
              style={{ width: `${w}%` }}
            />
          );
        })}
      </div>
    </div>
  );
}
