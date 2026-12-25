"use client";

import { cn } from "@/lib/utils";
import { FileTreeSkeleton } from "./FileTreeSkeleton";
import { ShimmerBone } from "./ShimmerBone";
import { TerminalSkeleton } from "./TerminalSkeleton";
import { TimelineSkeleton } from "./TimelineSkeleton";
import { boneSeed } from "./motion";

/* ============================================================================
   SELFIMPULSE — Inspector skeleton (living edition)
   ----------------------------------------------------------------------------
   Mirrors the right-rail inspector: a three-tab strip whose active tab is
   primary-tinted, and a content well that swaps between the file tree,
   terminal, and timeline ghosts. MOTION WAVE IV — the active tab breathes
   while the inactive tabs wash in tide, each on its own detuned clock.
   ========================================================================= */

export interface InspectorSkeletonProps {
  tab?: "files" | "terminal" | "timeline";
  className?: string;
}

const TABS: { id: NonNullable<InspectorSkeletonProps["tab"]>; width: number }[] =
  [
    { id: "files", width: 64 },
    { id: "terminal", width: 56 },
    { id: "timeline", width: 72 },
  ];

export function InspectorSkeleton({
  tab = "files",
  className,
}: InspectorSkeletonProps) {
  return (
    <div className={cn("flex h-full min-h-[320px] flex-col", className)}>
      {/* tab strip */}
      <div className="flex items-center gap-1.5 border-b border-border pb-2.5">
        {TABS.map((t, i) => {
          const active = t.id === tab;
          return (
            <ShimmerBone
              key={t.id}
              variant={active ? "breathe" : "tide"}
              seed={boneSeed("inspector", `tab:${t.id}`, i)}
              className={cn(
                "h-6 shrink-0",
                active && "border border-primary/30 bg-primary/15"
              )}
              rounded="md"
              style={{ width: t.width }}
            />
          );
        })}
      </div>

      {/* content well */}
      <div className="fade-edges-y min-h-0 flex-1 overflow-hidden pt-3">
        {tab === "terminal" ? (
          <TerminalSkeleton />
        ) : tab === "timeline" ? (
          <TimelineSkeleton />
        ) : (
          <FileTreeSkeleton />
        )}
      </div>
    </div>
  );
}
