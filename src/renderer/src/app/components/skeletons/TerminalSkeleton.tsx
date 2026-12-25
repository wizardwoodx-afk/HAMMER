"use client";

import { Terminal } from '@/components/ui/icons';
import { cn } from "@/lib/utils";
import { ShimmerBone, type ShimmerBoneVariant } from "./ShimmerBone";
import { StreamText, boneSeed, pickVariant } from "./motion";

/* ============================================================================
   SELFIMPULSE — Terminal skeleton (living edition)
   ----------------------------------------------------------------------------
   Mirrors the terminal panel: chrome header with a session title, then 9
   shell lines — every line starts with a molten prompt bone (bg-primary/35),
   and the last two lines carry live output still streaming in.
   MOTION WAVE IV — the prompts breathe like molten light, settled echoes
   speak mixed dialects, the freshest echo is still being typed (a caret
   at its edge), and the live output lines carry travelling packets.
   ========================================================================= */

export interface TerminalSkeletonProps {
  className?: string;
}

const LINE_WIDTHS = [72, 48, 84, 36, 60, 78, 52, 64, 40] as const;

/* the dialects a settled echo may speak — mixed deterministically per line */
const ECHO_DIALECTS: readonly ShimmerBoneVariant[] = [
  "wave",
  "tide",
  "sheen",
] as const;

export function TerminalSkeleton({ className }: TerminalSkeletonProps) {
  return (
    <div className={cn("overflow-hidden rounded-lg border border-border", className)}>
      {/* session header */}
      <div className="flex h-9 items-center gap-2.5 border-b border-border px-3">
        <Terminal
          className="h-3.5 w-3.5 text-muted-foreground/80"
          aria-hidden
        />
        <ShimmerBone
          variant="tide"
          seed={boneSeed("terminal", "title", 0)}
          className="h-2.5 w-[100px]"
          rounded="sm"
        />
      </div>

      {/* 9 shell lines */}
      <div className="space-y-2 p-3">
        {LINE_WIDTHS.map((width, i) => {
          const live = i >= LINE_WIDTHS.length - 2;
          /* the freshest echo — the one still being typed */
          const typing = i === LINE_WIDTHS.length - 3;
          const lineSeed = boneSeed("terminal", "line", i);
          return (
            <div key={i} className="flex items-center gap-2">
              {/* prompt — molten, breathing */}
              <ShimmerBone
                variant="breathe"
                seed={`${lineSeed}:prompt`}
                className="h-2.5 w-6 shrink-0 bg-primary/35"
                rounded="sm"
                delay={i * 0.05}
              />
              {typing ? (
                /* the echo still being typed — a caret at its edge */
                <StreamText
                  seed={`${lineSeed}:echo`}
                  className="h-2.5 shrink-0 rounded-[2px]"
                  style={{ width: `${width}%` }}
                />
              ) : (
                <ShimmerBone
                  variant={
                    live ? "signal" : pickVariant(lineSeed, ECHO_DIALECTS)
                  }
                  seed={`${lineSeed}:echo`}
                  className="h-2.5 shrink-0"
                  rounded="sm"
                  delay={i * 0.05}
                  style={{ width: `${width}%` }}
                />
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
