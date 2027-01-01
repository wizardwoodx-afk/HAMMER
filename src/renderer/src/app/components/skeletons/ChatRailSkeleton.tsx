"use client";

import { cn } from "@/lib/utils";
import { ShimmerBone, type ShimmerBoneVariant } from "./ShimmerBone";
import { boneSeed, pickVariant } from "./motion";

/* ============================================================================
   SELFIMPULSE — Chat rail skeleton (living edition)
   ----------------------------------------------------------------------------
   Mirrors the session chat rail: three grouped stacks — Working / Recent /
   Unread — each with a label bone and 3–4 conversation rows: a pulse dot,
   two text bones, and a meta chip on the trailing edge. MOTION WAVE IV —
   the live dots blink like distant lights, group labels wash in tide, and
   the row titles speak mixed dialects with the occasional cascade falling
   down a rail-like row.
   ========================================================================= */

export interface ChatRailSkeletonProps {
  className?: string;
}

/* the dialects a rail row may speak — tide-leaning, the occasional cascade */
const RAIL_DIALECTS: readonly ShimmerBoneVariant[] = [
  "tide",
  "sheen",
  "wave",
  "cascade",
  "tide",
] as const;

/* ——— one conversation row: live dot, title + preview, meta chip ——— */

function ChatRowBone({ delay, seed }: { delay: number; seed: string }) {
  const dialect = pickVariant(seed, RAIL_DIALECTS);
  return (
    <div className="flex items-center gap-2.5 px-2 py-1.5">
      <ShimmerBone
        variant="blink"
        speed="fast"
        seed={`${seed}:dot`}
        className="size-2 shrink-0"
        rounded="full"
        delay={delay}
      />
      <div className="min-w-0 flex-1 space-y-1.5">
        <ShimmerBone
          variant={dialect}
          seed={`${seed}:title`}
          className="h-2.5 w-[72%]"
          rounded="sm"
          delay={delay + 0.03}
        />
        <ShimmerBone
          variant={dialect === "cascade" ? "tide" : dialect}
          seed={`${seed}:sub`}
          className="h-2 w-[52%]"
          rounded="sm"
          delay={delay + 0.06}
        />
      </div>
      <ShimmerBone
        variant="pulse"
        seed={`${seed}:meta`}
        className="h-4 w-9 shrink-0"
        rounded="sm"
        delay={delay + 0.1}
      />
    </div>
  );
}

/* ——— one group: label + its rows ——— */

function ChatGroupBone({
  rows,
  delay,
  group,
}: {
  rows: number;
  delay: number;
  group: number;
}) {
  return (
    <div className="space-y-1.5">
      <ShimmerBone
        variant="tide"
        seed={boneSeed("chatrail", "label", group)}
        className="h-2 w-14"
        rounded="sm"
        delay={delay}
      />
      <div className="space-y-1">
        {Array.from({ length: rows }, (_, i) => (
          <ChatRowBone
            key={i}
            delay={delay + 0.05 + i * 0.07}
            seed={boneSeed("chatrail", `g${group}:row`, i)}
          />
        ))}
      </div>
    </div>
  );
}

export function ChatRailSkeleton({ className }: ChatRailSkeletonProps) {
  return (
    <div
      className={cn("flex h-full w-full flex-col gap-5 overflow-hidden", className)}
      role="status"
      aria-label="Loading chats"
    >
      {/* Working — the live stack */}
      <ChatGroupBone rows={3} delay={0} group={0} />
      {/* Recent */}
      <ChatGroupBone rows={4} delay={0.32} group={1} />
      {/* Unread — the shortest stack */}
      <ChatGroupBone rows={3} delay={0.68} group={2} />
    </div>
  );
}
