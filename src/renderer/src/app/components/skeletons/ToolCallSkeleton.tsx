"use client";

import { Wrench } from '@/components/ui/icons';
import { cn } from "@/lib/utils";
import { ShimmerBone } from "./ShimmerBone";
import { SignalLine, boneSeed } from "./motion";

/* ============================================================================
   SELFIMPULSE — Tool-call skeleton (living edition)
   ----------------------------------------------------------------------------
   Mirrors a tool-call card: icon box + title + status pill on the header row,
   then a collapsed expandable payload peeking through as two inset sheen
   lines inside a .panel-inset well. MOTION WAVE IV — the icon box inhales,
   the title washes in tide, the status pill blinks like a distant light, and
   the payload lines are live wires with traffic travelling them.
   ========================================================================= */

export interface ToolCallSkeletonProps {
  className?: string;
}

export function ToolCallSkeleton({ className }: ToolCallSkeletonProps) {
  return (
    <div className={cn("rounded-lg border border-border p-3", className)}>
      <div className="flex items-center gap-3">
        {/* tool icon box — 28px, breathing like a running tool */}
        <ShimmerBone
          variant="breathe"
          seed={boneSeed("toolcall", "icon", 0)}
          className="flex h-7 w-7 shrink-0 items-center justify-center"
          rounded="md"
        >
          <Wrench className="h-3.5 w-3.5 text-muted-foreground" />
        </ShimmerBone>
        {/* tool title — washing in tide */}
        <ShimmerBone
          variant="tide"
          seed={boneSeed("toolcall", "title", 0)}
          className="h-3 w-[140px]"
          rounded="sm"
        />
        {/* status pill — blinking like a distant light */}
        <ShimmerBone
          variant="blink"
          seed={boneSeed("toolcall", "status", 0)}
          className="ml-auto h-5 w-12 shrink-0"
          rounded="sm"
          delay={0.2}
        />
      </div>
      {/* expandable payload hint — live wires with traffic on them */}
      <div className="panel-inset mt-3 space-y-2 p-2.5">
        <SignalLine
          seed={boneSeed("toolcall", "out", 0)}
          className="h-2.5 w-[60%] rounded-[2px]"
        />
        <SignalLine
          seed={boneSeed("toolcall", "out", 1)}
          className="h-2.5 w-[60%] rounded-[2px]"
        />
      </div>
    </div>
  );
}
